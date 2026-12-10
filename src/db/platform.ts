import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  listIndexedChatClawAccountIds,
  loadChatClawAccount,
  resolveChatClawStateDir,
} from '../auth/accounts.js';

let db: SqlJsDatabase | null = null;
let loadedDbPath = '';

export type UserStatus = 'active' | 'disabled';
export type RoleStatus = 'active' | 'disabled';
export type ProjectAccessLevel = 'use' | 'edit' | 'manage';
export type DocumentAccessLevel = 'read' | 'edit' | 'manage';
export type AgentVisibility = 'private' | 'authorized' | 'public';
export type AgentReviewStatus = 'none' | 'pending_review' | 'approved' | 'rejected';
export type FileShareVisibility = 'private' | 'public' | 'passcode';
export type DocumentShareVisibility = 'private' | 'public' | 'passcode';
export type AclSubjectType = 'role' | 'user';
export type AccessRequestStatus = 'pending' | 'approved' | 'rejected';

export interface PermissionDefinition {
  code: string;
  name: string;
  group: string;
  description: string;
}

export const PERMISSION_CATALOG: PermissionDefinition[] = [
  { code: 'dashboard:view', name: '查看驾驶舱', group: '平台总览', description: '查看平台统计概览与运行状态' },
  { code: 'agent:chat', name: '智能体对话', group: '智能体', description: '与授权的智能体对话与协作' },
  { code: 'agent:create', name: '创建管理个人智能体', group: '智能体', description: '创建、配置人设与管理自己的智能体' },
  { code: 'agent:review', name: '审核与推荐智能体', group: '智能体', description: '审批公开共享智能体、执行下架以及设置官方推荐' },
  { code: 'agent:manage_all', name: '全局智能体管理', group: '智能体', description: '管理平台内全部系统与用户创建的智能体及授权' },
  { code: 'project:create', name: '创建项目', group: '项目管理', description: '创建 AI 小程序与 AI 小游戏项目' },
  { code: 'project:edit', name: '编辑项目', group: '项目管理', description: '修改自有或获授权项目的代码、资料与构建' },
  { code: 'project:publish_request', name: '申请发布', group: '项目管理', description: '提交小程序/小游戏发布审核与可见性申请' },
  { code: 'project:review', name: '审核发布', group: '项目管理', description: '审批、驳回或下架平台内小程序与小游戏' },
  { code: 'project:publish_direct', name: '直接发布', group: '项目管理', description: '免审核直接发布与版本回滚' },
  { code: 'project:manage_all', name: '全局项目管理', group: '项目管理', description: '查看与管理平台所有用户的项目及授权' },
  { code: 'project:use', name: '体验已发布作品', group: '发现广场', description: '访问公开及获角色授权的小程序与小游戏' },
  { code: 'document:manage', name: '管理个人文档', group: '文档中心', description: '创建、编辑、导出个人云文档与目录' },
  { code: 'document:manage_all', name: '全局文档管理', group: '文档中心', description: '管理平台内全部文档与共享权限' },
  { code: 'memo:manage', name: '语音备忘管理', group: '工作台', description: '录制与管理语音备忘录' },
  { code: 'user:manage', name: '用户管理', group: '权限治理', description: '新增、编辑、禁用用户与重置密码' },
  { code: 'role:manage', name: '角色管理', group: '权限治理', description: '维护角色、功能权限与资源授权关系' },
  { code: 'model:manage', name: '模型与服务商管理', group: '系统运维', description: '管理大模型服务商、API 密钥、模型清单、默认主备路由与连通性测试' },
  { code: 'system:view', name: '系统监控与审计', group: '系统运维', description: '查看服务器资源看板、运行状态与近期治理留痕概览' },
  { code: 'audit:view', name: '审计日志查看', group: '系统运维', description: '进入审计日志页面，按操作人、动作、时间范围检索全平台治理留痕' },
  { code: 'audit:manage', name: '审计日志清理', group: '系统运维', description: '批量删除审计记录；删除行为本身会写入不可再删除的清理留痕' },
];

export interface RoleRecord {
  id: string;
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  status: RoleStatus;
  permissions: string[];
  allowedAgents: string[];
  allowedModels: string[];
  createdAt: number;
  updatedAt: number;
}

