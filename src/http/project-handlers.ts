import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as miniprogramDB from '../db/miniprograms.js';
import * as platformDB from '../db/platform.js';
import * as documentsDB from '../db/documents.js';
import * as documentStorage from '../document/storage.js';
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
import { verifyAuthToken } from '../auth/token.js';
import { sendStaticAsset } from './static-assets.js';
import {
  dispatchMiniprogramContextToAgent,
  dispatchMiniprogramCreateToAgent,
  dispatchMiniprogramEditToAgent,
} from '../miniprogram/dispatcher.js';
import { createSession as createSessionRecord, resolveSession } from '../session/session-service.js';
import { noteSessionActivity } from '../session/session-activity.js';
import {
  ensureProjectSkeleton,
  initializeProjectTemplate,
} from '../miniprogram/storage.js';
import { ensureBuiltInAgentForUser } from './agent-handlers.js';
import {
  createReleaseSnapshot,
  initializeMinigameTemplate,
  resolvePublishedDistDir,
} from '../miniprogram/releases.js';
import { initializeDashboardTemplate } from '../miniprogram/dashboard-base.js';
import { initializeSlidesTemplate } from '../miniprogram/slides-base.js';
import { initializeScene3DTemplate } from '../miniprogram/scene3d-base.js';
import { initializePromoTemplate } from '../miniprogram/promo-base.js';
import {
  resolveProjectCoverMeta,
  scheduleProjectCoverCapture,
} from '../miniprogram/cover-capture.js';
import {
  deletePromoRenderAsset,
  readPromoRendersManifest,
  renderPromoPoster,
  renderPromoVideo,
  resolvePromoRenderAssetFile,
  savePromoRenderAsset,
  type PromoRenderAssetKind,
  type PromoRenderAssetMeta,
} from '../miniprogram/promo-renderer.js';
import {
  getActivePromoRenderJob,
  getPromoRenderJob,
  startPromoRenderJob,
  type PromoRenderJobSnapshot,
} from '../miniprogram/render-jobs.js';
import { getProjectKindMeta, isProjectKind, normalizeProjectKind as normalizeKindMeta } from '../miniprogram/kind-meta.js';
import {
  parseDatasetFromBuffer,
  parseDatasetFromText,
  type ParsedDatasetResult,
} from '../miniprogram/dataset-parser.js';
import { resolveChatClawStateDir } from '../auth/accounts.js';
import { validateMiniprogramProject } from '../miniprogram/validator.js';
import { issueMiniprogramSessionCookie } from '../miniprogram/gateway-session.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import { getMimeTypeFromFileName, parseBody, requireAuth, sendJson } from './server.js';
import type { ParsedUrl, RequestContext } from './server.js';
import { logger } from '../util/logger.js';

function sendOk(res: http.ServerResponse, data: unknown): void {
  sendJson(res, 200, { code: 0, data });
}

function hashPasscode(passcode: string): string {
  return crypto.createHash('sha256').update(`loomcraft_passcode:${passcode.trim()}`).digest('hex');
}

function parseCookies(req: http.IncomingMessage): Record<string, string> {
  const raw = String(req.headers.cookie || '');
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function resolveViewerFromRequest(req: http.IncomingMessage, parsedUrl: ParsedUrl, ctx: RequestContext | null): {
  accountId: string;
  username: string;
} | null {
  if (ctx?.accountId) {
    return { accountId: ctx.accountId, username: ctx.username };
  }
  const queryToken = parsedUrl.searchParams.get('_token') || '';
  if (queryToken) {
    const payload = verifyAuthToken(queryToken);
    if (payload) return { accountId: payload.accountId, username: payload.username };
  }
  const cookies = parseCookies(req);
  const cookieToken = cookies['loomcraft_auth_token'] || cookies['chatclaw_auth_token'] || '';
  if (cookieToken) {
    const payload = verifyAuthToken(cookieToken);
    if (payload) return { accountId: payload.accountId, username: payload.username };
  }
  return null;
}

export interface ProjectRuntimeAccessResult {
  allowed: boolean;
  status?: number;
  error?: string;
  viewer: { accountId: string; username: string } | null;
  accessLevel: platformDB.ProjectAccessLevel | null;
  isOwner: boolean;
}

/**
 * Unified runtime access check for project custom APIs, uploaded files, and promo assets.
 * Mirrors handleProjectRuntimePublic visibility rules so published public/passcode/authorized
 * projects work seamlessly for BOTH anonymous guests and other logged-in users.
 */
/** 「管理员」在项目权限里的统一口径：超管，或持有 `project:manage_all`。 */
async function isProjectAdmin(accountId: string): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  return Boolean(profile?.isSuperAdmin) || Boolean(profile?.permissions.includes('project:manage_all'));
}

