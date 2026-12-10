import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { resolveLoomCraftDataDir } from '../config/env.js';

/**
 * Session catalog (`sessions.db`).
 *
 * The event-sourced journal under `<DATA_DIR>/sessions/<account>/<agent>/` stays
 * the model-context source of truth; this table only carries the *directory*
 * metadata the UI needs (title / archive / pin / project binding). Message
 * counters and previews are derived from `messages.db` so they can never drift.
 */

export type SessionStatus = 'active' | 'archived';
export type SessionTitleSource = 'auto' | 'manual';

export interface SessionRecord {
  id: string;
  accountId: string;
  agentId: string;
  title: string;
  titleSource: SessionTitleSource;
  status: SessionStatus;
  pinned: boolean;
  projectId: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number;
}

export interface CreateSessionParams {
  accountId: string;
  agentId: string;
  id?: string;
  title?: string;
  titleSource?: SessionTitleSource;
  projectId?: string;
}

export interface UpdateSessionParams {
  title?: string;
  titleSource?: SessionTitleSource;
  status?: SessionStatus;
  pinned?: boolean;
  projectId?: string;
}

export interface ListSessionsParams {
  accountId: string;
  agentId?: string;
  status?: SessionStatus | 'all';
  limit?: number;
  offset?: number;
}

let db: SqlJsDatabase | null = null;

function dbPath(): string {
  return path.join(resolveLoomCraftDataDir(), 'sessions.db');
}

export function newSessionId(): string {
  return `sess_${Date.now().toString(36)}_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

async function initDb(): Promise<SqlJsDatabase> {
  if (db) return db;
  const SQL = await initSqlJs();
  const target = dbPath();
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  db = fs.existsSync(target) ? new SQL.Database(fs.readFileSync(target)) : new SQL.Database();

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      title_source TEXT NOT NULL DEFAULT 'auto',
      status TEXT NOT NULL DEFAULT 'active',
      pinned INTEGER NOT NULL DEFAULT 0,
      project_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      archived_at INTEGER NOT NULL DEFAULT 0
    )
  `);

  // Forward migrations for databases created by an earlier build.
  for (const statement of [
    'ALTER TABLE sessions ADD COLUMN title_source TEXT NOT NULL DEFAULT \'auto\'',
    'ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE sessions ADD COLUMN project_id TEXT NOT NULL DEFAULT \'\'',
    'ALTER TABLE sessions ADD COLUMN archived_at INTEGER NOT NULL DEFAULT 0',
  ]) {
    try {
      db.run(statement);
    } catch {
      // column already present
    }
  }

  db.run(`CREATE INDEX IF NOT EXISTS idx_sessions_owner ON sessions(account_id, agent_id, status, updated_at)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id)`);

  saveDb();
  return db;
}

function saveDb(): void {
  if (!db) return;
  fs.writeFileSync(dbPath(), Buffer.from(db.export()));
}

async function withDb<T>(fn: (database: SqlJsDatabase) => T): Promise<T> {
  const database = await initDb();
  return fn(database);
}

function rowToSession(columns: string[], values: (string | number | null)[]): SessionRecord {
  const row: Record<string, string | number | null> = {};
  columns.forEach((col, i) => {
    row[col] = values[i];
  });
  return {
    id: String(row.id ?? ''),
    accountId: String(row.account_id ?? ''),
    agentId: String(row.agent_id ?? ''),
    title: String(row.title ?? ''),
    titleSource: (String(row.title_source ?? 'auto') === 'manual' ? 'manual' : 'auto'),
    status: (String(row.status ?? 'active') === 'archived' ? 'archived' : 'active'),
    pinned: Number(row.pinned ?? 0) === 1,
    projectId: String(row.project_id ?? ''),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    archivedAt: Number(row.archived_at ?? 0),
  };
}

function rowsFrom(result: ReturnType<SqlJsDatabase['exec']>): SessionRecord[] {
  if (!result.length) return [];
  const { columns, values } = result[0];
  return values.map((row) =>
    rowToSession(
      columns,
      row.map((v): string | number | null => (v instanceof Uint8Array ? null : v)),
    ),
  );
}

// ============ Operations ============

export async function createSession(params: CreateSessionParams): Promise<SessionRecord> {
  return withDb((database) => {
    const now = Date.now();
    const record: SessionRecord = {
      id: String(params.id || newSessionId()),
      accountId: params.accountId,
      agentId: params.agentId,
      title: String(params.title || '').trim(),
      titleSource: params.titleSource === 'manual' ? 'manual' : 'auto',
      status: 'active',
      pinned: false,
      projectId: String(params.projectId || '').trim(),
      createdAt: now,
      updatedAt: now,
      archivedAt: 0,
    };
    database.run(
      `INSERT INTO sessions (id, account_id, agent_id, title, title_source, status, pinned, project_id, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, ?, 'active', 0, ?, ?, ?, 0)`,
      [
        record.id,
        record.accountId,
        record.agentId,
        record.title,
        record.titleSource,
        record.projectId,
        record.createdAt,
        record.updatedAt,
      ],
    );
    saveDb();
    return record;
  });
}