export interface UserProfileRecord {
  accountId: string;
  username: string;
  nickname: string;
  email: string;
  department: string;
  avatarUrl: string;
  status: UserStatus;
  maxProjects: number;
  notes: string;
  lastLoginAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectAclRecord {
  id: string;
  appId: string;
  subjectType: AclSubjectType;
  subjectId: string;
  accessLevel: ProjectAccessLevel;
  createdBy: string;
  createdAt: number;
}

export interface ProjectAccessRequestRecord {
  id: string;
  appId: string;
  accountId: string;
  reason: string;
  status: AccessRequestStatus;
  reviewedBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface DocumentAclRecord {
  id: string;
  documentId: string;
  subjectType: AclSubjectType;
  subjectId: string;
  accessLevel: DocumentAccessLevel;
  createdBy: string;
  createdAt: number;
}

export interface AuditLogRecord {
  id: string;
  accountId: string;
  username: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  createdAt: number;
}

export interface AgentMetadataRecord {
  agentId: string;
  ownerAccountId: string;
  visibility: AgentVisibility;
  category: string;
  description: string;
  tags: string[];
  avatarIcon: string;
  avatarColor: string;
  allowedRoleIds: string[];
  reviewStatus: AgentReviewStatus;
  reviewNote: string;
  reviewedBy: string;
  reviewedAt: number;
  isFeatured: boolean;
  isLocked: boolean;
  isPlatformBuiltin: boolean;
  sourceAgentId: string;
  createdAt: number;
  updatedAt: number;
}

export interface FileShareRecord {
  id: string;
  fileId: string;
  accountId: string;
  shareCode: string;
  visibility: FileShareVisibility;
  passcodeHash: string;
  downloadCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface DocumentShareRecord {
  id: string;
  documentId: string;
  accountId: string;
  shareCode: string;
  visibility: DocumentShareVisibility;
  passcodeHash: string;
  viewCount: number;
  createdAt: number;
  updatedAt: number;
}

function resolvePlatformDbPath(): string {
  return path.join(resolveChatClawStateDir(), 'platform.db');
}

function saveDb(): void {
  if (!db) return;
  const dbPath = resolvePlatformDbPath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
}

export function resetPlatformDbCacheForTests(): void {
  if (db) {
    db.close();
    db = null;
    loadedDbPath = '';
  }
}

async function initDb(): Promise<SqlJsDatabase> {
  const dbPath = resolvePlatformDbPath();
  if (db && loadedDbPath === dbPath) {
    return db;
  }

  const SQL = await initSqlJs();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (fs.existsSync(dbPath)) {
    db = new SQL.Database(fs.readFileSync(dbPath));
  } else {
    db = new SQL.Database();
  }
  loadedDbPath = dbPath;

  db.run(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      permissions_json TEXT NOT NULL DEFAULT '[]',
      allowed_agents_json TEXT NOT NULL DEFAULT '[]',
      allowed_models_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  // Safe schema migration for existing platform.db without allowed_models_json
  const roleColsRes = db.exec(`PRAGMA table_info(roles)`);
  const roleColNames = new Set(
    (roleColsRes[0]?.values || []).map((row) => String(row[1] || '')),
  );
  if (!roleColNames.has('allowed_models_json')) {
    db.run(`ALTER TABLE roles ADD COLUMN allowed_models_json TEXT NOT NULL DEFAULT '[]'`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS user_profiles (
      account_id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      nickname TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      department TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      max_projects INTEGER NOT NULL DEFAULT 50,
      notes TEXT NOT NULL DEFAULT '',
      last_login_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_roles (
      account_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      assigned_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, role_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS project_acl (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      access_level TEXT NOT NULL DEFAULT 'use',
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE (app_id, subject_type, subject_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS project_access_requests (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS document_acl (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      access_level TEXT NOT NULL DEFAULT 'read',
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE (document_id, subject_type, subject_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS agent_metadata (
      agent_id TEXT PRIMARY KEY,
      owner_account_id TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL DEFAULT 'public',
      category TEXT NOT NULL DEFAULT '通用助手',
      description TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      avatar_icon TEXT NOT NULL DEFAULT 'bot',
      avatar_color TEXT NOT NULL DEFAULT 'indigo',
      allowed_role_ids_json TEXT NOT NULL DEFAULT '[]',
      review_status TEXT NOT NULL DEFAULT 'none',
      review_note TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT NOT NULL DEFAULT '',
      reviewed_at INTEGER NOT NULL DEFAULT 0,
      is_featured INTEGER NOT NULL DEFAULT 0,
      is_locked INTEGER NOT NULL DEFAULT 0,
      is_platform_builtin INTEGER NOT NULL DEFAULT 0,
      source_agent_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_studio_agents (
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, agent_id)
    )
  `);

  // Incremental migration for existing agent_metadata tables (never drop/recreate)
  const agentMetaCols = new Set(
    (db.exec(`PRAGMA table_info(agent_metadata)`)[0]?.values || []).map((row) => String(row[1])),
  );
  if (!agentMetaCols.has('review_status')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN review_status TEXT NOT NULL DEFAULT 'none'`);
  }
  if (!agentMetaCols.has('review_note')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN review_note TEXT NOT NULL DEFAULT ''`);
  }
  if (!agentMetaCols.has('reviewed_by')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN reviewed_by TEXT NOT NULL DEFAULT ''`);
  }
  if (!agentMetaCols.has('reviewed_at')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN reviewed_at INTEGER NOT NULL DEFAULT 0`);
  }
  if (!agentMetaCols.has('is_featured')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN is_featured INTEGER NOT NULL DEFAULT 0`);
  }
  if (!agentMetaCols.has('is_locked')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0`);
  }
  if (!agentMetaCols.has('is_platform_builtin')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN is_platform_builtin INTEGER NOT NULL DEFAULT 0`);
  }
  if (!agentMetaCols.has('source_agent_id')) {
    db.run(`ALTER TABLE agent_metadata ADD COLUMN source_agent_id TEXT NOT NULL DEFAULT ''`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS file_shares (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL UNIQUE,
      account_id TEXT NOT NULL,
      share_code TEXT NOT NULL UNIQUE,
      visibility TEXT NOT NULL DEFAULT 'private',
      passcode_hash TEXT NOT NULL DEFAULT '',
      download_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS document_shares (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL UNIQUE,
      account_id TEXT NOT NULL,
      share_code TEXT NOT NULL UNIQUE,
      visibility TEXT NOT NULL DEFAULT 'private',
      passcode_hash TEXT NOT NULL DEFAULT '',
      view_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  // ---- Standalone engine tables (M1/M4) ----
  db.run(`
    CREATE TABLE IF NOT EXISTS model_providers (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL DEFAULT '',
      protocol TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_key_encrypted TEXT NOT NULL DEFAULT '',
      api_key_mask TEXT NOT NULL DEFAULT '',
      auth_header INTEGER NOT NULL DEFAULT 1,
      extra_headers_json TEXT NOT NULL DEFAULT '{}',
      timeout_ms INTEGER NOT NULL DEFAULT 120000,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS model_entries (
      full_id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      name TEXT NOT NULL,
      alias TEXT NOT NULL DEFAULT '',
      reasoning INTEGER NOT NULL DEFAULT 0,
      thinking_default TEXT NOT NULL DEFAULT '',
      input_modalities_json TEXT NOT NULL DEFAULT '["text"]',
      context_window INTEGER NOT NULL DEFAULT 128000,
      max_tokens INTEGER NOT NULL DEFAULT 8192,
      cost_input REAL NOT NULL DEFAULT 0,
      cost_output REAL NOT NULL DEFAULT 0,
      cost_cache_read REAL NOT NULL DEFAULT 0,
      cost_cache_write REAL NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  // Safe schema migration: model-level thinking default ('' = 跟随平台/会话).
  const entryColsRes = db.exec(`PRAGMA table_info(model_entries)`);
  const entryColNames = new Set(
    (entryColsRes[0]?.values || []).map((row) => String(row[1] || '')),
  );
  if (!entryColNames.has('thinking_default')) {
    db.run(`ALTER TABLE model_entries ADD COLUMN thinking_default TEXT NOT NULL DEFAULT ''`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS managed_agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      workspace_dir TEXT NOT NULL,
      model_ref TEXT NOT NULL DEFAULT '',
      thinking_default TEXT NOT NULL DEFAULT 'medium',
      max_steps INTEGER NOT NULL DEFAULT 40,
      allow_web_search INTEGER NOT NULL DEFAULT 0,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS memory_chunks (
      agent_id TEXT NOT NULL,
      file_path TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      PRIMARY KEY (agent_id, file_path, chunk_index)
    )
  `);

  db.run(`CREATE INDEX IF NOT EXISTS idx_memory_chunks_agent ON memory_chunks(agent_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_model_entries_provider ON model_entries(provider_id, sort_order)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_managed_agents_enabled ON managed_agents(is_enabled)`);

  db.run(`CREATE INDEX IF NOT EXISTS idx_user_roles_account ON user_roles(account_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles(role_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_project_acl_app ON project_acl(app_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_project_acl_subject ON project_acl(subject_type, subject_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_project_req_app ON project_access_requests(app_id, status)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_document_acl_doc ON document_acl(document_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_document_acl_subject ON document_acl(subject_type, subject_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_agent_meta_owner ON agent_metadata(owner_account_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_user_studio_agents_account ON user_studio_agents(account_id, created_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_file_shares_account ON file_shares(account_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_file_shares_code ON file_shares(share_code)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_doc_shares_account ON document_shares(account_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_doc_shares_code ON document_shares(share_code)`);

  seedDefaultRoles(db);
  syncLegacyAccountsInternal(db);
  syncDefaultAgentOwnershipsInternal(db);
  saveDb();
  return db;
}

function seedDefaultRoles(database: SqlJsDatabase): void {
  const now = Date.now();
  const defaults: Array<{
    id: string;
    code: string;
    name: string;
    description: string;
    isSystem: number;
    permissions: string[];
  }> = [
    {
      id: 'role_super_admin',
      code: 'super_admin',
      name: '超级管理员',
      description: '拥有平台全部治理、审核、用户与角色管理权限',
      isSystem: 1,
      permissions: ['*'],
    },
    {
      id: 'role_creator',
      code: 'creator',
      name: '智造创作者',
      description: '可调用智能体创建小程序与小游戏、管理个人文档并提交发布申请',
      isSystem: 1,
      permissions: [
        'dashboard:view',
        'agent:chat',
        'agent:create',
        'project:create',
        'project:edit',
        'project:publish_request',
        'project:use',
        'document:manage',
        'memo:manage',
      ],
    },
    {
      id: 'role_reviewer',
      code: 'reviewer',
      name: '发布审核员',
      description: '负责审核待发布的小程序与小游戏、核验体检报告并执行上下架',
      isSystem: 1,
      permissions: [
        'dashboard:view',
        'agent:chat',
        'agent:review',
        'project:review',
        'project:publish_direct',
        'project:use',
        'document:manage',
        'system:view',
      ],
    },
    {
      id: 'role_member',
      code: 'member',
      name: '普通成员',
      description: '可体验公开及所属角色获授权的小程序与小游戏，管理个人文档',
      isSystem: 1,
      permissions: [
        'dashboard:view',
        'agent:chat',
        'project:use',
        'document:manage',
        'memo:manage',
      ],
    },
    {
      id: 'role_judge_demo',
      code: 'judge_demo',
      name: '评委体验组',
      description: '比赛演示专用自定义角色，用于展示指定角色授权访问能力',
      isSystem: 0,
      permissions: ['dashboard:view', 'agent:chat', 'project:use'],
    },
  ];

  for (const role of defaults) {
    const existing = database.exec(`SELECT id, permissions_json FROM roles WHERE code = ?`, [role.code]);
    if (existing.length === 0 || existing[0].values.length === 0) {
      database.run(
        `INSERT INTO roles (id, code, name, description, is_system, status, permissions_json, allowed_agents_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, '[]', ?, ?)`,
        [
          role.id,
          role.code,
          role.name,
          role.description,
          role.isSystem,
          JSON.stringify(role.permissions),
          now,
          now,
        ],
      );
    } else if (role.code === 'creator') {
      const currentPerms = safeJsonArray(existing[0].values[0][1]);
      if (!currentPerms.includes('agent:create')) {
        currentPerms.push('agent:create');
        database.run(`UPDATE roles SET permissions_json = ?, updated_at = ? WHERE code = ?`, [
          JSON.stringify(currentPerms),
          now,
          role.code,
        ]);
      }
    } else if (role.code === 'reviewer') {
      const currentPerms = safeJsonArray(existing[0].values[0][1]);
      if (!currentPerms.includes('agent:review')) {
        currentPerms.push('agent:review');
        database.run(`UPDATE roles SET permissions_json = ?, updated_at = ? WHERE code = ?`, [
          JSON.stringify(currentPerms),
          now,
          role.code,
        ]);
      }
    }
  }
}

function syncLegacyAccountsInternal(database: SqlJsDatabase): void {
  const accountIds = listIndexedChatClawAccountIds();
  if (accountIds.length === 0) return;

  const now = Date.now();
  const legacyAccounts = accountIds
    .map((id) => loadChatClawAccount(id))
    .filter((item): item is NonNullable<typeof item> => item != null);

  for (const acc of legacyAccounts) {
    const exists = database.exec(`SELECT account_id FROM user_profiles WHERE account_id = ?`, [acc.accountId]);
    if (exists.length === 0 || exists[0].values.length === 0) {
      const createdTs = Date.parse(acc.createdAt || '') || now;
      const lastTs = Date.parse(acc.lastConnected || '') || createdTs;
      database.run(
        `INSERT OR IGNORE INTO user_profiles (
          account_id, username, nickname, email, department, avatar_url,
          status, max_projects, notes, last_login_at, created_at, updated_at
        ) VALUES (?, ?, ?, '', '', ?, 'active', 50, '', ?, ?, ?)`,
        [acc.accountId, acc.username, acc.username, acc.avatarUrl || '', lastTs, createdTs, now],
      );
    }
  }

  // Ensure at least one super_admin exists
  const adminCheck = database.exec(
    `SELECT ur.account_id FROM user_roles ur
     JOIN roles r ON r.id = ur.role_id
     WHERE r.code = 'super_admin' LIMIT 1`,
  );
  const hasAnySuperAdmin = adminCheck.length > 0 && adminCheck[0].values.length > 0;

  if (!hasAnySuperAdmin && legacyAccounts.length > 0) {
    const sorted = [...legacyAccounts].sort(
      (a, b) => (Date.parse(a.createdAt || '') || 0) - (Date.parse(b.createdAt || '') || 0),
    );
    const primaryAdmin =
      sorted.find((item) => item.username.toLowerCase() === 'admin') || sorted[0];
    database.run(
      `INSERT OR IGNORE INTO user_roles (account_id, role_id, assigned_at) VALUES (?, 'role_super_admin', ?)`,
      [primaryAdmin.accountId, now],
    );
  }

  // Ensure every user has at least one role (default creator for existing accounts)
  for (const acc of legacyAccounts) {
    const roleCheck = database.exec(`SELECT role_id FROM user_roles WHERE account_id = ? LIMIT 1`, [acc.accountId]);
    if (roleCheck.length === 0 || roleCheck[0].values.length === 0) {
      database.run(
        `INSERT OR IGNORE INTO user_roles (account_id, role_id, assigned_at) VALUES (?, 'role_creator', ?)`,
        [acc.accountId, now],
      );
    }
  }
}

function syncDefaultAgentOwnershipsInternal(database: SqlJsDatabase): void {
  const now = Date.now();
  const assignments: Array<{
    agentId: string;
    ownerUsername: string;
    visibility: AgentVisibility;
    category: string;
    description: string;
    avatarIcon: string;
    avatarColor: string;
    isFeatured?: boolean;
    isLocked?: boolean;
    isPlatformBuiltin?: boolean;
    reviewStatus?: AgentReviewStatus;
  }> = [
    {
      agentId: 'milo',
      ownerUsername: 'root',
      visibility: 'public',
      category: '平台内置',
      description: '织机智造官方全栈架构与工程主脑（公开模板，其他账号可一键克隆独立工作区）',
      avatarIcon: 'layers',
      avatarColor: 'indigo',
      isFeatured: true,
      isLocked: true,
      isPlatformBuiltin: true,
      reviewStatus: 'approved',
    },
    {
      agentId: 'nova',
      ownerUsername: 'root',
      visibility: 'public',
      category: '平台内置',
      description: '织机智造官方主力智造引擎（公开模板，其他账号可一键克隆独立工作区）',
      avatarIcon: 'zap',
      avatarColor: 'cyan',
      isFeatured: true,
      isLocked: true,
      isPlatformBuiltin: true,
      reviewStatus: 'approved',
    },
  ];

  for (const item of assignments) {
    const userRes = database.exec(`SELECT account_id FROM user_profiles WHERE username = ? LIMIT 1`, [item.ownerUsername]);
    if (userRes.length === 0 || userRes[0].values.length === 0) continue;
    const ownerAccountId = String(userRes[0].values[0][0] || '').trim();
    if (!ownerAccountId) continue;

    const metaRes = database.exec(`SELECT owner_account_id FROM agent_metadata WHERE agent_id = ? LIMIT 1`, [item.agentId]);
    if (metaRes.length === 0 || metaRes[0].values.length === 0) {
      database.run(
        `INSERT INTO agent_metadata (
          agent_id, owner_account_id, visibility, category, description,
          tags_json, avatar_icon, avatar_color, allowed_role_ids_json,
          review_status, review_note, reviewed_by, reviewed_at, is_featured,
          is_locked, is_platform_builtin, source_agent_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, '[]', ?, '', ?, ?, ?, ?, ?, '', ?, ?)`,
        [
          item.agentId,
          ownerAccountId,
          item.visibility,
          item.category,
          item.description,
          item.avatarIcon,
          item.avatarColor,
          item.reviewStatus || 'none',
          item.reviewStatus === 'approved' ? 'system' : '',
          item.reviewStatus === 'approved' ? now : 0,
          item.isFeatured ? 1 : 0,
          item.isLocked ? 1 : 0,
          item.isPlatformBuiltin ? 1 : 0,
          now,
          now,
        ],
      );
    } else if (!String(metaRes[0].values[0][0] || '').trim()) {
      database.run(
        `UPDATE agent_metadata
         SET owner_account_id = ?, visibility = ?, is_featured = ?, is_locked = ?, is_platform_builtin = ?,
             review_status = CASE WHEN ? != 'none' THEN ? ELSE review_status END,
             updated_at = ?
         WHERE agent_id = ?`,
        [
          ownerAccountId,
          item.visibility,
          item.isFeatured ? 1 : 0,
          item.isLocked ? 1 : 0,
          item.isPlatformBuiltin ? 1 : 0,
          item.reviewStatus || 'none',
          item.reviewStatus || 'none',
          now,
          item.agentId,
        ],
      );
    }
  }
}

async function withDb<T>(fn: (database: SqlJsDatabase) => T): Promise<T> {
  const database = await initDb();
  return fn(database);
}

// ============ Roles CRUD ============

export async function listRoles(): Promise<RoleRecord[]> {
  return withDb((database) => {
    const result = database.exec(`SELECT * FROM roles ORDER BY is_system DESC, created_at ASC`);
    if (result.length === 0) return [];
    return result[0].values.map((row) => rowToRole(result[0].columns, row));
  });
}

export async function getRoleById(roleId: string): Promise<RoleRecord | null> {
  return withDb((database) => {
    const result = database.exec(`SELECT * FROM roles WHERE id = ?`, [roleId]);
    if (result.length === 0 || result[0].values.length === 0) return null;
    return rowToRole(result[0].columns, result[0].values[0]);
  });
}

export async function getRoleByCode(code: string): Promise<RoleRecord | null> {
  return withDb((database) => {
    const result = database.exec(`SELECT * FROM roles WHERE code = ?`, [code]);
    if (result.length === 0 || result[0].values.length === 0) return null;
    return rowToRole(result[0].columns, result[0].values[0]);
  });
}

export async function createRole(params: {
  code: string;
  name: string;
  description?: string;
  permissions?: string[];
  allowedAgents?: string[];
  allowedModels?: string[];
  status?: RoleStatus;
}): Promise<RoleRecord> {
  return withDb((database) => {
    const now = Date.now();
    const id = `role_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const code = params.code.trim().toLowerCase();
    const name = params.name.trim();
    const description = (params.description || '').trim();
    const permissions = Array.from(new Set((params.permissions || []).filter(Boolean)));
    const allowedAgents = Array.from(new Set((params.allowedAgents || []).filter(Boolean)));
    const allowedModels = Array.from(new Set((params.allowedModels || []).map((m) => String(m).trim()).filter(Boolean)));
    const status = params.status || 'active';

    database.run(
      `INSERT INTO roles (id, code, name, description, is_system, status, permissions_json, allowed_agents_json, allowed_models_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        code,
        name,
        description,
        status,
        JSON.stringify(permissions),
        JSON.stringify(allowedAgents),
        JSON.stringify(allowedModels),
        now,
        now,
      ],
    );
    saveDb();
    return {
      id,
      code,
      name,
      description,
      isSystem: false,
      status,
      permissions,
      allowedAgents,
      allowedModels,
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function updateRole(
  roleId: string,
  updates: {
    name?: string;
    description?: string;
    status?: RoleStatus;
    permissions?: string[];
    allowedAgents?: string[];
    allowedModels?: string[];
  },
): Promise<RoleRecord | null> {
  return withDb((database) => {
    const current = database.exec(`SELECT * FROM roles WHERE id = ?`, [roleId]);
    if (current.length === 0 || current[0].values.length === 0) return null;
    const role = rowToRole(current[0].columns, current[0].values[0]);

    const setClause = ['updated_at = ?'];
    const values: Array<string | number> = [Date.now()];
    if (updates.name !== undefined) {
      setClause.push('name = ?');
      values.push(updates.name.trim());
    }
    if (updates.description !== undefined) {
      setClause.push('description = ?');
      values.push(updates.description.trim());
    }
    if (updates.status !== undefined && role.code !== 'super_admin') {
      setClause.push('status = ?');
      values.push(updates.status);
    }
    if (updates.permissions !== undefined && role.code !== 'super_admin') {
      setClause.push('permissions_json = ?');
      values.push(JSON.stringify(Array.from(new Set(updates.permissions.filter(Boolean)))));
    }
    if (updates.allowedAgents !== undefined) {
      setClause.push('allowed_agents_json = ?');
      values.push(JSON.stringify(Array.from(new Set(updates.allowedAgents.filter(Boolean)))));
    }
    if (updates.allowedModels !== undefined && role.code !== 'super_admin') {
      setClause.push('allowed_models_json = ?');
      values.push(
        JSON.stringify(Array.from(new Set(updates.allowedModels.map((m) => String(m).trim()).filter(Boolean)))),
      );
    }
    values.push(roleId);
    database.run(`UPDATE roles SET ${setClause.join(', ')} WHERE id = ?`, values);
    saveDb();
    const updated = database.exec(`SELECT * FROM roles WHERE id = ?`, [roleId]);
    return rowToRole(updated[0].columns, updated[0].values[0]);
  });
}

export async function deleteRole(roleId: string): Promise<{ deleted: boolean; reason?: string }> {
  return withDb((database) => {
    const existing = database.exec(`SELECT * FROM roles WHERE id = ?`, [roleId]);
    if (existing.length === 0 || existing[0].values.length === 0) {
      return { deleted: false, reason: 'Role not found' };
    }
    const role = rowToRole(existing[0].columns, existing[0].values[0]);
    if (role.isSystem) {
      return { deleted: false, reason: 'Cannot delete built-in system role' };
    }
    database.run(`DELETE FROM user_roles WHERE role_id = ?`, [roleId]);
    database.run(`DELETE FROM project_acl WHERE subject_type = 'role' AND subject_id = ?`, [roleId]);
    database.run(`DELETE FROM document_acl WHERE subject_type = 'role' AND subject_id = ?`, [roleId]);
    database.run(`DELETE FROM roles WHERE id = ?`, [roleId]);
    saveDb();
    return { deleted: true };
  });
}

// ============ User Profiles & User-Role Binding ============

export async function syncLegacyAccounts(): Promise<void> {
  await withDb((database) => {
    syncLegacyAccountsInternal(database);
    saveDb();
  });
}

export async function upsertUserProfile(params: {
  accountId: string;
  username: string;
  nickname?: string;
  email?: string;
  department?: string;
  avatarUrl?: string;
  status?: UserStatus;
  maxProjects?: number;
  notes?: string;
  lastLoginAt?: number;
}): Promise<UserProfileRecord> {
  return withDb((database) => {
    const now = Date.now();
    const existing = database.exec(`SELECT * FROM user_profiles WHERE account_id = ?`, [params.accountId]);
    if (existing.length === 0 || existing[0].values.length === 0) {
      database.run(
        `INSERT INTO user_profiles (
          account_id, username, nickname, email, department, avatar_url,
          status, max_projects, notes, last_login_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          params.accountId,
          params.username,
          (params.nickname || params.username).trim(),
          (params.email || '').trim(),
          (params.department || '').trim(),
          params.avatarUrl || '',
          params.status || 'active',
          params.maxProjects ?? 50,
          (params.notes || '').trim(),
          params.lastLoginAt ?? now,
          now,
          now,
        ],
      );
    } else {
      const setClause = ['updated_at = ?'];
      const values: Array<string | number> = [now];
      if (params.nickname !== undefined) { setClause.push('nickname = ?'); values.push(params.nickname.trim()); }
      if (params.email !== undefined) { setClause.push('email = ?'); values.push(params.email.trim()); }
      if (params.department !== undefined) { setClause.push('department = ?'); values.push(params.department.trim()); }
      if (params.avatarUrl !== undefined) { setClause.push('avatar_url = ?'); values.push(params.avatarUrl); }
      if (params.status !== undefined) { setClause.push('status = ?'); values.push(params.status); }
      if (params.maxProjects !== undefined) { setClause.push('max_projects = ?'); values.push(params.maxProjects); }
      if (params.notes !== undefined) { setClause.push('notes = ?'); values.push(params.notes.trim()); }
      if (params.lastLoginAt !== undefined) { setClause.push('last_login_at = ?'); values.push(params.lastLoginAt); }
      values.push(params.accountId);
      database.run(`UPDATE user_profiles SET ${setClause.join(', ')} WHERE account_id = ?`, values);
    }
    saveDb();
    const res = database.exec(`SELECT * FROM user_profiles WHERE account_id = ?`, [params.accountId]);
    return rowToUserProfile(res[0].columns, res[0].values[0]);
  });
}

export async function getUserProfile(accountId: string): Promise<UserProfileRecord | null> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM user_profiles WHERE account_id = ?`, [accountId]);
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToUserProfile(res[0].columns, res[0].values[0]);
  });
}

export async function listUserProfiles(): Promise<UserProfileRecord[]> {
  return withDb((database) => {
    syncLegacyAccountsInternal(database);
    const res = database.exec(`SELECT * FROM user_profiles ORDER BY created_at ASC`);
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToUserProfile(res[0].columns, row));
  });
}

export async function deleteUserProfile(accountId: string): Promise<void> {
  await withDb((database) => {
    database.run(`DELETE FROM user_roles WHERE account_id = ?`, [accountId]);
    database.run(`DELETE FROM user_studio_agents WHERE account_id = ?`, [accountId]);
    database.run(`DELETE FROM project_acl WHERE subject_type = 'user' AND subject_id = ?`, [accountId]);
    database.run(`DELETE FROM document_acl WHERE subject_type = 'user' AND subject_id = ?`, [accountId]);
    database.run(`DELETE FROM project_access_requests WHERE account_id = ?`, [accountId]);
    database.run(`DELETE FROM file_shares WHERE account_id = ?`, [accountId]);
    database.run(`DELETE FROM document_shares WHERE account_id = ?`, [accountId]);
    database.run(`DELETE FROM user_profiles WHERE account_id = ?`, [accountId]);
    saveDb();
  });
}

export async function getUserRoles(accountId: string): Promise<RoleRecord[]> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT r.* FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.account_id = ?
       ORDER BY r.is_system DESC, r.created_at ASC`,
      [accountId],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToRole(res[0].columns, row));
  });
}

export async function setUserRoles(accountId: string, roleIds: string[]): Promise<RoleRecord[]> {
  return withDb((database) => {
    const now = Date.now();
    const uniqueRoleIds = Array.from(new Set(roleIds.filter(Boolean)));
    database.run(`DELETE FROM user_roles WHERE account_id = ?`, [accountId]);
    for (const roleId of uniqueRoleIds) {
      const exists = database.exec(`SELECT id FROM roles WHERE id = ?`, [roleId]);
      if (exists.length > 0 && exists[0].values.length > 0) {
        database.run(
          `INSERT OR IGNORE INTO user_roles (account_id, role_id, assigned_at) VALUES (?, ?, ?)`,
          [accountId, roleId, now],
        );
      }
    }
    saveDb();
    const res = database.exec(
      `SELECT r.* FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.account_id = ?
       ORDER BY r.is_system DESC, r.created_at ASC`,
      [accountId],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToRole(res[0].columns, row));
  });
}

export async function listAccountIdsByRole(roleId: string): Promise<string[]> {
  return withDb((database) => {
    const res = database.exec(`SELECT account_id FROM user_roles WHERE role_id = ?`, [roleId]);
    if (res.length === 0) return [];
    return res[0].values.map((row) => String(row[0]));
  });
}

export async function setRoleMembers(roleId: string, accountIds: string[]): Promise<string[]> {
  return withDb((database) => {
    const now = Date.now();
    const unique = Array.from(new Set(accountIds.filter(Boolean)));
    database.run(`DELETE FROM user_roles WHERE role_id = ?`, [roleId]);
    for (const accountId of unique) {
      database.run(
        `INSERT OR IGNORE INTO user_roles (account_id, role_id, assigned_at) VALUES (?, ?, ?)`,
        [accountId, roleId, now],
      );
    }
    saveDb();
    return unique;
  });
}

export async function countSuperAdmins(): Promise<number> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT COUNT(DISTINCT ur.account_id) FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       JOIN user_profiles up ON up.account_id = ur.account_id
       WHERE r.code = 'super_admin' AND up.status = 'active'`,
    );
    return Number(res[0]?.values[0]?.[0] ?? 0);
  });
}

// ============ Project ACL & Access Requests ============

export async function listProjectAcl(appId: string): Promise<ProjectAclRecord[]> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT * FROM project_acl WHERE app_id = ? ORDER BY subject_type ASC, created_at ASC`,
      [appId],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToProjectAcl(res[0].columns, row));
  });
}

export async function listProjectAclBySubject(
  subjectType: AclSubjectType,
  subjectIds: string[],
): Promise<ProjectAclRecord[]> {
  if (subjectIds.length === 0) return [];
  return withDb((database) => {
    const placeholders = subjectIds.map(() => '?').join(', ');
    const res = database.exec(
      `SELECT * FROM project_acl WHERE subject_type = ? AND subject_id IN (${placeholders})`,
      [subjectType, ...subjectIds],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToProjectAcl(res[0].columns, row));
  });
}

export async function replaceProjectAcl(
  appId: string,
  entries: Array<{ subjectType: AclSubjectType; subjectId: string; accessLevel: ProjectAccessLevel }>,
  createdBy: string,
): Promise<ProjectAclRecord[]> {
  return withDb((database) => {
    const now = Date.now();
    database.run(`DELETE FROM project_acl WHERE app_id = ?`, [appId]);
    for (const entry of entries) {
      if (!entry.subjectId) continue;
      database.run(
        `INSERT OR REPLACE INTO project_acl (id, app_id, subject_type, subject_id, access_level, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          `pacl_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
          appId,
          entry.subjectType,
          entry.subjectId,
          entry.accessLevel || 'use',
          createdBy,
          now,
        ],
      );
    }
    saveDb();
    const res = database.exec(`SELECT * FROM project_acl WHERE app_id = ? ORDER BY created_at ASC`, [appId]);
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToProjectAcl(res[0].columns, row));
  });
}

export async function upsertProjectAclEntry(params: {
  appId: string;
  subjectType: AclSubjectType;
  subjectId: string;
  accessLevel: ProjectAccessLevel;
  createdBy: string;
}): Promise<ProjectAclRecord> {
  return withDb((database) => {
    const now = Date.now();
    const id = `pacl_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    database.run(
      `INSERT INTO project_acl (id, app_id, subject_type, subject_id, access_level, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id, subject_type, subject_id) DO UPDATE SET access_level = excluded.access_level`,
      [id, params.appId, params.subjectType, params.subjectId, params.accessLevel, params.createdBy, now],
    );
    saveDb();
    const res = database.exec(
      `SELECT * FROM project_acl WHERE app_id = ? AND subject_type = ? AND subject_id = ?`,
      [params.appId, params.subjectType, params.subjectId],
    );
    return rowToProjectAcl(res[0].columns, res[0].values[0]);
  });
}

export async function deleteProjectAclByApp(appId: string): Promise<void> {
  await withDb((database) => {
    database.run(`DELETE FROM project_acl WHERE app_id = ?`, [appId]);
    database.run(`DELETE FROM project_access_requests WHERE app_id = ?`, [appId]);
    saveDb();
  });
}

export async function createProjectAccessRequest(params: {
  appId: string;
  accountId: string;
  reason?: string;
}): Promise<ProjectAccessRequestRecord> {
  return withDb((database) => {
    const now = Date.now();
    const existing = database.exec(
      `SELECT * FROM project_access_requests WHERE app_id = ? AND account_id = ? AND status = 'pending' LIMIT 1`,
      [params.appId, params.accountId],
    );
    if (existing.length > 0 && existing[0].values.length > 0) {
      return rowToAccessRequest(existing[0].columns, existing[0].values[0]);
    }
    const id = `preq_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    database.run(
      `INSERT INTO project_access_requests (id, app_id, account_id, reason, status, reviewed_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', '', ?, ?)`,
      [id, params.appId, params.accountId, (params.reason || '').trim(), now, now],
    );
    saveDb();
    return {
      id,
      appId: params.appId,
      accountId: params.accountId,
      reason: (params.reason || '').trim(),
      status: 'pending',
      reviewedBy: '',
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function listProjectAccessRequests(appId: string): Promise<ProjectAccessRequestRecord[]> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT * FROM project_access_requests WHERE app_id = ? ORDER BY created_at DESC`,
      [appId],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToAccessRequest(res[0].columns, row));
  });
}

export async function decideProjectAccessRequest(
  requestId: string,
  decision: 'approved' | 'rejected',
  reviewedBy: string,
): Promise<ProjectAccessRequestRecord | null> {
  return withDb((database) => {
    const existing = database.exec(`SELECT * FROM project_access_requests WHERE id = ?`, [requestId]);
    if (existing.length === 0 || existing[0].values.length === 0) return null;
    const reqRecord = rowToAccessRequest(existing[0].columns, existing[0].values[0]);
    const now = Date.now();
    database.run(
      `UPDATE project_access_requests SET status = ?, reviewed_by = ?, updated_at = ? WHERE id = ?`,
      [decision, reviewedBy, now, requestId],
    );
    if (decision === 'approved') {
      database.run(
        `INSERT INTO project_acl (id, app_id, subject_type, subject_id, access_level, created_by, created_at)
         VALUES (?, ?, 'user', ?, 'use', ?, ?)
         ON CONFLICT(app_id, subject_type, subject_id) DO NOTHING`,
        [`pacl_${randomUUID().replace(/-/g, '').slice(0, 12)}`, reqRecord.appId, reqRecord.accountId, reviewedBy, now],
      );
    }
    saveDb();
    const updated = database.exec(`SELECT * FROM project_access_requests WHERE id = ?`, [requestId]);
    return rowToAccessRequest(updated[0].columns, updated[0].values[0]);
  });
}

// ============ Document ACL ============

export async function listDocumentAcl(documentId: string): Promise<DocumentAclRecord[]> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT * FROM document_acl WHERE document_id = ? ORDER BY subject_type ASC, created_at ASC`,
      [documentId],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToDocumentAcl(res[0].columns, row));
  });
}

export async function listDocumentAclBySubject(
  subjectType: AclSubjectType,
  subjectIds: string[],
): Promise<DocumentAclRecord[]> {
  if (subjectIds.length === 0) return [];
  return withDb((database) => {
    const placeholders = subjectIds.map(() => '?').join(', ');
    const res = database.exec(
      `SELECT * FROM document_acl WHERE subject_type = ? AND subject_id IN (${placeholders})`,
      [subjectType, ...subjectIds],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToDocumentAcl(res[0].columns, row));
  });
}

export async function replaceDocumentAcl(
  documentId: string,
  entries: Array<{ subjectType: AclSubjectType; subjectId: string; accessLevel: DocumentAccessLevel }>,
  createdBy: string,
): Promise<DocumentAclRecord[]> {
  return withDb((database) => {
    const now = Date.now();
    database.run(`DELETE FROM document_acl WHERE document_id = ?`, [documentId]);
    for (const entry of entries) {
      if (!entry.subjectId) continue;
      database.run(
        `INSERT OR REPLACE INTO document_acl (id, document_id, subject_type, subject_id, access_level, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          `dacl_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
          documentId,
          entry.subjectType,
          entry.subjectId,
          entry.accessLevel || 'read',
          createdBy,
          now,
        ],
      );
    }
    saveDb();
    const res = database.exec(`SELECT * FROM document_acl WHERE document_id = ? ORDER BY created_at ASC`, [documentId]);
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToDocumentAcl(res[0].columns, row));
  });
}

export async function deleteDocumentAclByDocument(documentId: string): Promise<void> {
  await withDb((database) => {
    database.run(`DELETE FROM document_acl WHERE document_id = ?`, [documentId]);
    saveDb();
  });
}

// ============ Audit Logs ============

export async function appendAuditLog(params: {
  accountId: string;
  username?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
}): Promise<AuditLogRecord> {
  return withDb((database) => {
    const now = Date.now();
    const id = `aud_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    database.run(
      `INSERT INTO audit_logs (id, account_id, username, action, target_type, target_id, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.accountId,
        params.username || '',
        params.action,
        params.targetType || '',
        params.targetId || '',
        JSON.stringify(params.detail || {}),
        now,
      ],
    );
    saveDb();
    return {
      id,
      accountId: params.accountId,
      username: params.username || '',
      action: params.action,
      targetType: params.targetType || '',
      targetId: params.targetId || '',
      detail: params.detail || {},
      createdAt: now,
    };
  });
}

export async function queryAuditLogs(params: {
  page?: number;
  pageSize?: number;
  action?: string;
  /** 动作类别前缀（如 user / project / tool），按 `前缀.` 匹配 */
  actionPrefix?: string;
  accountId?: string;
  /** 关键词：模糊匹配操作人、动作、对象 ID 与详情 JSON */
  keyword?: string;
  targetType?: string;
  /** 起始时间（毫秒，含） */
  startTime?: number;
  /** 结束时间（毫秒，含） */
  endTime?: number;
} = {}): Promise<{ data: AuditLogRecord[]; total: number; page: number; pageSize: number; totalPages: number }> {
  return withDb((database) => {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
    const offset = (page - 1) * pageSize;
    const conditions: string[] = [];
    const values: Array<string | number> = [];
    if (params.action) {
      conditions.push('action = ?');
      values.push(params.action);
    } else if (params.actionPrefix) {
      conditions.push("(action = ? OR action LIKE ? ESCAPE '\\')");
      values.push(params.actionPrefix, `${params.actionPrefix.replace(/[%_]/g, (m) => `\\${m}`)}.%`);
    }
    if (params.accountId) {
      conditions.push('account_id = ?');
      values.push(params.accountId);
    }
    if (params.targetType) {
      conditions.push('target_type = ?');
      values.push(params.targetType);
    }
    const keyword = String(params.keyword || '').trim();
    if (keyword) {
      const like = `%${keyword.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      conditions.push(
        "(username LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR target_id LIKE ? ESCAPE '\\' OR detail_json LIKE ? ESCAPE '\\')",
      );
      values.push(like, like, like, like);
    }
    if (Number.isFinite(params.startTime)) {
      conditions.push('created_at >= ?');
      values.push(Number(params.startTime));
    }
    if (Number.isFinite(params.endTime)) {
      conditions.push('created_at <= ?');
      values.push(Number(params.endTime));
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = database.exec(`SELECT COUNT(*) FROM audit_logs ${whereClause}`, values);
    const total = Number(countRes[0]?.values[0]?.[0] ?? 0);
    const dataRes = database.exec(
      `SELECT * FROM audit_logs ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...values, pageSize, offset],
    );
    const data = dataRes.length > 0
      ? dataRes[0].values.map((row) => rowToAuditLog(dataRes[0].columns, row))
      : [];
    return { data, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  });
}

/** 审计动作枚举，用于前端筛选下拉（按出现频次排序） */
export async function listAuditActions(): Promise<Array<{ action: string; count: number }>> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT action, COUNT(*) AS c FROM audit_logs GROUP BY action ORDER BY c DESC, action ASC`,
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => ({
      action: String(row[0] ?? ''),
      count: Number(row[1] ?? 0),
    }));
  });
}

/**
 * 「审计日志本身被清理」这个动作的动作码。
 *
 * 这类记录描述的是「谁在什么时候删掉了哪些留痕」。一旦它们自己也能被删掉，
 * 清理行为就完全失去痕迹，等于给洗证据留了后门——所以批量删除一律跳过它们，
 * 并把被跳过的 id 如实回报给调用方。
 */
export const AUDIT_PURGE_ACTION = 'platform.audit_purge';

/** 单次批量删除上限：sql.js 是单线程 WASM，一次删太多会长时间占住落盘。 */
export const MAX_AUDIT_DELETE_BATCH = 200;

/**
 * 按 id 批量删除审计记录。
 *
 * 幂等：重复 id 只会删一次；不存在的 id 不报错，归入 skipped 的 not_found。
 * 删除是物理删除且不可恢复，调用方必须完成二次确认。
 */
export async function deleteAuditLogs(ids: string[]): Promise<{
  deleted: string[];
  skipped: Array<{ id: string; reason: 'protected' | 'not_found' }>;
}> {
  return withDb((database) => {
    const safeIds = Array.from(
      new Set(
        (Array.isArray(ids) ? ids : [])
          .map((id) => String(id ?? '').trim())
          .filter(Boolean),
      ),
    ).slice(0, MAX_AUDIT_DELETE_BATCH);
    if (safeIds.length === 0) return { deleted: [], skipped: [] };

    const placeholders = safeIds.map(() => '?').join(', ');
    const found = database.exec(
      `SELECT id, action FROM audit_logs WHERE id IN (${placeholders})`,
      safeIds,
    );
    const actionsById = new Map<string, string>(
      found.length > 0
        ? found[0].values.map((row) => [String(row[0] ?? ''), String(row[1] ?? '')])
        : [],
    );

    const deleted: string[] = [];
    const skipped: Array<{ id: string; reason: 'protected' | 'not_found' }> = [];
    for (const id of safeIds) {
      const action = actionsById.get(id);
      if (action === undefined) {
        skipped.push({ id, reason: 'not_found' });
      } else if (action === AUDIT_PURGE_ACTION) {
        skipped.push({ id, reason: 'protected' });
      } else {
        deleted.push(id);
      }
    }

    if (deleted.length > 0) {
      database.run(
        `DELETE FROM audit_logs WHERE id IN (${deleted.map(() => '?').join(', ')})`,
        deleted,
      );
      saveDb();
    }
    return { deleted, skipped };
  });
}

// ============ Row Mappers ============

function safeJsonArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

function safeJsonObject(raw: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function rowToRole(columns: readonly string[], row: readonly unknown[]): RoleRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    code: String(map.code),
    name: String(map.name),
    description: String(map.description ?? ''),
    isSystem: Number(map.is_system ?? 0) === 1,
    status: (String(map.status || 'active') as RoleStatus),
    permissions: safeJsonArray(map.permissions_json),
    allowedAgents: safeJsonArray(map.allowed_agents_json),
    allowedModels: safeJsonArray(map.allowed_models_json),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToUserProfile(columns: readonly string[], row: readonly unknown[]): UserProfileRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    accountId: String(map.account_id),
    username: String(map.username),
    nickname: String(map.nickname ?? map.username ?? ''),
    email: String(map.email ?? ''),
    department: String(map.department ?? ''),
    avatarUrl: String(map.avatar_url ?? ''),
    status: (String(map.status || 'active') as UserStatus),
    maxProjects: Number(map.max_projects ?? 50),
    notes: String(map.notes ?? ''),
    lastLoginAt: Number(map.last_login_at ?? 0),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToProjectAcl(columns: readonly string[], row: readonly unknown[]): ProjectAclRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    appId: String(map.app_id),
    subjectType: String(map.subject_type) as AclSubjectType,
    subjectId: String(map.subject_id),
    accessLevel: String(map.access_level || 'use') as ProjectAccessLevel,
    createdBy: String(map.created_by ?? ''),
    createdAt: Number(map.created_at ?? 0),
  };
}

function rowToAccessRequest(columns: readonly string[], row: readonly unknown[]): ProjectAccessRequestRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    appId: String(map.app_id),
    accountId: String(map.account_id),
    reason: String(map.reason ?? ''),
    status: String(map.status || 'pending') as AccessRequestStatus,
    reviewedBy: String(map.reviewed_by ?? ''),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToDocumentAcl(columns: readonly string[], row: readonly unknown[]): DocumentAclRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    documentId: String(map.document_id),
    subjectType: String(map.subject_type) as AclSubjectType,
    subjectId: String(map.subject_id),
    accessLevel: String(map.access_level || 'read') as DocumentAccessLevel,
    createdBy: String(map.created_by ?? ''),
    createdAt: Number(map.created_at ?? 0),
  };
}

function rowToAuditLog(columns: readonly string[], row: readonly unknown[]): AuditLogRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    accountId: String(map.account_id),
    username: String(map.username ?? ''),
    action: String(map.action),
    targetType: String(map.target_type ?? ''),
    targetId: String(map.target_id ?? ''),
    detail: safeJsonObject(map.detail_json),
    createdAt: Number(map.created_at ?? 0),
  };
}

function rowToAgentMetadata(columns: readonly string[], row: readonly unknown[]): AgentMetadataRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  const vis = String(map.visibility || 'public');
  const rev = String(map.review_status || 'none');
  return {
    agentId: String(map.agent_id),
    ownerAccountId: String(map.owner_account_id ?? ''),
    visibility: (vis === 'private' || vis === 'authorized' || vis === 'public' ? vis : 'public') as AgentVisibility,
    category: String(map.category ?? '通用助手'),
    description: String(map.description ?? ''),
    tags: safeJsonArray(map.tags_json),
    avatarIcon: String(map.avatar_icon ?? 'bot'),
    avatarColor: String(map.avatar_color ?? 'indigo'),
    allowedRoleIds: safeJsonArray(map.allowed_role_ids_json),
    reviewStatus: (
      rev === 'pending_review' || rev === 'approved' || rev === 'rejected' ? rev : 'none'
    ) as AgentReviewStatus,
    reviewNote: String(map.review_note ?? ''),
    reviewedBy: String(map.reviewed_by ?? ''),
    reviewedAt: Number(map.reviewed_at ?? 0),
    isFeatured: Number(map.is_featured ?? 0) === 1,
    isLocked: Number(map.is_locked ?? 0) === 1,
    isPlatformBuiltin: Number(map.is_platform_builtin ?? 0) === 1,
    sourceAgentId: String(map.source_agent_id ?? ''),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

// ============ Agent Metadata ============

export async function listAgentMetadata(): Promise<AgentMetadataRecord[]> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM agent_metadata ORDER BY updated_at DESC`);
  if (!res.length) return [];
  return res[0].values.map((row) => rowToAgentMetadata(res[0].columns, row));
}

export async function getAgentMetadata(agentId: string): Promise<AgentMetadataRecord | null> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM agent_metadata WHERE agent_id = ?`, [agentId]);
  if (!res.length || !res[0].values.length) return null;
  return rowToAgentMetadata(res[0].columns, res[0].values[0]);
}

export async function upsertAgentMetadata(input: {
  agentId: string;
  ownerAccountId?: string;
  visibility?: AgentVisibility;
  category?: string;
  description?: string;
  tags?: string[];
  avatarIcon?: string;
  avatarColor?: string;
  allowedRoleIds?: string[];
  reviewStatus?: AgentReviewStatus;
  reviewNote?: string;
  reviewedBy?: string;
  reviewedAt?: number;
  isFeatured?: boolean;
  isLocked?: boolean;
  isPlatformBuiltin?: boolean;
  sourceAgentId?: string;
}): Promise<AgentMetadataRecord> {
  const database = await initDb();
  const existing = await getAgentMetadata(input.agentId);
  const now = Date.now();
  const next: AgentMetadataRecord = {
    agentId: input.agentId,
    ownerAccountId: input.ownerAccountId !== undefined ? input.ownerAccountId : (existing?.ownerAccountId ?? ''),
    visibility: input.visibility ?? existing?.visibility ?? 'private',
    category: input.category !== undefined ? input.category : (existing?.category ?? '通用助手'),
    description: input.description !== undefined ? input.description : (existing?.description ?? ''),
    tags: input.tags !== undefined ? input.tags : (existing?.tags ?? []),
    avatarIcon: input.avatarIcon !== undefined ? input.avatarIcon : (existing?.avatarIcon ?? 'bot'),
    avatarColor: input.avatarColor !== undefined ? input.avatarColor : (existing?.avatarColor ?? 'indigo'),
    allowedRoleIds: input.allowedRoleIds !== undefined ? input.allowedRoleIds : (existing?.allowedRoleIds ?? []),
    reviewStatus: input.reviewStatus !== undefined ? input.reviewStatus : (existing?.reviewStatus ?? 'none'),
    reviewNote: input.reviewNote !== undefined ? input.reviewNote : (existing?.reviewNote ?? ''),
    reviewedBy: input.reviewedBy !== undefined ? input.reviewedBy : (existing?.reviewedBy ?? ''),
    reviewedAt: input.reviewedAt !== undefined ? input.reviewedAt : (existing?.reviewedAt ?? 0),
    isFeatured: input.isFeatured !== undefined ? input.isFeatured : (existing?.isFeatured ?? false),
    isLocked: input.isLocked !== undefined ? input.isLocked : (existing?.isLocked ?? false),
    isPlatformBuiltin: input.isPlatformBuiltin !== undefined ? input.isPlatformBuiltin : (existing?.isPlatformBuiltin ?? false),
    sourceAgentId: input.sourceAgentId !== undefined ? input.sourceAgentId : (existing?.sourceAgentId ?? ''),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  database.run(
    `INSERT INTO agent_metadata (
      agent_id, owner_account_id, visibility, category, description,
      tags_json, avatar_icon, avatar_color, allowed_role_ids_json,
      review_status, review_note, reviewed_by, reviewed_at, is_featured,
      is_locked, is_platform_builtin, source_agent_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET
      owner_account_id = excluded.owner_account_id,
      visibility = excluded.visibility,
      category = excluded.category,
      description = excluded.description,
      tags_json = excluded.tags_json,
      avatar_icon = excluded.avatar_icon,
      avatar_color = excluded.avatar_color,
      allowed_role_ids_json = excluded.allowed_role_ids_json,
      review_status = excluded.review_status,
      review_note = excluded.review_note,
      reviewed_by = excluded.reviewed_by,
      reviewed_at = excluded.reviewed_at,
      is_featured = excluded.is_featured,
      is_locked = excluded.is_locked,
      is_platform_builtin = excluded.is_platform_builtin,
      source_agent_id = excluded.source_agent_id,
      updated_at = excluded.updated_at`,
    [
      next.agentId,
      next.ownerAccountId,
      next.visibility,
      next.category,
      next.description,
      JSON.stringify(next.tags),
      next.avatarIcon,
      next.avatarColor,
      JSON.stringify(next.allowedRoleIds),
      next.reviewStatus,
      next.reviewNote,
      next.reviewedBy,
      next.reviewedAt,
      next.isFeatured ? 1 : 0,
      next.isLocked ? 1 : 0,
      next.isPlatformBuiltin ? 1 : 0,
      next.sourceAgentId,
      next.createdAt,
      next.updatedAt,
    ],
  );
  saveDb();
  return next;
}

export async function deleteAgentMetadata(agentId: string): Promise<void> {
  const database = await initDb();
  database.run(`DELETE FROM agent_metadata WHERE agent_id = ?`, [agentId]);
  database.run(`DELETE FROM user_studio_agents WHERE agent_id = ?`, [agentId]);
  saveDb();
}

export async function listUserStudioAgentIds(accountId: string): Promise<string[]> {
  const database = await initDb();
  const res = database.exec(
    `SELECT agent_id FROM user_studio_agents WHERE account_id = ? ORDER BY created_at DESC`,
    [accountId],
  );
  if (!res.length) return [];
  return res[0].values.map((row) => String(row[0]));
}

export async function addUserStudioAgent(accountId: string, agentId: string): Promise<void> {
  const database = await initDb();
  database.run(
    `INSERT OR REPLACE INTO user_studio_agents (account_id, agent_id, created_at) VALUES (?, ?, ?)`,
    [accountId, agentId, Date.now()],
  );
  saveDb();
}

export async function removeUserStudioAgent(accountId: string, agentId: string): Promise<void> {
  const database = await initDb();
  database.run(`DELETE FROM user_studio_agents WHERE account_id = ? AND agent_id = ?`, [accountId, agentId]);
  saveDb();
}

export async function clearNonOwnerStudioPins(agentId: string, ownerAccountId: string): Promise<void> {
  const database = await initDb();
  if (ownerAccountId) {
    database.run(`DELETE FROM user_studio_agents WHERE agent_id = ? AND account_id != ?`, [agentId, ownerAccountId]);
  } else {
    database.run(`DELETE FROM user_studio_agents WHERE agent_id = ?`, [agentId]);
  }
  saveDb();
}

// ============ File Shares ============

function rowToFileShare(columns: readonly string[], row: readonly unknown[]): FileShareRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  const vis = String(map.visibility || 'private');
  return {
    id: String(map.id),
    fileId: String(map.file_id),
    accountId: String(map.account_id),
    shareCode: String(map.share_code),
    visibility: (vis === 'public' || vis === 'passcode' ? vis : 'private') as FileShareVisibility,
    passcodeHash: String(map.passcode_hash ?? ''),
    downloadCount: Number(map.download_count ?? 0),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

export async function listFileSharesByAccount(accountId: string): Promise<FileShareRecord[]> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM file_shares WHERE account_id = ? ORDER BY updated_at DESC`, [accountId]);
  if (!res.length) return [];
  return res[0].values.map((row) => rowToFileShare(res[0].columns, row));
}

export async function getFileShareByFileId(fileId: string): Promise<FileShareRecord | null> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM file_shares WHERE file_id = ?`, [fileId]);
  if (!res.length || !res[0].values.length) return null;
  return rowToFileShare(res[0].columns, res[0].values[0]);
}

export async function getFileShareByCode(shareCode: string): Promise<FileShareRecord | null> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM file_shares WHERE share_code = ?`, [shareCode]);
  if (!res.length || !res[0].values.length) return null;
  return rowToFileShare(res[0].columns, res[0].values[0]);
}

export async function upsertFileShare(input: {
  fileId: string;
  accountId: string;
  visibility: FileShareVisibility;
  passcodeHash?: string;
}): Promise<FileShareRecord> {
  const database = await initDb();
  const existing = await getFileShareByFileId(input.fileId);
  const now = Date.now();
  const id = existing?.id || `fsh_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const shareCode = existing?.shareCode || randomUUID().replace(/-/g, '').slice(0, 10);
  const passcodeHash = input.passcodeHash !== undefined ? input.passcodeHash : (existing?.passcodeHash ?? '');

  database.run(
    `INSERT INTO file_shares (id, file_id, account_id, share_code, visibility, passcode_hash, download_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(file_id) DO UPDATE SET
       visibility = excluded.visibility,
       passcode_hash = excluded.passcode_hash,
       updated_at = excluded.updated_at`,
    [
      id,
      input.fileId,
      input.accountId,
      shareCode,
      input.visibility,
      passcodeHash,
      existing?.downloadCount ?? 0,
      existing?.createdAt ?? now,
      now,
    ],
  );
  saveDb();
  return (await getFileShareByFileId(input.fileId))!;
}

export async function incrementFileShareDownload(shareCode: string): Promise<void> {
  const database = await initDb();
  database.run(
    `UPDATE file_shares SET download_count = download_count + 1, updated_at = ? WHERE share_code = ?`,
    [Date.now(), shareCode],
  );
  saveDb();
}

export async function deleteFileShareByFileId(fileId: string): Promise<void> {
  const database = await initDb();
  database.run(`DELETE FROM file_shares WHERE file_id = ?`, [fileId]);
  saveDb();
}

// ============ Document Shares ============

function rowToDocumentShare(columns: readonly string[], row: readonly unknown[]): DocumentShareRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  const vis = String(map.visibility || 'private');
  return {
    id: String(map.id),
    documentId: String(map.document_id),
    accountId: String(map.account_id),
    shareCode: String(map.share_code),
    visibility: (vis === 'public' || vis === 'passcode' ? vis : 'private') as DocumentShareVisibility,
    passcodeHash: String(map.passcode_hash ?? ''),
    viewCount: Number(map.view_count ?? 0),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

export async function listDocumentSharesByAccount(accountId: string): Promise<DocumentShareRecord[]> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM document_shares WHERE account_id = ? ORDER BY updated_at DESC`, [accountId]);
  if (!res.length) return [];
  return res[0].values.map((row) => rowToDocumentShare(res[0].columns, row));
}

export async function getDocumentShareByDocumentId(documentId: string): Promise<DocumentShareRecord | null> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM document_shares WHERE document_id = ?`, [documentId]);
  if (!res.length || !res[0].values.length) return null;
  return rowToDocumentShare(res[0].columns, res[0].values[0]);
}

export async function getDocumentShareByCode(shareCode: string): Promise<DocumentShareRecord | null> {
  const database = await initDb();
  const res = database.exec(`SELECT * FROM document_shares WHERE share_code = ?`, [shareCode]);
  if (!res.length || !res[0].values.length) return null;
  return rowToDocumentShare(res[0].columns, res[0].values[0]);
}

export async function upsertDocumentShare(input: {
  documentId: string;
  accountId: string;
  visibility: DocumentShareVisibility;
  passcodeHash?: string;
}): Promise<DocumentShareRecord> {
  const database = await initDb();
  const existing = await getDocumentShareByDocumentId(input.documentId);
  const now = Date.now();
  const id = existing?.id || `dsh_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const shareCode = existing?.shareCode || randomUUID().replace(/-/g, '').slice(0, 10);
  const passcodeHash = input.passcodeHash !== undefined ? input.passcodeHash : (existing?.passcodeHash ?? '');