export async function checkProjectRuntimeAccess(
  project: miniprogramDB.Miniprogram,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<ProjectRuntimeAccessResult> {
  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  const isOwner = Boolean(viewer && viewer.accountId === project.accountId);
  const accessLevel = viewer
    ? await getUserProjectAccessLevel(viewer.accountId, project.appId, project.accountId)
    : null;

  // Owner, super_admin, project:manage_all, or explicit user/role ACL grant always allowed
  if (accessLevel !== null) {
    return { allowed: true, viewer, accessLevel, isOwner };
  }

  // Published public project is open to everyone (logged-in other users and anonymous guests)
  if (project.publishStatus === 'published' && project.visibility === 'public') {
    return { allowed: true, viewer, accessLevel: null, isOwner: false };
  }

  // Published passcode project is open if viewer already unlocked passcode cookie
  if (project.publishStatus === 'published' && project.visibility === 'passcode') {
    const cookies = parseCookies(req);
    if (project.passcodeHash && cookies[`loomcraft_pass_${project.appId}`] === project.passcodeHash) {
      return { allowed: true, viewer, accessLevel: null, isOwner: false };
    }
    return {
      allowed: false,
      status: 401,
      error: '该作品受口令保护，请先解锁后再访问',
      viewer,
      accessLevel: null,
      isOwner: false,
    };
  }

  // Reviewers can inspect & test pending_review / unpublished previews
  if (viewer && project.publishStatus !== 'published') {
    const canReview = await hasPermission(viewer.accountId, 'project:review');
    if (canReview) {
      return { allowed: true, viewer, accessLevel: null, isOwner: false };
    }
  }

  return {
    allowed: false,
    status: viewer ? 403 : 401,
    error: viewer ? 'Not authorized' : 'Unauthorized',
    viewer,
    accessLevel: null,
    isOwner: false,
  };
}

function routePrefixForKind(kind: miniprogramDB.ProjectKind): string {
  return getProjectKindMeta(kind).routePrefix;
}

function normalizeProjectKind(raw: unknown): miniprogramDB.ProjectKind {
  return normalizeKindMeta(raw);
}

function formatProjectItem(
  project: miniprogramDB.Miniprogram,
  extra: {
    accessLevel?: platformDB.ProjectAccessLevel | 'public' | null;
    ownerName?: string;
    aclCount?: number;
  } = {},
) {
  const runtimePrefix = routePrefixForKind(project.kind);
  const coverMeta = resolveProjectCoverMeta(project);
  return {
    id: project.id,
    app_id: project.appId,
    appId: project.appId,
    accountId: project.accountId,
    ownerName: extra.ownerName || '',
    agentId: project.agentId,
    agentSessionId: project.agentSessionId,
    kind: project.kind,
    name: project.name,
    summary: project.summary,
    description: project.description,
    category: project.category,
    tags: project.tags,
    status: project.status,
    publishStatus: project.publishStatus,
    publishedVersion: project.publishedVersion,
    visibility: project.visibility,
    hasPasscode: Boolean(project.passcodeHash),
    runtimeConfig: project.runtimeConfig,
    viewCount: project.viewCount,
    publicUrl: `${runtimePrefix}/${project.appId}/`,
    previewUrl: `/preview/${project.kind}/${project.appId}/`,
    iconUrl: project.iconUrl,
    coverUrl: coverMeta?.url || '',
    techStack: project.techStack,
    templateName: project.templateName,
    lastError: project.lastError,
    accessLevel: extra.accessLevel ?? null,
    aclCount: extra.aclCount ?? 0,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

// ============ Unified Project List & Showcase ============

export async function handleProjectList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const profile = await getUserAuthProfile(authCtx.accountId);
  if (!profile) {
    sendJson(res, 401, { code: 4010, error: 'Unauthorized' });
    return;
  }

  const kindParam = parsedUrl.searchParams.get('kind');
  const kind = isProjectKind(kindParam) ? kindParam : undefined;
  const scope = parsedUrl.searchParams.get('scope') || 'all'; // mine | shared | pending_review | all
  const publishStatusParam = parsedUrl.searchParams.get('publish_status');
  const publishStatus =
    publishStatusParam === 'unpublished' ||
    publishStatusParam === 'pending_review' ||
    publishStatusParam === 'published' ||
    publishStatusParam === 'rejected'
      ? publishStatusParam
      : undefined;
  const keyword = parsedUrl.searchParams.get('keyword') || '';
  const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10));
  const pageSize = Math.min(100, Math.max(1, parseInt(parsedUrl.searchParams.get('page_size') || '20', 10)));

  const canManageAll = profile.isSuperAdmin || profile.permissions.includes('project:manage_all');
  const canReview = canManageAll || profile.permissions.includes('project:review');

  const allRes = await miniprogramDB.queryAllMiniprograms({
    // scope=mine 直接在 SQL 层按归属过滤：预览选择器等「只允许选自己的作品」的入口用这个，
    // 管理员也不例外。这样即使库里作品超过一次查询的上限，也不会把别人的项目混进来。
    accountId: scope === 'mine' ? authCtx.accountId : undefined,
    kind,
    publishStatus: scope === 'pending_review' ? 'pending_review' : publishStatus,
    keyword,
    page: 1,
    pageSize: 500,
  });

  const userProfiles = await platformDB.listUserProfiles();
  const userNameMap = new Map(userProfiles.map((u) => [u.accountId, u.nickname || u.username]));

  const visible: Array<ReturnType<typeof formatProjectItem>> = [];
  for (const project of allRes.data) {
    const accessLevel = await getUserProjectAccessLevel(authCtx.accountId, project.appId, project.accountId);
    const isOwner = project.accountId === authCtx.accountId;

    if (scope === 'mine' && !isOwner) continue;
    if (scope === 'shared' && (isOwner || !accessLevel)) continue;
    if (scope === 'pending_review' && (!canReview || project.publishStatus !== 'pending_review')) continue;
    if (scope === 'all') {
      const canSee =
        isOwner ||
        canManageAll ||
        (canReview && project.publishStatus === 'pending_review') ||
        accessLevel !== null;
      if (!canSee) continue;
    }

    const acl = await platformDB.listProjectAcl(project.appId);
    visible.push(
      formatProjectItem(project, {
        accessLevel: accessLevel || (project.visibility === 'public' ? 'public' : null),
        ownerName: userNameMap.get(project.accountId) || project.accountId,
        aclCount: acl.length,
      }),
    );
  }

  const total = visible.length;
  const offset = (page - 1) * pageSize;
  const items = visible.slice(offset, offset + pageSize);

  sendOk(res, {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}

export async function handleShowcaseList(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  const publicOnly =
    parsedUrl.searchParams.get('public_only') === '1' ||
    parsedUrl.searchParams.get('public_only') === 'true' ||
    parsedUrl.searchParams.get('publicOnly') === '1';
  const kindParam = parsedUrl.searchParams.get('kind');
  const kind = isProjectKind(kindParam) ? kindParam : undefined;
  const keyword = parsedUrl.searchParams.get('keyword') || '';
  const rawPage = Number(parsedUrl.searchParams.get('page') || 1);
  const rawPageSize = Number(
    parsedUrl.searchParams.get('page_size') || parsedUrl.searchParams.get('pageSize') || 12,
  );
  const requestedPage = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const pageSize =
    Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(100, Math.floor(rawPageSize)) : 12;

  const allRes = await miniprogramDB.queryAllMiniprograms({
    kind,
    publishStatus: 'published',
    keyword,
    page: 1,
    pageSize: 500,
  });

  const userProfiles = await platformDB.listUserProfiles();
  const userNameMap = new Map(userProfiles.map((u) => [u.accountId, u.nickname || u.username]));

  const items: Array<ReturnType<typeof formatProjectItem>> = [];
  for (const project of allRes.data) {
    if (publicOnly) {
      if (project.visibility !== 'public') continue;
      items.push(
        formatProjectItem(project, {
          accessLevel: 'public',
          ownerName: userNameMap.get(project.accountId) || '织机创作者',
        }),
      );
      continue;
    }

    let canAccess = project.visibility === 'public' || project.visibility === 'passcode';
    let accessLevel: platformDB.ProjectAccessLevel | 'public' | null =
      project.visibility === 'public' ? 'public' : null;

    if (viewer?.accountId) {
      const level = await getUserProjectAccessLevel(viewer.accountId, project.appId, project.accountId);
      if (level) {
        canAccess = true;
        accessLevel = level;
      }
    }
    if (!canAccess) continue;

    items.push(
      formatProjectItem(project, {
        accessLevel,
        ownerName: userNameMap.get(project.accountId) || '织机创作者',
      }),
    );
  }

  // Sort by viewCount descending, then updatedAt descending
  items.sort((a, b) => {
    const viewDiff = (b.viewCount || 0) - (a.viewCount || 0);
    if (viewDiff !== 0) return viewDiff;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * pageSize;
  const pagedItems = items.slice(start, start + pageSize);

  // Lazily enqueue background cover thumbnail capture for published projects missing a cover image
  for (const item of pagedItems) {
    if (!item.coverUrl) {
      scheduleProjectCoverCapture(item.appId, { force: false, reason: 'showcase_backfill' });
    }
  }

  sendOk(res, {
    items: pagedItems,
    total,
    page,
    pageSize,
    totalPages,
  });
}

export async function handleProjectCoverGet(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const isPublicShowcaseCover =
    project.publishStatus === 'published' &&
    (project.visibility === 'public' || project.visibility === 'passcode');

  if (!isPublicShowcaseCover) {
    const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
    if (!viewer) {
      sendJson(res, 401, { code: 4010, error: 'Unauthorized' });
      return;
    }
    const level = await getUserProjectAccessLevel(viewer.accountId, appId, project.accountId);
    const canReview =
      project.publishStatus !== 'published' && (await hasPermission(viewer.accountId, 'project:review'));
    if (!level && !canReview) {
      sendJson(res, 403, { code: 4030, error: 'Not authorized' });
      return;
    }
  }

  const coverMeta = resolveProjectCoverMeta(project);
  if (!coverMeta) {
    scheduleProjectCoverCapture(appId, { force: false, reason: 'cover_endpoint_miss' });
    sendJson(res, 404, { code: 4004, error: 'Cover thumbnail not ready yet' });
    return;
  }

  // Cover images are regenerated on rebuild, so a short TTL plus an ETag keeps
  // the plaza list cheap without pinning a stale screenshot.
  if (sendStaticAsset(req, res, coverMeta.filePath, {
    contentType: 'image/jpeg',
    cacheControl: 'public, max-age=300',
  })) return;
  sendJson(res, 404, { code: 4004, error: 'Cover thumbnail not ready yet' });
}

// ============ Create Project (MiniApp or MiniGame, AI or Instant Template, or from PRD Document) ============

export async function handleProjectCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (!(await hasPermission(authCtx.accountId, 'project:create'))) {
    sendJson(res, 403, { code: 4030, error: '当前角色无创建项目权限' });
    return;
  }

  const body = await parseBody<{
    kind?: miniprogramDB.ProjectKind;
    mode?: 'ai' | 'template';
    name?: string;
    summary?: string;
    prompt?: string;
    notes?: string;
    category?: string;
    tags?: string[];
    template_name?: string;
    agent_id?: string;
    session_id?: string;
    model?: string;
    document_id?: string;
    visibility?: miniprogramDB.ProjectVisibility;
    dataset_text?: string;
    dataset_file_base64?: string;
    dataset_file_name?: string;
  }>(req);

  const kind: miniprogramDB.ProjectKind = normalizeProjectKind(body.kind);
  const mode = body.mode === 'template' ? 'template' : 'ai';
  let prompt = String(body.prompt || '').trim();
  let name = String(body.name || '').trim();

  // Optional structured dataset parsing for dashboard creation (Excel / CSV / JSON / Text)
  let parsedDataset: ParsedDatasetResult | null = null;
  let savedDatasetPath = '';
  if (kind === 'dashboard' && (body.dataset_file_base64 || body.dataset_text)) {
    try {
      if (body.dataset_file_base64) {
        const cleanB64 = String(body.dataset_file_base64).replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanB64, 'base64');
        const safeName = path.basename(String(body.dataset_file_name || 'dataset.xlsx')).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
        parsedDataset = parseDatasetFromBuffer(buf, safeName);
        const datasetDir = path.join(resolveChatClawStateDir(), 'datasets', authCtx.accountId);
        fs.mkdirSync(datasetDir, { recursive: true });
        savedDatasetPath = path.join(datasetDir, `${Date.now().toString(36)}_${safeName}`);
        fs.writeFileSync(savedDatasetPath, buf);
        if (!name) name = safeName.replace(/\.[^.]+$/, '') + '数据大屏';
      } else if (body.dataset_text) {
        parsedDataset = parseDatasetFromText(body.dataset_text, 'user-input-data.txt');
        const datasetDir = path.join(resolveChatClawStateDir(), 'datasets', authCtx.accountId);
        fs.mkdirSync(datasetDir, { recursive: true });
        savedDatasetPath = path.join(datasetDir, `${Date.now().toString(36)}_dataset.json`);
        fs.writeFileSync(savedDatasetPath, JSON.stringify(parsedDataset, null, 2), 'utf8');
      }
    } catch (err) {
      sendJson(res, 400, { code: 4001, error: `数据文件解析失败：${err instanceof Error ? err.message : String(err)}` });
      return;
    }
  }

  // Support "一键从文档智造" (Document-driven generation!)
  if (body.document_id) {
    const doc = await documentsDB.getDocumentById(body.document_id);
    if (doc) {
      try {
        const docFile = documentStorage.readDocumentTextFile(doc.filePath);
        if (!name) name = doc.fileName.replace(/\.md$/i, '');
        const docContext = docFile.content.slice(0, 6000);
        const targetLabel = getProjectKindMeta(kind).label;
        prompt = `${prompt ? `${prompt}\n\n` : ''}请严格基于以下需求文档（${doc.fileName}）开发${targetLabel}：\n\n${docContext}`;
      } catch (err) {
        logger.warn(`Failed to read linked document ${body.document_id}: ${err}`);
      }
    }
  }

  const kindMeta = getProjectKindMeta(kind);

  if (mode === 'template') {
    if (!name) {
      sendJson(res, 400, { code: 4001, error: '项目名称不能为空' });
      return;
    }
    const appId = `${kindMeta.idPrefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const paths =
      kind === 'minigame'
        ? initializeMinigameTemplate({
            appId,
            name,
            prompt: prompt || body.summary || name,
            notes: body.notes,
            templateName: body.template_name || kindMeta.defaultTemplate,
          })
        : kind === 'dashboard'
          ? initializeDashboardTemplate({
              appId,
              name,
              prompt: prompt || body.summary || name,
              notes: body.notes,
              templateName: body.template_name || kindMeta.defaultTemplate,
              dataset: parsedDataset,
            })
          : kind === 'slides'
            ? initializeSlidesTemplate({
                appId,
                name,
                prompt: prompt || body.summary || name,
                notes: body.notes,
                templateName: body.template_name || kindMeta.defaultTemplate,
              })
            : kind === 'scene3d'
              ? initializeScene3DTemplate({
                  appId,
                  name,
                  prompt: prompt || body.summary || name,
                  notes: body.notes,
                  templateName: body.template_name || kindMeta.defaultTemplate,
                })
              : kind === 'promo'
                ? initializePromoTemplate({
                    appId,
                    name,
                    prompt: prompt || body.summary || name,
                    notes: body.notes,
                    templateName: body.template_name || kindMeta.defaultTemplate,
                  })
                : initializeProjectTemplate({
                    appId,
                    name,
                    prompt: prompt || body.summary || name,
                    notes: body.notes,
                  });

    const routePrefix = kindMeta.routePrefix;
    const project = await miniprogramDB.createMiniprogram({
      appId,
      accountId: authCtx.accountId,
      agentId: body.agent_id || 'nova',
      kind,
      name,
      summary: body.summary || prompt.slice(0, 100) || kindMeta.defaultSummary,
      description: body.notes || prompt,
      category: body.category || kindMeta.defaultCategory,
      tags: Array.isArray(body.tags) ? body.tags : [],
      status: 'ready',
      publishStatus: 'unpublished',
      visibility: body.visibility || 'private',
      rootDir: paths.rootDir,
      appDir: paths.appDir,
      dataDir: paths.dataDir,
      distDir: paths.distDir,
      publicPath: `${routePrefix}/${appId}`,
      publicUrl: `${routePrefix}/${appId}/`,
      templateName: body.template_name || kindMeta.defaultTemplate,
    });

    await platformDB.appendAuditLog({
      accountId: authCtx.accountId,
      username: authCtx.username,
      action: 'project.create_template',
      targetType: kind,
      targetId: appId,
      detail: { name, kind },
    });

    sendOk(res, { project: formatProjectItem(project, { accessLevel: 'manage' }) });
    return;
  }

  // AI Creation Flow
  if (!prompt && parsedDataset) {
    prompt = `请基于导入的数据文件「${parsedDataset.sourceName}」（共 ${parsedDataset.rowCount} 行，字段：${parsedDataset.columns.map((c) => c.name).join('、')}）设计与构建多维度可视化大屏。`;
  }
  if (prompt.length < 6) {
    sendJson(res, 400, { code: 4001, error: '需求描述至少需要 6 个字符' });
    return;
  }
  const agentId = String(body.agent_id || 'nova').trim() || 'nova';
  const model = String(body.model || '').trim();

  if (!(await canUserAccessAgentWithRbac(authCtx.accountId, agentId))) {
    sendJson(res, 403, { code: 4031, error: '当前账号无权使用所选智能体' });
    return;
  }
  if (model && !(await canUserUseModel(authCtx.accountId, model))) {
    sendJson(res, 403, { code: 4032, error: '当前角色无权使用所选模型' });
    return;
  }
  // `__new__` (or an omitted id) means "start a fresh conversation for this
  // project", which is the default in the project center. An explicit id reuses
  // an existing conversation and inherits its context.
  const requestedSessionId = String(body.session_id || '').trim();
  let createSessionId = '';
  if (!requestedSessionId || requestedSessionId === '__new__') {
    // 新会话直接用项目名做标题，避免会话列表里出现一条「未命名」。
    const created = await createSessionRecord({ accountId: authCtx.accountId, agentId, title: name });
    createSessionId = created.id;
  } else {
    const resolved = await resolveSession({
      accountId: authCtx.accountId,
      agentId,
      requested: requestedSessionId,
    }).catch(() => null);
    if (!resolved) {
      sendJson(res, 409, { code: 4092, error: '会话不可用或已归档，请换一个会话' });
      return;
    }
    createSessionId = resolved.id;
  }
  if (isAgentSessionBusy(authCtx.accountId, agentId, createSessionId)) {
    const act = getAgentSessionActivity(authCtx.accountId, agentId, createSessionId);
    sendJson(res, 409, {
      code: 4091,
      error: `所选会话正在工作中（${act?.label || '正在处理任务'}），请等待其完成或切换其他空闲会话后再提交创作`,
    });
    return;
  }
  publishAgentActivity(authCtx.accountId, agentId, 'thinking', { sessionId: createSessionId });

  const kindLabel = kindMeta.shortLabel;
  const defaultTemplate = kindMeta.defaultTemplate;
  const datasetBrief = parsedDataset
    ? [
        `[数据文件] ${parsedDataset.sourceName} (格式=${parsedDataset.sourceFormat}, 行数=${parsedDataset.rowCount})`,
        savedDatasetPath ? `[数据路径] ${savedDatasetPath}` : '',
        `[字段结构] ${parsedDataset.columns.map((c) => `${c.name}(${c.type}${c.sum !== undefined ? `,sum=${c.sum},avg=${c.avg}` : ''})`).join('; ')}`,
        `[前5行样例] ${JSON.stringify(parsedDataset.previewRows.slice(0, 5))}`,
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const enrichedNotes = [
    body.notes?.trim() || '',
    `[项目形态] ${kindLabel} (kind=${kind}, template=${body.template_name || defaultTemplate})`,
    body.document_id ? `[关联需求文档ID] ${body.document_id}` : '',
    datasetBrief,
  ]
    .filter(Boolean)
    .join('\n');

  const requestContent = JSON.stringify({
    type: 'miniprogram_request',
    kind,
    name,
    prompt,
    notes: enrichedNotes,
    agent_id: agentId,
    session_id: createSessionId,
    task_type: 'create',
  });
  const savedMsg = await messageDB.createMessage({
    accountId: authCtx.accountId,
    agentId,
    sessionId: createSessionId,
    direction: 'inbound',
    contentType: 'miniprogram_request',
    content: requestContent,
  });
  await noteSessionActivity({ sessionId: createSessionId, direction: 'inbound', content: prompt });
  sendToClientByAccountId(authCtx.accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: agentId,
    session_id: createSessionId,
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
    prompt,
    notes: enrichedNotes,
    requestMessageId: savedMsg.id,
  });
  const dispatchedPrompt =
    kind === 'minigame'
      ? `[AI 小游戏创作任务] 请调用 loomcraft_miniprogram(action="create", kind="minigame") 创建并构建一个可流畅游玩的 HTML5 小游戏，复用内置 app/src/loom-game-sdk.js 接入排行榜与音效，完成后直接 build(auto_ready=true)。\n\n用户需求：${prompt}`
      : kind === 'dashboard'
        ? `[AI 可视化大屏创作任务] 请调用 loomcraft_miniprogram(action="create", kind="dashboard"${savedDatasetPath ? `, dataset_file_path="${savedDatasetPath}"` : ''}) 初始化 DataV 大屏基座，基于真实数据组合多种 ECharts 活图表，完成后直接 build(auto_ready=true)。\n\n用户需求：${prompt}`
        : kind === 'slides'
          ? `[AI 交互式演讲 PPT 创作任务] 请调用 loomcraft_miniprogram(action="create", kind="slides") 初始化 LoomSlides 交互式演讲基座；优先只编辑 app/src/data/slides.json 与 data/slides.json 编排 7~12 页高质量幻灯片（充分利用 cover / agenda / kpi-grid / chart-split / two-column / timeline / closing 版式、真实 ECharts 活图表数据与每页演讲备注 notes），保留内置满屏自适应引擎、PPTX 导出与专属通道单遥控独占锁协议（严禁改写 server/index.js 遥控锁或把 roomId 改回共享 main，严禁在 ?remote=1 演讲者遥控器界面塞入观众投票/表单等无关功能），完成后直接 build(auto_ready=true)。\n\n用户需求：${prompt}`
          : kind === 'scene3d'
            ? `[AI 3D 交互展厅 / 数字孪生创作任务] 请调用 loomcraft_miniprogram(action="create", kind="scene3d") 初始化 Loom3D Three.js WebGL 基座；重点定制 app/src/scene/buildScene.js 的 3D 几何建模、材质光效、动画与爆炸拆解部件，并同步更新 app/src/data/scene-config.json 与 data/scene-config.json 中的多相机视角预设与 3D 交互热点标注，完成后直接 build(auto_ready=true)。\n\n用户需求：${prompt}`
            : kind === 'promo'
              ? `[AI 动态宣传视频与营销海报创作任务] 请调用 loomcraft_miniprogram(action="create", kind="promo") 初始化 LoomMotion 确定性动效舞台基座；重点编排 app/src/data/storyboard.json 与 data/storyboard.json 中的动态分镜（hero / highlights / metrics / cta，含时间轴与字幕）及 9:16 营销海报亮点，可按需丰富 app/src/App.vue 动效视觉（务必保留 window.__renderAt / window.__setPromoMode / window.__promoMeta 以便一键导出 1080p MP4 与高清海报），完成后直接 build(auto_ready=true)。\n\n用户需求：${prompt}`
              : prompt;
  void dispatchMiniprogramCreateToAgent(authCtx.accountId, agentId, {
    name,
    prompt: dispatchedPrompt,
    notes: enrichedNotes,
    taskId: task.id,
    model: model || undefined,
    sessionId: createSessionId,
  }).catch((err) => logger.error(`dispatchMiniprogramCreateToAgent failed: ${err}`));

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'project.create_ai',
    targetType: kind,
    targetId: task.id,
    detail: { name, kind, agentId, model: model || null, documentId: body.document_id || null },
  });

  sendOk(res, {
    taskId: task.id,
    kind,
    taskType: task.taskType,
    status: 'creating',
    agentId,
    model: model || '',
    session_id: createSessionId,
  });
}

const REMIX_TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.json',
  '.html', '.htm', '.css', '.scss', '.less', '.md', '.txt', '.svg',
  '.yml', '.yaml', '.xml',
]);

const REMIX_SKIP_DIRS_ANY = new Set(['node_modules', '.git', '.vite', '.cache']);
const REMIX_SKIP_DIRS_ROOT = new Set(['node_modules', 'releases', 'renders', 'files', 'dist', '.git']);
const REMIX_SKIP_DATA_FILE_RE = /\.(db|db-wal|db-shm|sqlite|sqlite3|pid|log|tmp|lock)$/i;

function copyDirForRemix(
  srcDir: string,
  destDir: string,
  options: {
    sourceAppId: string;
    newAppId: string;
    sourceSlug: string;
    newSlug: string;
    isRoot?: boolean;
    inDataDir?: boolean;
  },
): void {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir);
  for (const name of entries) {
    if (name === '.DS_Store') continue;
    const srcPath = path.join(srcDir, name);
    const destPath = path.join(destDir, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(srcPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;

    if (stat.isDirectory()) {
      if (REMIX_SKIP_DIRS_ANY.has(name)) continue;
      if (options.isRoot && REMIX_SKIP_DIRS_ROOT.has(name)) continue;
      copyDirForRemix(srcPath, destPath, {
        ...options,
        isRoot: false,
        inDataDir: options.inDataDir || (Boolean(options.isRoot) && name === 'data'),
      });
      continue;
    }

    if (!stat.isFile()) continue;
    if (options.inDataDir && REMIX_SKIP_DATA_FILE_RE.test(name)) continue;

    const ext = path.extname(name).toLowerCase();
    if (REMIX_TEXT_EXTS.has(ext) && stat.size <= 8 * 1024 * 1024) {
      let text = fs.readFileSync(srcPath, 'utf8');
      if (text.includes(options.sourceAppId)) {
        text = text.split(options.sourceAppId).join(options.newAppId);
      }
      if (name === 'package.json' && options.sourceSlug && text.includes(options.sourceSlug)) {
        text = text.split(options.sourceSlug).join(options.newSlug);
      }
      fs.writeFileSync(destPath, text, 'utf8');
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * POST /api/projects/:appId/remix
 * Deep-clones an accessible showcase/public project into a brand-new independent project owned by the
 * current user (with rewritten appId references and isolated runtime data), then hands off the new
 * project ID to the user's own agent in Studio for immediate continuation/modification.
 */
export async function handleProjectRemix(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (!(await hasPermission(authCtx.accountId, 'project:create'))) {
    sendJson(res, 403, { code: 4030, error: '当前角色无创建项目权限，无法复刻做同款' });
    return;
  }

  const sourceAppId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  if (!sourceAppId) {
    sendJson(res, 400, { code: 4001, error: 'Missing source appId' });
    return;
  }
  const sourceProject = await miniprogramDB.getMiniprogramByAppId(sourceAppId);
  if (!sourceProject) {
    sendJson(res, 404, { code: 4004, error: `源项目不存在：${sourceAppId}` });
    return;
  }

  const access = await checkProjectRuntimeAccess(sourceProject, req, parsedUrl, ctx);
  if (!access.allowed) {
    sendJson(res, 403, { code: 4030, error: '无权复刻该项目' });
    return;
  }

  const body = await parseBody<{
    name?: string;
    prompt?: string;
    notes?: string;
    agent_id?: string;
    model?: string;
  }>(req);

  let resolvedAgentId = String(body.agent_id || '').trim();
  if (resolvedAgentId) {
    if (!(await canUserAccessAgentWithRbac(authCtx.accountId, resolvedAgentId))) {
      sendJson(res, 403, { code: 4031, error: '当前账号无权使用所选智能体，请选择您自己的智能体' });
      return;
    }
  } else {
    if (authCtx.accountId === 'root' && (await canUserAccessAgentWithRbac('root', 'nova'))) {
      resolvedAgentId = 'nova';
    } else {
      const profile = await platformDB.getUserProfile(authCtx.accountId);
      const ensured = await ensureBuiltInAgentForUser({
        accountId: authCtx.accountId,
        username: profile?.username || authCtx.username,
        nickname: profile?.nickname || undefined,
      });
      resolvedAgentId = ensured.agentId;
    }
  }

  const model = String(body.model || '').trim();
  if (model && !(await canUserUseModel(authCtx.accountId, model))) {
    sendJson(res, 403, { code: 4032, error: '当前角色无权使用所选模型' });
    return;
  }

  if (isAgentSessionBusy(authCtx.accountId, resolvedAgentId)) {
    const act = getAgentSessionActivity(authCtx.accountId, resolvedAgentId);
    sendJson(res, 409, {
      code: 4091,
      error: `所选智能体会话正在工作中（${act?.label || '正在处理任务'}），请等待其完成或切换其他空闲智能体后再做同款`,
    });
    return;
  }

  const kindMeta = getProjectKindMeta(sourceProject.kind);
  const newAppId = `${kindMeta.idPrefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rawName = String(body.name || '').trim();
  const baseName = rawName || `${sourceProject.name}（同款）`;
  const finalName = baseName.slice(0, 64);
  const editPrompt = String(body.prompt || '').trim();
  const editNotes = String(body.notes || '').trim();

  const targetPaths = ensureProjectSkeleton(newAppId);
  const sourceSlug = sourceProject.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const newSlug = newAppId.replace(/[^a-z0-9-]/gi, '-').toLowerCase();

  try {
    copyDirForRemix(sourceProject.rootDir, targetPaths.rootDir, {
      sourceAppId: sourceProject.appId,
      newAppId,
      sourceSlug,
      newSlug,
      isRoot: true,
    });

    const sourceDistDir =
      sourceProject.publishStatus === 'published'
        ? resolvePublishedDistDir(sourceProject)
        : sourceProject.distDir;
    const effectiveSourceDist = fs.existsSync(path.join(sourceDistDir, 'index.html'))
      ? sourceDistDir
      : sourceProject.distDir;
    if (fs.existsSync(effectiveSourceDist)) {
      copyDirForRemix(effectiveSourceDist, targetPaths.distDir, {
        sourceAppId: sourceProject.appId,
        newAppId,
        sourceSlug,
        newSlug,
        isRoot: false,
      });
    }
  } catch (err: any) {
    try {
      fs.rmSync(targetPaths.rootDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
    logger.error(`handleProjectRemix copy failed (${sourceAppId} -> ${newAppId}): ${err}`);
    sendJson(res, 500, { code: 5001, error: `复制项目文件失败：${err?.message || String(err)}` });
    return;
  }

  const hasDist = fs.existsSync(path.join(targetPaths.distDir, 'index.html'));
  const hasEditPrompt = editPrompt.length >= 2;
  const routePrefix = routePrefixForKind(sourceProject.kind);

  const created = await miniprogramDB.createMiniprogram({
    appId: newAppId,
    accountId: authCtx.accountId,
    agentId: resolvedAgentId,
    kind: sourceProject.kind,
    name: finalName,
    summary: sourceProject.summary || `复刻自「${sourceProject.name}」的独立${kindMeta.label}`,
    description: sourceProject.description || '',
    category: sourceProject.category || '',
    tags: [...(sourceProject.tags || [])],
    status: hasEditPrompt ? 'creating' : (hasDist ? 'ready' : 'creating'),
    publishStatus: 'unpublished',
    visibility: 'private',
    runtimeConfig: {
      ...(sourceProject.runtimeConfig || {}),
      remixedFromAppId: sourceProject.appId,
      remixedFromName: sourceProject.name,
      remixedAt: Date.now(),
    },
    rootDir: targetPaths.rootDir,
    appDir: targetPaths.appDir,
    dataDir: targetPaths.dataDir,
    distDir: targetPaths.distDir,
    publicPath: `${routePrefix}/${newAppId}/`,
    publicUrl: `${routePrefix}/${newAppId}/`,
    techStack: sourceProject.techStack || 'node+vue+sqlite',
    templateName: sourceProject.templateName || 'base',
    coverUrl: sourceProject.coverUrl || '',
  });

  sendToClientByAccountId(authCtx.accountId, {
    type: 'miniprogram_created',
    app_id: newAppId,
    agent_id: resolvedAgentId,
    name: finalName,
    kind: sourceProject.kind,
    summary: created.summary,
  });

  // 做同款独立开一条会话：复刻项目的改造需求不应混进智能体上次的对话，
  // 也让前端能拿着 session_id 精准跳转（与「新建项目」保持一致）。
  // 标题直接取新项目名，否则会话列表里只会显示一条「未命名」。
  const remixSession =
    (await createSessionRecord({
      accountId: authCtx.accountId,
      agentId: resolvedAgentId,
      title: finalName,
      projectId: newAppId,
    }).catch(() => null)) ??
    // 兜底：建会话失败时退回最近活跃会话，至少不丢派发。
    (await resolveSession({ accountId: authCtx.accountId, agentId: resolvedAgentId, requested: '' }).catch(() => null));
  const remixSessionId = remixSession?.id || '';
  if (remixSessionId) await miniprogramDB.setProjectAgentSession(newAppId, remixSessionId);
  publishAgentActivity(authCtx.accountId, resolvedAgentId, 'thinking', { sessionId: remixSessionId || undefined });

  if (hasEditPrompt) {
    const fullPrompt = [
      `本项目（app_id: ${newAppId}）是从发现广场作品「${sourceProject.name}」复刻而来的全新独立项目，源码与数据目录已完全独立。`,
      `请基于当前项目 ${newAppId} 执行以下二次创作修改需求：`,
      editPrompt,
    ].join('\n');

    const msgContent = JSON.stringify({
      type: 'miniprogram_edit_request',
      app_id: newAppId,
      name: finalName,
      kind: sourceProject.kind,
      remixed_from_app_id: sourceProject.appId,
      remixed_from_name: sourceProject.name,
      prompt: editPrompt,
      notes: editNotes,
      agent_id: resolvedAgentId,
      session_id: remixSessionId,
      model: model || undefined,
      task_type: 'update',
    });
    const savedMsg = await messageDB.createMessage({
      accountId: authCtx.accountId,
      agentId: resolvedAgentId,
      sessionId: remixSessionId,
      direction: 'inbound',
      contentType: 'miniprogram_edit_request',
      content: msgContent,
    });
    await noteSessionActivity({ sessionId: remixSessionId, direction: 'inbound', content: editPrompt });
    sendToClientByAccountId(authCtx.accountId, {
      type: 'message',
      id: savedMsg.id,
      agent_id: resolvedAgentId,
      session_id: remixSessionId,
      direction: 'inbound',
      contentType: 'miniprogram_edit_request',
      content: savedMsg.content,
      app_id: newAppId,
      read: savedMsg.read,
      timestamp: savedMsg.createdAt,
    });
    const task = await miniprogramDB.createMiniprogramTask({
      appId: newAppId,
      accountId: authCtx.accountId,
      agentId: resolvedAgentId,
      taskType: 'update',
      status: 'pending',
      prompt: editPrompt,
      notes: editNotes,
      requestMessageId: savedMsg.id,
    });
    void dispatchMiniprogramEditToAgent(authCtx.accountId, newAppId, resolvedAgentId, {
      prompt: fullPrompt,
      notes: editNotes,
      taskId: task.id,
      model: model || undefined,
      sessionId: remixSessionId,
    }).catch((err) => logger.error(`handleProjectRemix dispatchEdit failed: ${err}`));
  } else {
    const msgContent = JSON.stringify({
      type: 'miniprogram_context_request',
      app_id: newAppId,
      name: finalName,
      kind: sourceProject.kind,
      summary: created.summary,
      remixed_from_app_id: sourceProject.appId,
      remixed_from_name: sourceProject.name,
      agent_id: resolvedAgentId,
      session_id: remixSessionId,
      model: model || undefined,
    });
    const savedMsg = await messageDB.createMessage({
      accountId: authCtx.accountId,
      agentId: resolvedAgentId,
      sessionId: remixSessionId,
      direction: 'inbound',
      contentType: 'miniprogram_context_request',
      content: msgContent,
    });
    // 与新建/追改两个入口一致：记一次会话活动，既推进排序也在标题为空时兜底命名。
    await noteSessionActivity({ sessionId: remixSessionId, direction: 'inbound', content: finalName });
    sendToClientByAccountId(authCtx.accountId, {
      type: 'message',
      id: savedMsg.id,
      agent_id: resolvedAgentId,
      session_id: remixSessionId,
      direction: 'inbound',
      contentType: 'miniprogram_context_request',
      content: savedMsg.content,
      app_id: newAppId,
      read: savedMsg.read,
      timestamp: savedMsg.createdAt,
    });
    void dispatchMiniprogramContextToAgent(authCtx.accountId, newAppId, resolvedAgentId, {
      title: finalName,
      summary: created.summary,
      kind: sourceProject.kind,
      model: model || undefined,
      // 少了这个 id，上下文回合会跑到智能体的「当前活跃会话」里，
      // 回复既不在复刻会话中，也会以 session_id=NULL 落库后刷新即消失。
      sessionId: remixSessionId,
      remixedFromAppId: sourceProject.appId,
      remixedFromName: sourceProject.name,
    }).catch((err) => logger.error(`handleProjectRemix dispatchContext failed: ${err}`));
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'project.remix',
    targetType: sourceProject.kind,
    targetId: newAppId,
    detail: {
      sourceAppId: sourceProject.appId,
      sourceName: sourceProject.name,
      newName: finalName,
      agentId: resolvedAgentId,
      dispatchedMode: hasEditPrompt ? 'edit' : 'context',
    },
  });

  const ownerProfile = await platformDB.getUserProfile(authCtx.accountId);
  sendOk(res, {
    project: formatProjectItem(created, {
      accessLevel: 'manage',
      ownerName: ownerProfile?.nickname || ownerProfile?.username || authCtx.username,
    }),
    app_id: newAppId,
    agent_id: resolvedAgentId,
    model: model || undefined,
    session_id: remixSessionId,
    dispatched_mode: hasEditPrompt ? 'edit' : 'context',
  });
}

// ============ Project Detail, Meta, Validation ============

export async function handleProjectGet(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const accessLevel = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  const canReview = await hasPermission(authCtx.accountId, 'project:review');
  if (!accessLevel && !canReview && project.visibility !== 'public') {
    sendJson(res, 403, { code: 4030, error: 'Not authorized' });
    return;
  }

  // 授权只给「访问」：被授权者能看作品本身，但看不到授权名单、作者的改版需求
  // （tasks 里存着 prompt 与 notes）以及构建校验细节。审核员需要这些来判断能否上线。
  const canManage = accessLevel === 'manage';
  const [acl, releases, tasks, accessRequests, ownerProfile, leaderboard] = await Promise.all([
    canManage ? platformDB.listProjectAcl(appId) : Promise.resolve([]),
    miniprogramDB.listMiniprogramReleases(appId),
    canManage ? miniprogramDB.queryMiniprogramTasks('', appId) : Promise.resolve([]),
    canManage || canReview ? platformDB.listProjectAccessRequests(appId) : Promise.resolve([]),
    platformDB.getUserProfile(project.accountId),
    project.kind === 'minigame' ? miniprogramDB.listMinigameLeaderboard(appId, 10) : Promise.resolve([]),
  ]);

  let validation = null;
  if (canManage || canReview) {
    try {
      validation = validateMiniprogramProject(appId, project.kind);
    } catch {
      validation = null;
    }
  }

  sendOk(res, {
    project: formatProjectItem(project, {
      accessLevel: accessLevel || (project.visibility === 'public' ? 'public' : null),
      ownerName: ownerProfile?.nickname || ownerProfile?.username || project.accountId,
      aclCount: acl.length,
    }),
    acl,
    releases,
    tasks: tasks.slice(0, 30),
    accessRequests,
    validation,
    leaderboard,
  });
}

export async function handleProjectUpdateMeta(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: '无权编辑此项目' });
    return;
  }

  const body = await parseBody<{
    name?: string;
    summary?: string;
    description?: string;
    kind?: miniprogramDB.ProjectKind;
    category?: string;
    tags?: string[];
    cover_url?: string;
    icon_url?: string;
    runtime_config?: Record<string, unknown>;
  }>(req);

  // 形态类型（kind）决定路由前缀、构建产物结构与智能体工具链的品类，**创建后固定**。
  // 改它会让已有工程结构与品类对不上（例如 3D 展厅工程被标成演讲 PPT），构建直接坏掉，
  // 而且线上地址、快照目录、封面尺寸都跟着变。这里显式拒绝而不是静默忽略——
  // 静默忽略会让调用方以为改成功了。
  if (body.kind !== undefined && body.kind !== null && String(body.kind) !== '') {
    const incomingKind = isProjectKind(body.kind) ? body.kind : null;
    if (incomingKind !== project.kind) {
      sendJson(res, 400, {
        code: 4003,
        error: `形态类型创建后不可修改（当前：${project.kind}），需要换品类请新建作品`,
      });
      return;
    }
  }

  const updated = await miniprogramDB.updateMiniprogram(appId, {
    name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined,
    summary: typeof body.summary === 'string' ? body.summary.trim() : undefined,
    description: typeof body.description === 'string' ? body.description.trim() : undefined,
    category: typeof body.category === 'string' ? body.category.trim() : undefined,
    tags: Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean) : undefined,
    coverUrl: typeof body.cover_url === 'string' ? body.cover_url.trim() : undefined,
    iconUrl: typeof body.icon_url === 'string' ? body.icon_url.trim() : undefined,
    runtimeConfig: body.runtime_config && typeof body.runtime_config === 'object' ? body.runtime_config : undefined,
  });

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'project.update_meta',
    targetType: updated!.kind,
    targetId: appId,
    detail: { name: updated!.name, kind: updated!.kind },
  });

  sendOk(res, { project: formatProjectItem(updated!, { accessLevel: level }) });
}

