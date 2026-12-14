import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { requireAuth, parseBody, sendJson, getMimeTypeFromFileName } from './server.js';
import { UPLOAD_BODY_LIMIT, readBody } from './body-limit.js';
import { sendStaticAsset } from './static-assets.js';
import type { ParsedUrl, RequestContext } from './server.js';
import { logger } from '../util/logger.js';
import * as miniprogramDB from '../db/miniprograms.js';
import * as platformDB from '../db/platform.js';
import * as messageDB from '../db/message.js';
import {
  canUserAccessAgentWithRbac,
  canUserUseModel,
  getUserAuthProfile,
  getUserProjectAccessLevel,
  hasPermission,
} from '../auth/rbac.js';
import {
  getAgentSessionActivity,
  isAgentSessionBusy,
  publishAgentActivity,
} from '../agent/activity-publisher.js';
import {
  dispatchMiniprogramContextToAgent,
  dispatchMiniprogramCreateToAgent,
  dispatchMiniprogramEditToAgent,
} from '../miniprogram/dispatcher.js';
import { createSession as createSessionRecord, resolveSession } from '../session/session-service.js';
import { noteSessionActivity } from '../session/session-activity.js';
import {
  getMiniprogramProjectDir,
  getProjectFileTree,
  readProjectTextFile,
  writeProjectTextFile,
} from '../miniprogram/storage.js';
import {
  issueMiniprogramSessionCookie,
  requireMiniprogramGatewaySession,
} from '../miniprogram/gateway-session.js';
import {
  deleteMiniprogramFile,
  readMiniprogramFile,
  saveMiniprogramFile,
} from '../miniprogram/file-storage.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import { buildMiniprogramProject } from '../miniprogram/build.js';
import { handleMiniprogramCustomApi, reloadMiniprogramCustomApi } from '../miniprogram/custom-api.js';
import { formatValidationErrors, validateMiniprogramProject } from '../miniprogram/validator.js';
import { checkProjectRuntimeAccess } from './project-handlers.js';

interface CreateBody {
  name?: string;
  prompt?: string;
  agent_id?: string;
  session_id?: string;
  model?: string;
  notes?: string;
}

interface SaveProjectFileBody {
  path?: string;
  content?: string;
}

/** 更新小程序名称 / 简介 / 描述的请求体 */
interface UpdateProfileBody {
  name?: string;
  summary?: string;
  description?: string;
}

interface MiniprogramUploadBody {
  file_name?: string;
  content_type?: string;
  data?: string;
}

interface ParsedMiniprogramUpload {
  fileName: string;
  contentType?: string;
  buffer: Buffer;
}

function sendOk(res: http.ServerResponse, data: unknown): void {
  sendJson(res, 200, { code: 0, data });
}

async function appSummary(project: miniprogramDB.Miniprogram) {
  const latestTask = await miniprogramDB.getLatestTaskByAppId(
    project.accountId,
    project.appId,
  );
  const routePrefix = project.kind === 'minigame' ? '/minigame' : '/miniprogram';
  return {
    app_id: project.appId,
    kind: project.kind || 'miniapp',
    name: project.name,
    summary: project.summary,
    description: project.description,
    category: project.category || '',
    tags: project.tags || [],
    status: project.status,
    publishStatus: project.publishStatus || 'unpublished',
    publishedVersion: project.publishedVersion || 0,
    visibility: project.visibility || 'private',
    viewCount: project.viewCount || 0,
    publicUrl: `${routePrefix}/${project.appId}/`,
    previewUrl: `/preview/${project.kind || 'miniapp'}/${project.appId}/`,
    lastError: project.lastError,
    agentId: project.agentId,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    latestTask: latestTask == null
        ? null
        : {
            id: latestTask.id,
            app_id: latestTask.appId,
            taskType: latestTask.taskType,
            status: latestTask.status,
            prompt: latestTask.prompt,
            notes: latestTask.notes,
            errorMessage: latestTask.errorMessage,
            createdAt: latestTask.createdAt,
            updatedAt: latestTask.updatedAt,
          },
  };
}