  database.run(
    `INSERT INTO document_shares (id, document_id, account_id, share_code, visibility, passcode_hash, view_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id) DO UPDATE SET
       visibility = excluded.visibility,
       passcode_hash = excluded.passcode_hash,
       updated_at = excluded.updated_at`,
    [
      id,
      input.documentId,
      input.accountId,
      shareCode,
      input.visibility,
      passcodeHash,
      existing?.viewCount ?? 0,
      existing?.createdAt ?? now,
      now,
    ],
  );
  saveDb();
  return (await getDocumentShareByDocumentId(input.documentId))!;
}

export async function incrementDocumentShareView(shareCode: string): Promise<void> {
  const database = await initDb();
  database.run(
    `UPDATE document_shares SET view_count = view_count + 1, updated_at = ? WHERE share_code = ?`,
    [Date.now(), shareCode],
  );
  saveDb();
}

export async function deleteDocumentShareByDocumentId(documentId: string): Promise<void> {
  const database = await initDb();
  database.run(`DELETE FROM document_shares WHERE document_id = ?`, [documentId]);
  saveDb();
}

// ============ Model Providers / Entries / Platform Settings (M1) ============

export interface ModelProviderRecord {
  id: string;
  label: string;
  protocol: string;
  baseUrl: string;
  apiKeyEncrypted: string;
  apiKeyMask: string;
  authHeader: boolean;
  extraHeaders: Record<string, string>;
  timeoutMs: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ModelEntryRecord {
  fullId: string;
  providerId: string;
  modelId: string;
  name: string;
  alias: string;
  reasoning: boolean;
  /** Model-level default thinking level; '' means "inherit" (session/platform). */
  thinkingDefault: string;
  inputModalities: string[];
  contextWindow: number;
  maxTokens: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  enabled: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface ManagedAgentRecord {
  id: string;
  name: string;
  workspaceDir: string;
  modelRef: string;
  thinkingDefault: string;
  maxSteps: number;
  allowWebSearch: boolean;
  isEnabled: boolean;
  createdAt: number;
  updatedAt: number;
}

function rowToModelProvider(columns: readonly string[], row: readonly unknown[]): ModelProviderRecord {
  const map: Record<string, unknown> = {};
  columns.forEach((col, idx) => { map[col] = row[idx]; });
  return {
    id: String(map.id ?? ''),
    label: String(map.label ?? ''),
    protocol: String(map.protocol ?? 'openai-completions'),
    baseUrl: String(map.base_url ?? ''),
    apiKeyEncrypted: String(map.api_key_encrypted ?? ''),
    apiKeyMask: String(map.api_key_mask ?? ''),
    authHeader: Number(map.auth_header ?? 1) !== 0,
    extraHeaders: safeJsonObject(String(map.extra_headers_json ?? '{}')) as Record<string, string>,
    timeoutMs: Number(map.timeout_ms ?? 120000),
    enabled: Number(map.enabled ?? 1) !== 0,
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToModelEntry(columns: readonly string[], row: readonly unknown[]): ModelEntryRecord {
  const map: Record<string, unknown> = {};
  columns.forEach((col, idx) => { map[col] = row[idx]; });
  return {
    fullId: String(map.full_id ?? ''),
    providerId: String(map.provider_id ?? ''),
    modelId: String(map.model_id ?? ''),
    name: String(map.name ?? ''),
    alias: String(map.alias ?? ''),
    reasoning: Number(map.reasoning ?? 0) !== 0,
    thinkingDefault: String(map.thinking_default ?? ''),
    inputModalities: safeJsonArray(map.input_modalities_json),
    contextWindow: Number(map.context_window ?? 128000),
    maxTokens: Number(map.max_tokens ?? 8192),
    costInput: Number(map.cost_input ?? 0),
    costOutput: Number(map.cost_output ?? 0),
    costCacheRead: Number(map.cost_cache_read ?? 0),
    costCacheWrite: Number(map.cost_cache_write ?? 0),
    enabled: Number(map.enabled ?? 1) !== 0,
    sortOrder: Number(map.sort_order ?? 0),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToManagedAgent(columns: readonly string[], row: readonly unknown[]): ManagedAgentRecord {
  const map: Record<string, unknown> = {};
  columns.forEach((col, idx) => { map[col] = row[idx]; });
  return {
    id: String(map.id ?? ''),
    name: String(map.name ?? ''),
    workspaceDir: String(map.workspace_dir ?? ''),
    modelRef: String(map.model_ref ?? ''),
    thinkingDefault: String(map.thinking_default ?? 'medium'),
    maxSteps: Number(map.max_steps ?? 40),
    allowWebSearch: Number(map.allow_web_search ?? 0) !== 0,
    isEnabled: Number(map.is_enabled ?? 1) !== 0,
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

export async function listModelProviders(): Promise<ModelProviderRecord[]> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM model_providers ORDER BY created_at ASC`);
    if (!res.length) return [];
    return res[0].values.map((row) => rowToModelProvider(res[0].columns, row));
  });
}

export async function getModelProvider(providerId: string): Promise<ModelProviderRecord | null> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM model_providers WHERE id = ?`, [providerId]);
    if (!res.length || !res[0].values.length) return null;
    return rowToModelProvider(res[0].columns, res[0].values[0]);
  });
}

export async function upsertModelProvider(input: {
  id: string;
  label?: string;
  protocol: string;
  baseUrl: string;
  apiKeyEncrypted?: string;
  apiKeyMask?: string;
  authHeader?: boolean;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
  enabled?: boolean;
}): Promise<ModelProviderRecord> {
  return withDb((database) => {
    const existingRes = database.exec(`SELECT * FROM model_providers WHERE id = ?`, [input.id]);
    const existing = existingRes.length && existingRes[0].values.length
      ? rowToModelProvider(existingRes[0].columns, existingRes[0].values[0])
      : null;
    const now = Date.now();
    const next: ModelProviderRecord = {
      id: input.id,
      label: input.label !== undefined ? input.label : (existing?.label ?? ''),
      protocol: input.protocol || existing?.protocol || 'openai-completions',
      baseUrl: input.baseUrl !== undefined ? input.baseUrl : (existing?.baseUrl ?? ''),
      apiKeyEncrypted: input.apiKeyEncrypted !== undefined ? input.apiKeyEncrypted : (existing?.apiKeyEncrypted ?? ''),
      apiKeyMask: input.apiKeyMask !== undefined ? input.apiKeyMask : (existing?.apiKeyMask ?? ''),
      authHeader: input.authHeader !== undefined ? input.authHeader : (existing?.authHeader ?? true),
      extraHeaders: input.extraHeaders !== undefined ? input.extraHeaders : (existing?.extraHeaders ?? {}),
      timeoutMs: input.timeoutMs !== undefined ? input.timeoutMs : (existing?.timeoutMs ?? 120000),
      enabled: input.enabled !== undefined ? input.enabled : (existing?.enabled ?? true),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    database.run(
      `INSERT INTO model_providers (
        id, label, protocol, base_url, api_key_encrypted, api_key_mask,
        auth_header, extra_headers_json, timeout_ms, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        label = excluded.label,
        protocol = excluded.protocol,
        base_url = excluded.base_url,
        api_key_encrypted = excluded.api_key_encrypted,
        api_key_mask = excluded.api_key_mask,
        auth_header = excluded.auth_header,
        extra_headers_json = excluded.extra_headers_json,
        timeout_ms = excluded.timeout_ms,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at`,
      [
        next.id,
        next.label,
        next.protocol,
        next.baseUrl,
        next.apiKeyEncrypted,
        next.apiKeyMask,
        next.authHeader ? 1 : 0,
        JSON.stringify(next.extraHeaders),
        next.timeoutMs,
        next.enabled ? 1 : 0,
        next.createdAt,
        next.updatedAt,
      ],
    );
    saveDb();
    return next;
  });
}

export async function deleteModelProvider(providerId: string): Promise<void> {
  return withDb((database) => {
    database.run(`DELETE FROM model_entries WHERE provider_id = ?`, [providerId]);
    database.run(`DELETE FROM model_providers WHERE id = ?`, [providerId]);
    saveDb();
  });
}

export async function listModelEntries(providerId?: string): Promise<ModelEntryRecord[]> {
  return withDb((database) => {
    const res = providerId
      ? database.exec(`SELECT * FROM model_entries WHERE provider_id = ? ORDER BY sort_order ASC, created_at ASC`, [providerId])
      : database.exec(`SELECT * FROM model_entries ORDER BY provider_id ASC, sort_order ASC, created_at ASC`);
    if (!res.length) return [];
    return res[0].values.map((row) => rowToModelEntry(res[0].columns, row));
  });
}

export async function getModelEntry(fullId: string): Promise<ModelEntryRecord | null> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM model_entries WHERE full_id = ?`, [fullId]);
    if (!res.length || !res[0].values.length) return null;
    return rowToModelEntry(res[0].columns, res[0].values[0]);
  });
}

export async function upsertModelEntry(input: {
  providerId: string;
  modelId: string;
  name?: string;
  alias?: string;
  reasoning?: boolean;
  thinkingDefault?: string;
  inputModalities?: string[];
  contextWindow?: number;
  maxTokens?: number;
  costInput?: number;
  costOutput?: number;
  costCacheRead?: number;
  costCacheWrite?: number;
  enabled?: boolean;
  sortOrder?: number;
}): Promise<ModelEntryRecord> {
  return withDb((database) => {
    const fullId = `${input.providerId}/${input.modelId}`;
    const existingRes = database.exec(`SELECT * FROM model_entries WHERE full_id = ?`, [fullId]);
    const existing = existingRes.length && existingRes[0].values.length
      ? rowToModelEntry(existingRes[0].columns, existingRes[0].values[0])
      : null;
    const now = Date.now();
    const next: ModelEntryRecord = {
      fullId,
      providerId: input.providerId,
      modelId: input.modelId,
      name: input.name !== undefined ? input.name : (existing?.name ?? input.modelId),
      alias: input.alias !== undefined ? input.alias : (existing?.alias ?? ''),
      reasoning: input.reasoning !== undefined ? input.reasoning : (existing?.reasoning ?? false),
      thinkingDefault:
        input.thinkingDefault !== undefined ? input.thinkingDefault : (existing?.thinkingDefault ?? ''),
      inputModalities: input.inputModalities !== undefined ? input.inputModalities : (existing?.inputModalities ?? ['text']),
      contextWindow: input.contextWindow !== undefined ? input.contextWindow : (existing?.contextWindow ?? 128000),
      maxTokens: input.maxTokens !== undefined ? input.maxTokens : (existing?.maxTokens ?? 8192),
      costInput: input.costInput !== undefined ? input.costInput : (existing?.costInput ?? 0),
      costOutput: input.costOutput !== undefined ? input.costOutput : (existing?.costOutput ?? 0),
      costCacheRead: input.costCacheRead !== undefined ? input.costCacheRead : (existing?.costCacheRead ?? 0),
      costCacheWrite: input.costCacheWrite !== undefined ? input.costCacheWrite : (existing?.costCacheWrite ?? 0),
      enabled: input.enabled !== undefined ? input.enabled : (existing?.enabled ?? true),
      sortOrder: input.sortOrder !== undefined ? input.sortOrder : (existing?.sortOrder ?? 0),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    database.run(
      `INSERT INTO model_entries (
        full_id, provider_id, model_id, name, alias, reasoning, thinking_default,
        input_modalities_json, context_window, max_tokens,
        cost_input, cost_output, cost_cache_read, cost_cache_write,
        enabled, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(full_id) DO UPDATE SET
        name = excluded.name,
        alias = excluded.alias,
        reasoning = excluded.reasoning,
        thinking_default = excluded.thinking_default,
        input_modalities_json = excluded.input_modalities_json,
        context_window = excluded.context_window,
        max_tokens = excluded.max_tokens,
        cost_input = excluded.cost_input,
        cost_output = excluded.cost_output,
        cost_cache_read = excluded.cost_cache_read,
        cost_cache_write = excluded.cost_cache_write,
        enabled = excluded.enabled,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at`,
      [
        next.fullId,
        next.providerId,
        next.modelId,
        next.name,
        next.alias,
        next.reasoning ? 1 : 0,
        next.thinkingDefault,
        JSON.stringify(next.inputModalities),
        next.contextWindow,
        next.maxTokens,
        next.costInput,
        next.costOutput,
        next.costCacheRead,
        next.costCacheWrite,
        next.enabled ? 1 : 0,
        next.sortOrder,
        next.createdAt,
        next.updatedAt,
      ],
    );
    saveDb();
    return next;
  });
}

export async function deleteModelEntry(fullId: string): Promise<void> {
  return withDb((database) => {
    database.run(`DELETE FROM model_entries WHERE full_id = ?`, [fullId]);
    saveDb();
  });
}

export async function getPlatformSetting<T = unknown>(key: string, fallback?: T): Promise<T | undefined> {
  return withDb((database) => {
    const res = database.exec(`SELECT value_json FROM platform_settings WHERE key = ?`, [key]);
    if (!res.length || !res[0].values.length) return fallback;
    try {
      return JSON.parse(String(res[0].values[0][0])) as T;
    } catch {
      return fallback;
    }
  });
}

export async function setPlatformSetting(key: string, value: unknown): Promise<void> {
  return withDb((database) => {
    database.run(
      `INSERT INTO platform_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value ?? null), Date.now()],
    );
    saveDb();
  });
}

