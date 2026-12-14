import { openDatabase, type SqlDatabase } from './sqlite.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

import { getProjectKindMeta, normalizeProjectKind } from '../miniprogram/kind-meta.js';

import { resolveLoomCraftDataDir } from '../config/env.js';
import { logger } from '../util/logger.js';

const DB_DIR = path.join(resolveLoomCraftDataDir(), 'miniprogram');
const DB_PATH = path.join(DB_DIR, 'projects.db');

let db: SqlDatabase | null = null;

export type ProjectKind = 'miniapp' | 'minigame' | 'dashboard' | 'slides' | 'scene3d' | 'promo';
export type MiniprogramStatus = 'creating' | 'ready' | 'failed' | 'archived';
export type PublishStatus = 'unpublished' | 'pending_review' | 'published' | 'rejected';
export type ProjectVisibility = 'private' | 'authorized' | 'public' | 'passcode';
export type MiniprogramTaskType = 'create' | 'update' | 'build' | 'manual_update' | 'publish';
export type MiniprogramTaskStatus = 'pending' | 'running' | 'completed' | 'failed';
export type ReleaseStatus = 'pending' | 'approved' | 'rejected' | 'archived';

export interface Miniprogram {
  id: string;
  appId: string;
  accountId: string;
  agentId: string;
  /** Conversation this project was created in; later revisions default to it. */
  agentSessionId: string;
  kind: ProjectKind;
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  status: MiniprogramStatus;
  publishStatus: PublishStatus;
  publishedVersion: number;
  visibility: ProjectVisibility;
  passcodeHash: string;
  runtimeConfig: Record<string, unknown>;
  viewCount: number;
  rootDir: string;
  appDir: string;
  dataDir: string;
  distDir: string;
  publicPath: string;
  publicUrl: string;
  iconUrl: string;
  coverUrl: string;
  techStack: string;
  templateName: string;
  sqlitePath: string;
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

export interface MiniprogramTask {
  id: string;
  appId: string | null;
  accountId: string;
  agentId: string;
  taskType: MiniprogramTaskType;
  status: MiniprogramTaskStatus;
  prompt: string;
  notes: string;
  requestMessageId: string;
  resultMessageId: string;
  errorMessage: string;
  createdAt: number;
  updatedAt: number;
}

export interface MiniprogramRevision {
  id: string;
  appId: string;
  accountId: string;
  agentId: string;
  version: number;
  changeSummary: string;
  promptSnapshot: string;
  createdAt: number;
}

export interface MiniprogramRelease {
  id: string;
  appId: string;
  version: number;
  changelog: string;
  snapshotDir: string;
  validationReport: Record<string, unknown>;
  status: ReleaseStatus;
  submittedBy: string;
  reviewedBy: string;
  reviewNote: string;
  /** 该版本申请的可见性（public/passcode），审核通过时才写到项目上；空串表示不涉及变更。 */
  requestedVisibility: string;
  createdAt: number;
  updatedAt: number;
}

export interface MinigameScoreRecord {
  id: string;
  appId: string;
  playerId: string;
  playerName: string;
  playerAvatar: string;
  score: number;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface MinigameSaveRecord {
  appId: string;
  playerId: string;
  slot: string;
  payload: Record<string, unknown>;
  updatedAt: number;
}

export interface CreateMiniprogramParams {
  appId: string;
  accountId: string;
  agentId: string;
  agentSessionId?: string;
  kind?: ProjectKind;
  name: string;
  summary?: string;
  description?: string;
  category?: string;
  tags?: string[];
  status?: MiniprogramStatus;
  publishStatus?: PublishStatus;
  visibility?: ProjectVisibility;
  runtimeConfig?: Record<string, unknown>;
  rootDir: string;
  appDir: string;
  dataDir: string;
  distDir: string;
  publicPath: string;
  publicUrl: string;
  techStack?: string;
  templateName?: string;
  coverUrl?: string;
}

export interface UpdateMiniprogramParams {
  agentId?: string;
  kind?: ProjectKind;
  name?: string;
  summary?: string;
  description?: string;
  category?: string;
  tags?: string[];
  status?: MiniprogramStatus;
  publishStatus?: PublishStatus;
  publishedVersion?: number;
  visibility?: ProjectVisibility;
  passcodeHash?: string;
  runtimeConfig?: Record<string, unknown>;
  publicPath?: string;
  publicUrl?: string;
  sqlitePath?: string;
  lastError?: string;
  iconUrl?: string;
  coverUrl?: string;
  techStack?: string;
  templateName?: string;
}

export interface QueryMiniprogramsParams {
  accountId?: string;
  kind?: ProjectKind;
  status?: MiniprogramStatus;
  publishStatus?: PublishStatus;
  visibility?: ProjectVisibility;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface QueryResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CreateMiniprogramTaskParams {
  appId?: string | null;
  accountId: string;
  agentId: string;
  taskType: MiniprogramTaskType;
  status?: MiniprogramTaskStatus;
  prompt: string;
  notes?: string;
  requestMessageId?: string;
}

export interface UpdateMiniprogramTaskParams {
  appId?: string | null;
  taskType?: MiniprogramTaskType;
  prompt?: string;
  notes?: string;
  status?: MiniprogramTaskStatus;
  requestMessageId?: string;
  resultMessageId?: string;
  errorMessage?: string;
}

function tryAlter(database: SqlDatabase, sql: string): void {
  try {
    database.run(sql);
  } catch {
    // Column already exists
  }
}

async function initDb(): Promise<SqlDatabase> {
  if (db) return db;

  db = openDatabase(DB_PATH);

  db.run(`
    CREATE TABLE IF NOT EXISTS miniprograms (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL UNIQUE,
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      agent_session_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'miniapp',
      name TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,
      publish_status TEXT NOT NULL DEFAULT 'unpublished',
      published_version INTEGER NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'private',
      passcode_hash TEXT NOT NULL DEFAULT '',
      runtime_config_json TEXT NOT NULL DEFAULT '{}',
      view_count INTEGER NOT NULL DEFAULT 0,
      root_dir TEXT NOT NULL,
      app_dir TEXT NOT NULL,
      data_dir TEXT NOT NULL,
      dist_dir TEXT NOT NULL,
      public_path TEXT NOT NULL,
      public_url TEXT NOT NULL,
      icon_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      tech_stack TEXT NOT NULL DEFAULT 'node+vue+sqlite',
      template_name TEXT NOT NULL DEFAULT 'base',
      sqlite_path TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  // Seamless incremental migrations for existing projects.db
  const hadPublishStatus = hasColumn(db, 'miniprograms', 'publish_status');
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN kind TEXT NOT NULL DEFAULT 'miniapp'`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN category TEXT NOT NULL DEFAULT ''`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN publish_status TEXT NOT NULL DEFAULT 'unpublished'`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN published_version INTEGER NOT NULL DEFAULT 0`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN passcode_hash TEXT NOT NULL DEFAULT ''`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN runtime_config_json TEXT NOT NULL DEFAULT '{}'`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0`);
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN cover_url TEXT NOT NULL DEFAULT ''`);
  // Projects remember the conversation they were created in (added with the
  // session-management feature; old rows simply have no binding).
  tryAlter(db, `ALTER TABLE miniprograms ADD COLUMN agent_session_id TEXT NOT NULL DEFAULT ''`);

  // Backward compatibility: existing ready miniprograms were already publicly accessible
  if (!hadPublishStatus) {
    db.run(
      `UPDATE miniprograms SET publish_status = 'published', published_version = 1, visibility = 'public' WHERE status = 'ready'`,
    );
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS miniprogram_tasks (
      id TEXT PRIMARY KEY,
      app_id TEXT,
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      status TEXT NOT NULL,
      prompt TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      request_message_id TEXT NOT NULL DEFAULT '',
      result_message_id TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS miniprogram_revisions (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      change_summary TEXT NOT NULL DEFAULT '',
      prompt_snapshot TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS miniprogram_releases (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      changelog TEXT NOT NULL DEFAULT '',
      snapshot_dir TEXT NOT NULL DEFAULT '',
      validation_report_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      submitted_by TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT NOT NULL DEFAULT '',
      review_note TEXT NOT NULL DEFAULT '',
      requested_visibility TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  // 放开可见性（公开/口令）要过审核：作者提交发布时把目标可见性挂在这一版上，
  // 审核通过才真正写到项目上，驳回则丢弃。
  tryAlter(db, `ALTER TABLE miniprogram_releases ADD COLUMN requested_visibility TEXT NOT NULL DEFAULT ''`);
  db.run(`
    CREATE TABLE IF NOT EXISTS minigame_scores (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      player_name TEXT NOT NULL DEFAULT '',
      player_avatar TEXT NOT NULL DEFAULT '',
      score INTEGER NOT NULL DEFAULT 0,
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (app_id, player_id)
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS minigame_saves (
      app_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      slot TEXT NOT NULL DEFAULT 'default',
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (app_id, player_id, slot)
    )
  `);

  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprograms_account ON miniprograms(account_id, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprograms_kind ON miniprograms(kind, publish_status, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprograms_status ON miniprograms(account_id, status, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprogram_tasks_account ON miniprogram_tasks(account_id, created_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprogram_tasks_app ON miniprogram_tasks(app_id, created_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprogram_revisions_app ON miniprogram_revisions(app_id, version DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_miniprogram_releases_app ON miniprogram_releases(app_id, version DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_minigame_scores_rank ON minigame_scores(app_id, score DESC, updated_at ASC)`);
  db.run(`
    CREATE TABLE IF NOT EXISTS miniprogram_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);
  applyExistingMinigameMigration(db);
  applyProjectPathReconciliation(db);
  return db;
}

/**
 * Re-points project rows whose recorded directories no longer exist.
 *
 * `root_dir` / `app_dir` / `data_dir` / `dist_dir` are persisted denormalised
 * copies of the canonical layout `<DATA_DIR>/miniprogram/<appId>`. When the data
 * directory is moved (migration, disk swap, restore from backup) those columns go
 * stale and the old paths leak into everything that trusts the DB row — most
 * visibly the custom-API sandbox allow-list, where a stale root makes Node deny
 * read access to the worker's own entry file (`ERR_ACCESS_DENIED`) or makes the
 * `spawn` fail with ENOENT because the recorded cwd is gone.
 */
export function applyProjectPathReconciliation(database: SqlDatabase): void {
  const projectRoot = path.join(resolveLoomCraftDataDir(), 'miniprogram');
  const result = database.exec('SELECT app_id, root_dir, app_dir, data_dir, dist_dir, sqlite_path FROM miniprograms');
  const rows = result[0]?.values ?? [];
  let repaired = 0;
  for (const row of rows) {
    const appId = String(row[0] ?? '');
    const recordedRoot = String(row[1] ?? '');
    if (appId === '' || recordedRoot === '') {
      continue;
    }
    const targetRoot = path.join(projectRoot, appId);
    // Heal whenever the recorded root sits outside the canonical layout and the
    // canonical directory is real. A leftover shell of the *old* tree must never
    // win: those stale paths are exactly what feeds the sandbox allow-list.
    const insideCanonicalRoot =
      recordedRoot === projectRoot || recordedRoot.startsWith(`${projectRoot}${path.sep}`);
    if (insideCanonicalRoot || !fs.existsSync(targetRoot)) {
      continue;
    }
    const recordedSqlitePath = String(row[5] ?? '');
    const sqlitePath = recordedSqlitePath.startsWith(recordedRoot)
      ? path.join(targetRoot, recordedSqlitePath.slice(recordedRoot.length))
      : recordedSqlitePath;
    database.run(
      `UPDATE miniprograms
         SET root_dir = ?, app_dir = ?, data_dir = ?, dist_dir = ?, sqlite_path = ?
       WHERE app_id = ?`,
      [
        targetRoot,
        path.join(targetRoot, 'app'),
        path.join(targetRoot, 'data'),
        path.join(targetRoot, 'dist'),
        sqlitePath,
        appId,
      ],
    );
    repaired += 1;
  }
  if (repaired > 0) {
    logger.warn(`Reconciled ${repaired} miniprogram project path(s) under ${projectRoot}`);
  }
}

function applyExistingMinigameMigration(database: SqlDatabase): void {
  const migrationId = '2026_12_migrate_existing_minigames_v1';
  const check = database.exec(`SELECT id FROM miniprogram_migrations WHERE id = ?`, [migrationId]);
  if (check.length > 0 && check[0].values.length > 0) {
    return;
  }

  const now = Date.now();
  const minigameMigrations: Array<{
    appId: string;
    category: string;
    tags: string[];
    runtimeConfig: Record<string, unknown>;
  }> = [
    {
      appId: 'mp_mp8p61cg9g6k', // Astro Dodge
      category: '动作射击',
      tags: ['太空射击', '躲避', '排行榜'],
      runtimeConfig: { orientation: 'portrait', controls: 'touch+keyboard', enableLeaderboard: true },
    },
    {
      appId: 'mp_mqhlp7lnl5zk', // 打砖块 · 炫酷弹珠
      category: '休闲益智',
      tags: ['弹珠', '打砖块', 'BOSS战'],
      runtimeConfig: { orientation: 'portrait', controls: 'touch+keyboard', enableLeaderboard: true },
    },
    {
      appId: 'mp_mqi6ojwholdj', // 三国攻城塔防
      category: '策略塔防',
      tags: ['三国', '塔防', '策略'],
      runtimeConfig: { orientation: 'auto', controls: 'touch+mouse', enableLeaderboard: true },
    },
  ];

  for (const item of minigameMigrations) {
    database.run(
      `UPDATE miniprograms
       SET kind = 'minigame',
           category = ?,
           tags_json = ?,
           public_path = ?,
           public_url = ?,
           runtime_config_json = ?,
           updated_at = ?
       WHERE app_id = ?`,
      [
        item.category,
        JSON.stringify(item.tags),
        `/minigame/${item.appId}`,
        `/minigame/${item.appId}/`,
        JSON.stringify(item.runtimeConfig),
        now,
        item.appId,
      ],
    );
  }

  const miniappCategories: Array<{ appId: string; category: string; tags: string[] }> = [
    { appId: 'mp_mo0l8r2j19v9', category: '趣味测评', tags: ['性格测试', '答题'] },
    { appId: 'mp_moe77vpzi8ss', category: '生活记录', tags: ['日记', '相册'] },
    { appId: 'mp_mqsnq6jlalac', category: '效率工具', tags: ['计算器', '雷达图', '职场'] },
    { appId: 'mp_mqym3p961zix', category: '开发工具', tags: ['Gitee', '代码锐评'] },
    { appId: 'mp_mqyofqox130v', category: '趣味工具', tags: ['内容锐评', '短视频'] },
    { appId: 'mp_mvwlz5pcu97o', category: '健康管理', tags: ['打卡记录', '日历统计'] },
  ];

  for (const item of miniappCategories) {
    database.run(
      `UPDATE miniprograms
       SET category = CASE WHEN category = '' THEN ? ELSE category END,
           tags_json = CASE WHEN tags_json = '[]' THEN ? ELSE tags_json END
       WHERE app_id = ?`,
      [item.category, JSON.stringify(item.tags), item.appId],
    );
  }

  database.run(`INSERT INTO miniprogram_migrations (id, applied_at) VALUES (?, ?)`, [migrationId, now]);
}

function hasColumn(database: SqlDatabase, table: string, column: string): boolean {
  const res = database.exec(`PRAGMA table_info(${table})`);
  if (res.length === 0) return false;
  return res[0].values.some((row) => String(row[1]) === column);
}

async function withDb<T>(fn: (database: SqlDatabase) => T): Promise<T> {
  const database = await initDb();
  return fn(database);
}

export async function createMiniprogram(params: CreateMiniprogramParams): Promise<Miniprogram> {
  return withDb((database) => {
    const now = Date.now();
    const id = `mpj_${randomUUID()}`;
    const kind: ProjectKind = normalizeProjectKind(params.kind);
    const meta = getProjectKindMeta(kind);
    const techStack = params.techStack || meta.techStack;
    const templateName = params.templateName || meta.defaultTemplate;
    const tags = Array.isArray(params.tags) ? params.tags.filter(Boolean) : [];
    const runtimeConfig = params.runtimeConfig || { ...meta.defaultRuntimeConfig };

    database.run(`
      INSERT INTO miniprograms (
        id, app_id, account_id, agent_id, agent_session_id, kind, name, summary, description, category, tags_json,
        status, publish_status, published_version, visibility, passcode_hash, runtime_config_json, view_count,
        root_dir, app_dir, data_dir, dist_dir, public_path, public_url, icon_url, cover_url,
        tech_stack, template_name, sqlite_path, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '', ?, 0, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, '', '', ?, ?)
    `, [
      id,
      params.appId,
      params.accountId,
      params.agentId,
      params.agentSessionId ?? '',
      kind,
      params.name,
      params.summary ?? '',
      params.description ?? '',
      params.category ?? meta.defaultCategory,
      JSON.stringify(tags),
      params.status ?? 'creating',
      params.publishStatus ?? 'unpublished',
      params.visibility ?? 'private',
      JSON.stringify(runtimeConfig),
      params.rootDir,
      params.appDir,
      params.dataDir,
      params.distDir,
      params.publicPath,
      params.publicUrl,
      params.coverUrl ?? '',
      techStack,
      templateName,
      now,
      now,
    ]);
    return {
      id,
      appId: params.appId,
      accountId: params.accountId,
      agentId: params.agentId,
      agentSessionId: params.agentSessionId ?? '',
      kind,
      name: params.name,
      summary: params.summary ?? '',
      description: params.description ?? '',
      category: params.category ?? meta.defaultCategory,
      tags,
      status: params.status ?? 'creating',
      publishStatus: params.publishStatus ?? 'unpublished',
      publishedVersion: 0,
      visibility: params.visibility ?? 'private',
      passcodeHash: '',
      runtimeConfig,
      viewCount: 0,
      rootDir: params.rootDir,
      appDir: params.appDir,
      dataDir: params.dataDir,
      distDir: params.distDir,
      publicPath: params.publicPath,
      publicUrl: params.publicUrl,
      iconUrl: '',
      coverUrl: params.coverUrl ?? '',
      techStack,
      templateName,
      sqlitePath: '',
      lastError: '',
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function getMiniprogramByAppId(appId: string): Promise<Miniprogram | null> {
  return withDb((database) => {
    const result = database.exec(`SELECT * FROM miniprograms WHERE app_id = ?`, [appId]);
    if (result.length === 0 || result[0].values.length === 0) return null;
    return rowToMiniprogram(result[0].columns, result[0].values[0]);
  });
}

export async function queryMiniprograms(params: QueryMiniprogramsParams): Promise<QueryResult<Miniprogram>> {
  return queryAllMiniprograms(params);
}

export async function queryAllMiniprograms(params: QueryMiniprogramsParams = {}): Promise<QueryResult<Miniprogram>> {
  return withDb((database) => {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(500, Math.max(1, params.pageSize ?? 20));
    const conditions: string[] = [];
    const values: Array<string | number> = [];

    if (params.accountId) {
      conditions.push('account_id = ?');
      values.push(params.accountId);
    }
    if (params.kind) {
      conditions.push('kind = ?');
      values.push(params.kind);
    }
    if (params.status) {
      conditions.push('status = ?');
      values.push(params.status);
    }
    if (params.publishStatus) {
      conditions.push('publish_status = ?');
      values.push(params.publishStatus);
    }
    if (params.visibility) {
      conditions.push('visibility = ?');
      values.push(params.visibility);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const dataResult = database.exec(
      `SELECT * FROM miniprograms ${whereClause} ORDER BY updated_at DESC`,
      values,
    );
    let items = dataResult.length > 0
      ? dataResult[0].values.map((row) => rowToMiniprogram(dataResult[0].columns, row))
      : [];

    if (params.keyword && params.keyword.trim()) {
      const kw = params.keyword.trim().toLowerCase();
      items = items.filter((item) =>
        `${item.name} ${item.summary} ${item.description} ${item.category} ${item.tags.join(' ')} ${item.appId}`
          .toLowerCase()
          .includes(kw),
      );
    }

    const total = items.length;
    const offset = (page - 1) * pageSize;
    const data = items.slice(offset, offset + pageSize);
    return { data, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  });
}

/**
 * 按品类统计某账号的作品数量。
 *
 * 只做一次 `GROUP BY` 聚合，不把作品行读出来——Studio 推荐位每开一次首屏就要用它
 * 算亲和度，读全表在这里是不必要的开销。
 */
export async function countMiniprogramsByKind(accountId: string): Promise<Partial<Record<ProjectKind, number>>> {
  return withDb((database) => {
    const result = database.exec(
      `SELECT kind, COUNT(*) AS total FROM miniprograms WHERE account_id = ? GROUP BY kind`,
      [accountId],
    );
    const counts: Partial<Record<ProjectKind, number>> = {};
    for (const row of result[0]?.values ?? []) {
      const kind = normalizeProjectKind(row[0]);
      counts[kind] = (counts[kind] ?? 0) + Number(row[1] ?? 0);
    }
    return counts;
  });
}

export async function updateMiniprogram(appId: string, updates: UpdateMiniprogramParams): Promise<Miniprogram | null> {
  return withDb((database) => {
    const setClause = ['updated_at = ?'];
    const values: Array<string | number> = [Date.now()];
    if (updates.agentId !== undefined) { setClause.push('agent_id = ?'); values.push(updates.agentId); }
    if (updates.kind !== undefined) { setClause.push('kind = ?'); values.push(updates.kind); }
    if (updates.name !== undefined) { setClause.push('name = ?'); values.push(updates.name); }
    if (updates.summary !== undefined) { setClause.push('summary = ?'); values.push(updates.summary); }
    if (updates.description !== undefined) { setClause.push('description = ?'); values.push(updates.description); }
    if (updates.category !== undefined) { setClause.push('category = ?'); values.push(updates.category); }
    if (updates.tags !== undefined) { setClause.push('tags_json = ?'); values.push(JSON.stringify(updates.tags)); }
    if (updates.status !== undefined) { setClause.push('status = ?'); values.push(updates.status); }
    if (updates.publishStatus !== undefined) { setClause.push('publish_status = ?'); values.push(updates.publishStatus); }
    if (updates.publishedVersion !== undefined) { setClause.push('published_version = ?'); values.push(updates.publishedVersion); }
    if (updates.visibility !== undefined) { setClause.push('visibility = ?'); values.push(updates.visibility); }
    if (updates.passcodeHash !== undefined) { setClause.push('passcode_hash = ?'); values.push(updates.passcodeHash); }
    if (updates.runtimeConfig !== undefined) { setClause.push('runtime_config_json = ?'); values.push(JSON.stringify(updates.runtimeConfig)); }
    if (updates.publicPath !== undefined) { setClause.push('public_path = ?'); values.push(updates.publicPath); }
    if (updates.publicUrl !== undefined) { setClause.push('public_url = ?'); values.push(updates.publicUrl); }
    if (updates.sqlitePath !== undefined) { setClause.push('sqlite_path = ?'); values.push(updates.sqlitePath); }
    if (updates.lastError !== undefined) { setClause.push('last_error = ?'); values.push(updates.lastError); }
    if (updates.iconUrl !== undefined) { setClause.push('icon_url = ?'); values.push(updates.iconUrl); }
    if (updates.coverUrl !== undefined) { setClause.push('cover_url = ?'); values.push(updates.coverUrl); }
    if (updates.techStack !== undefined) { setClause.push('tech_stack = ?'); values.push(updates.techStack); }
    if (updates.templateName !== undefined) { setClause.push('template_name = ?'); values.push(updates.templateName); }
    values.push(appId);
    database.run(`UPDATE miniprograms SET ${setClause.join(', ')} WHERE app_id = ?`, values);
    const res = database.exec(`SELECT * FROM miniprograms WHERE app_id = ?`, [appId]);
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToMiniprogram(res[0].columns, res[0].values[0]);
  });
}

export async function incrementMiniprogramViewCount(appId: string): Promise<void> {
  await withDb((database) => {
    database.run(`UPDATE miniprograms SET view_count = view_count + 1 WHERE app_id = ?`, [appId]);
  });
}

export async function deleteMiniprogram(appId: string): Promise<boolean> {
  return withDb((database) => {
    const exists = database.exec(`SELECT id FROM miniprograms WHERE app_id = ? LIMIT 1`, [appId]);
    if (exists.length === 0 || exists[0].values.length === 0) {
      return false;
    }
    database.run(`DELETE FROM miniprogram_releases WHERE app_id = ?`, [appId]);
    database.run(`DELETE FROM miniprogram_revisions WHERE app_id = ?`, [appId]);
    database.run(`DELETE FROM miniprogram_tasks WHERE app_id = ?`, [appId]);
    database.run(`DELETE FROM minigame_scores WHERE app_id = ?`, [appId]);
    database.run(`DELETE FROM minigame_saves WHERE app_id = ?`, [appId]);
    database.run(`DELETE FROM miniprograms WHERE app_id = ?`, [appId]);
    return true;
  });
}

// ============ Tasks & Revisions ============

export async function createMiniprogramTask(params: CreateMiniprogramTaskParams): Promise<MiniprogramTask> {
  return withDb((database) => {
    const now = Date.now();
    const id = `mpt_${randomUUID()}`;
    database.run(`
      INSERT INTO miniprogram_tasks (
        id, app_id, account_id, agent_id, task_type, status, prompt, notes,
        request_message_id, result_message_id, error_message, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
    `, [
      id,
      params.appId ?? null,
      params.accountId,
      params.agentId,
      params.taskType,
      params.status ?? 'pending',
      params.prompt,
      params.notes ?? '',
      params.requestMessageId ?? '',
      now,
      now,
    ]);
    return {
      id,
      appId: params.appId ?? null,
      accountId: params.accountId,
      agentId: params.agentId,
      taskType: params.taskType,
      status: params.status ?? 'pending',
      prompt: params.prompt,
      notes: params.notes ?? '',
      requestMessageId: params.requestMessageId ?? '',
      resultMessageId: '',
      errorMessage: '',
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function updateMiniprogramTask(taskId: string, updates: UpdateMiniprogramTaskParams): Promise<MiniprogramTask | null> {
  return withDb((database) => {
    const setClause = ['updated_at = ?'];
    const values: Array<string | number | null> = [Date.now()];
    if (updates.appId !== undefined) { setClause.push('app_id = ?'); values.push(updates.appId); }
    if (updates.taskType !== undefined) { setClause.push('task_type = ?'); values.push(updates.taskType); }
    if (updates.prompt !== undefined) { setClause.push('prompt = ?'); values.push(updates.prompt); }
    if (updates.notes !== undefined) { setClause.push('notes = ?'); values.push(updates.notes); }
    if (updates.status !== undefined) { setClause.push('status = ?'); values.push(updates.status); }
    if (updates.requestMessageId !== undefined) { setClause.push('request_message_id = ?'); values.push(updates.requestMessageId); }
    if (updates.resultMessageId !== undefined) { setClause.push('result_message_id = ?'); values.push(updates.resultMessageId); }
    if (updates.errorMessage !== undefined) { setClause.push('error_message = ?'); values.push(updates.errorMessage); }
    values.push(taskId);
    database.run(`UPDATE miniprogram_tasks SET ${setClause.join(', ')} WHERE id = ?`, values);
    return getMiniprogramTaskByIdSync(database, taskId);
  });
}

function getMiniprogramTaskByIdSync(database: SqlDatabase, taskId: string): MiniprogramTask | null {
  const result = database.exec(`SELECT * FROM miniprogram_tasks WHERE id = ?`, [taskId]);
  if (result.length === 0 || result[0].values.length === 0) return null;
  return rowToTask(result[0].columns, result[0].values[0]);
}

export async function getMiniprogramTaskById(taskId: string): Promise<MiniprogramTask | null> {
  return withDb((database) => getMiniprogramTaskByIdSync(database, taskId));
}

export async function queryMiniprogramTasks(accountId: string, appId: string): Promise<MiniprogramTask[]> {
  return withDb((database) => {
    const result = accountId
      ? database.exec(
          `SELECT * FROM miniprogram_tasks WHERE account_id = ? AND app_id = ? ORDER BY created_at DESC`,
          [accountId, appId],
        )
      : database.exec(
          `SELECT * FROM miniprogram_tasks WHERE app_id = ? ORDER BY created_at DESC`,
          [appId],
        );
    if (result.length === 0) return [];
    return result[0].values.map((row) => rowToTask(result[0].columns, row));
  });
}

export async function getLatestTaskByAppId(accountId: string, appId: string): Promise<MiniprogramTask | null> {
  return withDb((database) => {
    const result = database.exec(`
      SELECT * FROM miniprogram_tasks
      WHERE account_id = ? AND app_id = ?
      ORDER BY created_at DESC
      LIMIT 1
    `, [accountId, appId]);
    if (result.length === 0 || result[0].values.length === 0) {
      return null;
    }
    return rowToTask(result[0].columns, result[0].values[0]);
  });
}

export async function createMiniprogramRevision(params: Omit<MiniprogramRevision, 'id'>): Promise<MiniprogramRevision> {
  return withDb((database) => {
    const id = `mpr_${randomUUID()}`;
    database.run(`
      INSERT INTO miniprogram_revisions (id, app_id, account_id, agent_id, version, change_summary, prompt_snapshot, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [id, params.appId, params.accountId, params.agentId, params.version, params.changeSummary, params.promptSnapshot, params.createdAt]);
    return { id, ...params };
  });
}

export async function getNextMiniprogramRevisionVersion(appId: string): Promise<number> {
  return withDb((database) => {
    const result = database.exec(
      `SELECT COALESCE(MAX(version), 0) AS latest_version FROM miniprogram_revisions WHERE app_id = ?`,
      [appId],
    );
    if (result.length === 0 || result[0].values.length === 0) return 1;
    return Number(result[0].values[0][0] ?? 0) + 1;
  });
}

// ============ Releases ============

export async function getNextReleaseVersion(appId: string): Promise<number> {
  return withDb((database) => {
    const result = database.exec(
      `SELECT COALESCE(MAX(version), 0) FROM miniprogram_releases WHERE app_id = ?`,
      [appId],
    );
    return Number(result[0]?.values[0]?.[0] ?? 0) + 1;
  });
}

export async function createMiniprogramRelease(params: {
  appId: string;
  version: number;
  changelog: string;
  snapshotDir: string;
  validationReport: Record<string, unknown>;
  status: ReleaseStatus;
  submittedBy: string;
  reviewedBy?: string;
  reviewNote?: string;
  requestedVisibility?: string;
}): Promise<MiniprogramRelease> {
  return withDb((database) => {
    const now = Date.now();
    const id = `rel_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const requestedVisibility = params.requestedVisibility || '';
    database.run(
      `INSERT INTO miniprogram_releases (
        id, app_id, version, changelog, snapshot_dir, validation_report_json,
        status, submitted_by, reviewed_by, review_note, requested_visibility, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.appId,
        params.version,
        params.changelog,
        params.snapshotDir,
        JSON.stringify(params.validationReport || {}),
        params.status,
        params.submittedBy,
        params.reviewedBy || '',
        params.reviewNote || '',
        requestedVisibility,
        now,
        now,
      ],
    );
    return {
      id,
      appId: params.appId,
      version: params.version,
      changelog: params.changelog,
      snapshotDir: params.snapshotDir,
      validationReport: params.validationReport || {},
      status: params.status,
      submittedBy: params.submittedBy,
      reviewedBy: params.reviewedBy || '',
      reviewNote: params.reviewNote || '',
      requestedVisibility,
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function listMiniprogramReleases(appId: string): Promise<MiniprogramRelease[]> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT * FROM miniprogram_releases WHERE app_id = ? ORDER BY version DESC`,
      [appId],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToRelease(res[0].columns, row));
  });
}

export async function getReleaseById(releaseId: string): Promise<MiniprogramRelease | null> {
  return withDb((database) => {
    const res = database.exec(`SELECT * FROM miniprogram_releases WHERE id = ?`, [releaseId]);
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToRelease(res[0].columns, res[0].values[0]);
  });
}

export async function getReleaseByVersion(appId: string, version: number): Promise<MiniprogramRelease | null> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT * FROM miniprogram_releases WHERE app_id = ? AND version = ? LIMIT 1`,
      [appId, version],
    );
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToRelease(res[0].columns, res[0].values[0]);
  });
}

export async function updateMiniprogramRelease(
  releaseId: string,
  updates: { status?: ReleaseStatus; reviewedBy?: string; reviewNote?: string },
): Promise<MiniprogramRelease | null> {
  return withDb((database) => {
    const setClause = ['updated_at = ?'];
    const values: Array<string | number> = [Date.now()];
    if (updates.status !== undefined) { setClause.push('status = ?'); values.push(updates.status); }
    if (updates.reviewedBy !== undefined) { setClause.push('reviewed_by = ?'); values.push(updates.reviewedBy); }
    if (updates.reviewNote !== undefined) { setClause.push('review_note = ?'); values.push(updates.reviewNote); }
    values.push(releaseId);
    database.run(`UPDATE miniprogram_releases SET ${setClause.join(', ')} WHERE id = ?`, values);
    const res = database.exec(`SELECT * FROM miniprogram_releases WHERE id = ?`, [releaseId]);
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToRelease(res[0].columns, res[0].values[0]);
  });
}

// ============ MiniGame SDK: Leaderboard & Cloud Save ============

export async function submitMinigameScore(params: {
  appId: string;
  playerId: string;
  playerName: string;
  playerAvatar?: string;
  score: number;
  meta?: Record<string, unknown>;
}): Promise<MinigameScoreRecord> {
  return withDb((database) => {
    const now = Date.now();
    const existing = database.exec(
      `SELECT * FROM minigame_scores WHERE app_id = ? AND player_id = ? LIMIT 1`,
      [params.appId, params.playerId],
    );
    if (existing.length > 0 && existing[0].values.length > 0) {
      const prev = rowToScore(existing[0].columns, existing[0].values[0]);
      const bestScore = Math.max(prev.score, params.score);
      database.run(
        `UPDATE minigame_scores SET player_name = ?, player_avatar = ?, score = ?, meta_json = ?, updated_at = ?
         WHERE app_id = ? AND player_id = ?`,
        [
          params.playerName || prev.playerName,
          params.playerAvatar ?? prev.playerAvatar,
          bestScore,
          JSON.stringify(params.meta ?? prev.meta),
          now,
          params.appId,
          params.playerId,
        ],
      );
      return {
        ...prev,
        playerName: params.playerName || prev.playerName,
        playerAvatar: params.playerAvatar ?? prev.playerAvatar,
        score: bestScore,
        meta: params.meta ?? prev.meta,
        updatedAt: now,
      };
    }

    const id = `mgs_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    database.run(
      `INSERT INTO minigame_scores (id, app_id, player_id, player_name, player_avatar, score, meta_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.appId,
        params.playerId,
        params.playerName || '匿名玩家',
        params.playerAvatar || '',
        params.score,
        JSON.stringify(params.meta || {}),
        now,
        now,
      ],
    );
    return {
      id,
      appId: params.appId,
      playerId: params.playerId,
      playerName: params.playerName || '匿名玩家',
      playerAvatar: params.playerAvatar || '',
      score: params.score,
      meta: params.meta || {},
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function listMinigameLeaderboard(appId: string, limit = 20): Promise<MinigameScoreRecord[]> {
  return withDb((database) => {
    const safeLimit = Math.min(100, Math.max(1, limit));
    const res = database.exec(
      `SELECT * FROM minigame_scores WHERE app_id = ? ORDER BY score DESC, updated_at ASC LIMIT ?`,
      [appId, safeLimit],
    );
    if (res.length === 0) return [];
    return res[0].values.map((row) => rowToScore(res[0].columns, row));
  });
}

export async function saveMinigameCloudData(params: {
  appId: string;
  playerId: string;
  slot?: string;
  payload: Record<string, unknown>;
}): Promise<MinigameSaveRecord> {
  return withDb((database) => {
    const now = Date.now();
    const slot = (params.slot || 'default').trim() || 'default';
    database.run(
      `INSERT INTO minigame_saves (app_id, player_id, slot, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(app_id, player_id, slot) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      [params.appId, params.playerId, slot, JSON.stringify(params.payload || {}), now],
    );
    return {
      appId: params.appId,
      playerId: params.playerId,
      slot,
      payload: params.payload || {},
      updatedAt: now,
    };
  });
}

export async function loadMinigameCloudData(
  appId: string,
  playerId: string,
  slot = 'default',
): Promise<MinigameSaveRecord | null> {
  return withDb((database) => {
    const res = database.exec(
      `SELECT * FROM minigame_saves WHERE app_id = ? AND player_id = ? AND slot = ? LIMIT 1`,
      [appId, playerId, slot],
    );
    if (res.length === 0 || res[0].values.length === 0) return null;
    const map = Object.fromEntries(res[0].columns.map((c, i) => [c, res[0].values[0][i]]));
    return {
      appId: String(map.app_id),
      playerId: String(map.player_id),
      slot: String(map.slot),
      payload: safeJsonObject(map.payload_json),
      updatedAt: Number(map.updated_at ?? 0),
    };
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

function rowToMiniprogram(columns: readonly string[], row: readonly unknown[]): Miniprogram {
  const map = Object.fromEntries(columns.map((column, index) => [column, row[index]]));
  return {
    id: String(map.id),
    appId: String(map.app_id),
    accountId: String(map.account_id),
    agentId: String(map.agent_id),
    agentSessionId: String(map.agent_session_id ?? ''),
    kind: normalizeProjectKind(map.kind),
    name: String(map.name),
    summary: String(map.summary ?? ''),
    description: String(map.description ?? ''),
    category: String(map.category ?? ''),
    tags: safeJsonArray(map.tags_json),
    status: map.status as MiniprogramStatus,
    publishStatus: (String(map.publish_status || 'unpublished') as PublishStatus),
    publishedVersion: Number(map.published_version ?? 0),
    visibility: (String(map.visibility || 'private') as ProjectVisibility),
    passcodeHash: String(map.passcode_hash ?? ''),
    runtimeConfig: safeJsonObject(map.runtime_config_json),
    viewCount: Number(map.view_count ?? 0),
    rootDir: String(map.root_dir),
    appDir: String(map.app_dir),
    dataDir: String(map.data_dir),
    distDir: String(map.dist_dir),
    publicPath: String(map.public_path),
    publicUrl: String(map.public_url),
    iconUrl: String(map.icon_url ?? ''),
    coverUrl: String(map.cover_url ?? ''),
    techStack: String(map.tech_stack ?? 'node+vue+sqlite'),
    templateName: String(map.template_name ?? 'base'),
    sqlitePath: String(map.sqlite_path ?? ''),
    lastError: String(map.last_error ?? ''),
    createdAt: Number(map.created_at),
    updatedAt: Number(map.updated_at),
  };
}

function rowToTask(columns: readonly string[], row: readonly unknown[]): MiniprogramTask {
  const map = Object.fromEntries(columns.map((column, index) => [column, row[index]]));
  return {
    id: String(map.id),
    appId: map.app_id ? String(map.app_id) : null,
    accountId: String(map.account_id),
    agentId: String(map.agent_id),
    taskType: map.task_type as MiniprogramTaskType,
    status: map.status as MiniprogramTaskStatus,
    prompt: String(map.prompt ?? ''),
    notes: String(map.notes ?? ''),
    requestMessageId: String(map.request_message_id ?? ''),
    resultMessageId: String(map.result_message_id ?? ''),
    errorMessage: String(map.error_message ?? ''),
    createdAt: Number(map.created_at),
    updatedAt: Number(map.updated_at),
  };
}

function rowToRelease(columns: readonly string[], row: readonly unknown[]): MiniprogramRelease {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    appId: String(map.app_id),
    version: Number(map.version ?? 1),
    changelog: String(map.changelog ?? ''),
    snapshotDir: String(map.snapshot_dir ?? ''),
    validationReport: safeJsonObject(map.validation_report_json),
    status: String(map.status || 'pending') as ReleaseStatus,
    submittedBy: String(map.submitted_by ?? ''),
    reviewedBy: String(map.reviewed_by ?? ''),
    reviewNote: String(map.review_note ?? ''),
    requestedVisibility: String(map.requested_visibility ?? ''),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToScore(columns: readonly string[], row: readonly unknown[]): MinigameScoreRecord {
  const map = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
  return {
    id: String(map.id),
    appId: String(map.app_id),
    playerId: String(map.player_id),
    playerName: String(map.player_name ?? ''),
    playerAvatar: String(map.player_avatar ?? ''),
    score: Number(map.score ?? 0),
    meta: safeJsonObject(map.meta_json),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

// ============ Session binding ============

/**
 * Conversation ↔ project linkage. Deleting a conversation must not leave a
 * project pointing at a journal that no longer exists.
 */
export async function detachProjectsFromSession(accountId: string, sessionId: string): Promise<number> {
  const target = String(sessionId || '').trim();
  if (!target) return 0;
  return withDb((database) => {
    database.run('UPDATE miniprograms SET agent_session_id = ?, updated_at = ? WHERE account_id = ? AND agent_session_id = ?', [
      '',
      Date.now(),
      accountId,
      target,
    ]);
    const changed = Number(database.exec('SELECT changes()')[0]?.values[0]?.[0] ?? 0);
    return changed;
  });
}

export async function setProjectAgentSession(appId: string, sessionId: string): Promise<void> {
  const target = String(appId || '').trim();
  if (!target) return;
  return withDb((database) => {
    database.run('UPDATE miniprograms SET agent_session_id = ?, updated_at = ? WHERE app_id = ?', [
      String(sessionId || ''),
      Date.now(),
      target,
    ]);
  });
}
