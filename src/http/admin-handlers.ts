import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as platformDB from '../db/platform.js';
import * as miniprogramDB from '../db/miniprograms.js';
import * as documentsDB from '../db/documents.js';
import * as documentStorage from '../document/storage.js';
import * as memosDB from '../db/memos.js';
import * as filesDB from '../db/files.js';
import * as messageDB from '../db/message.js';
import * as fileStorage from '../media/fileStorage.js';
import { stopMiniprogramCustomApi } from '../miniprogram/custom-api.js';
import { getMiniprogramRootDir } from '../miniprogram/storage.js';
import {
  clearChatClawAccount,
  createAccount,
  findAccountByUsername,
  loadChatClawAccount,
  resetAccountPassword,
  unregisterChatClawAccountId,
} from '../auth/accounts.js';
import { getUserAuthProfile, hasPermission } from '../auth/rbac.js';
import { ensureBuiltInAgentForUser, purgeAgentsOwnedByAccount } from './agent-handlers.js';
import { getDemoPassword, isDemoSeedEnabled } from '../config/env.js';
import { listEnabledModels } from '../engine/llm/model-registry.js';
import { clients } from '../websocket/server.js';
import { parseBody, requireAuth, sendJson } from './server.js';
import type { ParsedUrl, RequestContext } from './server.js';
import { logger } from '../util/logger.js';

function sendOk(res: http.ServerResponse, data: unknown): void {
  sendJson(res, 200, { code: 0, data });
}

async function ensurePerm(
  res: http.ServerResponse,
  ctx: RequestContext | null,
  permission: string,
): Promise<RequestContext | null> {
  const authCtx = requireAuth(ctx);
  if (!(await hasPermission(authCtx.accountId, permission))) {
    sendJson(res, 403, { code: 4030, error: `Permission denied: ${permission}` });
    return null;
  }
  return authCtx;
}

export async function handleAuthMe(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const profile = await getUserAuthProfile(authCtx.accountId);
  if (!profile) {
    sendJson(res, 404, { code: 4004, error: 'User profile not found' });
    return;
  }
  sendOk(res, {
    ...profile,
    permissionCatalog: platformDB.PERMISSION_CATALOG,
  });
}

export async function handleAdminOverview(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const profile = await getUserAuthProfile(authCtx.accountId);
  if (!profile) {
    sendJson(res, 401, { code: 4010, error: 'Unauthorized' });
    return;
  }

  const [users, roles, allProjects, allDocs, recentLogs] = await Promise.all([
    platformDB.listUserProfiles(),
    platformDB.listRoles(),
    miniprogramDB.queryAllMiniprograms({ page: 1, pageSize: 500 }),
    documentsDB.queryAllDocuments({ page: 1, pageSize: 500 }),
    platformDB.queryAuditLogs({ page: 1, pageSize: 12 }),
  ]);

  let memoCount = 0;
  try {
    const memoRes = await memosDB.queryMemos({ accountId: authCtx.accountId, page: 1, pageSize: 1 });
    memoCount = memoRes.total;
  } catch {
    memoCount = 0;
  }

  const projects = allProjects.data;
  const miniappCount = projects.filter((p) => (p.kind || 'miniapp') === 'miniapp').length;
  const minigameCount = projects.filter((p) => p.kind === 'minigame').length;
  const dashboardCount = projects.filter((p) => p.kind === 'dashboard').length;
  const slidesCount = projects.filter((p) => p.kind === 'slides').length;
  const scene3dCount = projects.filter((p) => p.kind === 'scene3d').length;
  const promoCount = projects.filter((p) => p.kind === 'promo').length;
  const publishedCount = projects.filter((p) => p.publishStatus === 'published').length;
  const pendingReviewCount = projects.filter((p) => p.publishStatus === 'pending_review').length;
  // 草稿 = 从未发布过的作品；与待审核严格区分，二者不再合并成一个余量数字。
  const draftCount = projects.filter((p) => !p.publishStatus || p.publishStatus === 'unpublished').length;
  const rejectedCount = projects.filter((p) => p.publishStatus === 'rejected').length;
  const totalViews = projects.reduce((sum, p) => sum + Number(p.viewCount || 0), 0);

  sendOk(res, {
    stats: {
      usersTotal: users.length,
      usersActive: users.filter((u) => u.status === 'active').length,
      rolesTotal: roles.length,
      projectsTotal: projects.length,
      miniappCount,
      minigameCount,
      dashboardCount,
      slidesCount,
      scene3dCount,
      promoCount,
      publishedCount,
      pendingReviewCount,
      draftCount,
      rejectedCount,
      documentsTotal: allDocs.total,
      myMemoCount: memoCount,
      totalViews,
      onlineClients: clients.size,
    },
    recentProjects: projects.slice(0, 6).map((p) => ({
      appId: p.appId,
      name: p.name,
      kind: p.kind || 'miniapp',
      status: p.status,
      publishStatus: p.publishStatus || 'unpublished',
      visibility: p.visibility || 'private',
      publishedVersion: p.publishedVersion || 0,
      viewCount: p.viewCount || 0,
      updatedAt: p.updatedAt,
    })),
    recentAuditLogs: recentLogs.data,
    features: {
      demoSeedEnabled: isDemoSeedEnabled() && getDemoPassword().length >= 6,
    },
  });
}

// ============ User Management ============