/** Insert if missing (used by migration / legacy journal adoption). */
export async function ensureSessionRecord(params: CreateSessionParams & { createdAt?: number }): Promise<SessionRecord> {
  const existing = params.id ? await getSessionById(params.id) : null;
  if (existing) return existing;
  const created = await createSession(params);
  if (params.createdAt && params.createdAt > 0 && params.createdAt < created.createdAt) {
    return withDb((database) => {
      database.run('UPDATE sessions SET created_at = ?, updated_at = ? WHERE id = ?', [
        params.createdAt!,
        Math.max(params.createdAt!, created.updatedAt),
        created.id,
      ]);
      saveDb();
      return { ...created, createdAt: params.createdAt!, updatedAt: Math.max(params.createdAt!, created.updatedAt) };
    });
  }
  return created;
}

export async function getSessionById(id: string): Promise<SessionRecord | null> {
  const key = String(id || '').trim();
  if (!key) return null;
  return withDb((database) => {
    const rows = rowsFrom(database.exec('SELECT * FROM sessions WHERE id = ? LIMIT 1', [key]));
    return rows[0] ?? null;
  });
}

export async function getSessionForOwner(
  id: string,
  accountId: string,
  agentId?: string,
): Promise<SessionRecord | null> {
  const record = await getSessionById(id);
  if (!record) return null;
  if (record.accountId !== accountId) return null;
  if (agentId && record.agentId !== agentId) return null;
  return record;
}

export async function listSessions(params: ListSessionsParams): Promise<SessionRecord[]> {
  return withDb((database) => {
    const conditions: string[] = ['account_id = ?'];
    const values: (string | number)[] = [params.accountId];
    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    if (params.status && params.status !== 'all') {
      conditions.push('status = ?');
      values.push(params.status);
    }
    const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);
    const offset = Math.max(params.offset ?? 0, 0);
    const result = database.exec(
      `SELECT * FROM sessions WHERE ${conditions.join(' AND ')}
       ORDER BY pinned DESC, updated_at DESC
       LIMIT ? OFFSET ?`,
      [...values, limit, offset],
    );
    return rowsFrom(result);
  });
}

export async function countSessions(params: ListSessionsParams): Promise<number> {
  return withDb((database) => {
    const conditions: string[] = ['account_id = ?'];
    const values: (string | number)[] = [params.accountId];
    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    if (params.status && params.status !== 'all') {
      conditions.push('status = ?');
      values.push(params.status);
    }
    const result = database.exec(`SELECT COUNT(*) FROM sessions WHERE ${conditions.join(' AND ')}`, values);
    return Number(result[0]?.values[0]?.[0] ?? 0);
  });
}

export async function updateSession(id: string, updates: UpdateSessionParams): Promise<SessionRecord | null> {
  return withDb((database) => {
    const setClause: string[] = ['updated_at = ?'];
    const values: (string | number)[] = [Date.now()];

    if (updates.title !== undefined) {
      setClause.push('title = ?');
      values.push(String(updates.title).slice(0, 200));
    }
    if (updates.titleSource !== undefined) {
      setClause.push('title_source = ?');
      values.push(updates.titleSource === 'manual' ? 'manual' : 'auto');
    }
    if (updates.status !== undefined) {
      setClause.push('status = ?', 'archived_at = ?');
      values.push(updates.status, updates.status === 'archived' ? Date.now() : 0);
    }
    if (updates.pinned !== undefined) {
      setClause.push('pinned = ?');
      values.push(updates.pinned ? 1 : 0);
    }
    if (updates.projectId !== undefined) {
      setClause.push('project_id = ?');
      values.push(String(updates.projectId || '').trim());
    }
    values.push(id);
    database.run(`UPDATE sessions SET ${setClause.join(', ')} WHERE id = ?`, values);
    saveDb();
    return getSessionById(id);
  });
}

/** Bump ordering without touching the title. */
export async function touchSession(id: string): Promise<void> {
  if (!id) return;
  return withDb((database) => {
    database.run('UPDATE sessions SET updated_at = ? WHERE id = ?', [Date.now(), id]);
    saveDb();
  });
}

/**
 * Sets the title only while it is still auto-generated and empty.
 * Returns the title that ended up on the row.
 */
export async function setAutoTitleIfEmpty(id: string, title: string): Promise<string> {
  const record = await getSessionById(id);
  if (!record) return '';
  if (record.titleSource === 'manual' || record.title.trim()) return record.title;
  const next = String(title || '').trim().slice(0, 60);
  if (!next) return '';
  await withDb((database) => {
    database.run(
      "UPDATE sessions SET title = ?, title_source = 'auto', updated_at = ? WHERE id = ? AND title = ''",
      [next, Date.now(), id],
    );
    saveDb();
  });
  return next;
}

export async function deleteSessionRecord(id: string): Promise<boolean> {
  return withDb((database) => {
    database.run('DELETE FROM sessions WHERE id = ?', [String(id || '')]);
    saveDb();
    return true;
  });
}

export async function findSessionsByProject(projectId: string): Promise<SessionRecord[]> {
  const key = String(projectId || '').trim();
  if (!key) return [];
  return withDb((database) => rowsFrom(database.exec('SELECT * FROM sessions WHERE project_id = ?', [key])));
}

/** Latest non-archived session of an agent — used as the legacy fallback. */
export async function getLatestActiveSession(accountId: string, agentId: string): Promise<SessionRecord | null> {
  const rows = await listSessions({ accountId, agentId, status: 'active', limit: 1 });
  return rows[0] ?? null;
}

export function resetSessionsDbForTests(): void {
  try {
    db?.close();
  } catch {
    // ignore
  }
  db = null;
}
