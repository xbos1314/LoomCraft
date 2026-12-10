import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('multi-attachment message persistence and queue/steer handoff', () => {
  let dataDir = '';
  let previousDataDir: string | undefined;
  let messageDB: typeof import('./message.js');

  beforeAll(async () => {
    previousDataDir = process.env.LOOMCRAFT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-msg-att-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    messageDB = await import('./message.js');
  });

  afterAll(() => {
    if (previousDataDir === undefined) {
      delete process.env.LOOMCRAFT_DATA_DIR;
    } else {
      process.env.LOOMCRAFT_DATA_DIR = previousDataDir;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('persists and round-trips multiple attachments in order alongside primary scalar fields', async () => {
    const attachments = [
      {
        type: 'image',
        fileId: 'f_img_1',
        fileUrl: '/files/download/acc_multi/f_img_1',
        fileName: 'photo_1.png',
        fileSize: 1024,
        contentType: 'image/png',
      },
      {
        type: 'image',
        fileId: 'f_img_2',
        fileUrl: '/files/download/acc_multi/f_img_2',
        fileName: 'photo_2.png',
        fileSize: 2048,
        contentType: 'image/png',
      },
      {
        type: 'file',
        fileId: 'f_pdf_3',
        fileUrl: '/files/download/acc_multi/f_pdf_3',
        fileName: 'spec.pdf',
        fileSize: 4096,
        contentType: 'application/pdf',
      },
    ];

    const created = await messageDB.createMessage({
      accountId: 'acc_multi',
      agentId: 'nova',
      sessionId: 'sess_multi_1',
      direction: 'inbound',
      contentType: 'text',
      content: '[附件: photo_1.png] [附件: photo_2.png] [附件: spec.pdf]\n请对比这三份资料',
      fileUrl: attachments[0].fileUrl,
      fileName: attachments[0].fileName,
      fileSize: attachments[0].fileSize,
      fileId: attachments[0].fileId,
      attachments,
      requestId: 'req_multi_1',
    });

    expect(created.attachments).toHaveLength(3);
    expect(created.attachments?.map((a) => a.fileName)).toEqual(['photo_1.png', 'photo_2.png', 'spec.pdf']);

    const byId = await messageDB.getMessageById(created.id);
    expect(byId?.fileUrl).toBe('/files/download/acc_multi/f_img_1');
    expect(byId?.attachments).toHaveLength(3);
    expect(byId?.attachments?.[1]).toMatchObject({
      type: 'image',
      fileName: 'photo_2.png',
      fileUrl: '/files/download/acc_multi/f_img_2',
      fileSize: 2048,
    });
    expect(byId?.attachments?.[2]).toMatchObject({
      type: 'file',
      fileName: 'spec.pdf',
      contentType: 'application/pdf',
    });

    const queried = await messageDB.queryMessages({
      accountId: 'acc_multi',
      agentId: 'nova',
      sessionId: 'sess_multi_1',
    });
    expect(queried.data).toHaveLength(1);
    expect(queried.data[0].attachments?.map((a) => a.fileId)).toEqual(['f_img_1', 'f_img_2', 'f_pdf_3']);
  });

  it('preserves attachment metadata when a queued turn is promoted to a mid-turn steer', async () => {
    const { InboxManager } = await import('../engine/loop/inbox-manager.js');
    const inbox = new InboxManager();

    const lease = await inbox.acquire('acc_steer', 'nova', { sessionId: 'sess_steer' });
    const attachments = [
      { type: 'image', fileUrl: '/files/download/acc_steer/a1', fileName: 'a1.png', fileSize: 100 },
      { type: 'image', fileUrl: '/files/download/acc_steer/a2', fileName: 'a2.png', fileSize: 200 },
    ];
    const queued = inbox.enqueueTurn('acc_steer', 'nova', 'sess_steer', {
      requestId: 'req_q_1',
      text: 'follow up with 2 images',
      displayText: '[附件: a1.png] [附件: a2.png]\nfollow up',
      attachmentCount: 2,
      attachments,
      media: [
        { type: 'image', fileName: 'a1.png', filePath: '/tmp/a1.png', mimeType: 'image/png' },
        { type: 'image', fileName: 'a2.png', filePath: '/tmp/a2.png', mimeType: 'image/png' },
      ],
      run: async () => {},
    });

    const promoted = inbox.promoteQueuedToSteer('acc_steer', 'nova', 'sess_steer', queued.id);
    expect(promoted?.mode).toBe('steer');
    if (promoted?.mode === 'steer') {
      expect(promoted.steer.attachments).toHaveLength(2);
      expect(promoted.steer.attachments?.map((a) => a.fileName)).toEqual(['a1.png', 'a2.png']);
      expect(promoted.steer.media).toHaveLength(2);
    }

    const drained = inbox.drainSteers('acc_steer', 'nova', 'sess_steer');
    expect(drained).toHaveLength(1);
    expect(drained[0].attachments?.map((a) => a.fileName)).toEqual(['a1.png', 'a2.png']);
    lease.release();
  });
});