function extractAppId(pathname: string): string {
  return path.basename(pathname);
}

function extractAppIdFromPublicPath(pathname: string): string {
  const rest = pathname.replace(/^\/miniprogram\//, '');
  return rest.split('/')[0] || '';
}

function extractAppIdFromApiPath(pathname: string): string {
  return pathname.split('/')[3] || '';
}

function extractFileIdFromApiPath(pathname: string): string {
  return decodeURIComponent(pathname.split('/')[5] || '');
}

/**
 * 作品写操作留痕。作品归作者所有，管理员可代操作——「谁在什么时候动了哪个作品」
 * 必须能从审计日志里查出来，否则跨账号协作出问题时说不清。
 */
async function auditProjectWrite(
  actor: { accountId: string; username: string },
  project: miniprogramDB.Miniprogram,
  action: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  try {
    await platformDB.appendAuditLog({
      accountId: actor.accountId,
      username: actor.username,
      action,
      targetType: project.kind,
      targetId: project.appId,
      detail: { ownerAccountId: project.accountId, ...detail },
    });
  } catch (err) {
    // 审计失败不该让业务写入失败，但要留下痕迹
    logger.error(`auditProjectWrite failed (${action} ${project.appId}): ${err}`);
  }
}

async function requireMiniprogramRuntimeProject(
  appId: string,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<
  | { ok: true; project: miniprogramDB.Miniprogram }
  | { ok: false; status: number; code: number; error: string }
> {
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    return { ok: false, status: 404, code: 4004, error: `Miniprogram not found: ${appId}` };
  }
  const access = await checkProjectRuntimeAccess(project, req, parsedUrl, ctx);
  if (!access.allowed) {
    const status = access.status || 403;
    return {
      ok: false,
      status,
      code: status === 401 ? 4010 : 4030,
      error: access.error || (status === 401 ? 'Unauthorized' : 'Not authorized'),
    };
  }
  return { ok: true, project };
}

export async function handleMiniprogramCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const body = await parseBody<CreateBody>(req);
  if (!body.prompt || body.prompt.trim().length < 10) {
    sendJson(res, 400, { code: 4001, error: 'prompt must be at least 10 characters' });
    return;
  }
  const agentId = body.agent_id || 'nova';
  const requestContent = JSON.stringify({
    type: 'miniprogram_request',
    name: body.name?.trim() || '',
    prompt: body.prompt.trim(),
    notes: body.notes?.trim() || '',
    agent_id: agentId,
    task_type: 'create',
  });
  const savedMsg = await messageDB.createMessage({
    accountId: authCtx.accountId,
    agentId,
    direction: 'inbound',
    contentType: 'miniprogram_request',
    content: requestContent,
  });
  sendToClientByAccountId(authCtx.accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: agentId,
    direction: 'inbound',
    contentType: 'miniprogram_request',
    content: savedMsg.content,
    read: savedMsg.read,
    timestamp: savedMsg.createdAt,
  });
  const task = await miniprogramDB.createMiniprogramTask({
    accountId: authCtx.accountId,
    agentId,
    taskType: 'create',
    status: 'pending',
    prompt: body.prompt.trim(),
    notes: body.notes?.trim() || '',
    requestMessageId: savedMsg.id,
  });
  void dispatchMiniprogramCreateToAgent(authCtx.accountId, agentId, {
    name: body.name?.trim() || '',
    prompt: body.prompt.trim(),
    notes: body.notes?.trim() || '',
    taskId: task.id,
  }).catch((err) => logger.error(`dispatchMiniprogramCreateToAgent failed: ${err}`));
  sendOk(res, {
    taskId: task.id,
    taskType: task.taskType,
    status: 'creating',
    agentId,
  });
}

