import http from 'node:http';
import path from 'node:path';
import * as documentsDB from '../db/documents.js';
import * as platformDB from '../db/platform.js';
import * as documentStorage from '../document/storage.js';
import { getUserAuthProfile } from '../auth/rbac.js';
import { requireAuth, parseBody, sendJson } from './server.js';
import type { ParsedUrl, RequestContext } from './server.js';
import { logger } from '../util/logger.js';
import { dispatchDocumentToAgent } from '../document/dispatcher.js';
import { formatDocShare } from './document-share-handlers.js';
import {
  convertMarkdownToWord,
  getWordTemplate,
  WORD_TEMPLATES,
} from '../document/word-converter.js';
import { archiveWordBufferToFiles, DOCX_MIME_TYPE } from '../document/word-archive.js';

interface CreateDocumentBody {
  agent_id?: string;
  file_name?: string;
  title?: string;
  summary?: string;
  folder?: string;
  project_id?: string;
  tags?: string[];
  visibility?: documentsDB.DocumentVisibility;
  content?: string;
}

interface UpdateDocumentBody {
  agent_id?: string;
  file_name?: string;
  summary?: string;
  folder?: string;
  project_id?: string;
  tags?: string[];
  visibility?: documentsDB.DocumentVisibility;
  status?: documentsDB.DocumentStatus;
}

interface SaveDocumentFileBody {
  content?: string;
}

interface SendDocumentBody {
  agent_id?: string;
  mode?: 'context' | 'edit';
  prompt?: string;
  notes?: string;
}

export async function handleDocumentCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext,
): Promise<void> {
  if (req.method != 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const authCtx = requireAuth(ctx);
    const body = await parseBody<CreateDocumentBody>(req);
    const rawFileName = String(body.file_name || body.title || '').trim();
    if (!rawFileName) {
      sendJson(res, 400, { error: 'file_name is required' });
      return;
    }
    const fileRef = documentStorage.createEmptyDocumentFile(authCtx.accountId, rawFileName);
    if (typeof body.content === 'string' && body.content.length > 0) {
      documentStorage.writeDocumentTextFile(fileRef.filePath, body.content);
    }
    const document = await documentsDB.createDocument({
      accountId: authCtx.accountId,
      agentId: String(body.agent_id || 'nova').trim() || 'nova',
      fileName: fileRef.fileName,
      filePath: fileRef.filePath,
      summary: String(body.summary || '').trim(),
      folder: String(body.folder || '默认目录').trim() || '默认目录',
      projectId: String(body.project_id || '').trim(),
      tags: Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean) : [],
      visibility: 'private',
      format: 'markdown',
      source: 'user',
      status: 'ready',
    });
    await platformDB.appendAuditLog({
      accountId: authCtx.accountId,
      username: authCtx.username,
      action: 'document.create',
      targetType: 'document',
      targetId: document.id,
      detail: { fileName: document.fileName, folder: document.folder },
    });
    sendJson(res, 200, {
      code: 0,
      data: formatDocumentForClient(document, { accessLevel: 'manage', share: null }),
    });
  } catch (err) {
    logger.error(`handleDocumentCreate failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to create document' });
  }
}

export async function handleDocumentList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  try {
    const folder = parsedUrl.searchParams.get('folder') || undefined;
    const projectId = parsedUrl.searchParams.get('project_id') || undefined;
    const keyword = parsedUrl.searchParams.get('keyword') || undefined;
    const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(parsedUrl.searchParams.get('page_size') || '20', 10)));

    // 严格收紧权限：文档知识库仅返回当前登录用户本人的文档
    const [allOwnRes, shares, profile] = await Promise.all([
      documentsDB.queryAllDocuments({
        accountId: authCtx.accountId,
        agentId: parsedUrl.searchParams.get('agent_id') || undefined,
        projectId,
        keyword,
        page: 1,
        pageSize: 500,
      }),
      platformDB.listDocumentSharesByAccount(authCtx.accountId),
      getUserAuthProfile(authCtx.accountId),
    ]);

    const shareMap = new Map(shares.map((s) => [s.documentId, s]));
    const ownerName = profile?.nickname || authCtx.username;
    const folderCounts = new Map<string, number>();
    const visible: Array<ReturnType<typeof formatDocumentForClient>> = [];

    for (const doc of allOwnRes.data) {
      if (doc.accountId !== authCtx.accountId) continue;
      const docFolder = doc.folder || '默认目录';
      folderCounts.set(docFolder, (folderCounts.get(docFolder) || 0) + 1);
      if (folder && docFolder !== folder) continue;
      visible.push(
        formatDocumentForClient(doc, {
          accessLevel: 'manage',
          ownerName,
          share: shareMap.get(doc.id) || null,
        }),
      );
    }

    const total = visible.length;
    const offset = (page - 1) * pageSize;
    const documents = visible.slice(offset, offset + pageSize);

    sendJson(res, 200, {
      code: 0,
      data: {
        documents,
        folders: Array.from(folderCounts.entries()).map(([name, count]) => ({ name, count })),
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (err) {
    logger.error(`handleDocumentList failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to get document list' });
  }
}

