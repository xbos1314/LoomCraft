import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import * as platformDB from '../db/platform.js';
import * as documentsDB from '../db/documents.js';
import * as documentStorage from '../document/storage.js';
import {
  handleDocumentShareUpdate,
  handlePublicDocumentShareDownload,
  handlePublicDocumentSharePage,
} from './document-share-handlers.js';

function createMockReq(body?: unknown, method = 'GET'): http.IncomingMessage {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  const stream = Readable.from(payload ? [payload] : []) as unknown as http.IncomingMessage;
  (stream as any).method = method;
  (stream as any).headers = {};
  return stream;
}

function createMockRes() {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    setHeader() {
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return res;
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    getStatus: () => status,
    getText: () => Buffer.concat(chunks).toString('utf-8'),
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'),
  };
}

describe('Document Personal Isolation & Public/Passcode Share', () => {
  let tmpRoot = '';
  let prevStateDir: string | undefined;
  let docId = '';
  let docFilePath = '';
  const ownerId = 'chatclaw_doc_owner_test';
  const otherId = 'chatclaw_doc_other_test';

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-docshare-test-'));
    prevStateDir = process.env.CHATCLAW_STATE_DIR;
    const isolatedState = path.join(tmpRoot, 'state');
    process.env.CHATCLAW_STATE_DIR = isolatedState;
    process.env.LOOMCRAFT_DATA_DIR = isolatedState;
    platformDB.resetPlatformDbCacheForTests();
    await platformDB.upsertUserProfile({ accountId: ownerId, username: 'alice', nickname: 'Alice' });
    await platformDB.upsertUserProfile({ accountId: otherId, username: 'bob', nickname: 'Bob' });

    const ref = documentStorage.createEmptyDocumentFile(ownerId, '私密策划案.md');
    docFilePath = ref.filePath;
    documentStorage.writeDocumentTextFile(docFilePath, '# 核心架构\n\n这是仅本人可见并可按需分享的文档。');
    const doc = await documentsDB.createDocument({
      accountId: ownerId,
      agentId: 'nova',
      fileName: ref.fileName,
      filePath: ref.filePath,
      summary: '核心技术策划',
      folder: '比赛方案',
      visibility: 'private',
      format: 'markdown',
      source: 'user',
      status: 'ready',
    });
    docId = doc.id;
  });

  afterEach(async () => {
    if (docId) {
      await documentsDB.deleteDocument(docId);
      await platformDB.deleteDocumentShareByDocumentId(docId);
      docId = '';
    }
    if (docFilePath) {
      documentStorage.deleteDocumentFile(docFilePath);
      docFilePath = '';
    }
    platformDB.resetPlatformDbCacheForTests();
    if (prevStateDir === undefined) delete process.env.CHATCLAW_STATE_DIR;
    else process.env.CHATCLAW_STATE_DIR = prevStateDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('enforces owner-only share configuration, supports public & passcode reader + download, and revokes cleanly', async () => {
    // 1. Another user cannot configure share on owner's doc
    const otherShare = createMockRes();
    await handleDocumentShareUpdate(
      otherShare.res,
      createMockReq({ visibility: 'public' }, 'PUT'),
      new URL(`http://localhost/document/${docId}/share`),
      { accountId: otherId, username: 'bob' },
    );
    expect(otherShare.getStatus()).toBe(403);

    // 2. Owner enables public share
    const pubShare = createMockRes();
    await handleDocumentShareUpdate(
      pubShare.res,
      createMockReq({ visibility: 'public' }, 'PUT'),
      new URL(`http://localhost/document/${docId}/share`),
      { accountId: ownerId, username: 'alice' },
    );
    expect(pubShare.getStatus()).toBe(200);
    const shareCode = pubShare.getJson().data.share.shareCode;
    expect(shareCode).toBeTruthy();

    // 3. Public reader renders Markdown content & increments viewCount
    const readerRes = createMockRes();
    await handlePublicDocumentSharePage(
      readerRes.res,
      createMockReq(undefined, 'GET'),
      new URL(`http://localhost/share/doc/${shareCode}`),
    );
    expect(readerRes.getStatus()).toBe(200);
    expect(readerRes.getText()).toContain('核心架构');
    expect((await platformDB.getDocumentShareByCode(shareCode))?.viewCount).toBe(1);

    // 4. Switch to passcode mode: GET shows gate, wrong passcode 403, right passcode 200 + download works
    const passShare = createMockRes();
    await handleDocumentShareUpdate(
      passShare.res,
      createMockReq({ visibility: 'passcode', passcode: 'doc2026' }, 'PUT'),
      new URL(`http://localhost/document/${docId}/share`),
      { accountId: ownerId, username: 'alice' },
    );
    expect(passShare.getStatus()).toBe(200);

    const gateRes = createMockRes();
    await handlePublicDocumentSharePage(
      gateRes.res,
      createMockReq(undefined, 'GET'),
      new URL(`http://localhost/share/doc/${shareCode}`),
    );
    expect(gateRes.getStatus()).toBe(200);
    expect(gateRes.getText()).toContain('请输入文档访问口令');
    expect(gateRes.getText()).not.toContain('这是仅本人可见并可按需分享的文档');

    const wrongRes = createMockRes();
    await handlePublicDocumentSharePage(
      wrongRes.res,
      createMockReq({ passcode: 'badpass' }, 'POST'),
      new URL(`http://localhost/share/doc/${shareCode}`),
    );
    expect(wrongRes.getStatus()).toBe(403);

    const okRes = createMockRes();
    await handlePublicDocumentSharePage(
      okRes.res,
      createMockReq({ passcode: 'doc2026' }, 'POST'),
      new URL(`http://localhost/share/doc/${shareCode}`),
    );
    expect(okRes.getStatus()).toBe(200);
    expect(okRes.getText()).toContain('这是仅本人可见并可按需分享的文档');

    const dlRes = createMockRes();
    await handlePublicDocumentShareDownload(
      dlRes.res,
      createMockReq({ passcode: 'doc2026' }, 'POST'),
      new URL(`http://localhost/share/doc/${shareCode}/download`),
    );
    expect(dlRes.getStatus()).toBe(200);
    expect(dlRes.getText()).toContain('# 核心架构');

    // 5. Revoke to private -> 403
    const revokeRes = createMockRes();
    await handleDocumentShareUpdate(
      revokeRes.res,
      createMockReq({ visibility: 'private' }, 'PUT'),
      new URL(`http://localhost/document/${docId}/share`),
      { accountId: ownerId, username: 'alice' },
    );
    expect(revokeRes.getStatus()).toBe(200);

    const blockedRes = createMockRes();
    await handlePublicDocumentSharePage(
      blockedRes.res,
      createMockReq(undefined, 'GET'),
      new URL(`http://localhost/share/doc/${shareCode}`),
    );
    expect(blockedRes.getStatus()).toBe(403);
  });
});