export async function handleMiniprogramList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const page = parseInt(parsedUrl.searchParams.get('page') || '1', 10);
  const pageSize = parseInt(parsedUrl.searchParams.get('page_size') || '20', 10);
  const kindParam = parsedUrl.searchParams.get('kind');
  const kind = kindParam === 'miniapp' || kindParam === 'minigame' ? kindParam : undefined;
  const result = await miniprogramDB.queryMiniprograms({ accountId: authCtx.accountId, kind, page, pageSize });
  const items = await Promise.all(result.data.map((project) => appSummary(project)));
  sendOk(res, {
    items,
    page: result.page,
    pageSize: result.pageSize,
    total: result.total,
    totalPages: result.totalPages,
  });
}

export async function handleMiniprogramGet(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = extractAppId(parsedUrl.pathname);
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (!level) {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }
  sendOk(res, await appSummary(project));
}

export async function handleMiniprogramProjectFiles(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = extractAppIdFromApiPath(parsedUrl.pathname);
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  // 源码只给三种人：作者、管理员、审核员（仅未发布版本，且只读）。
  // 被 ACL 授权的访问者（view）只拿到预览与产物，读不到源码——源码里常有作者的
  // 接口地址、业务数据与硬编码凭据。
  if (level !== 'manage') {
    const reviewerMayRead =
      req.method === 'GET' &&
      project.publishStatus !== 'published' &&
      (await hasPermission(authCtx.accountId, 'project:review'));
    if (!reviewerMayRead) {
      sendJson(res, 403, { code: 4030, error: '无权查看该项目源码' });
      return;
    }
  }

  try {
    if (req.method === 'GET') {
      const filePath = parsedUrl.searchParams.get('path')?.trim();
      if (filePath) {
        // 读取策略与身份无关（只有写入才区分超管），不必为每次点开文件多查一次账号资料。
        sendOk(res, readProjectTextFile(appId, filePath));
        return;
      }
      sendOk(res, {
        items: getProjectFileTree(appId),
      });
      return;
    }

    if (req.method === 'PUT') {
      const body = await parseBody<SaveProjectFileBody>(req);
      const filePath = body.path?.trim() || '';
      if (!filePath) {
        sendJson(res, 400, { code: 4001, error: 'path is required' });
        return;
      }
      if (typeof body.content !== 'string') {
        sendJson(res, 400, { code: 4001, error: 'content must be a string' });
        return;
      }
      // 面板与智能体工具共用同一套路径策略，超管身份决定能否改写构建配置。
      const profile = await getUserAuthProfile(authCtx.accountId);
      const written = writeProjectTextFile(appId, filePath, body.content, {
        isSuperAdmin: Boolean(profile?.isSuperAdmin),
      });
      await auditProjectWrite(authCtx, project, 'project.file_write', {
        path: filePath,
        bytes: Buffer.byteLength(body.content, 'utf8'),
      });
      sendOk(res, written);
      return;
    }

    sendJson(res, 405, { code: 4050, error: 'Method not allowed' });
  } catch (error: any) {
    const message = error?.message || 'Project file request failed';
    if (error?.code === 'PROJECT_PATH_DENIED') {
      // 路径策略拒绝是「不允许」而不是服务端故障，直接回 403 并带上可读原因。
      sendJson(res, 403, { code: 4030, error: message });
      return;
    }
    if (
      message.startsWith('File not found:') ||
      message.startsWith('Miniprogram not found:')
    ) {
      sendJson(res, 404, { code: 4004, error: message });
      return;
    }
    if (
      message.startsWith('Invalid file path:') ||
      message.startsWith('Unsupported file path:') ||
      message.startsWith('Binary file is not supported:') ||
      message.startsWith('File is too large to edit:') ||
      message.startsWith('Not a file:') ||
      message.startsWith('Path escapes project directory:')
    ) {
      sendJson(res, 400, { code: 4001, error: message });
      return;
    }
    logger.error(`handleMiniprogramProjectFiles failed: ${message}`);
    sendJson(res, 500, { code: 5001, error: message });
  }
}