export async function handleDocumentGet(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const documentId = path.basename(parsedUrl.pathname || '');
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可查看自己的文档' });
      return;
    }
    const share = await platformDB.getDocumentShareByDocumentId(documentId);
    sendJson(res, 200, {
      code: 0,
      data: formatDocumentForClient(document, { accessLevel: 'manage', share }),
    });
  } catch (err) {
    logger.error(`handleDocumentGet failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to get document' });
  }
}

export async function handleDocumentFile(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const documentId = parsedUrl.pathname.split('/')[2] || '';
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可访问自己的文档' });
      return;
    }

    if (req.method === 'GET') {
      sendJson(res, 200, {
        code: 0,
        data: documentStorage.readDocumentTextFile(document.filePath),
      });
      return;
    }

    if (req.method === 'PUT') {
      const body = await parseBody<SaveDocumentFileBody>(req);
      if (typeof body.content !== 'string') {
        sendJson(res, 400, { error: 'content must be a string' });
        return;
      }

      const file = documentStorage.writeDocumentTextFile(document.filePath, body.content);
      const updated = await documentsDB.updateDocument(documentId, { source: 'user' });
      const share = await platformDB.getDocumentShareByDocumentId(documentId);
      sendJson(res, 200, {
        code: 0,
        data: {
          ...file,
          document: formatDocumentForClient(updated || document, { accessLevel: 'manage', share }),
        },
      });
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    logger.error(`handleDocumentFile failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to access document file' });
  }
}

export async function handleDocumentUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (req.method != 'PUT') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const documentId = path.basename(parsedUrl.pathname || '');
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可编辑自己的文档' });
      return;
    }

    const body = await parseBody<UpdateDocumentBody>(req);
    let fileName: string | undefined;
    let filePath: string | undefined;
    if (body.file_name != null && body.file_name.trim() && body.file_name.trim() !== document.fileName) {
      const renamed = documentStorage.renameDocumentFile(
        document.accountId,
        document.filePath,
        String(body.file_name),
      );
      fileName = renamed.fileName;
      filePath = renamed.filePath;
    }

    const updated = await documentsDB.updateDocument(documentId, {
      agentId: body.agent_id == null ? undefined : String(body.agent_id).trim(),
      fileName,
      filePath,
      summary: body.summary == null ? undefined : String(body.summary),
      folder: body.folder == null ? undefined : String(body.folder).trim() || '默认目录',
      projectId: body.project_id == null ? undefined : String(body.project_id).trim(),
      tags: Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean) : undefined,
      visibility: 'private',
      status: body.status == null ? undefined : body.status,
      source: 'user',
    });
    const share = await platformDB.getDocumentShareByDocumentId(documentId);
    sendJson(res, 200, { code: 0, data: formatDocumentForClient(updated!, { accessLevel: 'manage', share }) });
  } catch (err) {
    logger.error(`handleDocumentUpdate failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to update document' });
  }
}

export async function handleDocumentAcl(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  _parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  requireAuth(ctx);
  sendJson(res, 410, { error: '文档知识库已收紧为个人私有模式，请改用公开分享或口令分享链接' });
}

export async function handleDocumentDelete(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (req.method != 'DELETE') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const documentId = path.basename(parsedUrl.pathname || '');
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可删除自己的文档' });
      return;
    }
    documentStorage.deleteDocumentFile(document.filePath);
    await documentsDB.deleteDocument(documentId);
    await platformDB.deleteDocumentAclByDocument(documentId);
    await platformDB.deleteDocumentShareByDocumentId(documentId);
    sendJson(res, 200, { code: 0, data: { document_id: documentId } });
  } catch (err) {
    logger.error(`handleDocumentDelete failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to delete document' });
  }
}

