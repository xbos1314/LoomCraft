import { Type } from '@sinclair/typebox';
import fs from 'node:fs';
import path from 'node:path';
import * as documentsDB from '../db/documents.js';
import * as documentStorage from './storage.js';
import { convertMarkdownToWord, WORD_TEMPLATES } from './word-converter.js';
import { archiveWordBufferToFiles } from './word-archive.js';
import { logger } from '../util/logger.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import * as messageDB from '../db/message.js';
import { resolveLoomCraftDataDir } from '../config/env.js';
import { assertPathWithin, PathSandboxError } from '../engine/tools/path-guard.js';
import { payloadToToolResult, type LoomToolDefinition, type ToolExecutionContext } from '../engine/tools/types.js';

interface DocumentToolParams {
  action:
    | 'create'
    | 'get'
    | 'list'
    | 'update'
    | 'read_content'
    | 'write_content'
    | 'create_task'
    | 'update_task'
    | 'export_word'
    | 'upload_word';
  accountId?: string;
  agentId?: string;
  document_id?: string;
  task_id?: string;
  file_name?: string;
  summary?: string;
  page?: number;
  page_size?: number;
  task_type?: 'update' | 'manual_update' | 'export_word';
  task_status?: 'pending' | 'running' | 'completed' | 'failed';
  prompt?: string;
  notes?: string;
  error?: string;
  result_message_id?: string;
  request_message_id?: string;
  template_id?: string;
  include_cover?: boolean;
  include_header_footer?: boolean;
  custom_markdown?: string;
  docx_path?: string;
  author?: string;
  subtitle?: string;
  content?: string;
  start_line?: number;
  end_line?: number;
}

const ChatClawDocumentSchema = Type.Object({
  action: Type.Union([
    Type.Literal('create'),
    Type.Literal('get'),
    Type.Literal('list'),
    Type.Literal('update'),
    Type.Literal('read_content'),
    Type.Literal('write_content'),
    Type.Literal('create_task'),
    Type.Literal('update_task'),
    Type.Literal('export_word'),
    Type.Literal('upload_word'),
  ]),
  accountId: Type.Optional(Type.String()),
  agentId: Type.Optional(Type.String()),
  document_id: Type.Optional(Type.String()),
  task_id: Type.Optional(Type.String()),
  file_name: Type.Optional(Type.String()),
  summary: Type.Optional(Type.String()),
  page: Type.Optional(Type.Number()),
  page_size: Type.Optional(Type.Number()),
  task_type: Type.Optional(Type.Union([
    Type.Literal('update'),
    Type.Literal('manual_update'),
    Type.Literal('export_word'),
  ])),
  task_status: Type.Optional(Type.Union([
    Type.Literal('pending'),
    Type.Literal('running'),
    Type.Literal('completed'),
    Type.Literal('failed'),
  ])),
  prompt: Type.Optional(Type.String()),
  notes: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
  result_message_id: Type.Optional(Type.String()),
  request_message_id: Type.Optional(Type.String()),
  template_id: Type.Optional(Type.String()),
  include_cover: Type.Optional(Type.Boolean()),
  include_header_footer: Type.Optional(Type.Boolean()),
  custom_markdown: Type.Optional(Type.String()),
  docx_path: Type.Optional(Type.String()),
  author: Type.Optional(Type.String()),
  subtitle: Type.Optional(Type.String()),
  content: Type.Optional(Type.String()),
  start_line: Type.Optional(Type.Number()),
  end_line: Type.Optional(Type.Number()),
});

async function dispatchDocumentAction(
  params: DocumentToolParams,
  ctx?: ToolExecutionContext,
): Promise<any> {
  if (ctx) {
    // Server-side identity always wins over any model-supplied accountId/agentId.
    params = { ...params, accountId: ctx.accountId, agentId: ctx.agentId };
  }
  switch (params.action) {
    case 'create':
      return await handleCreate(params);
    case 'get':
      return await handleGet(params);
    case 'list':
      return await handleList(params);
    case 'update':
      return await handleUpdate(params);
    case 'read_content':
      return await handleReadContent(params);
    case 'write_content':
      return await handleWriteContent(params);
    case 'create_task':
      return await handleCreateTask(params);
    case 'update_task':
      return await handleUpdateTask(params);
    case 'export_word':
      return await handleExportWord(params);
    case 'upload_word':
      return await handleUploadWord(params);
    default:
      return { ok: false, error: `Unknown action: ${params.action}` };
  }
}