export async function handleMiniprogramFileUpload(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const appId = extractAppIdFromApiPath(parsedUrl.pathname);
  if (!requireMiniprogramGatewaySession(req, res, appId)) {
    return;
  }
  const checked = await requireMiniprogramRuntimeProject(appId, req, parsedUrl, ctx);
  if (!checked.ok) {
    sendJson(res, checked.status, { code: checked.code, error: checked.error });
    return;
  }
  const project = checked.project;

  try {
    const upload = await parseMiniprogramUpload(req);
    const stored = await saveMiniprogramFile(
      project.appId,
      upload.buffer,
      upload.fileName,
      upload.contentType,
    );
    sendOk(res, {
      file_id: stored.fileId,
      file_name: stored.fileName,
      content_type: stored.contentType,
      file_size: stored.fileSize,
      url: stored.url,
      preview_url: stored.url,
      download_url: stored.downloadUrl,
      created_at: stored.createdAt,
    });
  } catch (error: any) {
    const message = error?.message || 'Failed to upload file';
    if (message === 'Missing file data' || message === 'Missing file_name' || message === 'Invalid JSON') {
      sendJson(res, 400, { code: 4001, error: message });
      return;
    }
    logger.error(`handleMiniprogramFileUpload failed: ${message}`);
    sendJson(res, 500, { code: 5001, error: message });
  }
}

export async function handleMiniprogramFileRead(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const appId = extractAppIdFromApiPath(parsedUrl.pathname);
  if (!requireMiniprogramGatewaySession(req, res, appId)) {
    return;
  }
  const checked = await requireMiniprogramRuntimeProject(appId, req, parsedUrl, ctx);
  if (!checked.ok) {
    sendJson(res, checked.status, { code: checked.code, error: checked.error });
    return;
  }
  const project = checked.project;

  try {
    const fileId = extractFileIdFromApiPath(parsedUrl.pathname);
    const file = readMiniprogramFile(project.appId, fileId);
    if (!file) {
      sendJson(res, 404, { code: 4004, error: `File not found: ${fileId}` });
      return;
    }
    const disposition = parsedUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', file.info.contentType);
    res.setHeader('Content-Length', file.info.fileSize);
    res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(file.info.fileName)}"`);
    res.writeHead(200);
    fs.createReadStream(file.filePath).pipe(res);
  } catch (error: any) {
    const message = error?.message || 'Failed to read file';
    if (message.startsWith('Invalid file id:')) {
      sendJson(res, 400, { code: 4001, error: message });
      return;
    }
    logger.error(`handleMiniprogramFileRead failed: ${message}`);
    sendJson(res, 500, { code: 5001, error: message });
  }
}

export async function handleMiniprogramFileDelete(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const appId = extractAppIdFromApiPath(parsedUrl.pathname);
  if (!requireMiniprogramGatewaySession(req, res, appId)) {
    return;
  }
  const checked = await requireMiniprogramRuntimeProject(appId, req, parsedUrl, ctx);
  if (!checked.ok) {
    sendJson(res, checked.status, { code: checked.code, error: checked.error });
    return;
  }
  const project = checked.project;

  try {
    const fileId = extractFileIdFromApiPath(parsedUrl.pathname);
    const deleted = deleteMiniprogramFile(project.appId, fileId);
    if (!deleted) {
      sendJson(res, 404, { code: 4004, error: `File not found: ${fileId}` });
      return;
    }
    sendOk(res, { file_id: fileId, deleted: true });
  } catch (error: any) {
    const message = error?.message || 'Failed to delete file';
    if (message.startsWith('Invalid file id:')) {
      sendJson(res, 400, { code: 4001, error: message });
      return;
    }
    logger.error(`handleMiniprogramFileDelete failed: ${message}`);
    sendJson(res, 500, { code: 5001, error: message });
  }
}