export async function handleDocumentSend(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (req.method != 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const documentId = parsedUrl.pathname.split('/')[2] || '';
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可操作自己的文档' });
      return;
    }

    const body = await parseBody<SendDocumentBody>(req);
    const agentId = String(body.agent_id || document.agentId || 'nova').trim();
    const mode = String(body.mode || 'context').trim() == 'edit' ? 'edit' : 'context';

    let task: documentsDB.DocumentTask | null = null;
    if (mode === 'edit') {
      task = await documentsDB.createDocumentTask({
        documentId,
        accountId: authCtx.accountId,
        agentId,
        taskType: 'update',
        status: 'pending',
        prompt: body.prompt?.trim() || '智能体开始修改云文档',
        notes: body.notes?.trim() || '',
      });
    }

    const updatedDocument = await documentsDB.updateDocument(documentId, {
      agentId,
      source: 'user',
    });
    const resolvedDocument = updatedDocument || document;

    const dispatchResult = await dispatchDocumentToAgent(authCtx.accountId, documentId, agentId, {
      mode,
      fileName: resolvedDocument.fileName,
      filePath: resolvedDocument.filePath,
      summary: resolvedDocument.summary,
      taskId: task?.id,
    });
    if (task && dispatchResult.requestMessageId) {
      task = await documentsDB.updateDocumentTask(task.id, {
        requestMessageId: dispatchResult.requestMessageId,
      });
    }

    sendJson(res, 200, {
      code: 0,
      data: {
        document_id: documentId,
        agent_id: agentId,
        status: resolvedDocument.status,
        file_name: resolvedDocument.fileName,
        file_path: resolvedDocument.filePath,
        task_id: task?.id || '',
        request_message_id: task?.requestMessageId || '',
      },
    });
  } catch (err) {
    logger.error(`handleDocumentSend failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to send document' });
  }
}

export async function handleDocumentTasks(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const documentId = parsedUrl.pathname.split('/')[2] || '';
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可访问自己的文档' });
      return;
    }

    const items = await documentsDB.queryDocumentTasks('', documentId);
    sendJson(res, 200, {
      code: 0,
      data: {
        items: items.map(formatDocumentTaskForClient),
      },
    });
  } catch (err) {
    logger.error(`handleDocumentTasks failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to get document tasks' });
  }
}

export async function handleDocumentWordTemplates(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext,
): Promise<void> {
  requireAuth(ctx);
  sendJson(res, 200, {
    code: 0,
    data: {
      items: WORD_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        subtitle: t.subtitle,
        bestFor: t.bestFor,
        accentColor: `#${t.accentColor}`,
        secondaryColor: `#${t.secondaryColor}`,
        fontSpec: t.fontSpec,
        tableStyle: t.tableStyle,
        coverStyle: t.coverStyle,
      })),
    },
  });
}