const DOCUMENT_TOOL_DESCRIPTION =
  'LoomCraft 云文档工具：创建、获取、列出文档元数据，维护文档任务日志，读取与写回文档 Markdown 正文（read_content / write_content），' +
  '并支持将 Markdown 文档按多套模板转换为 Word (.docx) 后自动上传至用户文件库与会话。' +
  '【正文读写】请使用 read_content / write_content 托管读写正文，禁止依赖宿主机绝对路径读写工具。';

export function createDocumentTool(): LoomToolDefinition<DocumentToolParams> {
  return {
    name: 'loomcraft_document',
    description: DOCUMENT_TOOL_DESCRIPTION,
    parameters: ChatClawDocumentSchema as unknown as Record<string, unknown>,
    requiredPermissions: ['agent:chat'],
    // `create` / `list` have no document_id; the ownership gate skips empty targets.
    ownership: [{ paramName: 'document_id', kind: 'document' }],
    concurrency: 'serial',
    async execute(params, ctx: ToolExecutionContext) {
      const bound: DocumentToolParams = {
        ...params,
        accountId: ctx.accountId,
        agentId: ctx.agentId,
      };
      try {
        return payloadToToolResult(await dispatchDocumentAction(bound, ctx));
      } catch (err: any) {
        logger.error(`loomcraft_document[${params.action}] failed: ${err}`);
        return payloadToToolResult({ ok: false, error: err?.message ?? String(err) });
      }
    },
  };
}

export function registerDocumentTools(registry: {
  register(tool: LoomToolDefinition<any>): void;
}): void {
  registry.register(createDocumentTool());
}

async function handleCreate(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }
  if (!params.file_name?.trim()) {
    return { ok: false, error: 'file_name is required' };
  }

  const fileRef = documentStorage.createEmptyDocumentFile(
    account.accountId,
    params.file_name,
  );

  try {
    const document = await documentsDB.createDocument({
      accountId: account.accountId,
      agentId: account.agentId,
      fileName: fileRef.fileName,
      filePath: fileRef.filePath,
      summary: params.summary,
      format: 'markdown',
      source: 'agent',
      status: 'ready',
    });

    pushDocumentToClient(account.accountId, document);
    return { ok: true, document: formatDocument(document) };
  } catch (error) {
    documentStorage.deleteDocumentFile(fileRef.filePath);
    throw error;
  }
}

async function handleGet(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }
  if (!params.document_id) {
    return { ok: false, error: 'document_id is required' };
  }

  const document = await documentsDB.getDocumentById(params.document_id);
  if (!document) {
    return { ok: false, error: `Document not found: ${params.document_id}` };
  }
  if (document.accountId != account.accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  return { ok: true, document: formatDocument(document) };
}

async function handleUpdate(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }
  if (!params.document_id) {
    return { ok: false, error: 'document_id is required' };
  }
  if (params.summary === undefined) {
    return { ok: false, error: 'summary is required' };
  }

  const document = await documentsDB.getDocumentById(params.document_id);
  if (!document) {
    return { ok: false, error: `Document not found: ${params.document_id}` };
  }
  if (document.accountId != account.accountId) {
    return { ok: false, error: 'Not authorized' };
  }

  const updated = await documentsDB.updateDocument(params.document_id, {
    summary: params.summary,
  });
  return { ok: true, document: updated ? formatDocument(updated) : null };
}

const MAX_DOCUMENT_READ_BYTES = 512 * 1024;

/** Restrict any document file to the caller's own `<DATA_DIR>/documents/<accountId>/` root. */
function assertAccountDocumentPath(filePath: string, accountId: string): string {
  return assertPathWithin(filePath, [documentStorage.getAccountDocumentDir(accountId)]);
}

/** `docx_path` may only point at the caller's document dir or upload files dir. */
function allowedDocxRoots(accountId: string): string[] {
  return [
    documentStorage.getAccountDocumentDir(accountId),
    path.join(resolveLoomCraftDataDir(), 'files', accountId),
  ];
}

