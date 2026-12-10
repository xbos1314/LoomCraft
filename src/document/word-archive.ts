import * as fileStorage from '../media/fileStorage.js';
import * as filesDB from '../db/files.js';
import * as messageDB from '../db/message.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import { logger } from '../util/logger.js';

export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface ArchivedWordFile {
  fileId: string;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  contentType: string;
  createdAt: number;
}

export async function archiveWordBufferToFiles(params: {
  accountId: string;
  agentId?: string;
  fileName: string;
  buffer: Buffer;
  pushToChat?: boolean;
  chatSummary?: string;
}): Promise<ArchivedWordFile> {
  const safeName = params.fileName.toLowerCase().endsWith('.docx')
    ? params.fileName
    : `${params.fileName}.docx`;
  const finalFileName = await filesDB.resolveAvailableFileName(params.accountId, safeName);
  const fileInfo = await fileStorage.saveFile(
    params.buffer,
    params.accountId,
    finalFileName,
    DOCX_MIME_TYPE,
  );

  await filesDB.createFileRecord({
    fileId: fileInfo.id,
    fileUrl: fileInfo.fileUrl,
    coverUrl: fileInfo.coverUrl,
    fileName: fileInfo.fileName,
    fileSize: fileInfo.fileSize,
    contentType: fileInfo.contentType,
    accountId: params.accountId,
    agentId: params.agentId,
  });

  if (params.pushToChat && params.agentId) {
    try {
      const savedMsg = await messageDB.createMessage({
        accountId: params.accountId,
        agentId: params.agentId,
        direction: 'outbound',
        contentType: 'file',
        content: params.chatSummary || `已生成并上传 Word 文档：${fileInfo.fileName}`,
        fileUrl: fileInfo.fileUrl,
        fileName: fileInfo.fileName,
        fileSize: fileInfo.fileSize,
      });
      sendToClientByAccountId(params.accountId, {
        type: 'message',
        id: savedMsg.id,
        agent_id: params.agentId,
        direction: 'outbound',
        contentType: 'file',
        content: savedMsg.content,
        fileUrl: fileInfo.fileUrl,
        fileName: fileInfo.fileName,
        fileSize: fileInfo.fileSize,
        read: savedMsg.read,
        timestamp: savedMsg.createdAt,
      });
    } catch (err) {
      logger.warn(`Failed to push Word file message to chat: ${err}`);
    }
  }

  return {
    fileId: fileInfo.id,
    fileName: fileInfo.fileName,
    fileUrl: fileInfo.fileUrl,
    fileSize: fileInfo.fileSize,
    contentType: fileInfo.contentType,
    createdAt: fileInfo.createdAt,
  };
}