// ============ Publish / Review / Unpublish / Rollback ============

export async function handleProjectPublish(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: '无权发布此项目' });
    return;
  }

  const body = await parseBody<{
    changelog?: string;
    visibility?: miniprogramDB.ProjectVisibility;
    passcode?: string;
    direct?: boolean;
  }>(req);

  const distIndex = path.join(project.distDir, 'index.html');
  if (!fs.existsSync(distIndex)) {
    sendJson(res, 400, { code: 4002, error: '尚未生成构建产物 dist/index.html，请先构建项目' });
    return;
  }

  const validation = validateMiniprogramProject(appId, project.kind);
  const canDirectPublish = await hasPermission(authCtx.accountId, 'project:publish_direct');
  const shouldDirectPublish = Boolean(body.direct && canDirectPublish);
  const nextVersion = await miniprogramDB.getNextReleaseVersion(appId);

  // 放开可见性（public / passcode）是把作品推向不特定的人，必须过审核：
  // 不直接写项目，而是挂在本次发布记录上，审核通过时由 handleProjectReview 落库。
  // 收紧（→ private / authorized）随时生效——收窄不会扩大暴露面，不该被审核卡住。
  const requestedVisibility =
    body.visibility === 'public' || body.visibility === 'passcode' ? body.visibility : '';
  const widenNeedsReview = Boolean(requestedVisibility) && !shouldDirectPublish;

  let snapshotDir = '';
  try {
    snapshotDir = createReleaseSnapshot(appId, nextVersion);
  } catch (err: any) {
    sendJson(res, 400, { code: 4002, error: err?.message || '快照生成失败' });
    return;
  }

  const release = await miniprogramDB.createMiniprogramRelease({
    appId,
    version: nextVersion,
    changelog: (body.changelog || `发布版本 v${nextVersion}`).trim(),
    snapshotDir,
    validationReport: validation as unknown as Record<string, unknown>,
    status: shouldDirectPublish ? 'approved' : 'pending',
    submittedBy: authCtx.accountId,
    reviewedBy: shouldDirectPublish ? authCtx.accountId : '',
    reviewNote: shouldDirectPublish ? '管理员直接发布' : '',
    requestedVisibility: widenNeedsReview ? requestedVisibility : '',
  });

  const updates: miniprogramDB.UpdateMiniprogramParams = {
    publishStatus: shouldDirectPublish ? 'published' : 'pending_review',
    status: 'ready',
  };
  if (shouldDirectPublish) {
    updates.publishedVersion = nextVersion;
  }
  // 直接发布（管理员）与收紧动作立即生效；放开且需审核时，等审核通过再落库。
  if (body.visibility && !widenNeedsReview) {
    updates.visibility = body.visibility;
  }
  if (body.visibility === 'passcode' && !widenNeedsReview && body.passcode && body.passcode.trim()) {
    updates.passcodeHash = hashPasscode(body.passcode);
  }

  const updated = await miniprogramDB.updateMiniprogram(appId, updates);
  // 授权名单只走 PUT /acl（作者或管理员，且按角色授权仅管理员），发布接口不再接受 ACL——
  // 否则「能提交发布」就等于「能改授权」，是一条自提权路径。

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: shouldDirectPublish ? 'project.publish_direct' : 'project.publish_submit',
    targetType: project.kind,
    targetId: appId,
    detail: {
      version: nextVersion,
      visibility: updated!.visibility,
      // 放开可见性的申请挂在这一版上，审核通过才生效
      requestedVisibility: widenNeedsReview ? requestedVisibility : '',
    },
  });

  scheduleProjectCoverCapture(appId, {
    force: true,
    reason: shouldDirectPublish ? 'publish_direct' : 'publish_submit',
  });

  sendOk(res, {
    project: formatProjectItem(updated!, { accessLevel: level }),
    release,
    validation,
  });
}