async function handleReadContent(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) return { ok: false, error: 'accountId is required' };
  if (!params.document_id) return { ok: false, error: 'document_id is required' };

  const document = await documentsDB.getDocumentById(params.document_id);
  if (!document) return { ok: false, error: `Document not found: ${params.document_id}` };
  if (document.accountId !== account.accountId) return { ok: false, error: 'Not authorized' };

  let target: string;
  try {
    target = assertAccountDocumentPath(document.filePath, account.accountId);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: `不是文件：${document.fileName}` };
    if (stat.size > MAX_DOCUMENT_READ_BYTES) {
      return { ok: false, error: '文档超过 512KB，请使用 start_line/end_line 分段读取' };
    }
    const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
    const total = lines.length;
    const from = Math.min(Math.max(1, params.start_line ?? 1), Math.max(1, total));
    const to = Math.min(Math.max(from, params.end_line ?? total), total);
    return {
      ok: true,
      document_id: document.id,
      file_name: document.fileName,
      start_line: from,
      end_line: to,
      total_lines: total,
      content: lines.slice(from - 1, to).join('\n'),
    };
  } catch (err) {
    return { ok: false, error: `读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

async function handleWriteContent(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) return { ok: false, error: 'accountId is required' };
  if (!params.document_id) return { ok: false, error: 'document_id is required' };
  if (typeof params.content !== 'string') return { ok: false, error: 'content is required' };

  const document = await documentsDB.getDocumentById(params.document_id);
  if (!document) return { ok: false, error: `Document not found: ${params.document_id}` };
  if (document.accountId !== account.accountId) return { ok: false, error: 'Not authorized' };

  let target: string;
  try {
    target = assertAccountDocumentPath(document.filePath, account.accountId);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  try {
    const written = documentStorage.writeDocumentTextFile(target, params.content);
    const updated = await documentsDB.updateDocument(document.id, {
      summary: params.summary,
    });
    const finalDoc = updated ?? document;
    pushDocumentToClient(account.accountId, finalDoc, params.content);
    return {
      ok: true,
      document: formatDocument(finalDoc),
      bytes: written.size,
      total_lines: params.content.split(/\r?\n/).length,
    };
  } catch (err) {
    if (err instanceof PathSandboxError) return { ok: false, error: err.message };
    return { ok: false, error: `写入失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

async function handleList(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }

  const result = await documentsDB.queryDocuments({
    accountId: account.accountId,
    agentId: account.agentId,
    page: params.page || 1,
    pageSize: params.page_size || 20,
  });
  return {
    ok: true,
    page: result.page,
    page_size: result.pageSize,
    total: result.total,
    total_pages: result.totalPages,
    data: result.data.map((item) => formatDocument(item)),
  };
}

async function handleCreateTask(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }
  if (!params.document_id) {
    return { ok: false, error: 'document_id is required' };
  }

  const document = await documentsDB.getDocumentById(params.document_id);
  if (!document) {
    return { ok: false, error: `Document not found: ${params.document_id}` };
  }
  if (document.accountId !== account.accountId) {
    return { ok: false, error: 'Not authorized' };
  }

  const task = await documentsDB.createDocumentTask({
    documentId: document.id,
    accountId: account.accountId,
    agentId: account.agentId,
    taskType: params.task_type || 'manual_update',
    status: params.task_status || 'running',
    prompt: params.prompt || '智能体开始修改云文档',
    notes: params.notes || '',
    requestMessageId: params.request_message_id || '',
  });
  return { ok: true, task: formatTask(task) };
}

