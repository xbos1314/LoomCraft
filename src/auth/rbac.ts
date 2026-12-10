import * as platformDB from '../db/platform.js';
import {
  listAllowedAgentIds,
  loadChatClawAccount,
} from './accounts.js';

export interface UserAuthProfile {
  accountId: string;
  username: string;
  nickname: string;
  email: string;
  department: string;
  avatarUrl: string;
  status: platformDB.UserStatus;
  maxProjects: number;
  roles: Array<{
    id: string;
    code: string;
    name: string;
    isSystem: boolean;
  }>;
  roleIds: string[];
  roleCodes: string[];
  permissions: string[];
  isSuperAdmin: boolean;
  allowedAgentIds: string[];
  allowedModels: string[];
}

export async function getUserAuthProfile(accountId: string): Promise<UserAuthProfile | null> {
  await platformDB.syncLegacyAccounts();
  let profile = await platformDB.getUserProfile(accountId);
  const account = loadChatClawAccount(accountId);
  if (!profile && account) {
    profile = await platformDB.upsertUserProfile({
      accountId: account.accountId,
      username: account.username,
      nickname: account.username,
      avatarUrl: account.avatarUrl || '',
    });
  }
  if (!profile) return null;

  const roles = (await platformDB.getUserRoles(accountId)).filter((r) => r.status === 'active');
  const permissionSet = new Set<string>();
  let isSuperAdmin = false;
  const roleAllowedAgents = new Set<string>();
  let anyRoleHasUnrestrictedAgents = false;
  const roleAllowedModels = new Set<string>();
  let anyRoleHasUnrestrictedModels = false;

  for (const role of roles) {
    if (role.code === 'super_admin' || role.permissions.includes('*')) {
      isSuperAdmin = true;
      permissionSet.add('*');
    }
    for (const perm of role.permissions) {
      permissionSet.add(perm);
    }
    if (role.allowedAgents.length === 0) {
      anyRoleHasUnrestrictedAgents = true;
    } else {
      for (const agentId of role.allowedAgents) {
        roleAllowedAgents.add(agentId);
      }
    }
    if (!role.allowedModels || role.allowedModels.length === 0) {
      anyRoleHasUnrestrictedModels = true;
    } else {
      for (const modelRef of role.allowedModels) {
        roleAllowedModels.add(modelRef);
      }
    }
  }

  // Combine user-level allowedAgentIds (legacy CLI/account config) with role-level allowedAgents
  const userAgentIds = listAllowedAgentIds(accountId);
  let effectiveAgents: string[] = [];
  if (isSuperAdmin) {
    effectiveAgents = userAgentIds; // empty means all
  } else if (userAgentIds.length > 0) {
    effectiveAgents = userAgentIds;
  } else if (!anyRoleHasUnrestrictedAgents && roleAllowedAgents.size > 0) {
    effectiveAgents = Array.from(roleAllowedAgents);
  }

  const effectiveModels: string[] =
    isSuperAdmin || anyRoleHasUnrestrictedModels || roleAllowedModels.size === 0
      ? []
      : Array.from(roleAllowedModels);

  return {
    accountId: profile.accountId,
    username: profile.username,
    nickname: profile.nickname || profile.username,
    email: profile.email,
    department: profile.department,
    avatarUrl: account?.avatarUrl || profile.avatarUrl || '',
    status: profile.status,
    maxProjects: profile.maxProjects,
    roles: roles.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      isSystem: r.isSystem,
    })),
    roleIds: roles.map((r) => r.id),
    roleCodes: roles.map((r) => r.code),
    permissions: Array.from(permissionSet),
    isSuperAdmin,
    allowedAgentIds: effectiveAgents,
    allowedModels: effectiveModels,
  };
}

export async function isUserActive(accountId: string): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile) return false;
  return profile.status === 'active';
}

export async function hasPermission(accountId: string, permissionCode: string): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile || profile.status !== 'active') return false;
  if (profile.isSuperAdmin || profile.permissions.includes('*')) return true;
  return profile.permissions.includes(permissionCode);
}

export async function hasAnyPermission(accountId: string, permissionCodes: string[]): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile || profile.status !== 'active') return false;
  if (profile.isSuperAdmin || profile.permissions.includes('*')) return true;
  return permissionCodes.some((code) => profile.permissions.includes(code));
}

/**
 * 运行/对话权限（严格单租户归属隔离）：
 * 为彻底避免不同账号共享同一工作空间与记忆文件导致记忆错乱，
 * 任何用户只能直接运行/对话自己名下的智能体；他人公开的智能体只能作为模板克隆后使用。
 */
export function canUserRunAgentWithProfile(
  profile: UserAuthProfile,
  _agentId: string,
  meta: platformDB.AgentMetadataRecord | null,
): boolean {
  if (profile.status !== 'active') return false;
  return Boolean(meta && meta.ownerAccountId && meta.ownerAccountId === profile.accountId);
}