export async function handleProjectReview(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  if (!(await hasPermission(authCtx.accountId, 'project:review'))) {
    sendJson(res, 403, { code: 4030, error: '当前角色无审核发布权限' });
    return;
  }

  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const body = await parseBody<{
    release_id?: string;
    decision?: 'approve' | 'reject';
    review_note?: string;
  }>(req);

  const releases = await miniprogramDB.listMiniprogramReleases(appId);
  const targetRelease = body.release_id
    ? releases.find((r) => r.id === body.release_id)
    : releases.find((r) => r.status === 'pending') || releases[0];

  if (!targetRelease) {
    sendJson(res, 404, { code: 4004, error: '未找到待审核的发布版本' });
    return;
  }

  const decision = body.decision === 'reject' ? 'rejected' : 'approved';
  const updatedRelease = await miniprogramDB.updateMiniprogramRelease(targetRelease.id, {
    status: decision,
    reviewedBy: authCtx.accountId,
    reviewNote: (body.review_note || '').trim(),
  });

  // 通过时把作者申请的可见性落到项目上（驳回则丢弃，作品维持原状）。
  const approvedVisibility = decision === 'approved' ? targetRelease.requestedVisibility : '';
  const updates: miniprogramDB.UpdateMiniprogramParams = {
    publishStatus: decision === 'approved' ? 'published' : 'rejected',
    publishedVersion: decision === 'approved' ? targetRelease.version : project.publishedVersion,
  };
  if (approvedVisibility === 'public' || approvedVisibility === 'passcode') {
    updates.visibility = approvedVisibility;
  }
  const updatedProject = await miniprogramDB.updateMiniprogram(appId, updates);

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: decision === 'approved' ? 'project.review_approve' : 'project.review_reject',
    targetType: project.kind,
    targetId: appId,
    detail: {
      version: targetRelease.version,
      reviewNote: body.review_note || '',
      appliedVisibility: approvedVisibility || null,
    },
  });

  if (decision === 'approved') {
    scheduleProjectCoverCapture(appId, { force: true, reason: 'review_approve' });
  }

  sendOk(res, {
    project: formatProjectItem(updatedProject!),
    release: updatedRelease,
  });
}

