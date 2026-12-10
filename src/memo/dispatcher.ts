import { runSurfaceTurn } from '../agent/surface-runner.js';
import { logger } from '../util/logger.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import * as messageDB from '../db/message.js';
import * as filesDB from '../db/files.js';
import { uploadFileAs } from '../media/upload.js';
import { shouldSkipFilesDbRecord } from '../media/filePolicy.js';
import { resolveSession } from '../session/session-service.js';
import { noteSessionActivity } from '../session/session-activity.js';

const CHATCLAW_AGENT_ID = 'nova';

interface DispatchMemoOptions {
  mode?: 'organize' | 'context';
  title?: string;
  summary?: string;
  sessionId?: string;
}

/**
 * 通知智能体有新的语音备忘需要处理
 */
export async function dispatchMemoToAgent(
  accountId: string,
  memoId: string,
  agentId: string,
  voiceUrl: string,
  voicePath: string,
  options: DispatchMemoOptions = {},
): Promise<void> {
  const resolvedAgentId = agentId || CHATCLAW_AGENT_ID;
  const session = await resolveSession({
    accountId,
    agentId: resolvedAgentId,
    requested: options.sessionId,
  }).catch(() => null);
  const sessionId = session?.id || '';

  const mode = options.mode || 'organize';
  const isContextMode = mode === 'context';
  const memoText = isContextMode
    ? [
        '[语音备忘上下文请求]',
        `memo_id: ${memoId}`,
        `accountId: ${accountId}`,
        `agent_id: ${resolvedAgentId}`,
        '',
        '这是一条用户主动发送给你的语音备忘录上下文消息。',
        '请先调用 loomcraft_memo，参数：{"action":"get","accountId":"上述 accountId","memo_id":"上述 memo_id"}',
        '读取这条备忘录的 title、summary、content、keywords、original_text、voice_path 等信息。',
        '读取完成后先向用户简洁总结当前备忘录的核心内容、状态和可继续处理的方向。',
        '在用户继续提出明确要求前，不要直接大幅修改备忘录内容。',
        '如果用户后续要求修改或补充，再调用 loomcraft_memo.update 写回。',
      ].join('\n')
    : [
        '[语音备忘整理请求]',
        `memo_id: ${memoId}`,
        `accountId: ${accountId}`,
        `agent_id: ${resolvedAgentId}`,
        '',
        '请按以下流程处理这条语音备忘：',
        '1. 调用 loomcraft_memo，参数：{"action":"get","accountId":"上述 accountId","memo_id":"上述 memo_id"}',
        '2. 调用 loomcraft_memo，参数：{"action":"transcribe","accountId":"上述 accountId","memo_id":"上述 memo_id"} 获取语音转写文本（若返回 ASR_NOT_CONFIGURED，请按 guidance 提示用户配置，不要用宿主机工具自行读取音频文件）',
        '3. 基于识别结果整理出 title、summary、content（Markdown）、keywords',
        '4. 调用 loomcraft_memo，参数：{"action":"update","accountId":"上述 accountId","memo_id":"上述 memo_id",...整理结果...}',
        '',
        '重要要求：',
        '- 必须调用 update 把整理结果写回备忘录',
        '- 不要只在对话里告诉用户“我知道要做什么了”',
        '- 若成功整理，禁止只输出普通聊天回复，优先完成 memo update 写回结果',
        '- 如果识别失败或无法整理，也要给出可执行的失败说明后再结束',
      ].join('\n');
  const messageType = isContextMode ? 'memo_edit_request' : 'memo_request';
  const messageContent = isContextMode
    ? JSON.stringify({
        type: 'memo_edit_request',
        memo_id: memoId,
        title: options.title || '',
        summary: options.summary || '',
        agent_id: resolvedAgentId,
      })
    : memoText;

  // 作为“用户消息”补充写入 messages，保持与普通会话消息一致
  const savedInboundMsg = await messageDB.createMessage({
    accountId,
    agentId: resolvedAgentId,
    sessionId,
    direction: 'inbound',
    contentType: messageType,
    content: messageContent,
  });
  await noteSessionActivity({ sessionId, direction: 'inbound', content: options.title || memoText });

  sendToClientByAccountId(accountId, {
    type: 'message',
    id: savedInboundMsg.id,
    agent_id: resolvedAgentId,
    session_id: sessionId,
    memo_id: memoId,
    title: options.title || '',
    summary: options.summary || '',
    direction: 'inbound',
    contentType: messageType,
    content: messageContent,
    read: savedInboundMsg.read,
    timestamp: savedInboundMsg.createdAt,
  });

  await runSurfaceTurn({
    accountId,
    agentId: resolvedAgentId,
    sessionId,
    text: memoText,
    source: 'memo',
    deliver: async (msg) => {
      const replyText = msg.text ?? '';
      const attachment = msg.attachments?.[0];
      if (attachment) {
        try {
          const finalFileName = await filesDB.resolveAvailableFileName(accountId, attachment.fileName || 'file');
          const uploadResult = await uploadFileAs(attachment.filePath, accountId, finalFileName);
          const fileSize = uploadResult.fileSize ? parseInt(uploadResult.fileSize, 10) : 0;
          const savedMsg = await messageDB.createMessage({
            accountId,
            agentId: resolvedAgentId,
            sessionId,
            direction: 'outbound',
            contentType: attachment.type || 'file',
            content: replyText || `[${attachment.type || 'file'}: ${uploadResult.fileName}]`,
            fileUrl: uploadResult.fileUrl,
            fileName: uploadResult.fileName,
            fileSize: isNaN(fileSize) ? 0 : fileSize,
            duration: uploadResult.duration,
            fileId: uploadResult.id,
          });
          if (uploadResult.id && !shouldSkipFilesDbRecord({
            contentType: attachment.type || 'file',
            fileName: uploadResult.fileName,
            fileUrl: uploadResult.fileUrl,
            mimeType: uploadResult.fileType,
          })) {
            await filesDB.createFileRecord({
              fileId: uploadResult.id,
              fileUrl: uploadResult.fileUrl,
              fileName: uploadResult.fileName,
              fileSize: isNaN(fileSize) ? 0 : fileSize,
              duration: uploadResult.duration,
              contentType: attachment.type || 'file',
              accountId,
              agentId: resolvedAgentId,
            });
          }
          sendToClientByAccountId(accountId, {
            type: 'message',
            id: savedMsg.id,
            agent_id: resolvedAgentId,
            session_id: sessionId,
            timestamp: savedMsg.createdAt,
            contentType: attachment.type || 'file',
            content: replyText || `[${attachment.type || 'file'}: ${uploadResult.fileName}]`,
            fileUrl: uploadResult.fileUrl,
            fileName: uploadResult.fileName,
            fileSize: savedMsg.fileSize,
            duration: savedMsg.duration,
            read: savedMsg.read,
          });
          return;
        } catch (err) {
          logger.error(`Failed to upload memo reply file: ${String(err)}`);
        }
      }
      const savedMsg = await messageDB.createMessage({
        accountId,
        agentId: resolvedAgentId,
        direction: 'outbound',
        contentType: 'text',
        content: replyText,
      });
      sendToClientByAccountId(accountId, {
        type: 'message',
        id: savedMsg.id,
        agent_id: resolvedAgentId,
        session_id: sessionId,
        timestamp: savedMsg.createdAt,
        contentType: 'text',
        content: replyText,
        read: savedMsg.read,
      });
    },
  }).catch((err) => logger.error(`dispatchMemoToAgent failed: ${String(err)}`));
}