/**
 * 模板可见性权限（用于智能体模板广场浏览、预览与克隆，不包含直接运行他人工作区权限）
 */
export function canUserViewAgentTemplateWithProfile(
  profile: UserAuthProfile,
  _agentId: string,
  meta: platformDB.AgentMetadataRecord | null,
): boolean {
  if (profile.status !== 'active') return false;
  if (profile.isSuperAdmin || profile.permissions.includes('agent:manage_all')) return true;
  if (meta && meta.ownerAccountId && meta.ownerAccountId === profile.accountId) return true;
  if (meta && meta.reviewStatus === 'pending_review' && profile.permissions.includes('agent:review')) return true;
  if (!meta) return false;
  return meta.visibility === 'public';
}

export async function canUserAccessAgentWithRbac(accountId: string, agentId: string): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile || profile.status !== 'active') return false;
  const meta = await platformDB.getAgentMetadata(agentId);
  return canUserRunAgentWithProfile(profile, agentId, meta);
}

export function canUserAccessAgentWithProfile(
  profile: UserAuthProfile,
  agentId: string,
  meta: platformDB.AgentMetadataRecord | null,
): boolean {
  return canUserRunAgentWithProfile(profile, agentId, meta);
}

export async function canUserManageAgent(
  accountId: string,
  ownerAccountId: string,
  isLocked = false,
): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile || profile.status !== 'active') return false;
  // 平台初始化的锁定内置主助手不允许普通用户修改或删除（仅超管可维护）
  if (isLocked) {
    return profile.isSuperAdmin;
  }
  if (profile.isSuperAdmin || profile.permissions.includes('agent:manage_all')) return true;
  return Boolean(ownerAccountId && ownerAccountId === accountId);
}

export function canUserUseModelWithProfile(
  profile: UserAuthProfile | null,
  modelRef: string,
): boolean {
  const normalized = String(modelRef || '').trim();
  if (!normalized) return true;
  if (!profile || profile.status !== 'active') return false;
  if (profile.isSuperAdmin || !profile.allowedModels || profile.allowedModels.length === 0) {
    return true;
  }
  return profile.allowedModels.includes(normalized);
}

export async function canUserUseModel(accountId: string, modelRef: string): Promise<boolean> {
  const profile = await getUserAuthProfile(accountId);
  return canUserUseModelWithProfile(profile, modelRef);
}

export function filterAllowedModelsForProfile<T extends { model: string }>(
  profile: UserAuthProfile | null,
  models: T[],
): T[] {
  if (!profile || profile.isSuperAdmin || !profile.allowedModels || profile.allowedModels.length === 0) {
    return models;
  }
  const allowSet = new Set(profile.allowedModels);
  return models.filter((item) => allowSet.has(item.model));
}

const ACCESS_RANK: Record<platformDB.ProjectAccessLevel, number> = {
  use: 1,
  edit: 2,
  manage: 3,
};

export async function getUserProjectAccessLevel(
  accountId: string,
  appId: string,
  ownerAccountId: string,
): Promise<platformDB.ProjectAccessLevel | null> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile || profile.status !== 'active') return null;
  if (ownerAccountId === accountId || profile.isSuperAdmin || profile.permissions.includes('project:manage_all')) {
    return 'manage';
  }
  const aclList = await platformDB.listProjectAcl(appId);
  let bestLevel: platformDB.ProjectAccessLevel | null = null;
  for (const entry of aclList) {
    const matched =
      (entry.subjectType === 'user' && entry.subjectId === accountId) ||
      (entry.subjectType === 'role' && profile.roleIds.includes(entry.subjectId));
    if (matched) {
      if (!bestLevel || ACCESS_RANK[entry.accessLevel] > ACCESS_RANK[bestLevel]) {
        bestLevel = entry.accessLevel;
      }
    }
  }
  return bestLevel;
}

const DOC_ACCESS_RANK: Record<platformDB.DocumentAccessLevel, number> = {
  read: 1,
  edit: 2,
  manage: 3,
};

export async function getUserDocumentAccessLevel(
  accountId: string,
  documentId: string,
  ownerAccountId: string,
): Promise<platformDB.DocumentAccessLevel | null> {
  const profile = await getUserAuthProfile(accountId);
  if (!profile || profile.status !== 'active') return null;
  if (ownerAccountId === accountId || profile.isSuperAdmin || profile.permissions.includes('document:manage_all')) {
    return 'manage';
  }
  const aclList = await platformDB.listDocumentAcl(documentId);
  let bestLevel: platformDB.DocumentAccessLevel | null = null;
  for (const entry of aclList) {
    const matched =
      (entry.subjectType === 'user' && entry.subjectId === accountId) ||
      (entry.subjectType === 'role' && profile.roleIds.includes(entry.subjectId));
    if (matched) {
      if (!bestLevel || DOC_ACCESS_RANK[entry.accessLevel] > DOC_ACCESS_RANK[bestLevel]) {
        bestLevel = entry.accessLevel;
      }
    }
  }
  return bestLevel;
}