export async function handleProjectUnpublish(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  const canReview = await hasPermission(authCtx.accountId, 'project:review');
  if (level !== 'manage' && !canReview) {
    sendJson(res, 403, { code: 4030, error: '无权下架此项目' });
    return;
  }

  const updated = await miniprogramDB.updateMiniprogram(appId, { publishStatus: 'unpublished' });
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'project.unpublish',
    targetType: project.kind,
    targetId: appId,
  });
  sendOk(res, { project: formatProjectItem(updated!, { accessLevel: level }) });
}

export async function handleProjectRollback(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: '仅项目管理员可执行版本回滚' });
    return;
  }

  const body = await parseBody<{ version?: number }>(req);
  const version = Number(body.version || 0);
  const targetRelease = await miniprogramDB.getReleaseByVersion(appId, version);
  if (!targetRelease) {
    sendJson(res, 404, { code: 4004, error: `未找到版本 v${version}` });
    return;
  }

  const updated = await miniprogramDB.updateMiniprogram(appId, {
    publishStatus: 'published',
    publishedVersion: version,
  });

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'project.rollback',
    targetType: project.kind,
    targetId: appId,
    detail: { version },
  });

  scheduleProjectCoverCapture(appId, { force: true, reason: 'rollback' });

  sendOk(res, { project: formatProjectItem(updated!, { accessLevel: level }), version });
}