export async function handleDocumentExportWord(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const documentId = parsedUrl.pathname.split('/')[2] || '';
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可访问自己的文档' });
      return;
    }

    const body = await parseBody<{
      template_id?: string;
      include_cover?: boolean;
      include_header_footer?: boolean;
      save_to_files?: boolean;
      subtitle?: string;
      author?: string;
      content?: string;
    }>(req);

    const markdown =
      typeof body.content === 'string' && body.content.length > 0
        ? body.content
        : documentStorage.readDocumentTextFile(document.filePath).content || '';

    const profile = await getUserAuthProfile(authCtx.accountId);
    const result = await convertMarkdownToWord({
      markdown,
      title: document.fileName,
      subtitle: body.subtitle !== undefined ? body.subtitle : document.summary,
      author: body.author || profile?.nickname || authCtx.username,
      templateId: body.template_id || 'business_modern',
      includeCover: body.include_cover !== false,
      includeHeaderFooter: body.include_header_footer !== false,
    });

    await platformDB.appendAuditLog({
      accountId: authCtx.accountId,
      username: authCtx.username,
      action: 'document.export_word',
      targetType: 'document',
      targetId: documentId,
      detail: {
        fileName: result.fileName,
        templateId: result.template.id,
        saveToFiles: Boolean(body.save_to_files),
      },
    });

    if (body.save_to_files) {
      const archived = await archiveWordBufferToFiles({
        accountId: authCtx.accountId,
        agentId: document.agentId || 'nova',
        fileName: result.fileName,
        buffer: result.buffer,
        pushToChat: false,
      });

      const exportMeta = JSON.stringify({
        file_id: archived.fileId,
        file_name: archived.fileName,
        file_url: archived.fileUrl,
        file_size: archived.fileSize,
        template_id: result.template.id,
        template_name: result.template.name,
        source: 'builtin',
      });

      await documentsDB.createDocumentTask({
        documentId,
        accountId: authCtx.accountId,
        agentId: document.agentId || 'nova',
        taskType: 'export_word',
        status: 'completed',
        prompt: `内置模板「${result.template.name}」转换 Word 并归档`,
        notes: exportMeta,
      });

      sendJson(res, 200, {
        code: 0,
        data: {
          file_id: archived.fileId,
          file_name: archived.fileName,
          file_url: archived.fileUrl,
          file_size: archived.fileSize,
          template_id: result.template.id,
          template_name: result.template.name,
        },
      });
      return;
    }

    const encodedFileName = encodeURIComponent(result.fileName);
    res.writeHead(200, {
      'Content-Type': DOCX_MIME_TYPE,
      'Content-Length': String(result.buffer.length),
      'Content-Disposition': `attachment; filename="document.docx"; filename*=UTF-8''${encodedFileName}`,
      'X-Word-Template': result.template.id,
    });
    res.end(result.buffer);
  } catch (err) {
    logger.error(`handleDocumentExportWord failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to export Word document' });
  }
}

export async function handleDocumentAiConvertWord(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const documentId = parsedUrl.pathname.split('/')[2] || '';
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可访问自己的文档' });
      return;
    }

    const body = await parseBody<{
      agent_id?: string;
      template_id?: string;
      include_cover?: boolean;
      prompt?: string;
    }>(req);

    const agentId = String(body.agent_id || document.agentId || 'nova').trim() || 'nova';
    const tpl = getWordTemplate(body.template_id);
    const customPrompt = String(body.prompt || '').trim();

    let task = await documentsDB.createDocumentTask({
      documentId,
      accountId: authCtx.accountId,
      agentId,
      taskType: 'export_word',
      status: 'pending',
      prompt: customPrompt || `AI 使用「${tpl.name}」润色转换为 Word 并自动上传`,
      notes: JSON.stringify({
        template_id: tpl.id,
        template_name: tpl.name,
        source: 'agent',
      }),
    });

    const dispatchResult = await dispatchDocumentToAgent(authCtx.accountId, documentId, agentId, {
      mode: 'export_word',
      fileName: document.fileName,
      filePath: document.filePath,
      summary: document.summary,
      taskId: task.id,
      templateId: tpl.id,
      templateName: tpl.name,
      includeCover: body.include_cover !== false,
      prompt: customPrompt,
    });

    if (dispatchResult.requestMessageId) {
      task = (await documentsDB.updateDocumentTask(task.id, {
        requestMessageId: dispatchResult.requestMessageId,
      })) || task;
    }

    await platformDB.appendAuditLog({
      accountId: authCtx.accountId,
      username: authCtx.username,
      action: 'document.ai_convert_word',
      targetType: 'document',
      targetId: documentId,
      detail: { agentId, templateId: tpl.id, taskId: task.id },
    });

    sendJson(res, 200, {
      code: 0,
      data: {
        document_id: documentId,
        agent_id: agentId,
        task_id: task.id,
        template_id: tpl.id,
        template_name: tpl.name,
        request_message_id: task.requestMessageId || '',
      },
    });
  } catch (err) {
    logger.error(`handleDocumentAiConvertWord failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to dispatch AI Word conversion' });
  }
}

