import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import * as platformDB from '../db/platform.js';
import * as filesDB from '../db/files.js';
import * as fileStorage from '../media/fileStorage.js';
import {
  handleFileShareUpdate,
  handleManagedFilesList,
  handlePublicFileShareDownload,
  handlePublicFileSharePage,
} from './file-share-handlers.js';

function createMockReq(
  body?: unknown,
  method = 'GET',
  accept = 'application/json',
  extraHeaders: Record<string, string> = {},
): http.IncomingMessage {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  const stream = Readable.from(payload ? [payload] : []) as unknown as http.IncomingMessage;
  (stream as any).method = method;
  (stream as any).headers = { accept, ...extraHeaders };
  return stream;
}

function createMockRes() {
  let status = 200;
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  const res = {
    writeHead(code: number, hdrs?: Record<string, string>) {
      status = code;
      if (hdrs) Object.assign(headers, hdrs);
      return res;
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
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
    getHeaders: () => headers,
    getBuffer: () => Buffer.concat(chunks),
    getText: () => Buffer.concat(chunks).toString('utf-8'),
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'),
  };
}

describe('File Share Landing & Download Handlers', () => {
  let tmpRoot = '';
  let prevStateDir: string | undefined;
  let createdFileId = '';
  const extraFileIds: string[] = [];
  const accountId = 'chatclaw_share_test_owner';

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-fileshare-test-'));
    prevStateDir = process.env.CHATCLAW_STATE_DIR;
    process.env.CHATCLAW_STATE_DIR = path.join(tmpRoot, 'state');
    process.env.LOOMCRAFT_DATA_DIR = path.join(tmpRoot, 'loomcraft-state');
    platformDB.resetPlatformDbCacheForTests();
    await platformDB.upsertUserProfile({ accountId, username: 'tester', nickname: '测试作者' });

    const saved = await fileStorage.saveFile(
      Buffer.from('PK\x03\x04mock-docx-content'),
      accountId,
      '赛场方案.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    createdFileId = saved.id;
    await filesDB.createFileRecord({
      fileId: saved.id,
      fileUrl: saved.fileUrl,
      fileName: saved.fileName,
      fileSize: saved.fileSize,
      contentType: saved.contentType,
      accountId,
    });
  });

  afterEach(async () => {
    for (const fid of extraFileIds.splice(0, extraFileIds.length)) {
      await filesDB.deleteFileRecordByFileId(fid);
      fileStorage.deleteLocalFile(fid, accountId);
    }
    if (createdFileId) {
      await filesDB.deleteFileRecordByFileId(createdFileId);
      fileStorage.deleteLocalFile(createdFileId, accountId);
      createdFileId = '';
    }
    platformDB.resetPlatformDbCacheForTests();
    if (prevStateDir === undefined) delete process.env.CHATCLAW_STATE_DIR;
    else process.env.CHATCLAW_STATE_DIR = prevStateDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('supports public QR share landing, passcode protection, download counting, and revocation', async () => {
    // 1. Enable public share
    const pubRes = createMockRes();
    await handleFileShareUpdate(
      pubRes.res,
      createMockReq({ visibility: 'public' }, 'PUT'),
      new URL(`http://localhost/api/files/${encodeURIComponent(createdFileId)}/share`),
      { accountId, username: 'tester' },
    );
    expect(pubRes.getStatus()).toBe(200);
    const shareCode = pubRes.getJson().data.share.shareCode;
    expect(shareCode).toBeTruthy();

    // 2. Landing page renders filename, local docx-preview assets & inline preview URL
    const pageRes = createMockRes();
    await handlePublicFileSharePage(
      pageRes.res,
      createMockReq(undefined, 'GET', 'text/html'),
      new URL(`http://localhost/share/file/${shareCode}`),
    );
    expect(pageRes.getStatus()).toBe(200);
    expect(pageRes.getText()).toContain('赛场方案.docx');
    expect(pageRes.getText()).toContain('/web/vendor/jszip.min.js');
    expect(pageRes.getText()).toContain('/web/vendor/docx-preview.min.js');
    expect(pageRes.getText()).toContain(`/share/file/${encodeURIComponent(shareCode)}/download?inline=1`);

    // 2b. Inline preview stream does NOT increment download count
    const inlineRes = createMockRes();
    await handlePublicFileShareDownload(
      inlineRes.res,
      createMockReq(undefined, 'GET'),
      new URL(`http://localhost/share/file/${shareCode}/download?inline=1`),
    );
    expect(inlineRes.getStatus()).toBe(200);
    expect(inlineRes.getHeaders()['Content-Disposition']).toContain('inline;');
    expect((await platformDB.getFileShareByCode(shareCode))?.downloadCount).toBe(0);

    // 3. Public download succeeds and increments count
    const dlRes = createMockRes();
    await handlePublicFileShareDownload(
      dlRes.res,
      createMockReq(undefined, 'GET'),
      new URL(`http://localhost/share/file/${shareCode}/download`),
    );
    expect(dlRes.getStatus()).toBe(200);
    expect(dlRes.getBuffer().toString('utf-8')).toContain('mock-docx-content');
    expect((await platformDB.getFileShareByCode(shareCode))?.downloadCount).toBe(1);

    // 4. Switch to passcode share: wrong passcode -> 403, right passcode -> 200
    const passSetRes = createMockRes();
    await handleFileShareUpdate(
      passSetRes.res,
      createMockReq({ visibility: 'passcode', passcode: 'loom2026' }, 'PUT'),
      new URL(`http://localhost/api/files/${encodeURIComponent(createdFileId)}/share`),
      { accountId, username: 'tester' },
    );
    expect(passSetRes.getStatus()).toBe(200);

    const badPassRes = createMockRes();
    await handlePublicFileShareDownload(
      badPassRes.res,
      createMockReq({ passcode: 'wrong' }, 'POST'),
      new URL(`http://localhost/share/file/${shareCode}/download`),
    );
    expect(badPassRes.getStatus()).toBe(403);

    const goodPassRes = createMockRes();
    await handlePublicFileShareDownload(
      goodPassRes.res,
      createMockReq({ passcode: 'loom2026' }, 'POST'),
      new URL(`http://localhost/share/file/${shareCode}/download`),
    );
    expect(goodPassRes.getStatus()).toBe(200);
    expect((await platformDB.getFileShareByCode(shareCode))?.downloadCount).toBe(2);

    // 4b. Unlock passcode via POST /share/file/:code sets cookie & renders online preview
    const unlockPageRes = createMockRes();
    await handlePublicFileSharePage(
      unlockPageRes.res,
      createMockReq({ passcode: 'loom2026' }, 'POST', 'text/html'),
      new URL(`http://localhost/share/file/${shareCode}`),
    );
    expect(unlockPageRes.getStatus()).toBe(200);
    expect(unlockPageRes.getText()).toContain('/web/vendor/docx-preview.min.js');
    const setCookie = unlockPageRes.getHeaders()['Set-Cookie'] || '';
    expect(setCookie).toContain(`loomcraft_file_pass_${shareCode}=`);

    // Cookie allows inline preview without re-entering passcode
    const cookiePair = setCookie.split(';')[0];
    const cookiePreviewRes = createMockRes();
    await handlePublicFileShareDownload(
      cookiePreviewRes.res,
      createMockReq(undefined, 'GET', '*/*', { cookie: cookiePair }),
      new URL(`http://localhost/share/file/${shareCode}/download?inline=1`),
    );
    expect(cookiePreviewRes.getStatus()).toBe(200);
    expect((await platformDB.getFileShareByCode(shareCode))?.downloadCount).toBe(2);

    // 5. Revoke to private -> 403
    const revokeRes = createMockRes();
    await handleFileShareUpdate(
      revokeRes.res,
      createMockReq({ visibility: 'private' }, 'PUT'),
      new URL(`http://localhost/api/files/${encodeURIComponent(createdFileId)}/share`),
      { accountId, username: 'tester' },
    );
    expect(revokeRes.getStatus()).toBe(200);

    const blockedRes = createMockRes();
    await handlePublicFileShareDownload(
      blockedRes.res,
      createMockReq(undefined, 'GET'),
      new URL(`http://localhost/share/file/${shareCode}/download`),
    );
    expect(blockedRes.getStatus()).toBe(403);
  });

  it('supports paginated listing on /api/files while preserving overall stats', async () => {
    for (const name of ['交付文档B.docx', '交付文档C.docx']) {
      const saved = await fileStorage.saveFile(
        Buffer.from(`PK\x03\x04${name}`),
        accountId,
        name,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      extraFileIds.push(saved.id);
      await filesDB.createFileRecord({
        fileId: saved.id,
        fileUrl: saved.fileUrl,
        fileName: saved.fileName,
        fileSize: saved.fileSize,
        contentType: saved.contentType,
        accountId,
      });
    }

    const page1Res = createMockRes();
    await handleManagedFilesList(
      page1Res.res,
      createMockReq(undefined, 'GET'),
      new URL('http://localhost/api/files?category=word&page=1&page_size=2'),
      { accountId, username: 'tester' },
    );
    expect(page1Res.getStatus()).toBe(200);
    const p1 = page1Res.getJson().data;
    expect(p1.items.length).toBe(2);
    expect(p1.total).toBe(3);
    expect(p1.page).toBe(1);
    expect(p1.pageSize).toBe(2);
    expect(p1.totalPages).toBe(2);
    expect(p1.stats.wordCount).toBe(3);

    const page2Res = createMockRes();
    await handleManagedFilesList(
      page2Res.res,
      createMockReq(undefined, 'GET'),
      new URL('http://localhost/api/files?category=word&page=2&page_size=2'),
      { accountId, username: 'tester' },
    );
    expect(page2Res.getStatus()).toBe(200);
    const p2 = page2Res.getJson().data;
    expect(p2.items.length).toBe(1);
    expect(p2.page).toBe(2);
    expect(p2.totalPages).toBe(2);
  });

  it('renders inline HTML5 video player and serves HTTP 206 Range bytes for shared MP4 videos', async () => {
    const fakeVideo = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const saved = await fileStorage.saveFile(fakeVideo, accountId, 'promo-test.bin', 'application/octet-stream');
    extraFileIds.push(saved.id);
    await filesDB.createFileRecord({
      fileId: saved.id,
      fileUrl: saved.fileUrl,
      fileName: '新品发布会宣传片.mp4',
      fileSize: saved.fileSize,
      contentType: 'video/mp4',
      accountId,
    });

    const pubRes = createMockRes();
    await handleFileShareUpdate(
      pubRes.res,
      createMockReq({ visibility: 'public' }, 'PUT'),
      new URL(`http://localhost/api/files/${encodeURIComponent(saved.id)}/share`),
      { accountId, username: 'tester' },
    );
    expect(pubRes.getStatus()).toBe(200);
    const shareCode = pubRes.getJson().data.share.shareCode;

    // Share page embeds <video> player + download button
    const pageRes = createMockRes();
    await handlePublicFileSharePage(
      pageRes.res,
      createMockReq(undefined, 'GET', 'text/html'),
      new URL(`http://localhost/share/file/${shareCode}`),
    );
    expect(pageRes.getStatus()).toBe(200);
    const html = pageRes.getText();
    expect(html).toContain('<video ');
    expect(html).toContain('视频在线播放与下载');
    expect(html).toContain(`/share/file/${encodeURIComponent(shareCode)}/download?inline=1`);
    expect(html).toContain(`/share/file/${encodeURIComponent(shareCode)}/download`);

    // Range request returns 206 Partial Content without incrementing download count
    const rangeRes = createMockRes();
    await handlePublicFileShareDownload(
      rangeRes.res,
      createMockReq(undefined, 'GET', '*/*', { range: 'bytes=0-9' }),
      new URL(`http://localhost/share/file/${shareCode}/download?inline=1`),
    );
    expect(rangeRes.getStatus()).toBe(206);
    expect(rangeRes.getHeaders()['Accept-Ranges']).toBe('bytes');
    expect(rangeRes.getHeaders()['Content-Range']).toBe(`bytes 0-9/${fakeVideo.length}`);
    expect(rangeRes.getBuffer().toString('utf-8')).toBe('0123456789');
    expect((await platformDB.getFileShareByCode(shareCode))?.downloadCount).toBe(0);
  });
});