// ============ Project ACL & Role Authorization ============

export async function handleProjectAclGet(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: '无权查看授权配置' });
    return;
  }
  const [acl, requests] = await Promise.all([
    platformDB.listProjectAcl(appId),
    platformDB.listProjectAccessRequests(appId),
  ]);
  sendOk(res, {
    appId,
    visibility: project.visibility,
    hasPasscode: Boolean(project.passcodeHash),
    acl,
    requests,
  });
}

export async function handleProjectAclUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: '仅项目作者或管理员可修改访问策略与授权' });
    return;
  }
  const isAdmin = await isProjectAdmin(authCtx.accountId);

  const body = await parseBody<{
    visibility?: miniprogramDB.ProjectVisibility;
    passcode?: string;
    entries?: Array<{
      subjectType: platformDB.AclSubjectType;
      subjectId: string;
      accessLevel?: platformDB.ProjectAccessLevel;
    }>;
  }>(req);

  const entries = Array.isArray(body.entries) ? body.entries : null;
  if (entries) {
    // 按角色批量授权是平台治理动作：一次授权会影响角色下所有成员，且成员后续变动
    // 会自动继承——只允许管理员做。作者只能点名授权到具体账号。
    if (!isAdmin && entries.some((entry) => entry.subjectType === 'role')) {
      sendJson(res, 403, {
        code: 4030,
        error: '按角色批量授权仅管理员可用，请改为按账号授权',
      });
      return;
    }
  }

  const updates: miniprogramDB.UpdateMiniprogramParams = {};
  if (body.visibility) {
    // 放开可见性（公开/口令）等于把作品推向不特定的人，必须过审核：
    // 非管理员在授权面板里只能收紧或维持，放开请走「提交发布」并等审核通过。
    const widening = body.visibility === 'public' || body.visibility === 'passcode';
    const alreadyWide = project.visibility === 'public' || project.visibility === 'passcode';
    if (widening && !alreadyWide && !isAdmin) {
      sendJson(res, 403, {
        code: 4030,
        error: '公开访问需提交发布审核，通过后生效；管理员可直接设置',
      });
      return;
    }
    updates.visibility = body.visibility;
  }
  if (body.visibility === 'passcode' && body.passcode && body.passcode.trim()) {
    updates.passcodeHash = hashPasscode(body.passcode);
  }
  const updated = Object.keys(updates).length > 0
    ? await miniprogramDB.updateMiniprogram(appId, updates)
    : project;

  const acl = entries
    ? await platformDB.replaceProjectAcl(appId, entries, authCtx.accountId)
    : await platformDB.listProjectAcl(appId);

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'project.update_acl',
    targetType: project.kind,
    targetId: appId,
    detail: {
      visibility: updated!.visibility,
      aclCount: acl.length,
      actorIsAdmin: isAdmin,
      // 授权名单要能事后还原：写清「给了谁」，角色授权写清「给了哪个角色」
      entries: entries?.map((entry) => `${entry.subjectType}:${entry.subjectId}`) ?? null,
    },
  });

  sendOk(res, {
    appId,
    visibility: updated!.visibility,
    hasPasscode: Boolean(updated!.passcodeHash),
    acl,
  });
}

export async function handleProjectAccessRequest(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  if (!viewer) {
    sendJson(res, 401, { code: 4010, error: '请先登录后再申请访问权限' });
    return;
  }
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: '项目不存在' });
    return;
  }
  const body = await parseBody<{ reason?: string }>(req);
  const record = await platformDB.createProjectAccessRequest({
    appId,
    accountId: viewer.accountId,
    reason: body.reason || '申请体验该项目',
  });
  sendOk(res, record);
}

export async function handleProjectAccessRequestDecide(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const parts = parsedUrl.pathname.split('/');
  const appId = decodeURIComponent(parts[3] || '');
  const requestId = decodeURIComponent(parts[5] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: '项目不存在' });
    return;
  }
  const level = await getUserProjectAccessLevel(authCtx.accountId, appId, project.accountId);
  if (level !== 'manage') {
    sendJson(res, 403, { code: 4030, error: '无权审批权限申请' });
    return;
  }
  const body = await parseBody<{ decision?: 'approved' | 'rejected' }>(req);
  const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
  const updated = await platformDB.decideProjectAccessRequest(requestId, decision, authCtx.accountId);
  if (!updated) {
    sendJson(res, 404, { code: 4004, error: '申请记录不存在' });
    return;
  }
  sendOk(res, updated);
}

export async function handleProjectUnlockPasscode(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
): Promise<void> {
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: '项目不存在' });
    return;
  }
  const body = await parseBody<{ passcode?: string }>(req);
  const inputHash = hashPasscode(String(body.passcode || ''));
  if (!project.passcodeHash || inputHash !== project.passcodeHash) {
    sendJson(res, 403, { code: 4032, error: '访问口令不正确' });
    return;
  }
  const routePrefix = routePrefixForKind(project.kind);
  res.setHeader(
    'Set-Cookie',
    `loomcraft_pass_${appId}=${inputHash}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`,
  );
  sendOk(res, { unlocked: true, redirectUrl: `${routePrefix}/${appId}/` });
}

// ============ Runtime Static Serving with Full RBAC / Visibility Gate ============