async function handleUpdateTask(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }
  if (!params.task_id) {
    return { ok: false, error: 'task_id is required' };
  }

  const task = await documentsDB.getDocumentTaskById(params.task_id);
  if (!task) {
    return { ok: false, error: `Task not found: ${params.task_id}` };
  }
  if (task.accountId !== account.accountId) {
    return { ok: false, error: 'Not authorized' };
  }

  const updated = await documentsDB.updateDocumentTask(params.task_id, {
    taskType: params.task_type,
    status: params.task_status,
    prompt: params.prompt,
    notes: params.notes,
    requestMessageId: params.request_message_id,
    resultMessageId: params.result_message_id,
    errorMessage: params.error,
  });

  // When task completes or fails, update the document's updatedAt
  if (params.task_status === 'completed' || params.task_status === 'failed') {
    const updatedDoc = await documentsDB.updateDocument(task.documentId, {});
    if (updatedDoc) {
      const content = params.task_status === 'completed'
          ? (params.notes || '')
          : (params.error || '');
      pushDocumentToClient(account.accountId, updatedDoc, content);
    }
  }
  return { ok: true, task: updated ? formatTask(updated) : null };
}

async function handleExportWord(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }

  let doc: documentsDB.Document | null = null;
  if (params.document_id) {
    doc = await documentsDB.getDocumentById(params.document_id);
    if (!doc) {
      return { ok: false, error: `Document not found: ${params.document_id}` };
    }
    if (doc.accountId !== account.accountId) {
      return { ok: false, error: 'Not authorized' };
    }
  }

  const markdown =
    typeof params.custom_markdown === 'string' && params.custom_markdown.trim().length > 0
      ? params.custom_markdown
      : doc
        ? documentStorage.readDocumentTextFile(doc.filePath).content || ''
        : '';

  if (!markdown.trim()) {
    return { ok: false, error: 'Markdown content is empty' };
  }

  const targetTitle = params.file_name?.trim() || doc?.fileName || 'AI生成文档';
  const result = await convertMarkdownToWord({
    markdown,
    title: targetTitle,
    subtitle: params.subtitle ?? doc?.summary ?? '',
    author: params.author || account.agentId,
    templateId: params.template_id || 'business_modern',
    includeCover: params.include_cover !== false,
    includeHeaderFooter: params.include_header_footer !== false,
  });

  const archived = await archiveWordBufferToFiles({
    accountId: account.accountId,
    agentId: account.agentId,
    fileName: result.fileName,
    buffer: result.buffer,
    pushToChat: true,
    chatSummary: `已通过 AI 排版为「${result.template.name}」Word 文档并上传：${result.fileName}`,
  });

  const exportMeta = JSON.stringify({
    file_id: archived.fileId,
    file_name: archived.fileName,
    file_url: archived.fileUrl,
    file_size: archived.fileSize,
    template_id: result.template.id,
    template_name: result.template.name,
    source: 'agent',
  });

  if (params.task_id) {
    await documentsDB.updateDocumentTask(params.task_id, {
      status: 'completed',
      notes: exportMeta,
    });
  } else if (doc) {
    await documentsDB.createDocumentTask({
      documentId: doc.id,
      accountId: account.accountId,
      agentId: account.agentId,
      taskType: 'export_word',
      status: 'completed',
      prompt: params.prompt || `AI 转换为「${result.template.name}」Word 文档`,
      notes: exportMeta,
    });
  }

  return {
    ok: true,
    template: { id: result.template.id, name: result.template.name },
    available_templates: WORD_TEMPLATES.map((t) => ({ id: t.id, name: t.name })),
    file: {
      file_id: archived.fileId,
      file_name: archived.fileName,
      file_url: archived.fileUrl,
      file_size: archived.fileSize,
    },
  };
}