export async function handleMiniprogramDelete(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = extractAppId(parsedUrl.pathname);
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }

  await auditProjectWrite(authCtx, project, 'project.delete', { name: project.name });
  if (fs.existsSync(project.rootDir)) {
    fs.rmSync(project.rootDir, { recursive: true, force: true });
  }
  await miniprogramDB.deleteMiniprogram(appId);
  await platformDB.deleteProjectAclByApp(appId);
  sendOk(res, { deleted: true, app_id: appId });
}

/**
 * 更新小程序的名称 / 简介 / 描述。
 *
 * 走服务进程内的 miniprogramDB（SQLite，WAL 模式），写入即刻落盘且与其它进程
 * 可见，不会出现「直接改数据库文件、结果被内存副本覆盖回滚」的问题。
 */
export async function handleMiniprogramUpdateProfile(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = extractAppIdFromApiPath(parsedUrl.pathname);
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }

  const body = await parseBody<UpdateProfileBody>(req);
  const name = typeof body.name === 'string' ? body.name.trim() : undefined;
  const summary = typeof body.summary === 'string' ? body.summary.trim() : undefined;
  const description = typeof body.description === 'string' ? body.description.trim() : undefined;

  if (!name && !summary && !description) {
    sendJson(res, 400, { code: 4001, error: '至少需要提供 name / summary / description 之一' });
    return;
  }
  if (body.name !== undefined && !name) {
    sendJson(res, 400, { code: 4001, error: 'name 不能为空字符串' });
    return;
  }
  if (name && name.length > 64) {
    sendJson(res, 400, { code: 4001, error: 'name 长度不能超过 64' });
    return;
  }

  const updated = await miniprogramDB.updateMiniprogram(appId, { name, summary, description });
  sendOk(res, {
    app_id: appId,
    name: updated!.name,
    summary: updated!.summary,
    description: updated!.description,
    message: `小程序名称/简介已更新：${updated!.name}`,
  });
}