export async function handleProjectRuntimePublic(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
  options: { routeKind: miniprogramDB.ProjectKind; isPreview?: boolean },
): Promise<void> {
  const basePrefix = options.isPreview
    ? `/preview/${options.routeKind}/`
    : `${getProjectKindMeta(options.routeKind).routePrefix}/`;

  const rest = parsedUrl.pathname.slice(basePrefix.length);
  const appId = rest.split('/')[0] || '';
  if (!appId) {
    sendBrandHtml(res, 404, '未找到应用', '请检查访问路径是否正确。');
    return;
  }

  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendBrandHtml(res, 404, '项目不存在', `未找到 ID 为 ${appId} 的小程序或小游戏。`);
    return;
  }

  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  const accessLevel = viewer
    ? await getUserProjectAccessLevel(viewer.accountId, appId, project.accountId)
    : null;
  const canReview = viewer ? await hasPermission(viewer.accountId, 'project:review') : false;

  if (options.isPreview) {
    if (!viewer) {
      sendLoginRequiredGateHtml(res, project, parsedUrl.pathname);
      return;
    }
    if (!accessLevel && !canReview) {
      sendAccessDeniedGateHtml(res, project, viewer, '开发预览版仅对创建者、协作者及审核员开放。', parsedUrl.pathname);
      return;
    }
  } else {
    if (project.publishStatus !== 'published') {
      // Owner or reviewer can still check status hint
      sendBrandHtml(
        res,
        403,
        `${project.name} 暂未发布上线`,
        project.publishStatus === 'pending_review'
          ? '该作品正在发布审核队列中，审核通过后即可访问。'
          : '该作品当前处于草稿或下架状态，请联系创作者发布后再试。',
      );
      return;
    }

    if (project.visibility === 'private') {
      if (!viewer) {
        sendLoginRequiredGateHtml(res, project, parsedUrl.pathname);
        return;
      }
      if (!accessLevel) {
        sendAccessDeniedGateHtml(res, project, viewer, '该作品当前设为私有，仅创建者与授权管理员可访问。', parsedUrl.pathname);
        return;
      }
    } else if (project.visibility === 'authorized') {
      if (!viewer) {
        sendLoginRequiredGateHtml(res, project, parsedUrl.pathname);
        return;
      }
      if (!accessLevel) {
        sendAccessDeniedGateHtml(res, project, viewer, '该作品启用了「角色/成员授权访问」，您当前所属角色尚未获得访问授权。', parsedUrl.pathname);
        return;
      }
    } else if (project.visibility === 'passcode') {
      if (!accessLevel) {
        const cookies = parseCookies(req);
        if (!project.passcodeHash || cookies[`loomcraft_pass_${appId}`] !== project.passcodeHash) {
          sendPasscodeGateHtml(res, project);
          return;
        }
      }
    }
  }

  // Persist _token query into browser cookie if provided so sub-resources & APIs inherit viewer auth
  const queryToken = parsedUrl.searchParams.get('_token');
  const setCookies: string[] = [];
  if (queryToken && verifyAuthToken(queryToken)) {
    setCookies.push(`loomcraft_auth_token=${encodeURIComponent(queryToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
  }

  issueMiniprogramSessionCookie(res, appId);
  if (setCookies.length > 0) {
    const existingCookie = res.getHeader('Set-Cookie');
    const merged = Array.isArray(existingCookie)
      ? [...existingCookie.map(String), ...setCookies]
      : existingCookie
        ? [String(existingCookie), ...setCookies]
        : setCookies;
    res.setHeader('Set-Cookie', merged);
  }

  const canonicalRoot = `${basePrefix}${appId}`;
  if (parsedUrl.pathname === canonicalRoot) {
    const qs = parsedUrl.searchParams.toString();
    res.writeHead(302, { Location: `${canonicalRoot}/${qs ? `?${qs}` : ''}` });
    res.end();
    return;
  }

  const distBase = options.isPreview ? project.distDir : resolvePublishedDistDir(project);
  const relative = parsedUrl.pathname.slice(canonicalRoot.length) || '/';
  const isEntry = relative === '/' || relative === '/index.html';
  const targetFile = isEntry
    ? path.join(distBase, 'index.html')
    : path.join(distBase, relative.replace(/^\/+/, ''));

  const safePrefix = path.resolve(distBase);
  const safeFile = path.resolve(targetFile);
  if (safeFile !== safePrefix && !safeFile.startsWith(`${safePrefix}${path.sep}`)) {
    sendBrandHtml(res, 403, '禁止访问', '非法的文件路径。');
    return;
  }
  if (!fs.existsSync(safeFile) || !fs.statSync(safeFile).isFile()) {
    // SPA history fallback if file missing and no extension
    const fallbackIndex = path.join(distBase, 'index.html');
    if (!path.extname(relative) && fs.existsSync(fallbackIndex)) {
      if (sendStaticAsset(req, res, fallbackIndex, {
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'no-cache',
      })) return;
    }
    sendBrandHtml(res, 404, '构建产物缺失', '请先在项目管理中执行构建后再访问。');
    return;
  }

  const isInternalCapture = req.headers['x-loomcraft-cover-capture'] === '1';
  if (isEntry && !options.isPreview && !isInternalCapture) {
    void miniprogramDB.incrementMiniprogramViewCount(appId);
  }

  // 入口 HTML 决定了页面加载哪一份 JS，必须每次回源校验。
  // 它一旦被缓存，重新构建后的产物就进不了用户的浏览器：浏览器不会回服务器，
  // 继续跑旧 bundle，表现为「代码改了、作品页行为没变」。带 ETag 的条件请求
  // 在内容未变时只回 304，代价远小于一次全量传输。
  // Vite 产出的 /assets/* 文件名含内容 hash，URL 与内容一一对应，可以长期 immutable；
  // 其余文件（图片、音频、上传物）名字不带 hash，保留短 TTL 并靠 ETag 兜底。
  // 预览页 URL 带 _token，缓存范围必须是 private，不能让共享缓存留存带凭证的响应。
  const cacheScope = options.isPreview ? 'private' : 'public';
  const cacheControl = isEntry
    ? 'no-cache'
    : /^\/assets\/.+-[A-Za-z0-9_-]{8}\.(?:js|mjs|css)$/i.test(relative)
      ? `${cacheScope}, max-age=31536000, immutable`
      : `${cacheScope}, max-age=3600`;
  if (sendStaticAsset(req, res, safeFile, {
    contentType: getMimeTypeFromFileName(safeFile),
    cacheControl,
  })) return;
  sendBrandHtml(res, 404, '构建产物缺失', '请先在项目管理中执行构建后再访问。');
}

// ============ LoomGame Built-in SDK Endpoints ============

export async function handleMinigameSdk(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const parts = parsedUrl.pathname.split('/');
  const appId = decodeURIComponent(parts[3] || '');
  const sdkAction = parts[5] || '';
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: 'Game project not found' });
    return;
  }

  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  const viewerProfile = viewer ? await getUserAuthProfile(viewer.accountId) : null;
  const cookies = parseCookies(req);
  let guestId = cookies['loomcraft_guest_id'] || '';
  if (!viewer && !guestId) {
    guestId = `guest_${crypto.randomBytes(6).toString('hex')}`;
    res.setHeader('Set-Cookie', `loomcraft_guest_id=${guestId}; Path=/; SameSite=Lax; Max-Age=2592000`);
  }

  const playerId = viewerProfile?.accountId || guestId || 'guest_anon';
  const playerName = viewerProfile?.nickname || viewerProfile?.username || `游客${playerId.slice(-4)}`;
  const playerAvatar = viewerProfile?.avatarUrl || '';

  if (sdkAction === 'me' && req.method === 'GET') {
    sendOk(res, {
      isAuthenticated: Boolean(viewerProfile),
      playerId,
      playerName,
      playerAvatar,
      roles: viewerProfile?.roles || [],
    });
    return;
  }

  if (sdkAction === 'leaderboard') {
    if (req.method === 'GET') {
      const limit = parseInt(parsedUrl.searchParams.get('limit') || '20', 10);
      let items = await miniprogramDB.listMinigameLeaderboard(appId, limit);
      if (items.length === 0) {
        items = readLegacyGameLeaderboard(project, limit);
      }
      sendOk(res, { items });
      return;
    }
    if (req.method === 'POST') {
      const body = await parseBody<{ score?: number; player_name?: string; meta?: Record<string, unknown> }>(req);
      const score = Number(body.score ?? 0);
      if (!Number.isFinite(score) || score < 0) {
        sendJson(res, 400, { code: 4001, error: 'Invalid score' });
        return;
      }
      const saved = await miniprogramDB.submitMinigameScore({
        appId,
        playerId,
        playerName: viewerProfile ? playerName : (String(body.player_name || '').trim() || playerName),
        playerAvatar,
        score: Math.round(score),
        meta: body.meta,
      });
      sendOk(res, saved);
      return;
    }
  }

  if (sdkAction === 'save') {
    const slot = parsedUrl.searchParams.get('slot') || 'default';
    if (req.method === 'GET') {
      const saved = await miniprogramDB.loadMinigameCloudData(appId, playerId, slot);
      sendOk(res, { save: saved });
      return;
    }
    if (req.method === 'POST') {
      const body = await parseBody<{ slot?: string; payload?: Record<string, unknown> }>(req);
      const saved = await miniprogramDB.saveMinigameCloudData({
        appId,
        playerId,
        slot: body.slot || slot,
        payload: body.payload || {},
      });
      sendOk(res, { save: saved });
      return;
    }
  }

  sendJson(res, 404, { code: 4004, error: `Unknown LoomGame SDK endpoint: ${sdkAction}` });
}

function readLegacyGameLeaderboard(project: miniprogramDB.Miniprogram, limit: number): miniprogramDB.MinigameScoreRecord[] {
  const candidates = [
    path.join(project.dataDir, 'leaderboard.json'),
    path.join(project.dataDir, 'scores.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.items)
          ? raw.items
          : Array.isArray(raw?.entries)
            ? raw.entries
            : Array.isArray(raw?.leaderboard)
              ? raw.leaderboard
              : Array.isArray(raw?.scores)
                ? raw.scores
                : [];
      const normalized: miniprogramDB.MinigameScoreRecord[] = list
        .map((row: any, idx: number) => {
          const score = Number(row?.score ?? row?.bestScore ?? row?.points ?? row?.highScore ?? 0);
          const name = String(row?.playerName ?? row?.player_name ?? row?.name ?? row?.nickname ?? row?.player ?? `玩家${idx + 1}`).trim();
          const ts = Number(row?.updatedAt ?? row?.updated_at ?? row?.createdAt ?? row?.ts ?? Date.parse(row?.date || '') ?? Date.now()) || Date.now();
          return {
            id: `legacy_${project.appId}_${idx}`,
            appId: project.appId,
            playerId: String(row?.playerId ?? row?.id ?? `legacy_${idx}`),
            playerName: name || `玩家${idx + 1}`,
            playerAvatar: '',
            score: Number.isFinite(score) ? Math.round(score) : 0,
            meta: row && typeof row === 'object' ? row : {},
            createdAt: ts,
            updatedAt: ts,
          };
        })
        .filter((item: miniprogramDB.MinigameScoreRecord) => item.score > 0)
        .sort((a: miniprogramDB.MinigameScoreRecord, b: miniprogramDB.MinigameScoreRecord) => b.score - a.score)
        .slice(0, Math.min(100, Math.max(1, limit)));
      if (normalized.length > 0) return normalized;
    } catch {
      // ignore malformed legacy json
    }
  }
  return [];
}

// ============ Branded Gate Pages ============

function esc(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sendBrandHtml(res: http.ServerResponse, status: number, title: string, desc: string, extraBody = ''): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)} · 织机智造</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle at top, #1e293b 0%, #090d16 70%); color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; padding: 20px; }
    .card { width: 100%; max-width: 420px; padding: 32px 28px; border-radius: 22px; background: rgba(15, 23, 42, 0.84); border: 1px solid rgba(148, 163, 184, 0.2); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5); text-align: center; }
    .brand { display: inline-block; padding: 4px 12px; border-radius: 999px; font-size: 12px; color: #93c5fd; background: rgba(59, 130, 246, 0.16); border: 1px solid rgba(59, 130, 246, 0.35); margin-bottom: 14px; }
    h1 { margin: 0 0 10px; font-size: 22px; }
    p { margin: 0 0 20px; font-size: 14px; line-height: 1.6; color: #94a3b8; }
    .btn { display: inline-block; width: 100%; box-sizing: border-box; padding: 12px 18px; border-radius: 12px; border: none; font-size: 15px; font-weight: 600; color: #fff; text-decoration: none; background: linear-gradient(135deg, #4f46e5, #06b6d4); cursor: pointer; }
    .input { width: 100%; box-sizing: border-box; padding: 12px 14px; margin-bottom: 12px; border-radius: 12px; border: 1px solid rgba(148, 163, 184, 0.3); background: rgba(2, 6, 23, 0.7); color: #f8fafc; font-size: 15px; }
    .msg { margin-top: 12px; font-size: 13px; color: #38bdf8; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">织机智造 · AI 智能体创作平台</div>
    <h1>${esc(title)}</h1>
    <p>${esc(desc)}</p>
    ${extraBody}
  </div>
</body>
</html>`);
}

function sendLoginRequiredGateHtml(res: http.ServerResponse, project: miniprogramDB.Miniprogram, redirectPath: string): void {
  const loginUrl = `/web/#/login?redirect=${encodeURIComponent(redirectPath)}`;
  sendBrandHtml(
    res,
    401,
    `登录以访问「${project.name}」`,
    '该作品已开启身份与角色授权保护，请先登录您的织机智造账号。',
    `<a class="btn" href="${loginUrl}">前往登录并自动返回</a>`,
  );
}

function sendAccessDeniedGateHtml(
  res: http.ServerResponse,
  project: miniprogramDB.Miniprogram,
  viewer: { accountId: string; username: string } | null,
  reason: string,
  _redirectPath: string,
): void {
  const actionHtml = viewer
    ? `
      <input class="input" id="reasonInput" placeholder="填写申请理由（选填）" />
      <button class="btn" id="reqBtn">一键向管理员申请访问权限</button>
      <div class="msg" id="reqMsg"></div>
      <script>
        document.getElementById('reqBtn').onclick = async () => {
          const btn = document.getElementById('reqBtn');
          btn.disabled = true;
          try {
            const r = await fetch('/api/projects/${encodeURIComponent(project.appId)}/access-request', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reason: document.getElementById('reasonInput').value || '申请访问体验' })
            });
            const j = await r.json();
            document.getElementById('reqMsg').textContent = j.code === 0 ? '✅ 权限申请已提交，请等待管理员或创作者审批！' : (j.error || '申请失败');
          } catch {
            document.getElementById('reqMsg').textContent = '网络错误，请稍后重试';
          } finally { btn.disabled = false; }
        };
      </script>
    `
    : `<a class="btn" href="/web/#/login">登录账号</a>`;
  sendBrandHtml(res, 403, `无权访问「${project.name}」`, reason, actionHtml);
}