async function handleUploadWord(params: DocumentToolParams): Promise<any> {
  const account = getAccountContextFromParams(params);
  if (!account) {
    return { ok: false, error: 'accountId is required' };
  }
  const docxRaw = String(params.docx_path || '').trim();
  if (!docxRaw) {
    return { ok: false, error: 'docx_path does not exist' };
  }
  let docxPath: string;
  try {
    docxPath = assertPathWithin(docxRaw, allowedDocxRoots(account.accountId));
  } catch (err) {
    return {
      ok: false,
      error: `docx_path 越界：仅允许 <DATA_DIR>/documents/<accountId>/ 或 <DATA_DIR>/files/<accountId>/ 下的文件（${
        err instanceof Error ? err.message : String(err)
      }）`,
    };
  }
  if (!fs.existsSync(docxPath) || !fs.statSync(docxPath).isFile()) {
    return { ok: false, error: 'docx_path does not exist' };
  }
  if (!docxPath.toLowerCase().endsWith('.docx')) {
    return { ok: false, error: 'Only .docx files are supported' };
  }

  const buffer = fs.readFileSync(docxPath);
  const fileName = params.file_name?.trim() || path.basename(docxPath);
  const archived = await archiveWordBufferToFiles({
    accountId: account.accountId,
    agentId: account.agentId,
    fileName,
    buffer,
    pushToChat: true,
    chatSummary: `已上传 Word 文档：${fileName}`,
  });

  const exportMeta = JSON.stringify({
    file_id: archived.fileId,
    file_name: archived.fileName,
    file_url: archived.fileUrl,
    file_size: archived.fileSize,
    template_id: params.template_id || 'ai_custom',
    template_name: params.notes || 'AI 定制排版',
    source: 'agent',
  });

  if (params.task_id) {
    await documentsDB.updateDocumentTask(params.task_id, {
      status: 'completed',
      notes: exportMeta,
    });
  } else if (params.document_id) {
    const doc = await documentsDB.getDocumentById(params.document_id);
    if (doc && doc.accountId === account.accountId) {
      await documentsDB.createDocumentTask({
        documentId: doc.id,
        accountId: account.accountId,
        agentId: account.agentId,
        taskType: 'export_word',
        status: 'completed',
        prompt: params.prompt || 'AI 定制生成并上传 Word 文档',
        notes: exportMeta,
      });
    }
  }

  return {
    ok: true,
    file: {
      file_id: archived.fileId,
      file_name: archived.fileName,
      file_url: archived.fileUrl,
      file_size: archived.fileSize,
    },
  };
}

function pushDocumentToClient(
  accountId: string,
  document: documentsDB.Document,
  content: string = '',
): void {
  const documentPayload = {
    document_id: document.id,
    file_name: document.fileName,
    file_path: document.filePath,
    summary: document.summary,
    format: document.format,
    status: document.status,
    content,
  };

  sendToClientByAccountId(accountId, {
    type: 'document',
    data: formatDocument(document),
  });

  void messageDB
      .createMessage({
        accountId,
        agentId: document.agentId,
        direction: 'outbound',
        contentType: 'document_result',
        content: JSON.stringify(documentPayload),
      })
      .then((savedMsg) => {
        sendToClientByAccountId(accountId, {
          type: 'message',
          id: savedMsg.id,
          agent_id: document.agentId,
          direction: 'outbound',
          contentType: 'document_result',
          content: savedMsg.content,
          document_id: document.id,
          file_name: document.fileName,
          file_path: document.filePath,
          summary: document.summary,
          document_content: content,
          timestamp: savedMsg.createdAt,
          read: savedMsg.read,
        });
      })
      .catch((err) => {
        logger.error(`Failed to push document result message: ${err}`);
      });
}

function getAccountContextFromParams(
  params: DocumentToolParams,
): { accountId: string; agentId: string } | null {
  if (!params.accountId) {
    return null;
  }
  const rawAccountId = params.accountId.trim();
  const agentId = params.agentId?.trim();
  if (!rawAccountId.startsWith('chatclaw_')) {
    throw new Error('Invalid accountId format. Must start with chatclaw_.');
  }
  if (!agentId) {
    throw new Error('agentId is required.');
  }
  return {
    accountId: rawAccountId,
    agentId,
  };
}

function formatDocument(document: documentsDB.Document) {
  return {
    id: document.id,
    account_id: document.accountId,
    agent_id: document.agentId,
    file_name: document.fileName,
    file_path: document.filePath,
    summary: document.summary,
    format: document.format,
    source: document.source,
    status: document.status,
    created_at: document.createdAt,
    updated_at: document.updatedAt,
  };
}

function formatTask(task: documentsDB.DocumentTask) {
  return {
    id: task.id,
    document_id: task.documentId,
    account_id: task.accountId,
    agent_id: task.agentId,
    task_type: task.taskType,
    status: task.status,
    prompt: task.prompt,
    notes: task.notes,
    request_message_id: task.requestMessageId,
    result_message_id: task.resultMessageId,
    error_message: task.errorMessage,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
  };
}