export async function handleMiniprogramRevise(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = parsedUrl.pathname.split('/')[3] || '';
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }
  const body = await parseBody<CreateBody>(req);
  if (!body.prompt || body.prompt.trim().length < 2) {
    sendJson(res, 400, { code: 4001, error: '请填写优化/完善需求说明（至少 2 个字符）' });
    return;
  }
  const agentId = String(body.agent_id || project.agentId || 'nova').trim() || 'nova';
  const model = String(body.model || '').trim();
  if (!(await canUserAccessAgentWithRbac(authCtx.accountId, agentId))) {
    sendJson(res, 403, { code: 4031, error: '当前账号无权使用所选智能体' });
    return;
  }
  if (model && !(await canUserUseModel(authCtx.accountId, model))) {
    sendJson(res, 403, { code: 4032, error: '当前角色无权使用所选模型' });
    return;
  }
  const requestedReviseSession = String(body.session_id || '').trim();
  let reviseSessionId = '';
  if (requestedReviseSession === '__new__') {
    const created = await createSessionRecord({ accountId: authCtx.accountId, agentId });
    reviseSessionId = created.id;
  } else {
    const reviseSession = await resolveSession({
      accountId: authCtx.accountId,
      agentId,
      requested: requestedReviseSession || project.agentSessionId || '',
    }).catch(() => null);
    if (!reviseSession) {
      sendJson(res, 409, { code: 4092, error: '会话不可用或已归档，请换一个会话' });
      return;
    }
    reviseSessionId = reviseSession.id;
  }
  // The revision runs in (and re-binds) this conversation from now on.
  if (project.agentSessionId !== reviseSessionId) {
    await miniprogramDB.setProjectAgentSession(appId, reviseSessionId);
  }
  if (isAgentSessionBusy(authCtx.accountId, agentId, reviseSessionId)) {
    const act = getAgentSessionActivity(authCtx.accountId, agentId, reviseSessionId);
    sendJson(res, 409, {
      code: 4091,
      error: `所选会话正在工作中（${act?.label || '正在处理任务'}），请等待其完成或切换其他会话后再提交优化`,
    });
    return;
  }
  publishAgentActivity(authCtx.accountId, agentId, 'thinking', { sessionId: reviseSessionId });

  const content = JSON.stringify({
    type: 'miniprogram_edit_request',
    app_id: appId,
    prompt: body.prompt.trim(),
    notes: body.notes?.trim() || '',
    agent_id: agentId,
    session_id: reviseSessionId,
    model: model || undefined,
    task_type: 'update',
  });
  const savedMsg = await messageDB.createMessage({
    accountId: authCtx.accountId,
    agentId,
    sessionId: reviseSessionId,
    direction: 'inbound',
    contentType: 'miniprogram_edit_request',
    content,
  });
  await noteSessionActivity({ sessionId: reviseSessionId, direction: 'inbound', content: body.prompt.trim() });
  sendToClientByAccountId(authCtx.accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: agentId,
    session_id: reviseSessionId,
    direction: 'inbound',
    contentType: 'miniprogram_edit_request',
    content: savedMsg.content,
    app_id: appId,
    read: savedMsg.read,
    timestamp: savedMsg.createdAt,
  });
  const task = await miniprogramDB.createMiniprogramTask({
    appId,
    accountId: authCtx.accountId,
    agentId,
    taskType: 'update',
    status: 'pending',
    prompt: body.prompt.trim(),
    notes: body.notes?.trim() || '',
    requestMessageId: savedMsg.id,
  });
  await miniprogramDB.updateMiniprogram(appId, { status: 'creating', lastError: '' });
  await auditProjectWrite(authCtx, project, 'project.revise_dispatch', {
    agentId,
    taskId: task.id,
    sessionId: reviseSessionId,
    promptLength: body.prompt.trim().length,
  });
  void dispatchMiniprogramEditToAgent(authCtx.accountId, appId, agentId, {
    prompt: body.prompt.trim(),
    notes: body.notes?.trim() || '',
    taskId: task.id,
    model: model || undefined,
    sessionId: reviseSessionId,
  }).catch((err) => logger.error(`dispatchMiniprogramEditToAgent failed: ${err}`));
  sendOk(res, {
    app_id: appId,
    taskId: task.id,
    taskType: 'update',
    status: 'creating',
    agentId,
    model,
    session_id: reviseSessionId,
  });
}

export async function handleMiniprogramSend(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = parsedUrl.pathname.split('/')[3] || '';
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }

  const body = await parseBody<CreateBody>(req);
  const agentId = body.agent_id || project.agentId;
  await miniprogramDB.updateMiniprogram(appId, { agentId });

  const contextSession = await resolveSession({
    accountId: authCtx.accountId,
    agentId,
    requested: body.session_id || project.agentSessionId || '',
  }).catch(() => null);
  const contextSessionId = contextSession?.id || '';

  const content = JSON.stringify({
    type: 'miniprogram_context_request',
    app_id: appId,
    name: project.name,
    summary: project.summary,
    agent_id: agentId,
    session_id: contextSessionId,
  });
  const savedMsg = await messageDB.createMessage({
    accountId: authCtx.accountId,
    agentId,
    sessionId: contextSessionId,
    direction: 'inbound',
    contentType: 'miniprogram_context_request',
    content,
  });
  sendToClientByAccountId(authCtx.accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: agentId,
    session_id: contextSessionId,
    direction: 'inbound',
    contentType: 'miniprogram_context_request',
    content: savedMsg.content,
    app_id: appId,
    title: project.name,
    summary: project.summary,
    read: savedMsg.read,
    timestamp: savedMsg.createdAt,
  });

  void dispatchMiniprogramContextToAgent(authCtx.accountId, appId, agentId, {
    title: project.name,
    summary: project.summary,
    sessionId: contextSessionId,
  }).catch((err) => logger.error(`dispatchMiniprogramContextToAgent failed: ${err}`));

  sendOk(res, {
    app_id: appId,
    agentId,
    status: project.status,
  });
}