export async function handleDocumentWordExports(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const documentId = parsedUrl.pathname.split('/')[2] || '';
  if (!documentId) {
    sendJson(res, 400, { error: 'Missing document_id' });
    return;
  }

  try {
    const document = await documentsDB.getDocumentById(documentId);
    if (!document) {
      sendJson(res, 404, { error: 'Document not found' });
      return;
    }
    if (document.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: '仅可访问自己的文档' });
      return;
    }

    const tasks = await documentsDB.queryDocumentTasks('', documentId);
    const items = tasks
      .filter((t) => t.taskType === 'export_word')
      .map((t) => {
        let meta: Record<string, any> = {};
        try {
          meta = t.notes ? JSON.parse(t.notes) : {};
        } catch {
          meta = {};
        }
        return {
          taskId: t.id,
          status: t.status,
          agentId: t.agentId,
          prompt: t.prompt,
          errorMessage: t.errorMessage,
          fileId: meta.file_id || '',
          fileName: meta.file_name || '',
          fileUrl: meta.file_url || '',
          fileSize: Number(meta.file_size || 0),
          templateId: meta.template_id || '',
          templateName: meta.template_name || '',
          source: meta.source || 'builtin',
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        };
      });

    sendJson(res, 200, { code: 0, data: { items } });
  } catch (err) {
    logger.error(`handleDocumentWordExports failed: ${err}`);
    sendJson(res, 500, { error: 'Failed to load Word exports' });
  }
}

function formatDocumentForClient(
  document: documentsDB.Document,
  extra: {
    accessLevel?: platformDB.DocumentAccessLevel | null;
    ownerName?: string;
    share?: platformDB.DocumentShareRecord | null;
  } = {},
) {
  const shareObj = formatDocShare(extra.share ?? null);
  return {
    id: document.id,
    accountId: document.accountId,
    ownerName: extra.ownerName || '',
    agentId: document.agentId,
    fileName: document.fileName,
    filePath: document.filePath,
    summary: document.summary,
    folder: document.folder || '默认目录',
    projectId: document.projectId || '',
    tags: document.tags || [],
    visibility: shareObj.visibility,
    share: shareObj,
    accessLevel: extra.accessLevel ?? null,
    format: document.format,
    source: document.source,
    status: document.status,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function formatDocumentTaskForClient(task: documentsDB.DocumentTask) {
  return {
    id: task.id,
    documentId: task.documentId,
    agentId: task.agentId,
    taskType: task.taskType,
    status: task.status,
    prompt: task.prompt,
    notes: task.notes,
    requestMessageId: task.requestMessageId,
    resultMessageId: task.resultMessageId,
    errorMessage: task.errorMessage,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}