function sendPasscodeGateHtml(res: http.ServerResponse, project: miniprogramDB.Miniprogram): void {
  sendBrandHtml(
    res,
    401,
    `输入口令解锁「${project.name}」`,
    '该作品已设置口令保护，请输入创作者分享的访问口令。',
    `
      <input class="input" id="passInput" type="password" placeholder="请输入访问口令" />
      <button class="btn" id="unlockBtn">解锁进入</button>
      <div class="msg" id="passMsg"></div>
      <script>
        document.getElementById('unlockBtn').onclick = async () => {
          const code = document.getElementById('passInput').value;
          const r = await fetch('/api/projects/${encodeURIComponent(project.appId)}/unlock-passcode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passcode: code })
          });
          const j = await r.json();
          if (j.code === 0) {
            location.reload();
          } else {
            document.getElementById('passMsg').textContent = j.error || '口令错误';
          }
        };
      </script>
    `,
  );
}

function formatPromoRenderAsset(appId: string, meta: PromoRenderAssetMeta | null) {
  if (!meta) return null;
  const ver = meta.renderedAt || Date.now();
  const baseUrl = `/api/promo/${encodeURIComponent(appId)}/renders/${meta.kind}`;
  return {
    kind: meta.kind,
    file_name: meta.fileName,
    file_size: meta.fileSize,
    content_type: meta.contentType,
    width: meta.width,
    height: meta.height,
    duration_sec: meta.durationSec,
    rendered_at: meta.renderedAt,
    url: `${baseUrl}?v=${ver}`,
    download_url: `${baseUrl}?download=1&v=${ver}`,
  };
}

/**
 * GET /api/promo/:appId/renders
 * Lists pre-rendered project-local video/poster artifacts and whether the current viewer is the author.
 */
export async function handlePromoRendersList(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  if (!appId) {
    sendJson(res, 400, { code: 4001, error: 'Missing appId' });
    return;
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const access = await checkProjectRuntimeAccess(project, req, parsedUrl, ctx);
  if (!access.allowed) {
    sendJson(res, access.status || 403, {
      code: access.status === 401 ? 4010 : 4030,
      error: access.error || 'Not authorized',
    });
    return;
  }

  const manifest = readPromoRendersManifest(project);
  sendOk(res, {
    app_id: appId,
    can_manage: access.isOwner,
    video: formatPromoRenderAsset(appId, manifest.video),
    poster: formatPromoRenderAsset(appId, manifest.poster),
  });
}

/**
 * GET /api/promo/:appId/renders/:asset  (asset = 'video' | 'poster')
 * Streams the author's pre-rendered project-local MP4 or PNG directly to authorized viewers / public visitors.
 */
export async function handlePromoRenderAssetDownload(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const parts = parsedUrl.pathname.split('/');
  const appId = decodeURIComponent(parts[3] || '');
  const asset = parts[5] === 'video' ? 'video' : parts[5] === 'poster' ? 'poster' : null;
  if (!appId || !asset) {
    sendJson(res, 400, { code: 4001, error: 'Invalid promo render asset path' });
    return;
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const access = await checkProjectRuntimeAccess(project, req, parsedUrl, ctx);
  if (!access.allowed) {
    sendJson(res, access.status || 403, {
      code: access.status === 401 ? 4010 : 4030,
      error: access.error || 'Not authorized',
    });
    return;
  }

  const resolved = resolvePromoRenderAssetFile(project, asset);
  if (!resolved) {
    sendJson(res, 404, {
      code: 4004,
      error: asset === 'video' ? '作者暂未渲染可下载的 1080p MP4 视频' : '作者暂未渲染可下载的高清海报 PNG',
    });
    return;
  }

  const { meta, filePath } = resolved;
  const totalSize = meta.fileSize;
  const isDownload = parsedUrl.searchParams.get('download') === '1';
  const encodedName = encodeURIComponent(meta.fileName);
  const disposition = isDownload
    ? `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`
    : `inline; filename="${encodedName}"; filename*=UTF-8''${encodedName}`;

  const rangeHeader = req.headers.range;
  if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
    const start = startStr ? Math.max(0, parseInt(startStr, 10)) : 0;
    const end = endStr ? Math.min(totalSize - 1, parseInt(endStr, 10)) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(chunkSize),
      'Content-Type': meta.contentType,
      'Content-Disposition': disposition,
      'Cache-Control': 'public, max-age=300',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': meta.contentType,
    'Content-Length': String(totalSize),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': disposition,
    'Cache-Control': 'public, max-age=300',
  });
  fs.createReadStream(filePath).pipe(res);
}

/**
 * DELETE /api/promo/:appId/renders/:asset  (asset = 'video' | 'poster')
 * Author-only removal of a project-local pre-rendered artifact.
 */
export async function handlePromoRenderAssetDelete(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const parts = parsedUrl.pathname.split('/');
  const appId = decodeURIComponent(parts[3] || '');
  const asset: PromoRenderAssetKind | null =
    parts[5] === 'video' ? 'video' : parts[5] === 'poster' ? 'poster' : null;
  if (!appId || !asset) {
    sendJson(res, 400, { code: 4001, error: 'Invalid promo render asset path' });
    return;
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  if (!viewer) {
    sendJson(res, 401, { code: 4010, error: '请先登录，仅项目作者本人可管理渲染成品' });
    return;
  }
  if (viewer.accountId !== project.accountId) {
    sendJson(res, 403, { code: 4030, error: '仅项目作者本人可管理或删除渲染成品' });
    return;
  }
  const deleted = deletePromoRenderAsset(project, asset);
  sendOk(res, { app_id: appId, kind: asset, deleted });
}

/**
 * POST /api/promo/:appId/render-video  &  POST /api/promo/:appId/render-poster
 * Strictly author-only: renders the deterministic LoomMotion stage via Headless Chrome (+ FFmpeg for 1080p MP4)
 * and overwrites the single canonical artifact stored inside <project.rootDir>/renders/ (no cloud-file bloat
 * and no unsolicited chat messages). Other visitors directly download the pre-rendered project artifact.
 *
 * 视频走异步任务：一条 45 秒的 1080p 片子要逐帧截图 1350 张、实测 140 秒上下，
 * 同步等待会被 nginx 之类的中间层提前切断（前端 504、成品稍后才落盘）。
 * 这里立刻返回 202 + job_id，前端轮询 GET /api/promo/:appId/render-jobs/:jobId。
 * 海报是单帧截图，秒级完成，仍然同步返回。
 */
export async function handlePromoRender(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
  renderType: 'video' | 'poster',
): Promise<void> {
  const appId = decodeURIComponent(parsedUrl.pathname.split('/')[3] || '');
  if (!appId) {
    sendJson(res, 400, { code: 4001, error: 'Missing appId' });
    return;
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }

  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  if (!viewer) {
    sendJson(res, 401, { code: 4010, error: '请先登录，仅项目作者本人可执行服务端渲染' });
    return;
  }
  if (viewer.accountId !== project.accountId) {
    sendJson(res, 403, {
      code: 4030,
      error: '仅项目作者本人可执行服务端渲染与管理，其他用户可直接下载作者已渲染好的成品',
    });
    return;
  }

  let body: { mode?: 'poster' | 'video'; timestamp?: number; fps?: number } = {};
  try {
    body = await parseBody(req);
  } catch {
    body = {};
  }

  if (renderType === 'video') {
    const started = startPromoRenderJob({
      appId,
      kind: 'video',
      run: async ({ report }) => {
        // 排队期间作者可能重新构建过作品，任务真正开跑时再取一次最新的构建目录
        const latest = (await miniprogramDB.getMiniprogramByAppId(appId)) ?? project;
        const rendered = await renderPromoVideo(latest, { fps: body.fps, onProgress: report });
        savePromoRenderAsset(latest, 'video', rendered, viewer.accountId);
      },
    });
    // 同一工程只允许一条渲染任务；重复点击复用已在跑的那条，不再起第二条
    sendJson(res, 202, {
      code: 0,
      data: { ...formatPromoRenderJob(started.job), reused: !started.created },
    });
    return;
  }

  try {
    const rendered = await renderPromoPoster(project, {
      mode: body.mode === 'video' ? 'video' : 'poster',
      timestamp: body.timestamp,
    });

    const savedMeta = savePromoRenderAsset(project, renderType, rendered, viewer.accountId);
    const formatted = formatPromoRenderAsset(appId, savedMeta)!;

    sendOk(res, {
      ...formatted,
      can_manage: true,
    });
  } catch (err: any) {
    logger.error(`handlePromoRender(${renderType}, ${appId}) failed: ${err}`);
    sendJson(res, 500, { code: 5000, error: err?.message || '服务端渲染失败' });
  }
}

function formatPromoRenderJob(job: PromoRenderJobSnapshot) {
  return {
    job_id: job.jobId,
    app_id: job.appId,
    kind: job.kind,
    status: job.status,
    stage: job.stage,
    done_frames: job.doneFrames,
    total_frames: job.totalFrames,
    fps: job.fps,
    duration_sec: job.durationSec,
    percent: job.percent,
    queue_position: job.queuePosition,
    elapsed_ms: job.elapsedMs,
    eta_sec: job.etaSec,
    error: job.error,
  };
}

/**
 * GET /api/promo/:appId/render-jobs/:jobId   (jobId 可以是 'current'，表示该工程当前未结束的任务)
 * 任务状态只存进程内存：服务重启后这里的 job_id 会查不到，调用方据此如实提示「渲染被中断」。
 */
export async function handlePromoRenderJobGet(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const parts = parsedUrl.pathname.split('/');
  const appId = decodeURIComponent(parts[3] || '');
  const jobId = decodeURIComponent(parts[5] || '');
  if (!appId || !jobId) {
    sendJson(res, 400, { code: 4001, error: 'Invalid promo render job path' });
    return;
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId);
  if (!project) {
    sendJson(res, 404, { code: 4004, error: `Project not found: ${appId}` });
    return;
  }
  const viewer = resolveViewerFromRequest(req, parsedUrl, ctx);
  if (!viewer || viewer.accountId !== project.accountId) {
    sendJson(res, 403, { code: 4030, error: '仅项目作者本人可查看渲染任务进度' });
    return;
  }

  if (jobId === 'current') {
    const active = getActivePromoRenderJob(appId);
    sendOk(res, { job: active ? formatPromoRenderJob(active) : null });
    return;
  }

  const job = getPromoRenderJob(jobId);
  if (!job || job.appId !== appId) {
    sendJson(res, 404, {
      code: 4041,
      error: '渲染任务不存在或已随服务重启中断，请重新发起渲染',
      reason: 'render_job_not_found',
    });
    return;
  }
  sendOk(res, formatPromoRenderJob(job));
}
