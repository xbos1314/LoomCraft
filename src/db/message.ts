import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { deleteLocalFile, fileExists } from '../media/fileStorage.js';
import { shouldDeleteLocalFileOnMessageRemoval } from '../media/filePolicy.js';
import { deleteFileRecordByFileId } from './files.js';

import { resolveLoomCraftDataDir } from '../config/env.js';
import type { TurnExecutionTrace } from '../engine/types.js';

const DB_DIR = resolveLoomCraftDataDir();
const DB_PATH = path.join(DB_DIR, 'messages.db');

let db: SqlJsDatabase | null = null;

// ============ 辅助函数 ============

/**
 * 从 fileUrl 中提取 fileId 和 accountId
 * fileUrl 新格式: /files/download/accountId/fileId
 * @returns [accountId, fileId] 或 null
 */
function extractIdsFromFileUrl(fileUrl: string): [string, string] | null {
  if (!fileUrl) return null;
  // 匹配 /files/download/accountId/fileId 格式
  const match = fileUrl.match(/\/files\/download\/([^\/]+)\/([^\/?#]+)/i);
  return match ? [match[1], match[2]] : null;
}

async function deleteMessageLocalFileIfNeeded(message: Message | null): Promise<void> {
  if (!message) return;

  const targets: Array<{ fileUrl: string; fileName?: string; contentType: string }> = [];
  const seen = new Set<string>();
  const addTarget = (fileUrl: string | undefined, fileName: string | undefined, contentType: string) => {
    const cleanUrl = String(fileUrl || '').trim();
    if (!cleanUrl || seen.has(cleanUrl)) return;
    seen.add(cleanUrl);
    targets.push({ fileUrl: cleanUrl, fileName, contentType });
  };

  addTarget(message.fileUrl, message.fileName, message.contentType);
  for (const att of message.attachments || []) {
    addTarget(att.fileUrl, att.fileName, att.type || att.contentType || message.contentType);
  }

  for (const target of targets) {
    if (!shouldDeleteLocalFileOnMessageRemoval({
      direction: message.direction,
      contentType: target.contentType,
      fileName: target.fileName,
      fileUrl: target.fileUrl,
    })) {
      continue;
    }

    const ids = extractIdsFromFileUrl(target.fileUrl);
    if (!ids) {
      continue;
    }

    const [accountId, fileId] = ids;
    if (fileExists(fileId, accountId)) {
      deleteLocalFile(fileId, accountId);
    }

    await deleteFileRecordByFileId(fileId);
  }
}

// ============ Types ============

export interface MessageAttachment {
  type?: string;
  fileUrl: string;
  coverUrl?: string;
  fileName?: string;
  fileSize?: number;
  contentType?: string;
  fileId?: string;
}

export interface Message {
  id: string;
  accountId: string;
  agentId: string;
  sessionId: string;
  direction: 'inbound' | 'outbound';
  contentType: string;
  content: string;
  fileUrl?: string;
  coverUrl?: string;
  fileName?: string;
  fileSize?: number;
  duration?: number;
  requestId?: string;
  fileId?: string;  // 文件服务器返回的文件ID
  attachments?: MessageAttachment[];
  /** 产出该回复的回合 id（执行轨迹关联键）。 */
  turnId?: string;
  /** 已脱敏、已裁剪的执行轨迹（≤ 64 KB）。 */
  trace?: TurnExecutionTrace;
  status: string;
  read: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateMessageParams {
  accountId: string;
  agentId: string;
  sessionId?: string;
  direction: 'inbound' | 'outbound';
  contentType: string;
  content: string;
  fileUrl?: string;
  coverUrl?: string;
  fileName?: string;
  fileSize?: number;
  duration?: number;
  requestId?: string;
  fileId?: string;  // 文件服务器返回的文件ID
  attachments?: MessageAttachment[];
  /** 回合 id，与 `turn_id` 列对应（可选，旧调用方无需改动）。 */
  turnId?: string;
  /** 执行轨迹摘要，序列化后写入 `trace_json`（可选）。 */
  trace?: TurnExecutionTrace;
}

export interface QueryMessagesParams {
  accountId: string;
  agentId?: string;
  sessionId?: string;
  /** Only rows written before session tracking existed (`session_id IS NULL`). */
  unassignedOnly?: boolean;
  direction?: 'inbound' | 'outbound';
  startTime?: number;
  endTime?: number;
  page?: number;
  pageSize?: number;
}

export interface QueryFilesParams {
  accountId: string;
  agentId?: string;
  contentType?: string;
  page?: number;
  pageSize?: number;
}

export interface QueryResult {
  data: Message[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface UpdateMessageParams {
  content?: string;
  status?: string;
  read?: number;
  fileUrl?: string;
  coverUrl?: string;
  fileName?: string;
  fileSize?: number;
  duration?: number;
}

// ============ Database Init ============

async function initDb(): Promise<SqlJsDatabase> {
  if (db) return db;

  const SQL = await initSqlJs();

  // Ensure directory exists
  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  // Load existing database or create new one
  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  // Create table
  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      session_id TEXT,
      direction TEXT NOT NULL,
      content_type TEXT NOT NULL,
      content TEXT NOT NULL,
      file_url TEXT,
      cover_url TEXT,
      file_name TEXT,
      file_size INTEGER,
      duration INTEGER,
      request_id TEXT,
      file_id TEXT,
      attachments_json TEXT,
      turn_id TEXT,
      trace_json TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  // 迁移：为已有数据库添加 file_id 列（如果不存在）
  try {
    db.run('ALTER TABLE messages ADD COLUMN file_id TEXT');
  } catch {
    // 列可能已存在，忽略错误
  }
  try {
    db.run('ALTER TABLE messages ADD COLUMN cover_url TEXT');
  } catch {
    // 列可能已存在，忽略错误
  }
  try {
    db.run('ALTER TABLE messages ADD COLUMN session_id TEXT');
  } catch {
    // 列可能已存在，忽略错误
  }
  try {
    db.run('ALTER TABLE messages ADD COLUMN attachments_json TEXT');
  } catch {
    // 列可能已存在，忽略错误
  }
  // 执行轨迹（纯增量列）：旧库缺列时补上，旧消息该列保持 NULL。
  try {
    db.run('ALTER TABLE messages ADD COLUMN turn_id TEXT');
  } catch {
    // 列可能已存在，忽略错误
  }
  try {
    db.run('ALTER TABLE messages ADD COLUMN trace_json TEXT');
  } catch {
    // 列可能已存在，忽略错误
  }

  // Create indexes
  db.run(`CREATE INDEX IF NOT EXISTS idx_messages_account_agent ON messages(account_id, agent_id, created_at)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_messages_account ON messages(account_id, created_at)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_messages_request_id ON messages(request_id)`);
  db.run(
    `CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(account_id, agent_id, session_id, created_at)`,
  );

  saveDb();
  return db;
}

function saveDb(): void {
  if (!db) return;
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_PATH, buffer);
}

async function withDb<T>(fn: (database: SqlJsDatabase) => T): Promise<T> {
  const database = await initDb();
  return fn(database);
}

// ============ Message Operations ============

export async function createMessage(params: CreateMessageParams): Promise<Message> {
  return withDb((database) => {
    const id = randomUUID();
    const now = Date.now();
    const cleanAttachments =
      Array.isArray(params.attachments) && params.attachments.length > 0
        ? params.attachments.filter((att) => Boolean(att && typeof att.fileUrl === 'string' && att.fileUrl.trim()))
        : [];
    const attachmentsJson = cleanAttachments.length > 0 ? JSON.stringify(cleanAttachments) : null;
    const traceJson = serializeTraceJson(params.trace);

    database.run(`
      INSERT INTO messages (id, account_id, agent_id, session_id, direction, content_type, content, file_url, cover_url, file_name, file_size, duration, request_id, file_id, attachments_json, turn_id, trace_json, status, read, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', 0, ?, ?)
    `, [
      id,
      params.accountId,
      params.agentId,
      params.sessionId ? String(params.sessionId).trim() : null,
      params.direction,
      params.contentType,
      params.content,
      params.fileUrl ?? null,
      params.coverUrl ?? null,
      params.fileName ?? null,
      params.fileSize ?? null,
      params.duration ?? null,
      params.requestId ?? null,
      params.fileId ?? null,
      attachmentsJson,
      params.turnId ? String(params.turnId) : null,
      traceJson,
      now,
      now,
    ]);

    saveDb();

    return {
      id,
      accountId: params.accountId,
      agentId: params.agentId,
      sessionId: params.sessionId || '',
      direction: params.direction,
      contentType: params.contentType,
      content: params.content,
      fileUrl: params.fileUrl,
      coverUrl: params.coverUrl,
      fileName: params.fileName,
      fileSize: params.fileSize,
      duration: params.duration,
      requestId: params.requestId,
      fileId: params.fileId,
      attachments: cleanAttachments.length > 0 ? cleanAttachments : undefined,
      turnId: params.turnId || undefined,
      trace: params.trace,
      status: 'completed',
      read: 0,
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function getMessageById(id: string): Promise<Message | null> {
  return withDb((database) => {
    const result = database.exec(`
      SELECT * FROM messages WHERE id = ?
    `, [id]);

    if (result.length === 0 || result[0].values.length === 0) {
      return null;
    }

    return rowToMessage(result[0].columns, result[0].values[0].map((v): (string | number | null) => v instanceof Uint8Array ? null : v) as (string | number | null)[]);
  });
}

export async function queryMessages(params: QueryMessagesParams): Promise<QueryResult> {
  return withDb((database) => {
    const page = params.page ?? 1;
    const pageSize = params.pageSize ?? 20;
    const offset = (page - 1) * pageSize;

    // Build WHERE clause
    const conditions: string[] = ['account_id = ?'];
    const values: (string | number)[] = [params.accountId];

    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    if (params.sessionId) {
      conditions.push('session_id = ?');
      values.push(params.sessionId);
    }
    if (params.unassignedOnly) {
      conditions.push('session_id IS NULL');
    }
    if (params.direction) {
      conditions.push('direction = ?');
      values.push(params.direction);
    }
    if (params.startTime) {
      conditions.push('created_at >= ?');
      values.push(params.startTime);
    }
    if (params.endTime) {
      conditions.push('created_at <= ?');
      values.push(params.endTime);
    }

    const whereClause = conditions.join(' AND ');

    // Get total count
    const countResult = database.exec(`SELECT COUNT(*) FROM messages WHERE ${whereClause}`, values);
    const total = countResult[0]?.values[0]?.[0] as number ?? 0;

    // Get data with pagination
    const dataResult = database.exec(`
      SELECT * FROM messages WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [...values, pageSize, offset]);

    const data: Message[] = dataResult.length > 0
      ? dataResult[0].values.map((row) => {
          const normalized = row.map((v): (string | number | null) => v instanceof Uint8Array ? null : v);
          return rowToMessage(dataResult[0].columns, normalized);
        })
      : [];

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  });
}

/**
 * 查询文件列表（带分页）
 * @param params 查询参数
 * @returns 文件消息列表和分页信息
 */
export async function queryFiles(params: QueryFilesParams): Promise<QueryResult> {
  return withDb((database) => {
    const page = params.page ?? 1;
    const pageSize = params.pageSize ?? 20;
    const offset = (page - 1) * pageSize;

    // Build WHERE clause - 只查询有 file_url 的消息（文件消息）
    const conditions: string[] = ['account_id = ?', 'file_url IS NOT NULL'];
    const values: (string | number)[] = [params.accountId];

    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    if (params.contentType) {
      conditions.push('content_type = ?');
      values.push(params.contentType);
    }

    const whereClause = conditions.join(' AND ');

    // Get total count
    const countResult = database.exec(`SELECT COUNT(*) FROM messages WHERE ${whereClause}`, values);
    const total = countResult[0]?.values[0]?.[0] as number ?? 0;

    // Get data with pagination
    const dataResult = database.exec(`
      SELECT * FROM messages WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [...values, pageSize, offset]);

    const data: Message[] = dataResult.length > 0
      ? dataResult[0].values.map((row) => {
          const normalized = row.map((v): (string | number | null) => v instanceof Uint8Array ? null : v);
          return rowToMessage(dataResult[0].columns, normalized);
        })
      : [];

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  });
}

export async function syncMessages(params: {
  accountId: string;
  agentId?: string;
  since?: number;
}): Promise<Message[]> {
  return withDb((database) => {
    const conditions: string[] = ['account_id = ?'];
    const values: (string | number)[] = [params.accountId];

    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    if (params.since) {
      conditions.push('created_at > ?');
      values.push(params.since);
    }

    const whereClause = conditions.join(' AND ');

    const result = database.exec(`
      SELECT * FROM messages WHERE ${whereClause}
      ORDER BY created_at ASC
    `, values);

    if (result.length === 0) {
      return [];
    }

    return result[0].values.map((row) => {
      const normalized = row.map((v): (string | number | null) => v instanceof Uint8Array ? null : v);
      return rowToMessage(result[0].columns, normalized);
    });
  });
}

export async function updateMessage(id: string, updates: UpdateMessageParams): Promise<Message | null> {
  return withDb((database) => {
    const setClause: string[] = ['updated_at = ?'];
    const values: (string | number | null)[] = [Date.now()];

    if (updates.content !== undefined) {
      setClause.push('content = ?');
      values.push(updates.content);
    }
    if (updates.status !== undefined) {
      setClause.push('status = ?');
      values.push(updates.status);
    }
    if (updates.read !== undefined) {
      setClause.push('read = ?');
      values.push(updates.read);
    }
    if (updates.fileUrl !== undefined) {
      setClause.push('file_url = ?');
      values.push(updates.fileUrl);
    }
    if (updates.coverUrl !== undefined) {
      setClause.push('cover_url = ?');
      values.push(updates.coverUrl);
    }
    if (updates.fileName !== undefined) {
      setClause.push('file_name = ?');
      values.push(updates.fileName);
    }
    if (updates.fileSize !== undefined) {
      setClause.push('file_size = ?');
      values.push(updates.fileSize);
    }
    if (updates.duration !== undefined) {
      setClause.push('duration = ?');
      values.push(updates.duration);
    }

    values.push(id);

    database.run(`UPDATE messages SET ${setClause.join(', ')} WHERE id = ?`, values);
    saveDb();

    return getMessageById(id);
  });
}

export async function deleteMessage(id: string): Promise<boolean> {
  // 先获取消息详情
  const message = await getMessageById(id);
  await deleteMessageLocalFileIfNeeded(message);

  return withDb((database) => {
    database.run('DELETE FROM messages WHERE id = ?', [id]);
    saveDb();
    return true;
  });
}

export async function clearMessages(accountId: string, agentId?: string): Promise<void> {
  // 先查询所有符合条件的消息，删除需要清理的本地文件
  const messages = await queryMessages({ accountId, agentId, page: 1, pageSize: 10000 });
  
  for (const msg of messages.data) {
    await deleteMessageLocalFileIfNeeded(msg);
  }

  return withDb((database) => {
    // 删除消息
    if (agentId) {
      database.exec('DELETE FROM messages WHERE account_id = ? AND agent_id = ?', [accountId, agentId]);
    } else {
      database.exec('DELETE FROM messages WHERE account_id = ?', [accountId]);
    }
    saveDb();
  });
}

export async function markAsRead(id: string): Promise<Message | null> {
  return updateMessage(id, { read: 1 });
}

export async function markAllAsRead(accountId: string, agentId?: string): Promise<number> {
  return withDb((database) => {
    const now = Date.now();
    if (agentId) {
      database.run(
        'UPDATE messages SET read = 1, updated_at = ? WHERE account_id = ? AND agent_id = ? AND read = 0',
        [now, accountId, agentId]
      );
    } else {
      database.run(
        'UPDATE messages SET read = 1, updated_at = ? WHERE account_id = ? AND read = 0',
        [now, accountId]
      );
    }
    saveDb();
    return 0;
  });
}

export async function getUnreadCount(accountId: string, agentId?: string): Promise<number> {
  return withDb((database) => {
    let result;
    if (agentId) {
      result = database.exec(
        'SELECT COUNT(*) as count FROM messages WHERE account_id = ? AND agent_id = ? AND direction = ? AND read = 0',
        [accountId, agentId, 'outbound']
      );
    } else {
      result = database.exec(
        'SELECT COUNT(*) as count FROM messages WHERE account_id = ? AND direction = ? AND read = 0',
        [accountId, 'outbound']
      );
    }

    if (result.length > 0 && result[0].values.length > 0) {
      return result[0].values[0][0] as number;
    }
    return 0;
  });
}

// ============ Session-scoped helpers ============

export interface SessionMessageStat {
  count: number;
  lastAt: number;
  preview: string;
  lastDirection: 'inbound' | 'outbound' | '';
}

/**
 * Directory data for session lists. Derived from `messages` on purpose so the
 * counter can never drift from what the transcript actually contains.
 */
export async function getSessionMessageStats(params: {
  accountId: string;
  agentId?: string;
  sessionIds: string[];
}): Promise<Map<string, SessionMessageStat>> {
  const ids = [...new Set(params.sessionIds.map((id) => String(id || '').trim()).filter(Boolean))];
  const stats = new Map<string, SessionMessageStat>();
  if (ids.length === 0) return stats;

  return withDb((database) => {
    const conditions = ['account_id = ?', 'session_id IS NOT NULL'];
    const values: (string | number)[] = [params.accountId];
    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    const placeholders = ids.map(() => '?').join(', ');
    conditions.push(`session_id IN (${placeholders})`);
    values.push(...ids);

    const where = conditions.join(' AND ');
    const aggregate = database.exec(
      `SELECT session_id, COUNT(*), MAX(created_at) FROM messages WHERE ${where} GROUP BY session_id`,
      values,
    );
    if (aggregate.length > 0) {
      for (const row of aggregate[0].values) {
        const sessionId = String(row[0] ?? '');
        if (!sessionId) continue;
        stats.set(sessionId, {
          count: Number(row[1] ?? 0),
          lastAt: Number(row[2] ?? 0),
          preview: '',
          lastDirection: '',
        });
      }
    }

    // One ordered scan is enough to pick the newest row per session.
    const recent = database.exec(
      `SELECT session_id, content, direction, created_at FROM messages WHERE ${where}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      [...values, Math.min(ids.length * 20, 500)],
    );
    if (recent.length > 0) {
      for (const row of recent[0].values) {
        const sessionId = String(row[0] ?? '');
        const entry = stats.get(sessionId);
        if (!entry || entry.preview) continue;
        entry.preview = String(row[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
        entry.lastDirection = String(row[2] ?? '') === 'inbound' ? 'inbound' : 'outbound';
      }
    }
    return stats;
  });
}

/** `(accountId, agentId)` pairs still carrying pre-session rows. */
export async function listUnassignedSessionOwners(): Promise<Array<{ accountId: string; agentId: string; count: number }>> {
  return withDb((database) => {
    const result = database.exec(`
      SELECT account_id, agent_id, COUNT(*) FROM messages
      WHERE session_id IS NULL OR session_id = ''
      GROUP BY account_id, agent_id
    `);
    if (!result.length) return [];
    return result[0].values.map((row) => ({
      accountId: String(row[0] ?? ''),
      agentId: String(row[1] ?? ''),
      count: Number(row[2] ?? 0),
    }));
  });
}

/** Moves pre-session rows into the session that is about to represent them. */
export async function backfillMessagesSession(accountId: string, agentId: string, sessionId: string): Promise<number> {
  const target = String(sessionId || '').trim();
  if (!target) return 0;
  return withDb((database) => {
    database.run(
      "UPDATE messages SET session_id = ? WHERE account_id = ? AND agent_id = ? AND (session_id IS NULL OR session_id = '')",
      [target, accountId, agentId],
    );
    const changed = Number(database.exec('SELECT changes()')[0]?.values[0]?.[0] ?? 0);
    saveDb();
    return changed;
  });
}

export async function reassignMessagesSession(
  accountId: string,
  agentId: string,
  fromSessionId: string,
  toSessionId: string,
): Promise<void> {
  return withDb((database) => {
    database.run(
      'UPDATE messages SET session_id = ? WHERE account_id = ? AND agent_id = ? AND session_id = ?',
      [toSessionId, accountId, agentId, fromSessionId],
    );
    saveDb();
  });
}

/**
 * Hard-deletes every message of a session, including the local files those rows
 * own (voice bubbles, images…). Returns how many rows were removed.
 */
export async function deleteMessagesBySession(accountId: string, agentId: string, sessionId: string): Promise<number> {
  const rows = await queryMessages({ accountId, agentId, sessionId, page: 1, pageSize: 100000 });
  for (const message of rows.data) {
    try {
      await deleteMessageLocalFileIfNeeded(message);
    } catch {
      // A missing file must not block deleting the conversation.
    }
  }
  return withDb((database) => {
    database.run('DELETE FROM messages WHERE account_id = ? AND agent_id = ? AND session_id = ?', [
      accountId,
      agentId,
      sessionId,
    ]);
    const changed = Number(database.exec('SELECT changes()')[0]?.values[0]?.[0] ?? 0);
    saveDb();
    return changed;
  });
}

/** Oldest inbound text used to name a legacy session during migration. */
export async function getFirstInboundMessage(accountId: string, agentId: string): Promise<Message | null> {
  return withDb((database) => {
    const result = database.exec(
      `SELECT * FROM messages WHERE account_id = ? AND agent_id = ? AND direction = 'inbound'
       ORDER BY created_at ASC, rowid ASC LIMIT 1`,
      [accountId, agentId],
    );
    if (!result.length || !result[0].values.length) return null;
    return rowToMessage(
      result[0].columns,
      result[0].values[0].map((v): string | number | null => (v instanceof Uint8Array ? null : v)),
    );
  });
}

// ============ Helper ============

function parseAttachmentsJson(raw: string | number | null | undefined): MessageAttachment[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const normalized = parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item): MessageAttachment | null => {
        const fileUrl = typeof item.fileUrl === 'string'
          ? item.fileUrl.trim()
          : typeof item.file_url === 'string'
            ? item.file_url.trim()
            : '';
        if (!fileUrl) return null;
        return {
          type: typeof item.type === 'string' ? item.type : undefined,
          fileUrl,
          coverUrl: typeof item.coverUrl === 'string'
            ? item.coverUrl
            : typeof item.cover_url === 'string'
              ? item.cover_url
              : undefined,
          fileName: typeof item.fileName === 'string'
            ? item.fileName
            : typeof item.file_name === 'string'
              ? item.file_name
              : undefined,
          fileSize: typeof item.fileSize === 'number'
            ? item.fileSize
            : typeof item.file_size === 'number'
              ? item.file_size
              : undefined,
          contentType: typeof item.contentType === 'string'
            ? item.contentType
            : typeof item.content_type === 'string'
              ? item.content_type
              : undefined,
          fileId: typeof item.fileId === 'string'
            ? item.fileId
            : typeof item.file_id === 'string'
              ? item.file_id
              : undefined,
        };
      })
      .filter((item): item is MessageAttachment => item !== null);
    return normalized.length > 0 ? normalized : undefined;
  } catch {
    return undefined;
  }
}

function rowToMessage(columns: string[], values: (string | number | null)[]): Message {
  const row: Record<string, string | number | null> = {};
  columns.forEach((col, i) => {
    row[col] = values[i];
  });

  const attachments = parseAttachmentsJson(row.attachments_json);

  return {
    id: row.id as string,
    accountId: row.account_id as string,
    agentId: row.agent_id as string,
    sessionId: String(row.session_id ?? ''),
    direction: row.direction as 'inbound' | 'outbound',
    contentType: row.content_type as string,
    content: row.content as string,
    fileUrl: row.file_url as string | undefined,
    coverUrl: row.cover_url as string | undefined,
    fileName: row.file_name as string | undefined,
    fileSize: row.file_size as number | undefined,
    duration: row.duration as number | undefined,
    requestId: row.request_id as string | undefined,
    fileId: row.file_id as string | undefined,
    attachments,
    turnId: typeof row.turn_id === 'string' && row.turn_id ? row.turn_id : undefined,
    trace: parseTraceJson(row.trace_json),
    status: row.status as string,
    read: row.read as number,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  };
}

/** Serialises a trace for `trace_json`; failures must never block the message. */
function serializeTraceJson(trace: TurnExecutionTrace | undefined): string | null {
  if (!trace || typeof trace !== 'object') return null;
  try {
    return JSON.stringify(trace);
  } catch {
    return null;
  }
}

/**
 * Safe round-trip: a corrupt row degrades to "no trace" instead of breaking the
 * whole transcript (history pages must always load).
 */
function parseTraceJson(raw: string | number | null | undefined): TurnExecutionTrace | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    if (!Array.isArray((parsed as TurnExecutionTrace).steps)) return undefined;
    return parsed as TurnExecutionTrace;
  } catch {
    return undefined;
  }
}