export async function listPlatformSettings(): Promise<Record<string, unknown>> {
  return withDb((database) => {
    const res = database.exec(`SELECT key, value_json FROM platform_settings`);
    const out: Record<string, unknown> = {};
    if (!res.length) return out;
    for (const row of res[0].values) {
      try {
        out[String(row[0])] = JSON.parse(String(row[1]));
      } catch {
        out[String(row[0])] = null;
      }
    }
    return out;
  });
}

// ============ Managed Agents (M4) ============

export async function listManagedAgents(): Promise<ManagedAgentRecord[]> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM managed_agents ORDER BY created_at ASC`);
    if (!res.length) return [];
    return res[0].values.map((row) => rowToManagedAgent(res[0].columns, row));
  });
}

export async function getManagedAgent(agentId: string): Promise<ManagedAgentRecord | null> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM managed_agents WHERE id = ?`, [agentId]);
    if (!res.length || !res[0].values.length) return null;
    return rowToManagedAgent(res[0].columns, res[0].values[0]);
  });
}

export async function upsertManagedAgent(input: {
  id: string;
  name?: string;
  workspaceDir: string;
  modelRef?: string;
  thinkingDefault?: string;
  maxSteps?: number;
  allowWebSearch?: boolean;
  isEnabled?: boolean;
}): Promise<ManagedAgentRecord> {
  return withDb((database) => {
    const existingRes = database.exec(`SELECT * FROM managed_agents WHERE id = ?`, [input.id]);
    const existing = existingRes.length && existingRes[0].values.length
      ? rowToManagedAgent(existingRes[0].columns, existingRes[0].values[0])
      : null;
    const now = Date.now();
    const next: ManagedAgentRecord = {
      id: input.id,
      name: input.name !== undefined ? input.name : (existing?.name ?? input.id),
      workspaceDir: input.workspaceDir || existing?.workspaceDir || '',
      modelRef: input.modelRef !== undefined ? input.modelRef : (existing?.modelRef ?? ''),
      // Deprecated: thinking depth now comes from `model_entries.thinking_default`
      // then the platform setting. The column is kept (dropping it would force a
      // table rebuild) and always written empty so it cannot be mistaken for a
      // live control again.
      thinkingDefault: input.thinkingDefault ?? '',
      maxSteps: input.maxSteps ?? existing?.maxSteps ?? 40,
      allowWebSearch: input.allowWebSearch !== undefined ? input.allowWebSearch : (existing?.allowWebSearch ?? false),
      isEnabled: input.isEnabled !== undefined ? input.isEnabled : (existing?.isEnabled ?? true),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    database.run(
      `INSERT INTO managed_agents (
        id, name, workspace_dir, model_ref, thinking_default,
        max_steps, allow_web_search, is_enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        workspace_dir = excluded.workspace_dir,
        model_ref = excluded.model_ref,
        thinking_default = excluded.thinking_default,
        max_steps = excluded.max_steps,
        allow_web_search = excluded.allow_web_search,
        is_enabled = excluded.is_enabled,
        updated_at = excluded.updated_at`,
      [
        next.id,
        next.name,
        next.workspaceDir,
        next.modelRef,
        next.thinkingDefault,
        next.maxSteps,
        next.allowWebSearch ? 1 : 0,
        next.isEnabled ? 1 : 0,
        next.createdAt,
        next.updatedAt,
      ],
    );
    saveDb();
    return next;
  });
}

export async function deleteManagedAgent(agentId: string): Promise<void> {
  return withDb((database) => {
    database.run(`DELETE FROM managed_agents WHERE id = ?`, [agentId]);
    saveDb();
  });
}


// ============ Memory Chunks (D8: SQLite-backed memory index) ============

export interface MemoryChunkRecord {
  agentId: string;
  filePath: string;
  chunkIndex: number;
  content: string;
  mtimeMs: number;
}

export async function replaceMemoryChunks(
  agentId: string,
  chunks: Array<{ filePath: string; chunkIndex: number; content: string; mtimeMs: number }>,
): Promise<void> {
  return withDb((database) => {
    database.run(`DELETE FROM memory_chunks WHERE agent_id = ?`, [agentId]);
    for (const chunk of chunks) {
      database.run(
        `INSERT OR REPLACE INTO memory_chunks (agent_id, file_path, chunk_index, content, mtime_ms)
         VALUES (?, ?, ?, ?, ?)`,
        [agentId, chunk.filePath, chunk.chunkIndex, chunk.content, chunk.mtimeMs],
      );
    }
    saveDb();
  });
}

export async function listMemoryChunks(agentId: string): Promise<MemoryChunkRecord[]> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT agent_id, file_path, chunk_index, content, mtime_ms FROM memory_chunks WHERE agent_id = ? ORDER BY file_path ASC, chunk_index ASC`,
      [agentId],
    );
    if (!res.length) return [];
    return res[0].values.map((row) => ({
      agentId: String(row[0]),
      filePath: String(row[1]),
      chunkIndex: Number(row[2]),
      content: String(row[3]),
      mtimeMs: Number(row[4]),
    }));
  });
}

export async function deleteMemoryChunks(agentId: string): Promise<void> {
  return withDb((database) => {
    database.run(`DELETE FROM memory_chunks WHERE agent_id = ?`, [agentId]);
    saveDb();
  });
}