export async function handleAdminUserList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'user:manage');
  if (!authCtx) return;

  const keyword = String(parsedUrl.searchParams.get('keyword') || '').trim().toLowerCase();
  const roleId = String(parsedUrl.searchParams.get('role_id') || '').trim();
  const status = String(parsedUrl.searchParams.get('status') || '').trim();
  const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10));
  const pageSize = Math.min(100, Math.max(1, parseInt(parsedUrl.searchParams.get('page_size') || '20', 10)));

  const profiles = await platformDB.listUserProfiles();
  const [allProjects, allAgentMeta] = await Promise.all([
    miniprogramDB.queryAllMiniprograms({ page: 1, pageSize: 1000 }),
    platformDB.listAgentMetadata(),
  ]);
  const projectCountByAccount = new Map<string, number>();
  for (const p of allProjects.data) {
    projectCountByAccount.set(p.accountId, (projectCountByAccount.get(p.accountId) || 0) + 1);
  }
  const agentCountByAccount = new Map<string, number>();
  const builtInAgentByAccount = new Map<string, string>();
  for (const m of allAgentMeta) {
    if (!m.ownerAccountId) continue;
    agentCountByAccount.set(m.ownerAccountId, (agentCountByAccount.get(m.ownerAccountId) || 0) + 1);
    if (m.isPlatformBuiltin && !builtInAgentByAccount.has(m.ownerAccountId)) {
      builtInAgentByAccount.set(m.ownerAccountId, m.agentId);
    }
  }

  const enriched = await Promise.all(
    profiles.map(async (p) => {
      const roles = await platformDB.getUserRoles(p.accountId);
      const account = loadChatClawAccount(p.accountId);
      return {
        accountId: p.accountId,
        username: p.username,
        nickname: p.nickname || p.username,
        email: p.email,
        department: p.department,
        avatarUrl: account?.avatarUrl || p.avatarUrl || '',
        status: p.status,
        maxProjects: p.maxProjects,
        notes: p.notes,
        lastLoginAt: p.lastLoginAt,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        ownedAgentCount: agentCountByAccount.get(p.accountId) || 0,
        builtInAgentId: builtInAgentByAccount.get(p.accountId) || '',
        projectCount: projectCountByAccount.get(p.accountId) || 0,
        roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name, isSystem: r.isSystem })),
        roleIds: roles.map((r) => r.id),
      };
    }),
  );

  const filtered = enriched.filter((item) => {
    if (keyword) {
      const hay = `${item.username} ${item.nickname} ${item.email} ${item.department}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    if (status && item.status !== status) return false;
    if (roleId && !item.roleIds.includes(roleId)) return false;
    return true;
  });

  const total = filtered.length;
  const offset = (page - 1) * pageSize;
  const items = filtered.slice(offset, offset + pageSize);

  sendOk(res, {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}

export async function handleAdminUserCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'user:manage');
  if (!authCtx) return;

  const body = await parseBody<{
    username?: string;
    password?: string;
    nickname?: string;
    email?: string;
    department?: string;
    max_projects?: number;
    notes?: string;
    role_ids?: string[];
    allowed_agent_ids?: string[];
  }>(req);

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || username.length < 2 || username.length > 40) {
    sendJson(res, 400, { code: 4001, error: '用户名长度需在 2-40 个字符之间' });
    return;
  }
  if (!password || password.length < 4) {
    sendJson(res, 400, { code: 4001, error: '密码长度至少为 4 位' });
    return;
  }
  if (findAccountByUsername(username)) {
    sendJson(res, 409, { code: 4009, error: `用户名已存在: ${username}` });
    return;
  }

  try {
    const account = await createAccount(username, password);
    const profile = await platformDB.upsertUserProfile({
      accountId: account.accountId,
      username: account.username,
      nickname: body.nickname || username,
      email: body.email || '',
      department: body.department || '',
      maxProjects: typeof body.max_projects === 'number' ? body.max_projects : 50,
      notes: body.notes || '',
      status: 'active',
    });

    const roleIds = Array.isArray(body.role_ids) && body.role_ids.length > 0
      ? body.role_ids
      : ['role_member'];
    const roles = await platformDB.setUserRoles(account.accountId, roleIds);

    // 创建用户时自动初始化 1 个独立工作空间与记忆隔离的平台内置主助手（受保护不可修改）
    const builtIn = await ensureBuiltInAgentForUser({
      accountId: account.accountId,
      username: account.username,
      nickname: profile.nickname,
    });

    await platformDB.appendAuditLog({
      accountId: authCtx.accountId,
      username: authCtx.username,
      action: 'user.create',
      targetType: 'user',
      targetId: account.accountId,
      detail: { username, roleIds, builtInAgentId: builtIn.agentId },
    });

    sendOk(res, {
      ...profile,
      roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name, isSystem: r.isSystem })),
      roleIds: roles.map((r) => r.id),
      builtInAgentId: builtIn.agentId,
      ownedAgentCount: 1,
    });
  } catch (err: any) {
    logger.error(`handleAdminUserCreate failed: ${err}`);
    sendJson(res, 500, { code: 5001, error: err?.message || 'Failed to create user' });
  }
}

export async function handleAdminUserUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'user:manage');
  if (!authCtx) return;

  const accountId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  const existing = await platformDB.getUserProfile(accountId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: '用户不存在' });
    return;
  }

  const body = await parseBody<{
    nickname?: string;
    email?: string;
    department?: string;
    status?: platformDB.UserStatus;
    max_projects?: number;
    notes?: string;
    role_ids?: string[];
    allowed_agent_ids?: string[];
  }>(req);

  // Protect last super_admin from being disabled or stripped of super_admin
  const currentRoles = await platformDB.getUserRoles(accountId);
  const wasSuperAdmin = currentRoles.some((r) => r.code === 'super_admin');
  if (wasSuperAdmin) {
    const adminCount = await platformDB.countSuperAdmins();
    const strippingAdmin = Array.isArray(body.role_ids) && !body.role_ids.includes('role_super_admin');
    if (adminCount <= 1 && (body.status === 'disabled' || strippingAdmin)) {
      sendJson(res, 400, { code: 4002, error: '至少需要保留一个启用状态的超级管理员' });
      return;
    }
  }

  const updated = await platformDB.upsertUserProfile({
    accountId,
    username: existing.username,
    nickname: body.nickname,
    email: body.email,
    department: body.department,
    status: body.status,
    maxProjects: body.max_projects,
    notes: body.notes,
  });

  if (Array.isArray(body.role_ids)) {
    await platformDB.setUserRoles(accountId, body.role_ids);
  }

  const roles = await platformDB.getUserRoles(accountId);
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'user.update',
    targetType: 'user',
    targetId: accountId,
    detail: { status: updated.status, roleIds: roles.map((r) => r.id) },
  });

  sendOk(res, {
    ...updated,
    roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name, isSystem: r.isSystem })),
    roleIds: roles.map((r) => r.id),
  });
}

export async function handleAdminUserResetPassword(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'user:manage');
  if (!authCtx) return;

  const accountId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  const existing = await platformDB.getUserProfile(accountId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: '用户不存在' });
    return;
  }

  const body = await parseBody<{ password?: string }>(req);
  const password = String(body.password || '');
  if (password.length < 4) {
    sendJson(res, 400, { code: 4001, error: '新密码长度至少为 4 位' });
    return;
  }

  await resetAccountPassword(existing.username, password);
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'user.reset_password',
    targetType: 'user',
    targetId: accountId,
    detail: { username: existing.username },
  });

  sendOk(res, { accountId, reset: true });
}

/**
 * 彻底级联删除指定用户及其关联的全部资产：
 * 1) 名下全部智能体（含内置织枢、自建与克隆）及对应独立工作区与状态目录
 * 2) 创建的全部项目（停止 Worker、删除项目磁盘目录、ACL 与数据库记录）
 * 3) 创建的全部云文档（删除文档文件、ACL、分享链接与数据库记录）
 * 4) 上传/归档的全部云文件（删除本地文件、分享链接与数据库记录）
 * 5) 会话消息、语音备忘、角色/ACL 关联、用户资料与登录凭据
 */
export async function cascadeDeleteUserAccount(accountId: string): Promise<{
  deletedAgentIds: string[];
  prunedWorkspaces: number;
  deletedProjects: number;
  deletedDocuments: number;
  deletedFiles: number;
  deletedMemos: number;
}> {
  // 1. 删除名下全部智能体及工作区
  const agentCleanup = await purgeAgentsOwnedByAccount(accountId);

  // 2. 删除创建的全部项目（含磁盘目录与运行中 Worker）
  const mpBaseDir = path.resolve(getMiniprogramRootDir());
  const userProjects = await miniprogramDB.queryMiniprograms({ accountId, page: 1, pageSize: 1000 });
  let deletedProjects = 0;
  for (const proj of userProjects.data) {
    try {
      stopMiniprogramCustomApi(proj.appId, 'owner_deleted');
    } catch {
      // ignore
    }
    await platformDB.deleteProjectAclByApp(proj.appId);
    await miniprogramDB.deleteMiniprogram(proj.appId);
    const targetDir = path.resolve(proj.rootDir || path.join(mpBaseDir, proj.appId));
    if (targetDir.startsWith(mpBaseDir + path.sep) && fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    deletedProjects++;
  }

  // 3. 删除创建的全部云文档（含文件、ACL 与公开/口令分享）
  const userDocs = await documentsDB.queryDocuments({ accountId, page: 1, pageSize: 1000 });
  let deletedDocuments = 0;
  for (const doc of userDocs.data) {
    await platformDB.deleteDocumentAclByDocument(doc.id);
    await platformDB.deleteDocumentShareByDocumentId(doc.id);
    if (doc.filePath) {
      try {
        documentStorage.deleteDocumentFile(doc.filePath);
      } catch {
        // ignore
      }
    }
    await documentsDB.deleteDocument(doc.id);
    deletedDocuments++;
  }

  // 4. 删除上传/归档的全部云文件与分享
  const userFiles = await filesDB.queryFiles({ accountId, page: 1, pageSize: 1000 });
  let deletedFiles = 0;
  for (const f of userFiles.data) {
    await platformDB.deleteFileShareByFileId(f.fileId);
    try {
      fileStorage.deleteLocalFile(f.fileId, accountId);
    } catch {
      // ignore
    }
    deletedFiles++;
  }
  await filesDB.deleteAllFileRecords(accountId);

  // 5. 删除语音备忘与会话消息
  const userMemos = await memosDB.queryMemos({ accountId, page: 1, pageSize: 1000 });
  let deletedMemos = 0;
  for (const m of userMemos.data) {
    if (m.voicePath && fs.existsSync(m.voicePath)) {
      try {
        fs.rmSync(m.voicePath, { force: true });
      } catch {
        // ignore
      }
    }
    await memosDB.deleteMemo(m.id);
    deletedMemos++;
  }
  await messageDB.clearMessages(accountId);

  // 6. 删除平台账号资料、角色关联、ACL 主体与登录凭据
  clearChatClawAccount(accountId);
  unregisterChatClawAccountId(accountId);
  await platformDB.deleteUserProfile(accountId);

  return {
    deletedAgentIds: agentCleanup.deletedAgentIds,
    prunedWorkspaces: agentCleanup.prunedWorkspaces,
    deletedProjects,
    deletedDocuments,
    deletedFiles,
    deletedMemos,
  };
}

export async function handleAdminUserDelete(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'user:manage');
  if (!authCtx) return;

  const accountId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  if (accountId === authCtx.accountId) {
    sendJson(res, 400, { code: 4002, error: '不能删除当前登录账号' });
    return;
  }
  const existing = await platformDB.getUserProfile(accountId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: '用户不存在' });
    return;
  }
  const currentRoles = await platformDB.getUserRoles(accountId);
  if (currentRoles.some((r) => r.code === 'super_admin')) {
    const adminCount = await platformDB.countSuperAdmins();
    if (adminCount <= 1) {
      sendJson(res, 400, { code: 4002, error: '不能删除最后一个超级管理员' });
      return;
    }
  }

  const cleanup = await cascadeDeleteUserAccount(accountId);
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'user.delete',
    targetType: 'user',
    targetId: accountId,
    detail: { username: existing.username, ...cleanup },
  });

  sendOk(res, { accountId, deleted: true, ...cleanup });
}

// ============ Role Management ============

export async function handleAdminRoleList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  // Allow users with role:manage, user:manage, or project:create/edit (for ACL picker!) to list roles
  const allowed =
    (await hasPermission(authCtx.accountId, 'role:manage')) ||
    (await hasPermission(authCtx.accountId, 'user:manage')) ||
    (await hasPermission(authCtx.accountId, 'project:create')) ||
    (await hasPermission(authCtx.accountId, 'project:edit')) ||
    (await hasPermission(authCtx.accountId, 'document:manage'));
  if (!allowed) {
    sendJson(res, 403, { code: 4030, error: 'Permission denied' });
    return;
  }

  const roles = await platformDB.listRoles();
  const items = await Promise.all(
    roles.map(async (role) => {
      const memberIds = await platformDB.listAccountIdsByRole(role.id);
      const projectAcls = await platformDB.listProjectAclBySubject('role', [role.id]);
      const docAcls = await platformDB.listDocumentAclBySubject('role', [role.id]);
      return {
        ...role,
        memberCount: memberIds.length,
        authorizedProjectCount: projectAcls.length,
        authorizedDocumentCount: docAcls.length,
      };
    }),
  );

  let availableModels: Array<{ fullId: string; name: string; providerId: string; reasoning: boolean; enabled: boolean }> = [];
  try {
    const entries = await listEnabledModels();
    for (const entry of entries) {
      availableModels.push({
        fullId: entry.fullId,
        name: entry.name,
        providerId: entry.providerId,
        reasoning: entry.reasoning,
        enabled: entry.enabled,
      });
    }
  } catch {
    availableModels = [];
  }

  sendOk(res, {
    items,
    permissionCatalog: platformDB.PERMISSION_CATALOG,
    availableModels,
  });
}

export async function handleAdminRoleCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'role:manage');
  if (!authCtx) return;

  const body = await parseBody<{
    code?: string;
    name?: string;
    description?: string;
    permissions?: string[];
    allowed_agents?: string[];
    allowed_models?: string[];
    allowedModels?: string[];
  }>(req);

  const code = String(body.code || '').trim().toLowerCase();
  const name = String(body.name || '').trim();
  if (!code || !/^[a-z0-9_-]{2,32}$/.test(code)) {
    sendJson(res, 400, { code: 4001, error: '角色编码仅支持 2-32 位小写字母、数字、下划线或短横线' });
    return;
  }
  if (!name) {
    sendJson(res, 400, { code: 4001, error: '角色名称不能为空' });
    return;
  }
  if (await platformDB.getRoleByCode(code)) {
    sendJson(res, 409, { code: 4009, error: `角色编码已存在: ${code}` });
    return;
  }

  const rawAllowedModels = Array.isArray(body.allowed_models)
    ? body.allowed_models
    : Array.isArray(body.allowedModels)
      ? body.allowedModels
      : [];

  const created = await platformDB.createRole({
    code,
    name,
    description: body.description || '',
    permissions: Array.isArray(body.permissions) ? body.permissions : ['dashboard:view', 'project:use'],
    allowedAgents: Array.isArray(body.allowed_agents) ? body.allowed_agents : [],
    allowedModels: rawAllowedModels,
  });

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'role.create',
    targetType: 'role',
    targetId: created.id,
    detail: { code: created.code, name: created.name, allowedModelsCount: created.allowedModels.length },
  });

  sendOk(res, created);
}

export async function handleAdminRoleUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'role:manage');
  if (!authCtx) return;

  const roleId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  const body = await parseBody<{
    name?: string;
    description?: string;
    status?: platformDB.RoleStatus;
    permissions?: string[];
    allowed_agents?: string[];
    allowed_models?: string[];
    allowedModels?: string[];
  }>(req);

  const rawAllowedModels = Array.isArray(body.allowed_models)
    ? body.allowed_models
    : Array.isArray(body.allowedModels)
      ? body.allowedModels
      : undefined;

  const updated = await platformDB.updateRole(roleId, {
    name: body.name,
    description: body.description,
    status: body.status,
    permissions: Array.isArray(body.permissions) ? body.permissions : undefined,
    allowedAgents: Array.isArray(body.allowed_agents) ? body.allowed_agents : undefined,
    allowedModels: rawAllowedModels,
  });
  if (!updated) {
    sendJson(res, 404, { code: 4004, error: '角色不存在' });
    return;
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'role.update',
    targetType: 'role',
    targetId: roleId,
    detail: {
      name: updated.name,
      permissionsCount: updated.permissions.length,
      allowedModelsCount: updated.allowedModels.length,
    },
  });

  sendOk(res, updated);
}

export async function handleAdminRoleDelete(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'role:manage');
  if (!authCtx) return;

  const roleId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  const result = await platformDB.deleteRole(roleId);
  if (!result.deleted) {
    sendJson(res, result.reason === 'Role not found' ? 404 : 400, {
      code: 4002,
      error: result.reason || 'Failed to delete role',
    });
    return;
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'role.delete',
    targetType: 'role',
    targetId: roleId,
  });

  sendOk(res, { roleId, deleted: true });
}

export async function handleAdminRoleResources(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'role:manage');
  if (!authCtx) return;

  const roleId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  const role = await platformDB.getRoleById(roleId);
  if (!role) {
    sendJson(res, 404, { code: 4004, error: '角色不存在' });
    return;
  }

  const memberIds = await platformDB.listAccountIdsByRole(roleId);
  const allUsers = await platformDB.listUserProfiles();
  const members = allUsers.filter((u) => memberIds.includes(u.accountId));

  const projectAcls = await platformDB.listProjectAclBySubject('role', [roleId]);
  const projects = await Promise.all(
    projectAcls.map(async (acl) => {
      const p = await miniprogramDB.getMiniprogramByAppId(acl.appId);
      return p
        ? {
            appId: p.appId,
            name: p.name,
            kind: p.kind || 'miniapp',
            publishStatus: p.publishStatus || 'unpublished',
            visibility: p.visibility || 'private',
            accessLevel: acl.accessLevel,
          }
        : null;
    }),
  );

  const docAcls = await platformDB.listDocumentAclBySubject('role', [roleId]);
  const documents = await Promise.all(
    docAcls.map(async (acl) => {
      const d = await documentsDB.getDocumentById(acl.documentId);
      return d
        ? {
            id: d.id,
            fileName: d.fileName,
            summary: d.summary,
            accessLevel: acl.accessLevel,
          }
        : null;
    }),
  );

  sendOk(res, {
    role,
    members: members.map((m) => ({
      accountId: m.accountId,
      username: m.username,
      nickname: m.nickname,
      department: m.department,
      status: m.status,
    })),
    projects: projects.filter(Boolean),
    documents: documents.filter(Boolean),
  });
}

export async function handleAdminRoleMembersUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'role:manage');
  if (!authCtx) return;

  const roleId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '');
  const role = await platformDB.getRoleById(roleId);
  if (!role) {
    sendJson(res, 404, { code: 4004, error: '角色不存在' });
    return;
  }

  const body = await parseBody<{ account_ids?: string[] }>(req);
  const accountIds = Array.isArray(body.account_ids) ? body.account_ids.filter(Boolean) : [];

  if (role.code === 'super_admin' && accountIds.length === 0) {
    sendJson(res, 400, { code: 4002, error: '超级管理员角色至少保留一名成员' });
    return;
  }

  const saved = await platformDB.setRoleMembers(roleId, accountIds);
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'role.update_members',
    targetType: 'role',
    targetId: roleId,
    detail: { memberCount: saved.length },
  });

  sendOk(res, { roleId, accountIds: saved });
}

export async function handleAdminAuditLogs(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'audit:view');
  if (!authCtx) return;

  const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(parsedUrl.searchParams.get('page_size') || '20', 10) || 20));
  const action = (parsedUrl.searchParams.get('action') || '').trim() || undefined;
  const actionPrefix = (parsedUrl.searchParams.get('action_prefix') || '').trim() || undefined;
  const keyword = (parsedUrl.searchParams.get('q') || '').trim() || undefined;
  const accountId = (parsedUrl.searchParams.get('account_id') || '').trim() || undefined;
  const targetType = (parsedUrl.searchParams.get('target_type') || '').trim() || undefined;
  const startTime = parseTimeParam(parsedUrl.searchParams.get('start_time'));
  const endTime = parseTimeParam(parsedUrl.searchParams.get('end_time'));

  const [result, actions] = await Promise.all([
    platformDB.queryAuditLogs({ page, pageSize, action, actionPrefix, accountId, keyword, targetType, startTime, endTime }),
    platformDB.listAuditActions().catch(() => []),
  ]);
  sendOk(res, {
    items: result.data,
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    totalPages: result.totalPages,
    actions,
  });
}

/**
 * POST /api/admin/audit-logs/batch-delete
 *
 * 按 id 批量删除审计记录。删除是不可逆的「洗痕迹」动作，因此：
 * - 独立权限 audit:manage，持有 audit:view 不等于可以删；
 * - 清理动作本身写入一条 platform.audit_purge 留痕，该记录被删除接口永久保护；
 * - 单次上限 MAX_AUDIT_DELETE_BATCH，超出直接拒绝而不是静默截断。
 */
export async function handleAdminAuditLogsDelete(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'audit:manage');
  if (!authCtx) return;

  const body = await parseBody<{ ids?: unknown }>(req);
  const rawIds = Array.isArray(body?.ids) ? body.ids : [];
  const ids = Array.from(new Set(rawIds.map((id) => String(id ?? '').trim()).filter(Boolean)));
  if (ids.length === 0) {
    sendJson(res, 400, { code: 4001, error: '请至少选择一条审计记录' });
    return;
  }
  if (ids.length > platformDB.MAX_AUDIT_DELETE_BATCH) {
    sendJson(res, 400, {
      code: 4001,
      error: `单次最多删除 ${platformDB.MAX_AUDIT_DELETE_BATCH} 条审计记录，请分批操作`,
    });
    return;
  }

  const result = await platformDB.deleteAuditLogs(ids);
  const protectedCount = result.skipped.filter((s) => s.reason === 'protected').length;
  const missingCount = result.skipped.filter((s) => s.reason === 'not_found').length;

  // 删除已经落盘，留痕失败无法回滚，只能如实上报并打进 error 日志。
  let traced = false;
  if (result.deleted.length > 0) {
    try {
      await platformDB.appendAuditLog({
        accountId: authCtx.accountId,
        username: authCtx.username || '',
        action: platformDB.AUDIT_PURGE_ACTION,
        targetType: 'audit_log',
        targetId: result.deleted.length === 1 ? result.deleted[0] : `${result.deleted.length} records`,
        detail: {
          deletedCount: result.deleted.length,
          deletedIds: result.deleted.slice(0, 100),
          idsTruncated: result.deleted.length > 100,
          protectedCount,
          missingCount,
        },
      });
      traced = true;
    } catch (err: any) {
      logger.error(`handleAdminAuditLogsDelete trace failed: ${err?.message || err}`);
    }
  }

  sendOk(res, {
    deleted: result.deleted,
    skipped: result.skipped,
    protectedCount,
    missingCount,
    traced,
  });
}

/** 接受毫秒时间戳或 ISO 日期字符串；非法值返回 undefined */
function parseTimeParam(raw: string | null): number | undefined {
  const value = String(raw || '').trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return undefined;
    // 10 位按秒解释，13 位按毫秒解释
    return value.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * 授权选人用的用户目录。
 *
 * 默认是「搜索」而不是「名单」：平台全量用户（含以手机号作用户名的情况）不该对任何
 * 登录用户敞开。只有能管理平台用户/角色的管理员才允许拉全量（角色成员配置要用）。
 *
 * 搜索约定：`?keyword=` **必须与登录用户名完全一致**才命中（大小写不敏感），昵称与模糊
 * 匹配一律不参与——否则任何登录用户都能靠常见词、前缀、号段一点点把全平台账号试出来。
 * 返回字段最小化（账号 ID、昵称、脱敏后的用户名），避免退化成批量抓取人员信息的接口。
 */
export async function handleDirectoryUsers(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const keyword = (parsedUrl.searchParams.get('keyword') || '').trim();
  const rawLimit = Number(parsedUrl.searchParams.get('limit') || 20);
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 20;

  const profile = await getUserAuthProfile(authCtx.accountId);
  const canListAll =
    Boolean(profile?.isSuperAdmin) ||
    Boolean(profile?.permissions.includes('user:manage')) ||
    Boolean(profile?.permissions.includes('role:manage')) ||
    Boolean(profile?.permissions.includes('project:manage_all'));

  const profiles = (await platformDB.listUserProfiles()).filter((u) => u.status === 'active');

  if (!keyword) {
    // 没给关键字：只有管理员能拿全量（角色/用户管理页需要），其他人拿到空列表
    if (!canListAll) {
      sendOk(res, { items: [], keywordRequired: true, minKeywordLength: 2 });
      return;
    }
    sendOk(res, {
      items: profiles.slice(0, 200).map((u) => ({
        accountId: u.accountId,
        username: u.username,
        nickname: u.nickname || u.username,
        department: u.department,
        avatarUrl: u.avatarUrl,
      })),
      total: profiles.length,
    });
    return;
  }

  if (keyword.length < 2) {
    sendOk(res, { items: [], keywordRequired: true, exactMatch: true, minKeywordLength: 2 });
    return;
  }

  const needle = keyword.toLowerCase();
  // 只按「登录用户名」做**完整匹配**：昵称是最容易被猜的词（真名、部门、常见词），
  // 模糊匹配则连用户名也可以靠前缀/号段一点点试出来。两者都会变成「按人名枚举全平台
  // 账号」的入口，而授权选人根本不需要这个能力——你得先知道对方账号。
  // accountId 同样只做完整匹配（它是随机串，猜不到）。
  const matched = profiles
    .filter((u) => {
      const name = String(u.username || '').toLowerCase();
      return name === needle || String(u.accountId || '').toLowerCase() === needle;
    })
    .slice(0, limit)
    .map((u) => ({
      accountId: u.accountId,
      nickname: u.nickname || maskUsername(u.username),
      username: maskUsername(u.username),
      department: u.department,
      avatarUrl: u.avatarUrl,
    }));

  sendOk(res, { items: matched, keyword, limit, exactMatch: true });
}

/** 用户名可能是手机号/邮箱：只露头尾，完整值不给。 */
function maskUsername(username: string): string {
  const value = String(username || '');
  if (/^1\d{10}$/.test(value)) return `${value.slice(0, 3)}****${value.slice(-4)}`;
  if (value.includes('@')) {
    const [name, domain] = value.split('@');
    const head = name.slice(0, Math.min(2, name.length));
    return `${head}***@${domain}`;
  }
  if (value.length <= 3) return value;
  return `${value.slice(0, 2)}***${value.slice(-1)}`;
}

// Idempotent, non-destructive demo pack seeder (super_admin / user:manage only; gated by .env)
export async function handleAdminSeedDemo(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensurePerm(res, ctx, 'user:manage');
  if (!authCtx) return;

  if (!isDemoSeedEnabled()) {
    sendJson(res, 403, {
      error: 'Demo seed is disabled. Set LOOMCRAFT_ENABLE_DEMO_SEED=true and LOOMCRAFT_DEMO_PASSWORD in .env to enable.',
    });
    return;
  }

  const demoPassword = getDemoPassword();
  if (demoPassword.length < 6) {
    sendJson(res, 400, {
      error: 'Please configure LOOMCRAFT_DEMO_PASSWORD (at least 6 characters) in .env before seeding demo accounts.',
    });
    return;
  }

  const createdUsers: string[] = [];
  const demoUsers = [
    {
      username: 'judge_demo',
      password: demoPassword,
      nickname: '王评委（体验组）',
      department: '大赛评审委员会',
      email: 'judge@loomcraft.ai',
      roleIds: ['role_judge_demo'],
    },
    {
      username: 'creator_demo',
      password: demoPassword,
      nickname: '林织造（创作者）',
      department: 'AI 智造创新中心',
      email: 'creator@loomcraft.ai',
      roleIds: ['role_creator'],
    },
    {
      username: 'reviewer_demo',
      password: demoPassword,
      nickname: '陈审核（发布官）',
      department: '平台质量治理部',
      email: 'reviewer@loomcraft.ai',
      roleIds: ['role_reviewer'],
    },
  ];

  for (const item of demoUsers) {
    let existing = findAccountByUsername(item.username);
    if (!existing) {
      existing = await createAccount(item.username, item.password);
      createdUsers.push(item.username);
    }
    await platformDB.upsertUserProfile({
      accountId: existing.accountId,
      username: existing.username,
      nickname: item.nickname,
      department: item.department,
      email: item.email,
      status: 'active',
    });
    await platformDB.setUserRoles(existing.accountId, item.roleIds);
    await ensureBuiltInAgentForUser({
      accountId: existing.accountId,
      username: existing.username,
      nickname: item.nickname,
    });
  }

  // Seed competition showcase PRD & multimodal demo documents if absent
  const existingDocs = await documentsDB.queryAllDocuments({ page: 1, pageSize: 200 });
  const existingNames = new Set(existingDocs.data.map((d) => d.fileName));
  const createdDocs: string[] = [];

  const demoDocs = [
    {
      fileName: '赛场实时互动投票小程序PRD.md',
      folder: '比赛演示PRD',
      summary: '面向路演答辩现场的扫码投票与实时大屏统计小程序需求文档',
      tags: ['比赛演示', 'PRD', 'AI小程序'],
      content: `# 赛场实时互动投票小程序 PRD

## 1. 背景与目标
为「织机智造 AI 智能体创作平台」现场路演打造一款扫码即用的互动投票小程序，支持评委与观众在手机端 3 秒完成打分投票，并实时回流到大屏柱状图展示。

## 2. 核心功能清单
- **项目卡片展示**：列出参赛亮点模块，支持点击投票或星级评分（1-5 分）
- **防刷票机制**：基于会话 Cookie / 昵称标识限制每人每项投票一次
- **实时票数榜单**：后端 SQLite 持久化存储投票明细，自动按票数降序排列
- **弹幕寄语墙**：观众提交简短评语，实时滚动展示

## 3. 技术规范
- 前端：Vue 3 移动端自适应界面，深空蓝科技风
- 后端：\`server/index.js\` 导出 \`handle(req, ctx)\`，使用 \`data/votes.db\` 存储
- 权限：发布后设为 **公开访问**，支持现场二维码扫码直达
`,
    },
    {
      fileName: '织机星际跃迁小游戏策划案.md',
      folder: '比赛演示PRD',
      summary: '结合织机经纬元素的 HTML5 Canvas 2D 极速反应小游戏策划案',
      tags: ['比赛演示', '小游戏策划', 'LoomGameSDK'],
      content: `# 织机星际跃迁 · AI 小游戏策划案

## 1. 游戏定位
- **形态**：HTML5 Canvas 2D 轻量动作躲避小游戏
- **单局时长**：30–60 秒，适合发布会与比赛现场观众扫码快速 PK

## 2. 核心玩法
1. 玩家操控「织机穿梭机」在三条经纬光轨之间左右切换（支持手机触屏滑动 + 键盘方向键）。
2. 收集蓝色「灵感能量球」获得 +20 分并累积连击倍率；躲避红色「算力过载陨石」。
3. 每 15 秒进入一次「超频加速」阶段，速度递增，刺激感拉满。

## 3. 平台 SDK 集成
- 玩家身份：\`GET /api/minigame/{appId}/sdk/me\`
- 实时排行榜：\`GET / POST /api/minigame/{appId}/sdk/leaderboard\`
- 云存档记录最高连击：\`GET / POST /api/minigame/{appId}/sdk/save\`
`,
    },
    {
      fileName: '织机智造2026路演交互式演讲PPT方案.md',
      folder: '比赛演示PRD',
      summary: '面向路演答辩的 7 页交互式演讲 PPT 完整脚本，含实时 ECharts 图表数据、演讲备注与手机遥控演示设计',
      tags: ['比赛演示', '演讲PPT', 'slides'],
      content: `# 织机智造 2026 · 交互式演讲 PPT 路演方案

## 1. 演示定位与视觉基调
- **目标形态**：交互式演讲 PPT（\`slides\`），支持全屏放映、缩略图总览、一键离线导出 \`.pptx\` 与手机扫码无线遥控翻页（\`?remote=1\`）
- **视觉风格**：深空曜石蓝 + 霓虹青紫渐变（\`#0b1024\` / \`#38bdf8\` / \`#818cf8\`），高对比度大字号，适配赛场 4K 投影大屏
- **核心亮点**：告别静态 PPT，演讲页内直接嵌入可交互 **Apache ECharts 5** 实时数据图表

## 2. 七页完整分镜与内容规划

### 第 1 页 · 封面页（layout: cover）
- **主标题**：织机智造 LoomCraft AI
- **副标题**：一句话驱动六大品类全栈智造 · 企业级多智能体创作平台
- **标签**：2026 科创大赛总决赛路演 · AI 智能体驱动
- **演讲备注**：开场 15 秒破题，展示手机扫码进入遥控器模式，现场无线切页吸引评委注意。

### 第 2 页 · 路演议程（layout: agenda）
- 01 行业痛点：从“只能聊天”到“直接交付可运行作品”
- 02 六大品类智造矩阵：小程序 / 小游戏 / 大屏 / PPT / 3D 展厅 / 宣传视频
- 03 工程提速引擎：共享依赖池与秒级增量构建实测
- 04 企业级治理：RBAC 权限门禁、不可变快照与现场演示

### 第 3 页 · 核心成效指标（layout: kpi-grid）
- **平均单次构建耗时**：\`0.8s\`（较冷启动提速 96%）
- **支持智造形态**：\`6 大品类\`（全栈代码 + 3D + 视频一站交付）
- **静态门禁拦截项**：\`8 项自动体检\`（零外部 CDN、数据目录持久化保全）
- **现场扫码延迟**：\`< 120ms\`（离线矢量二维码直达沙箱）

### 第 4 页 · 智造效率与产能对比（layout: chart-split）
- **左侧要点**：展示引入“全局共享依赖池 + 并行源码编写 + 一步 build(auto_ready)”前后的构建耗时与端到端交付周期对比。
- **右侧 ECharts 柱状/折线对比图数据**：
  - 维度：\`小程序\`、\`小游戏\`、\`数据大屏\`、\`演讲PPT\`、\`3D展厅\`、\`宣传视频\`
  - 优化前耗时（秒）：\`[42, 38, 55, 48, 64, 36]\`
  - 优化后耗时（秒）：\`[1.2, 0.9, 1.4, 1.6, 0.6, 0.3]\`

### 第 5 页 · 传统方案 vs 织机智造（layout: two-column）
- **左栏（传统 AI 编程工具）**：仅输出零散代码片段；缺乏运行沙箱；无权限治理与版本回滚；无法交付 3D 与视频资产。
- **右栏（织机智造平台）**：端到端自动校验构建并上线；点选式可视化精修；RBAC 多角色门禁；一键导出 \`.docx\` / \`.pptx\` / \`1080p MP4\`。

### 第 6 页 · 平台演进路线图（layout: timeline）
- **Q1**：全栈小程序 & HTML5 小游戏双工坊上线
- **Q2**：可视化 DataV 数据大屏 + Excel/CSV 智能解析
- **Q3**：文档驱动智造 + 点选式可视化精修上线
- **Q4**：交互式 PPT / Three.js 3D 展厅 / 动态宣传视频全面落地

### 第 7 页 · 致谢与现场体验（layout: closing）
- **主标题**：感谢各位评委莅临指导
- **行动号召**：欢迎现场扫码体验公开作品，支持全屏演讲与一键导出 \`.pptx\`

## 3. 技术实现要求
- 仅更新 \`app/src/data/slides.json\` 与 \`data/slides.json\` 完整落地上述 7 页内容、ECharts 图表配置与演讲者备注，必要时仅微调舞台视觉配色
- 严禁修改基座内置的满屏缩放引擎、\`.pptx\` 离线导出及专属通道单遥控独占锁协议（\`/api/slides/{appId}/remote/*\`），且不得在 \`?remote=1\` 演讲者遥控页内混入观众投票等无关模块
`,
    },
    {
      fileName: '智算星穹数据中心3D数字孪生展厅方案.md',
      folder: '比赛演示PRD',
      summary: '基于 Three.js WebGL 的 AI 智算中心 3D 交互展厅与数字孪生设计方案，含 5 个交互热点与爆炸拆解视图',
      tags: ['比赛演示', '3D展厅', '数字孪生', 'scene3d'],
      content: `# 智算星穹数据中心 · 3D 交互展厅 / 数字孪生方案

## 1. 场景定位与视觉风格
- **目标形态**：3D 交互展厅 / 数字孪生（\`scene3d\`），基于 **Three.js WebGL** 与 \`OrbitControls\`
- **主题场景**：「智算星穹 · 绿色液冷 AI 算力中心」数字孪生沙盘
- **视觉基调**：深邃科技暗场（\`#060b19\`）+ 发光地面网格 + 冰晶青（\`#38bdf8\`）/ 霓虹紫（\`#818cf8\`）/ 翡翠绿（\`#10b981\`）状态光效，支持 360° 自由旋转缩放与自动环绕巡航

## 2. 3D 空间结构与模型组件（\`app/src/scene/buildScene.js\`）
1. **中央量子智算主塔（Core Cluster Tower）**：
   - 多层透明玻璃与金属骨架叠层结构，内部悬浮旋转的发光算力核心晶体与双层数据光环。
2. **8 组高密度液冷 GPU 机柜阵列（Liquid-Cooled Racks）**：
   - 左右对称排列的高精密机柜，机柜正面带有动态呼吸指示灯条，底部连接青色液冷循环管道。
3. **顶部全息能效环（Energy Halo Ring）**：
   - 环绕主塔上方的发光能效监测环，随实时 PUE 指标缓慢旋转律动。
4. **边缘网关与存储矩阵（Edge Storage Nodes）**：
   - 前侧 4 组模块化高速 NVMe 存储舱，带柔和状态灯与光纤连接线。
5. **一键爆炸拆解动画（Explode / Disassembly）**：
   - 点击「拆解视图」时，顶盖、全息能效环、机柜外壳与算力核心沿空间法向量平滑展开，清晰展示内部架构层级。

## 3. 五大可点击 3D 交互热点（\`app/src/data/scene-config.json\`）
- **热点 1 · 核心算力主塔**：实时算力 \`128.4 PFLOPS\`、集群利用率 \`87.6%\`、液冷温控 \`31.2℃\`
- **热点 2 · A 区液冷 GPU 阵列**：\`64 张 H200\` 节点在线、单机柜功耗 \`42 kW\`、浸没式液冷流量正常
- **热点 3 · 绿色能效监测环**：实时 PUE \`1.08\`、绿电直供占比 \`94.2%\`、年减碳 \`18,500 吨\`
- **热点 4 · NVMe 高速存储矩阵**：吞吐带宽 \`320 GB/s\`、IOPS \`4.8M\`、三副本零丢失保护
- **热点 5 · AI 边缘调度网关**：活跃智能体 \`24 个\`、平均响应延迟 \`38ms\`、RBAC 安全门禁开启

## 4. 交互与后端遥测要求
- 点击任意 3D 热点或左侧导览卡片，相机平滑飞行定位（Fly-to）至目标视角并弹出详情面板
- 保留 4 个预设机位（全景俯瞰 / 主塔特写 / 机柜通道 / 拆解透视）与自动巡航开关
- 项目 Worker \`server/index.js\` 的 \`/telemetry\` 接口返回实时波动的算力、PUE、液冷温度与在线节点遥测指标
`,
    },
    {
      fileName: '织机智造新品发布会动态宣传视频与海报脚本.md',
      folder: '比赛演示PRD',
      summary: '15 秒科技发布会动态宣传视频分镜脚本与 9:16 竖屏高清营销海报视觉方案，支持一键导出 1080p MP4 与 PNG',
      tags: ['比赛演示', '宣传视频', '营销海报', 'promo'],
      content: `# 织机智造 2026 新品发布会 · 动态宣传视频 & 营销海报脚本

## 1. 交付目标
- **目标形态**：动态宣传视频 / 营销海报（\`promo\`）
- **双画幅支持**：
  - **16:9 横屏动态宣传片**（\`1920×1080\`，总时长 \`15 秒\`，支持服务端一键渲染导出带配乐的 **1080p MP4**）
  - **9:16 竖屏营销海报**（\`1080×1920\`，适合朋友圈/大屏扫码海报传播，支持一键导出 **高清 PNG**）
- **视觉语言**：高端发布会暗夜流光美学（极光紫 \`#6366f1\` + 量子青 \`#06b6d4\` + 琥珀金 \`#f59e0b\` 点缀），大字排版冲击力强、粒子与光带流畅律动

## 2. 15 秒动态视频五幕分镜脚本（\`app/src/data/storyboard.json\`）
1. **第 1 幕（0.0s – 3.0s）· 震撼开场**
   - 画面：深空几何经纬光网展开，品牌徽章脉冲点亮
   - 主文案：**织机智造 · LoomCraft AI**
   - 副文案：一句话，织就全栈数字世界
2. **第 2 幕（3.0s – 6.2s）· 六大智造品类矩阵**
   - 画面：六张霓虹能力卡片依次弹入并高亮扫光
   - 主文案：**六大品类 · 一站式 AI 智造**
   - 标签：小程序 · 小游戏 · 数据大屏 · 演讲 PPT · 3D 展厅 · 宣传视频
3. **第 3 幕（6.2s – 9.5s）· 极速构建核心指标**
   - 画面：巨幕数字滚动翻牌 + 动态能量进度条
   - 核心数字：**\`0.8s\`** 共享池极速构建 / **\`8 项\`** 自动化质量门禁 / **\`100%\`** 离线内网可用
4. **第 4 幕（9.5s – 12.5s）· 所见即所得精修与多端交付**
   - 画面：点选式可视化精修准星锁定界面组件 + \`.pptx\` / \`.docx\` / \`MP4\` 交付徽章浮现
   - 主文案：**点选即精修 · 扫码即体验**
   - 副文案：无需手写一行代码，从创意到发布一气呵成
5. **第 5 幕（12.5s – 15.0s）· 品牌收尾定格**
   - 画面：流光汇聚成织机核心徽章，金色 CTA 按钮脉动
   - 主文案：**让每个灵感，即刻上线**
   - 副文案：织机智造 2026 科创大赛总决赛 · 欢迎现场扫码体验

## 3. 9:16 竖屏高清营销海报要素
- **顶部眉标**：\`LOOMCRAFT AI · 2026 年度新品发布\`
- **视觉主标题**：**一句话智造全栈未来**
- **核心卖点胶囊**：\`6 大多模态引擎\` · \`亚秒级构建\` · \`企业级 RBAC 治理\` · \`一键导出 MP4 / PPTX\`
- **底部落款**：织机智造 AI 智能体创作平台 · 赛场路演专享体验版

## 4. 渲染导出技术约束
- 务必完整保留 \`window.__renderAt(t)\`、\`window.__setPromoMode('video' | 'poster')\`、\`window.__promoMeta\` 与 \`window.__stageReady = true\` 渲染接口
- 保留页面顶部一键调用 \`/api/promo/{appId}/render-video\` 与 \`/api/promo/{appId}/render-poster\` 导出并归档云文件库的能力
`,
    },
  ];

  for (const docSpec of demoDocs) {
    if (existingNames.has(docSpec.fileName)) continue;
    const fileRef = documentStorage.createEmptyDocumentFile(authCtx.accountId, docSpec.fileName);
    documentStorage.writeDocumentTextFile(fileRef.filePath, docSpec.content);
    const created = await documentsDB.createDocument({
      accountId: authCtx.accountId,
      agentId: 'nova',
      fileName: fileRef.fileName,
      filePath: fileRef.filePath,
      summary: docSpec.summary,
      folder: docSpec.folder,
      tags: docSpec.tags,
      visibility: 'public',
      format: 'markdown',
      source: 'user',
      status: 'ready',
    });
    await platformDB.replaceDocumentAcl(
      created.id,
      [{ subjectType: 'role', subjectId: 'role_judge_demo', accessLevel: 'read' }],
      authCtx.accountId,
    );
    createdDocs.push(created.fileName);
  }

  // Attach sample role ACL on existing games so Role Reverse-Lookup looks rich
  const allProjects = await miniprogramDB.queryAllMiniprograms({ page: 1, pageSize: 50 });
  let linkedAclCount = 0;
  for (const p of allProjects.data) {
    if (p.kind === 'minigame') {
      const existingAcl = await platformDB.listProjectAcl(p.appId);
      if (!existingAcl.some((e) => e.subjectType === 'role' && e.subjectId === 'role_judge_demo')) {
        await platformDB.upsertProjectAclEntry({
          appId: p.appId,
          subjectType: 'role',
          subjectId: 'role_judge_demo',
          accessLevel: 'view',
          createdBy: authCtx.accountId,
        });
        linkedAclCount++;
      }
    }
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'platform.seed_demo',
    targetType: 'system',
    targetId: 'demo_pack',
    detail: { createdUsers, createdDocs, linkedAclCount },
  });

  sendOk(res, {
    createdUsers,
    createdAccounts: createdUsers,
    createdDocs,
    createdDocuments: createdDocs,
    linkedAclCount,
    grantedProjectCount: linkedAclCount,
    demoAccounts: demoUsers.map((u) => ({
      username: u.username,
      password: u.password,
      nickname: u.nickname,
      department: u.department,
    })),
  });
}
