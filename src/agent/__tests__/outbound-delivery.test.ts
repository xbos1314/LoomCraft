import { beforeEach, describe, expect, it, vi } from 'vitest';

const createMessageMock = vi.fn();
const createFileRecordMock = vi.fn();
const resolveAvailableFileNameMock = vi.fn();
const uploadFileAsMock = vi.fn();

vi.mock('../../db/message.js', () => ({
  createMessage: (...args: unknown[]) => createMessageMock(...args),
}));

vi.mock('../../db/files.js', () => ({
  resolveAvailableFileName: (...args: unknown[]) => resolveAvailableFileNameMock(...args),
  createFileRecord: (...args: unknown[]) => createFileRecordMock(...args),
}));

vi.mock('../../media/filePolicy.js', () => ({
  shouldSkipFilesDbRecord: () => false,
}));

vi.mock('../../media/upload.js', () => ({
  uploadFileAs: (...args: unknown[]) => uploadFileAsMock(...args),
}));

import { deliverOutboundMessage } from '../outbound-delivery.js';

describe('deliverOutboundMessage', () => {
  let sent: Array<Record<string, unknown>>;
  let seq = 0;

  const deps = { send: (_accountId: string, payload: Record<string, unknown>) => sent.push(payload) };

  beforeEach(() => {
    sent = [];
    seq = 0;
    createMessageMock.mockReset();
    createFileRecordMock.mockReset();
    resolveAvailableFileNameMock.mockReset();
    uploadFileAsMock.mockReset();

    resolveAvailableFileNameMock.mockImplementation(async (_accountId: string, name: string) => name);
    createMessageMock.mockImplementation(async (params: Record<string, unknown>) => {
      seq += 1;
      return {
        id: `msg_${seq}`,
        accountId: params.accountId,
        agentId: params.agentId,
        direction: params.direction,
        contentType: params.contentType,
        content: params.content,
        fileUrl: params.fileUrl,
        coverUrl: params.coverUrl,
        fileName: params.fileName,
        fileSize: params.fileSize,
        duration: params.duration,
        fileId: params.fileId,
        status: 'completed',
        read: 0,
        createdAt: 1700000000000 + seq,
        updatedAt: 1700000000000 + seq,
      };
    });
    uploadFileAsMock.mockResolvedValue({
      id: 'file_1',
      fileName: 'hi.mp3',
      fileUrl: '/files/download/acc_a/hi.mp3',
      fileType: 'audio/mpeg',
      fileSize: '2048',
      createTime: new Date().toISOString(),
      // ffprobe's guess; the producer-supplied duration must win over this.
      duration: 999,
    });
  });

  it('sends the text bubble first and the voice note as its own row', async () => {
    await deliverOutboundMessage({
      accountId: 'acc_a',
      agentId: 'milo',
      deps,
      message: {
        text: '语音已发送',
        attachments: [
          { type: 'audio', fileName: 'hi.mp3', filePath: '/tmp/hi.mp3', durationMs: 3200 },
        ],
      },
    });

    expect(createMessageMock).toHaveBeenCalledTimes(2);
    expect(createMessageMock.mock.calls[0][0]).toMatchObject({ contentType: 'text', content: '语音已发送' });
    expect(createMessageMock.mock.calls[1][0]).toMatchObject({
      contentType: 'audio',
      content: '',
      fileName: 'hi.mp3',
      fileUrl: '/files/download/acc_a/hi.mp3',
      duration: 3200,
      fileSize: 2048,
      fileId: 'file_1',
    });

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ type: 'message', contentType: 'text', content: '语音已发送' });
    expect(sent[1]).toMatchObject({
      type: 'message',
      contentType: 'audio',
      fileUrl: '/files/download/acc_a/hi.mp3',
      duration: 3200,
    });
    // The client must not receive the streamed text on the voice row.
    expect(sent[1].content).toBe('');
    expect(createFileRecordMock).toHaveBeenCalledTimes(1);
  });

  it('skips the text bubble when the reply is empty', async () => {
    await deliverOutboundMessage({
      accountId: 'acc_a',
      agentId: 'milo',
      deps,
      message: {
        text: '   ',
        attachments: [{ type: 'audio', fileName: 'hi.mp3', filePath: '/tmp/hi.mp3' }],
      },
    });

    expect(createMessageMock).toHaveBeenCalledTimes(1);
    expect(createMessageMock.mock.calls[0][0]).toMatchObject({ contentType: 'audio' });
    expect(sent).toHaveLength(1);
  });

  it('keeps the attachment caption as the voice row content', async () => {
    await deliverOutboundMessage({
      accountId: 'acc_a',
      agentId: 'milo',
      deps,
      message: {
        text: '',
        attachments: [
          { type: 'audio', fileName: 'hi.mp3', filePath: '/tmp/hi.mp3', caption: '转写：你好' },
        ],
      },
    });

    expect(createMessageMock.mock.calls[0][0]).toMatchObject({ contentType: 'audio', content: '转写：你好' });
  });

  it('falls back to the probed duration when the producer has none', async () => {
    await deliverOutboundMessage({
      accountId: 'acc_a',
      agentId: 'milo',
      deps,
      message: {
        text: '',
        attachments: [{ type: 'audio', fileName: 'hi.mp3', filePath: '/tmp/hi.mp3' }],
      },
    });

    expect(createMessageMock.mock.calls[0][0]).toMatchObject({ duration: 999 });
  });

  it('keeps delivering after one attachment fails', async () => {
    uploadFileAsMock
      .mockRejectedValueOnce(new Error('spawn ENOENT'))
      .mockResolvedValueOnce({
        id: 'file_2',
        fileName: 'second.mp3',
        fileUrl: '/files/download/acc_a/second.mp3',
        fileType: 'audio/mpeg',
        fileSize: '1024',
        createTime: new Date().toISOString(),
      });

    await deliverOutboundMessage({
      accountId: 'acc_a',
      agentId: 'milo',
      deps,
      message: {
        text: '两条语音',
        attachments: [
          { type: 'audio', fileName: 'first.mp3', filePath: '/tmp/first.mp3' },
          { type: 'audio', fileName: 'second.mp3', filePath: '/tmp/second.mp3' },
        ],
      },
    });

    expect(createMessageMock).toHaveBeenCalledTimes(2); // text + the surviving voice note
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ contentType: 'audio', fileName: 'second.mp3' });
  });

  it('does nothing when there is no text and no attachment', async () => {
    await deliverOutboundMessage({ accountId: 'acc_a', agentId: 'milo', deps, message: { text: '' } });
    expect(createMessageMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });
});