export async function handleMiniprogramBuild(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = parsedUrl.pathname.split('/')[3] || '';
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }

  await miniprogramDB.updateMiniprogram(appId, { status: 'creating', lastError: '' });
  const task = await miniprogramDB.createMiniprogramTask({
    appId,
    accountId: authCtx.accountId,
    agentId: project.agentId,
    taskType: 'build',
    status: 'running',
    prompt: '手动构建小程序项目',
    notes: '',
  });

  try {
    const profile = await getUserAuthProfile(authCtx.accountId);
    const result = await buildMiniprogramProject(appId, {
      isSuperAdmin: Boolean(profile?.isSuperAdmin),
    });
    const reloadResult = await reloadMiniprogramCustomApi(project);
    const validation = validateMiniprogramProject(appId, project.kind);
    if (!validation.ok) {
      const message = formatValidationErrors(validation);
      await miniprogramDB.updateMiniprogram(appId, { status: 'failed', lastError: message });
      await miniprogramDB.updateMiniprogramTask(task.id, {
        status: 'failed',
        errorMessage: message,
      });
      sendJson(res, 400, {
        code: 4002,
        error: message,
        validation,
      });
      return;
    }
    await miniprogramDB.updateMiniprogram(appId, { status: 'ready', lastError: '' });
    await miniprogramDB.updateMiniprogramTask(task.id, {
      status: 'completed',
      errorMessage: '',
    });
    await auditProjectWrite(authCtx, project, 'project.build', { taskId: task.id });
    sendOk(res, {
      app_id: appId,
      status: 'ready',
      taskId: task.id,
      build_output: result.build_output,
      dist_index_path: result.dist_index_path,
      custom_api_reloaded: reloadResult.reloaded,
      custom_api_pid: reloadResult.pid,
    });
  } catch (error: any) {
    const message = error?.message || 'Build failed';
    await miniprogramDB.updateMiniprogram(appId, { status: 'failed', lastError: message });
    await miniprogramDB.updateMiniprogramTask(task.id, {
      status: 'failed',
      errorMessage: message,
    });
    sendJson(res, 500, { code: 5001, error: message });
  }
}

export async function handleMiniprogramTasks(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = parsedUrl.pathname.split('/')[3] || '';
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  // 任务列表里存着作者的改版需求（prompt / notes），属于创作过程信息：
  // 只给作者与管理员，被授权访问者与审核员都不该看到。
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }
  const items = await miniprogramDB.queryMiniprogramTasks('', appId);
  sendOk(res, {
    items: items.map((task) => ({
      id: task.id,
      app_id: task.appId,
      taskType: task.taskType,
      status: task.status,
      prompt: task.prompt,
      notes: task.notes,
      errorMessage: task.errorMessage,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    })),
  });
}

export async function handleMiniprogramReload(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = parsedUrl.pathname.split('/')[3] || '';
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Miniprogram not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }
  try {
    const result = await reloadMiniprogramCustomApi(project);
    sendOk(res, {
      app_id: appId,
      entry: result.entry,
      reloaded: result.reloaded,
      pid: result.pid,
    });
  } catch (error: any) {
    sendJson(res, error?.statusCode || 500, {
      code: error?.statusCode || 5001,
      error: error?.message || 'Reload failed',
    });
  }
}

export async function handleMiniprogramCustomApiRequest(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const appId = parsedUrl.pathname.split('/')[3] || '';
  const checked = await requireMiniprogramRuntimeProject(appId, req, parsedUrl, ctx);
  if (!checked.ok) {
    sendJson(res, checked.status, { code: checked.code, error: checked.error });
    return;
  }
  const project = checked.project;
  await handleMiniprogramCustomApi(project, req, parsedUrl, res);
}

