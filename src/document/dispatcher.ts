import { runSurfaceTurn } from '../agent/surface-runner.js';
import { logger } from '../util/logger.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import * as messageDB from '../db/message.js';
import { resolveSession } from '../session/session-service.js';
import { noteSessionActivity } from '../session/session-activity.js';

interface DispatchDocumentOptions {
  mode?: 'context' | 'edit' | 'export_word';
  fileName?: string;
  filePath?: string;
  summary?: string;
  taskId?: string;
  templateId?: string;
  templateName?: string;
  includeCover?: boolean;
  prompt?: string;
  sessionId?: string;
}

export async function dispatchDocumentToAgent(
  accountId: string,
  documentId: string,
  agentId: string,
  options: DispatchDocumentOptions = {},
): Promise<{ requestMessageId: string }> {
  const resolvedAgentId = agentId || 'nova';
  const session = await resolveSession({
    accountId,
    agentId: resolvedAgentId,
    requested: options.sessionId,
  }).catch(() => null);
  const sessionId = session?.id || '';
  const mode = options.mode || 'context';
  const isEditMode = mode === 'edit';
  const isWordMode = mode === 'export_word';
  const documentText = isWordMode
      ? [
          '[云文档 AI 转 Word (.docx) 请求]',
          `document_id: ${documentId}`,
          `accountId: ${accountId}`,
          `agent_id: ${resolvedAgentId}`,
          options.taskId ? `task_id: ${options.taskId}` : '',
          `template_id: ${options.templateId || 'business_modern'}`,
          `template_name: ${options.templateName || '商务汇报版'}`,
          `include_cover: ${options.includeCover !== false ? 'true' : 'false'}`,
          options.prompt ? `用户定制要求: ${options.prompt}` : '',
          '',
          '请按照 md-to-word 技能规范执行以下步骤：',
          '1. 调用 loomcraft_document({"action":"get","accountId":"上述 accountId","agentId":"上述 agent_id","document_id":"上述 document_id"}) 获取 file_path 与文档详情，并读取原 .md 文件全文。',
          options.taskId
              ? '2. 调用 loomcraft_document({"action":"update_task","accountId":"上述 accountId","agentId":"上述 agent_id","task_id":"上述 task_id","task_status":"running","notes":"正在进行 AI 排版润色与 Word 转换"})。'
              : '',
          '3. 按用户定制要求对 Markdown 内容进行专业润色、结构化整理（标题层级、摘要、表格、要点清晰）。',
          '4. 调用 loomcraft_document({"action":"export_word","accountId":"上述 accountId","agentId":"上述 agent_id","document_id":"上述 document_id","task_id":"上述 task_id","template_id":"上述 template_id","include_cover":true,"custom_markdown":"润色后的完整 Markdown"}) 生成 .docx 并自动上传至用户云文件库与当前会话。',
          '5. 若失败请调用 update_task 标记 failed 并说明原因。完成后简明向用户汇报排版亮点与文件名。',
        ].filter(Boolean).join('\n')
      : isEditMode
      ? [
          '[云文档编辑请求]',
          `document_id: ${documentId}`,
          `accountId: ${accountId}`,
          `agent_id: ${resolvedAgentId}`,
          options.taskId ? `task_id: ${options.taskId}` : '',
          '',
          '请先调用 loomcraft_document，参数：{"action":"get","accountId":"上述 accountId","agentId":"上述 agent_id","document_id":"上述 document_id"}',
          '读取当前文档的 file_name、file_path、summary。',
          '然后直接编辑 file_path 指向的原始 .md 文件，不再调用任何文档内容更新工具。',
          options.taskId
              ? '请使用 loomcraft_document.update_task 维护该任务状态：开始时 running，完成后 completed，失败时 failed。'
              : '如需记录这次修改，请先调用 loomcraft_document.create_task 创建任务日志，再在过程中更新状态。',
          '不要只输出普通聊天回复而不修改原文件。',
        ].filter(Boolean).join('\n')
      : [
          '[云文档上下文请求]',
          `document_id: ${documentId}`,
          `accountId: ${accountId}`,
          `agent_id: ${resolvedAgentId}`,
          '',
          '这是一份用户主动发送给你的云文档。',
          '请先调用 loomcraft_document，参数：{"action":"get","accountId":"上述 accountId","agentId":"上述 agent_id","document_id":"上述 document_id"}',
          '拿到 file_path 后直接读取该 .md 文件内容，先总结当前文档核心内容和可继续完善方向。',
          '在用户明确要求改写前，不要直接大幅修改文档内容。',
        ].join('\n');

  const messageType = isWordMode ? 'document_word_request' : isEditMode ? 'document_edit_request' : 'document_request';
  const messageContent = JSON.stringify({
    type: messageType,
    document_id: documentId,
    file_name: options.fileName || '',
    file_path: options.filePath || '',
    summary: options.summary || '',
    agent_id: resolvedAgentId,
    task_id: options.taskId || '',
  });

  const savedInboundMsg = await messageDB.createMessage({
    accountId,
    agentId: resolvedAgentId,
    sessionId,
    direction: 'inbound',
    contentType: messageType,
    content: messageContent,
  });
  await noteSessionActivity({ sessionId, direction: 'inbound', content: options.fileName || documentText });

  sendToClientByAccountId(accountId, {
    type: 'message',
    id: savedInboundMsg.id,
    agent_id: resolvedAgentId,
    session_id: sessionId,
    document_id: documentId,
    file_name: options.fileName || '',
    file_path: options.filePath || '',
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
    text: documentText,
    source: 'document',
  }).catch((err) => logger.error(`dispatchDocumentToAgent failed: ${String(err)}`));

  return { requestMessageId: savedInboundMsg.id };
}
