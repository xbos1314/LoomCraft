import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

import { resolveLoomCraftDataDir } from '../config/env.js';
import { logger } from '../util/logger.js';

const DB_DIR = resolveLoomCraftDataDir();
const DB_PATH = path.join(DB_DIR, 'documents.db');

let db: SqlJsDatabase | null = null;

export type DocumentFormat = 'markdown';
export type DocumentSource = 'user' | 'agent' | 'imported';
export type DocumentStatus = 'ready' | 'processing' | 'failed' | 'archived';
export type DocumentVisibility = 'private' | 'authorized' | 'public';
export type DocumentTaskType = 'update' | 'manual_update' | 'export_word';
export type DocumentTaskStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface Document {
  id: string;
  accountId: string;
  agentId: string;
  fileName: string;
  filePath: string;
  summary: string;
  folder: string;
  projectId: string;
  tags: string[];
  visibility: DocumentVisibility;
  format: DocumentFormat;
  source: DocumentSource;
  status: DocumentStatus;
  createdAt: number;
  updatedAt: number;
}

export interface DocumentTask {
  id: string;
  documentId: string;
  accountId: string;
  agentId: string;
  taskType: DocumentTaskType;
  status: DocumentTaskStatus;
  prompt: string;
  notes: string;
  requestMessageId: string;
  resultMessageId: string;
  errorMessage: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateDocumentParams {
  accountId: string;
  agentId: string;
  fileName: string;
  filePath: string;
  summary?: string;
  folder?: string;
  projectId?: string;
  tags?: string[];
  visibility?: DocumentVisibility;
  format?: DocumentFormat;
  source?: DocumentSource;
  status?: DocumentStatus;
}

export interface UpdateDocumentParams {
  agentId?: string;
  fileName?: string;
  filePath?: string;
  summary?: string;
  folder?: string;
  projectId?: string;
  tags?: string[];
  visibility?: DocumentVisibility;
  format?: DocumentFormat;
  source?: DocumentSource;
  status?: DocumentStatus;
}

export interface QueryDocumentsParams {
  accountId?: string;
  agentId?: string;
  folder?: string;
  projectId?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface QueryResult {
  data: Document[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CreateDocumentTaskParams {
  documentId: string;
  accountId: string;
  agentId: string;
  taskType: DocumentTaskType;
  status?: DocumentTaskStatus;
  prompt: string;
  notes?: string;
  requestMessageId?: string;
}

export interface UpdateDocumentTaskParams {
  taskType?: DocumentTaskType;
  status?: DocumentTaskStatus;
  prompt?: string;
  notes?: string;
  requestMessageId?: string;
  resultMessageId?: string;
  errorMessage?: string;
}

function tryAlter(database: SqlJsDatabase, sql: string): void {
  try {
    database.run(sql);
  } catch {
    // ignore when column already exists
  }
}

async function initDb(): Promise<SqlJsDatabase> {
  if (db) return db;

  const SQL = await initSqlJs();
  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      file_name TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      folder TEXT NOT NULL DEFAULT '默认目录',
      project_id TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      visibility TEXT NOT NULL DEFAULT 'private',
      format TEXT NOT NULL DEFAULT 'markdown',
      source TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'ready',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS document_tasks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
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

  tryAlter(db, `ALTER TABLE documents ADD COLUMN file_name TEXT NOT NULL DEFAULT ''`);
  tryAlter(db, `ALTER TABLE documents ADD COLUMN file_path TEXT NOT NULL DEFAULT ''`);
  tryAlter(db, `ALTER TABLE documents ADD COLUMN folder TEXT NOT NULL DEFAULT '默认目录'`);
  tryAlter(db, `ALTER TABLE documents ADD COLUMN project_id TEXT NOT NULL DEFAULT ''`);
  tryAlter(db, `ALTER TABLE documents ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`);
  tryAlter(db, `ALTER TABLE documents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'`);

  db.run(`CREATE INDEX IF NOT EXISTS idx_documents_account ON documents(account_id, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_documents_agent ON documents(account_id, agent_id, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(account_id, status, updated_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_document_tasks_account ON document_tasks(account_id, created_at DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_document_tasks_document ON document_tasks(document_id, created_at DESC)`);

  reconcileDocumentPaths(db);
  saveDb();
  return db;
}

/**
 * Re-links document rows whose `file_path` no longer resolves.
 *
 * The canonical layout is `<DATA_DIR>/documents/<accountId>/<fileName>`; when the
 * data directory is relocated (migration, disk swap, restore) the stored absolute
 * paths keep pointing at the old root and every download/export 404s. A row is
 * only healed when the file actually exists under the canonical layout, so a
 * genuinely missing file still surfaces as an error instead of being masked.
 */
export function reconcileDocumentPaths(database: SqlJsDatabase): void {
  const documentsRoot = path.join(resolveLoomCraftDataDir(), 'documents');
  const result = database.exec('SELECT id, account_id, file_path FROM documents');
  const rows = result[0]?.values ?? [];
  let repaired = 0;
  for (const row of rows) {
    const filePath = String(row[2] ?? '');
    if (filePath === '' || fs.existsSync(filePath)) {
      continue;
    }
    const accountId = String(row[1] ?? '');
    const accountDir = path.join(documentsRoot, accountId);
    const candidate = path.join(accountDir, path.basename(filePath));
    const resolved = fs.existsSync(candidate) ? candidate : matchRenamedFile(accountDir, path.basename(filePath));
    if (resolved === '') {
      continue;
    }
    database.run('UPDATE documents SET file_path = ? WHERE id = ?', [resolved, String(row[0])]);
    repaired += 1;
  }
  if (repaired > 0) {
    logger.warn(`Reconciled ${repaired} document path(s) under ${documentsRoot}`);
  }
}

/**
 * A file can be renamed on disk (or re-saved under a slightly different
 * separator style) without touching the row. Match on the separator-stripped
 * name, but only when exactly one file qualifies, so a repair can never
 * silently point a row at the wrong document.
 */
function matchRenamedFile(accountDir: string, staleName: string): string {
  let entries: string[];
  try {
    entries = fs.readdirSync(accountDir);
  } catch {
    return '';
  }
  const wanted = normalizeDocumentName(staleName);
  if (wanted === '') {
    return '';
  }
  const matches = entries.filter((entry) => normalizeDocumentName(entry) === wanted);
  return matches.length === 1 ? path.join(accountDir, matches[0]) : '';
}

export function normalizeDocumentName(name: string): string {
  return name
    .replace(/[-_\s]+/g, '')
    .toLowerCase();
}


function saveDb(): void {
  if (!db) return;
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}

async function withDb<T>(fn: (database: SqlJsDatabase) => T): Promise<T> {
  const database = await initDb();
  return fn(database);
}

export async function createDocument(params: CreateDocumentParams): Promise<Document> {
  return withDb((database) => {
    const now = Date.now();
    const id = `doc_${randomUUID()}`;
    const fileName = params.fileName.trim();
    const filePath = params.filePath.trim();
    const summary = params.summary?.trim() || '';
    const folder = params.folder?.trim() || '默认目录';
    const projectId = params.projectId?.trim() || '';
    const tags = Array.isArray(params.tags) ? params.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    const visibility = params.visibility ?? 'private';
    const format = params.format ?? 'markdown';
    const source = params.source ?? 'user';
    const status = params.status ?? 'ready';

    database.run(
      `INSERT INTO documents (
        id, account_id, agent_id, file_name, file_path, summary, folder, project_id, tags_json, visibility,
        format, source, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.accountId,
        params.agentId,
        fileName,
        filePath,
        summary,
        folder,
        projectId,
        JSON.stringify(tags),
        visibility,
        format,
        source,
        status,
        now,
        now,
      ],
    );
    saveDb();

    return {
      id,
      accountId: params.accountId,
      agentId: params.agentId,
      fileName,
      filePath,
      summary,
      folder,
      projectId,
      tags,
      visibility,
      format,
      source,
      status,
      createdAt: now,
      updatedAt: now,
    };
  });
}

export async function getDocumentById(id: string): Promise<Document | null> {
  return withDb((database) => {
    const result = database.exec(`SELECT * FROM documents WHERE id = ?`, [id]);
    if (result.length === 0 || result[0].values.length === 0) {
      return null;
    }
    return rowToDocument(result[0].columns, result[0].values[0]);
  });
}

export async function queryDocuments(params: QueryDocumentsParams): Promise<QueryResult> {
  return queryAllDocuments(params);
}

export async function queryAllDocuments(params: QueryDocumentsParams = {}): Promise<QueryResult> {
  return withDb((database) => {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(500, Math.max(1, params.pageSize ?? 20));
    const conditions: string[] = [];
    const values: (string | number)[] = [];

    if (params.accountId) {
      conditions.push('account_id = ?');
      values.push(params.accountId);
    }
    if (params.agentId) {
      conditions.push('agent_id = ?');
      values.push(params.agentId);
    }
    if (params.folder) {
      conditions.push('folder = ?');
      values.push(params.folder);
    }
    if (params.projectId) {
      conditions.push('project_id = ?');
      values.push(params.projectId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const dataResult = database.exec(`SELECT * FROM documents ${whereClause}`, values);
    let items = dataResult.length > 0
      ? dataResult[0].values.map((row) => rowToDocument(dataResult[0].columns, row))
      : [];

    if (params.keyword && params.keyword.trim()) {
      const kw = params.keyword.trim().toLowerCase();
      items = items.filter((item) =>
        `${item.fileName} ${item.summary} ${item.folder} ${item.tags.join(' ')}`.toLowerCase().includes(kw),
      );
    }

    items.sort((a, b) => b.updatedAt - a.updatedAt);

    const total = items.length;
    const offset = (page - 1) * pageSize;
    const data = items.slice(offset, offset + pageSize);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  });
}

export async function updateDocument(
  id: string,
  updates: UpdateDocumentParams,
): Promise<Document | null> {
  return withDb((database) => {
    const setClause: string[] = ['updated_at = ?'];
    const values: (string | number)[] = [Date.now()];

    if (updates.agentId !== undefined) { setClause.push('agent_id = ?'); values.push(updates.agentId); }
    if (updates.fileName !== undefined) { setClause.push('file_name = ?'); values.push(updates.fileName); }
    if (updates.filePath !== undefined) { setClause.push('file_path = ?'); values.push(updates.filePath); }
    if (updates.summary !== undefined) { setClause.push('summary = ?'); values.push(updates.summary); }
    if (updates.folder !== undefined) { setClause.push('folder = ?'); values.push(updates.folder); }
    if (updates.projectId !== undefined) { setClause.push('project_id = ?'); values.push(updates.projectId); }
    if (updates.tags !== undefined) { setClause.push('tags_json = ?'); values.push(JSON.stringify(updates.tags)); }
    if (updates.visibility !== undefined) { setClause.push('visibility = ?'); values.push(updates.visibility); }
    if (updates.format !== undefined) { setClause.push('format = ?'); values.push(updates.format); }
    if (updates.source !== undefined) { setClause.push('source = ?'); values.push(updates.source); }
    if (updates.status !== undefined) { setClause.push('status = ?'); values.push(updates.status); }

    values.push(id);
    database.run(`UPDATE documents SET ${setClause.join(', ')} WHERE id = ?`, values);
    saveDb();
    const res = database.exec(`SELECT * FROM documents WHERE id = ?`, [id]);
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToDocument(res[0].columns, res[0].values[0]);
  });
}

export async function deleteDocument(id: string): Promise<boolean> {
  return withDb((database) => {
    database.run(`DELETE FROM document_tasks WHERE document_id = ?`, [id]);
    database.run(`DELETE FROM documents WHERE id = ?`, [id]);
    saveDb();
    return true;
  });
}

export async function createDocumentTask(params: CreateDocumentTaskParams): Promise<DocumentTask> {
  return withDb((database) => {
    const now = Date.now();
    const id = `dot_${randomUUID()}`;
    database.run(
      `INSERT INTO document_tasks (
        id, document_id, account_id, agent_id, task_type, status, prompt, notes,
        request_message_id, result_message_id, error_message, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)`,
      [
        id,
        params.documentId,
        params.accountId,
        params.agentId,
        params.taskType,
        params.status ?? 'pending',
        params.prompt,
        params.notes ?? '',
        params.requestMessageId ?? '',
        now,
        now,
      ],
    );
    saveDb();
    return {
      id,
      documentId: params.documentId,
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

export async function updateDocumentTask(
  taskId: string,
  updates: UpdateDocumentTaskParams,
): Promise<DocumentTask | null> {
  return withDb((database) => {
    const setClause: string[] = ['updated_at = ?'];
    const values: Array<string | number> = [Date.now()];

    if (updates.taskType !== undefined) { setClause.push('task_type = ?'); values.push(updates.taskType); }
    if (updates.status !== undefined) { setClause.push('status = ?'); values.push(updates.status); }
    if (updates.prompt !== undefined) { setClause.push('prompt = ?'); values.push(updates.prompt); }
    if (updates.notes !== undefined) { setClause.push('notes = ?'); values.push(updates.notes); }
    if (updates.requestMessageId !== undefined) { setClause.push('request_message_id = ?'); values.push(updates.requestMessageId); }
    if (updates.resultMessageId !== undefined) { setClause.push('result_message_id = ?'); values.push(updates.resultMessageId); }
    if (updates.errorMessage !== undefined) { setClause.push('error_message = ?'); values.push(updates.errorMessage); }

    values.push(taskId);
    database.run(`UPDATE document_tasks SET ${setClause.join(', ')} WHERE id = ?`, values);
    saveDb();
    const res = database.exec(`SELECT * FROM document_tasks WHERE id = ?`, [taskId]);
    if (res.length === 0 || res[0].values.length === 0) return null;
    return rowToDocumentTask(res[0].columns, res[0].values[0]);
  });
}

export async function getDocumentTaskById(taskId: string): Promise<DocumentTask | null> {
  return withDb((database) => {
    const result = database.exec(`SELECT * FROM document_tasks WHERE id = ?`, [taskId]);
    if (result.length === 0 || result[0].values.length === 0) return null;
    return rowToDocumentTask(result[0].columns, result[0].values[0]);
  });
}

export async function queryDocumentTasks(accountId: string, documentId: string): Promise<DocumentTask[]> {
  return withDb((database) => {
    const result = accountId
      ? database.exec(
          `SELECT * FROM document_tasks WHERE account_id = ? AND document_id = ? ORDER BY created_at DESC`,
          [accountId, documentId],
        )
      : database.exec(
          `SELECT * FROM document_tasks WHERE document_id = ? ORDER BY created_at DESC`,
          [documentId],
        );
    if (result.length === 0) return [];
    return result[0].values.map((row) => rowToDocumentTask(result[0].columns, row));
  });
}

function safeJsonArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

function rowToDocument(columns: string[], row: unknown[]): Document {
  const map = Object.fromEntries(columns.map((column, index) => [column, row[index]]));
  return {
    id: String(map.id),
    accountId: String(map.account_id),
    agentId: String(map.agent_id),
    fileName: String(map.file_name ?? ''),
    filePath: String(map.file_path ?? ''),
    summary: String(map.summary ?? ''),
    folder: String(map.folder || '默认目录'),
    projectId: String(map.project_id ?? ''),
    tags: safeJsonArray(map.tags_json),
    visibility: (String(map.visibility || 'private') as DocumentVisibility),
    format: String(map.format ?? 'markdown') as DocumentFormat,
    source: String(map.source ?? 'user') as DocumentSource,
    status: String(map.status ?? 'ready') as DocumentStatus,
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}

function rowToDocumentTask(columns: string[], row: unknown[]): DocumentTask {
  const map = Object.fromEntries(columns.map((column, index) => [column, row[index]]));
  return {
    id: String(map.id),
    documentId: String(map.document_id),
    accountId: String(map.account_id),
    agentId: String(map.agent_id),
    taskType: String(map.task_type) as DocumentTaskType,
    status: String(map.status) as DocumentTaskStatus,
    prompt: String(map.prompt ?? ''),
    notes: String(map.notes ?? ''),
    requestMessageId: String(map.request_message_id ?? ''),
    resultMessageId: String(map.result_message_id ?? ''),
    errorMessage: String(map.error_message ?? ''),
    createdAt: Number(map.created_at ?? 0),
    updatedAt: Number(map.updated_at ?? 0),
  };
}