export async function handleMiniprogramPublic(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
): Promise<void> {
  const appId = extractAppIdFromPublicPath(parsedUrl.pathname);
  if (!appId) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>Not found</h1>');
    return;
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>Project not found</h1>');
    return;
  }
  if (project.status !== 'ready') {
    res.writeHead(409, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>Project is not ready</h1>');
    return;
  }
  issueMiniprogramSessionCookie(res, appId);
  if (parsedUrl.pathname === `/miniprogram/${appId}`) {
    const query = parsedUrl.searchParams.toString();
    const location = `/miniprogram/${appId}/${query ? `?${query}` : ''}`;
    res.writeHead(302, { Location: location });
    res.end();
    return;
  }
  const projectDir = getMiniprogramProjectDir(appId);
  const relative = parsedUrl.pathname.replace(`/miniprogram/${appId}`, '') || '/';
  const targetFile = relative === '/' ? path.join(projectDir, 'dist', 'index.html') : path.join(projectDir, 'dist', relative.replace(/^\/+/, ''));
  const safePrefix = path.resolve(path.join(projectDir, 'dist'));
  const safeFile = path.resolve(targetFile);
  if (safeFile !== safePrefix && !safeFile.startsWith(`${safePrefix}${path.sep}`)) {
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>Forbidden</h1>');
    return;
  }
  if (!fs.existsSync(safeFile) || !fs.statSync(safeFile).isFile()) {
    res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>Project build artifact missing</h1>');
    return;
  }
  // Same reasoning as the project preview route: rebuilt in place, no content
  // hash in the name, so a short TTL with a validator instead of no caching.
  if (sendStaticAsset(req, res, safeFile, {
    contentType: getMimeTypeFromFileName(safeFile),
    cacheControl: 'public, max-age=3600',
  })) return;
  res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<h1>Project build artifact missing</h1>');
}

export function generateMiniprogramAppId(): string {
  return `mp_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

async function parseMiniprogramUpload(req: http.IncomingMessage): Promise<ParsedMiniprogramUpload> {
  const body = await readBody(req, UPLOAD_BODY_LIMIT);
  const boundary = getMultipartBoundary(String(req.headers['content-type'] || ''));

  if (!boundary) {
    const payload = body.length === 0 ? {} as MiniprogramUploadBody : JSON.parse(body.toString('utf8')) as MiniprogramUploadBody;
    if (!payload.data) {
      throw new Error('Missing file data');
    }
    if (!payload.file_name) {
      throw new Error('Missing file_name');
    }
    return {
      fileName: payload.file_name,
      contentType: payload.content_type,
      buffer: Buffer.from(payload.data, 'base64'),
    };
  }

  const parts = body.toString('binary').split(`--${boundary}`);
  let fileName = '';
  let contentType = '';
  let fileBuffer: Buffer | null = null;

  for (const part of parts) {
    if (!part.includes('filename=')) {
      continue;
    }
    const fileNameMatch = part.match(/filename="([^"]+)"/);
    const contentTypeMatch = part.match(/Content-Type:\s*([^\r\n]+)/i);
    const dataStart = part.indexOf('\r\n\r\n');
    if (!fileNameMatch || dataStart < 0) {
      continue;
    }
    fileName = fileNameMatch[1];
    contentType = contentTypeMatch?.[1]?.trim() || '';
    const fileContent = part.slice(dataStart + 4, part.lastIndexOf('\r\n'));
    fileBuffer = Buffer.from(fileContent, 'binary');
    break;
  }

  if (!fileBuffer || fileName.trim() === '') {
    throw new Error('Missing file data');
  }

  return {
    fileName,
    contentType,
    buffer: fileBuffer,
  };
}

function getMultipartBoundary(contentType: string): string | null {
  const match = contentType.match(/boundary=(.+)$/);
  return match?.[1] || null;
}
