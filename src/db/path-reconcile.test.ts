import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

import { applyProjectPathReconciliation } from './miniprograms.js';
import { normalizeDocumentName, reconcileDocumentPaths } from './documents.js';

/**
 * Regression: after the data dir was relocated, `projects.db` rows still pointed
 * at the previous root. The stale `root_dir` reached the custom-API sandbox
 * allow-list, so every worker either failed to spawn (deleted cwd → ENOENT) or was
 * denied read access to its own entry file (ERR_ACCESS_DENIED).
 */
describe('project path reconciliation', () => {
  let dataDir = '';
  let previousDataDir: string | undefined;
  let SQL: Awaited<ReturnType<typeof initSqlJs>>;

  beforeAll(async () => {
    previousDataDir = process.env.LOOMCRAFT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-reconcile-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    SQL = await initSqlJs();
  });

  afterAll(() => {
    if (previousDataDir === undefined) {
      delete process.env.LOOMCRAFT_DATA_DIR;
    } else {
      process.env.LOOMCRAFT_DATA_DIR = previousDataDir;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function createProjectsDb(): SqlJsDatabase {
    const db = new SQL.Database();
    db.run(`CREATE TABLE miniprograms (
      app_id TEXT PRIMARY KEY,
      root_dir TEXT NOT NULL,
      app_dir TEXT NOT NULL,
      data_dir TEXT NOT NULL,
      dist_dir TEXT NOT NULL,
      sqlite_path TEXT NOT NULL DEFAULT ''
    )`);
    return db;
  }

  function readRow(db: SqlJsDatabase, appId: string) {
    const result = db.exec(
      'SELECT root_dir, app_dir, data_dir, dist_dir, sqlite_path FROM miniprograms WHERE app_id = ?',
      [appId],
    );
    const row = result[0]?.values[0] ?? [];
    return {
      rootDir: String(row[0] ?? ''),
      appDir: String(row[1] ?? ''),
      dataDir: String(row[2] ?? ''),
      distDir: String(row[3] ?? ''),
      sqlitePath: String(row[4] ?? ''),
    };
  }

  it('re-points rows that still reference the previous data root', () => {
    const appId = 'mp_legacy_0001';
    const canonicalRoot = path.join(dataDir, 'miniprogram', appId);
    fs.mkdirSync(canonicalRoot, { recursive: true });
    const staleRoot = '/tmp/legacy-data-root/miniprogram/' + appId;

    const db = createProjectsDb();
    db.run('INSERT INTO miniprograms VALUES (?, ?, ?, ?, ?, ?)', [
      appId,
      staleRoot,
      `${staleRoot}/app`,
      `${staleRoot}/data`,
      `${staleRoot}/dist`,
      `${staleRoot}/data/app.db`,
    ]);

    applyProjectPathReconciliation(db);

    expect(readRow(db, appId)).toEqual({
      rootDir: canonicalRoot,
      appDir: path.join(canonicalRoot, 'app'),
      dataDir: path.join(canonicalRoot, 'data'),
      distDir: path.join(canonicalRoot, 'dist'),
      sqlitePath: path.join(canonicalRoot, 'data', 'app.db'),
    });
    db.close();
  });

  it('leaves rows alone when the canonical directory does not exist', () => {
    const appId = 'mp_missing_0002';
    const staleRoot = '/tmp/legacy-data-root/miniprogram/' + appId;
    const db = createProjectsDb();
    db.run('INSERT INTO miniprograms VALUES (?, ?, ?, ?, ?, ?)', [
      appId,
      staleRoot,
      `${staleRoot}/app`,
      `${staleRoot}/data`,
      `${staleRoot}/dist`,
      '',
    ]);

    applyProjectPathReconciliation(db);

    expect(readRow(db, appId).rootDir).toBe(staleRoot);
    db.close();
  });

  it('leaves already canonical rows untouched', () => {
    const appId = 'mp_canonical_0003';
    const canonicalRoot = path.join(dataDir, 'miniprogram', appId);
    fs.mkdirSync(canonicalRoot, { recursive: true });
    const db = createProjectsDb();
    db.run('INSERT INTO miniprograms VALUES (?, ?, ?, ?, ?, ?)', [
      appId,
      canonicalRoot,
      path.join(canonicalRoot, 'app'),
      path.join(canonicalRoot, 'data'),
      path.join(canonicalRoot, 'dist'),
      '',
    ]);

    applyProjectPathReconciliation(db);

    expect(readRow(db, appId).rootDir).toBe(canonicalRoot);
    db.close();
  });
});

describe('document path reconciliation', () => {
  let dataDir = '';
  let previousDataDir: string | undefined;
  let SQL: Awaited<ReturnType<typeof initSqlJs>>;
  const accountId = 'chatclaw_reconcile_test';

  beforeAll(async () => {
    previousDataDir = process.env.LOOMCRAFT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-doc-reconcile-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    SQL = await initSqlJs();
    fs.mkdirSync(path.join(dataDir, 'documents', accountId), { recursive: true });
  });

  afterAll(() => {
    if (previousDataDir === undefined) {
      delete process.env.LOOMCRAFT_DATA_DIR;
    } else {
      process.env.LOOMCRAFT_DATA_DIR = previousDataDir;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function createDocumentsDb(): SqlJsDatabase {
    const db = new SQL.Database();
    db.run('CREATE TABLE documents (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, file_path TEXT NOT NULL DEFAULT "")');
    return db;
  }

  function filePathOf(db: SqlJsDatabase, id: string): string {
    const result = db.exec('SELECT file_path FROM documents WHERE id = ?', [id]);
    return String(result[0]?.values[0]?.[0] ?? '');
  }

  it('relinks a row to the canonical account directory', () => {
    const fileName = '个人简历.md';
    const canonical = path.join(dataDir, 'documents', accountId, fileName);
    fs.writeFileSync(canonical, '# resume');

    const db = createDocumentsDb();
    db.run('INSERT INTO documents VALUES (?, ?, ?)', [
      'doc_1',
      accountId,
      `/tmp/legacy-data-root/documents/${accountId}/${fileName}`,
    ]);

    reconcileDocumentPaths(db);

    expect(filePathOf(db, 'doc_1')).toBe(canonical);
    db.close();
  });

  it('relinks a renamed file when exactly one candidate matches', () => {
    const renamed = path.join(dataDir, 'documents', accountId, 'codex方案-v2.md');
    fs.writeFileSync(renamed, '# plan');

    const db = createDocumentsDb();
    db.run('INSERT INTO documents VALUES (?, ?, ?)', [
      'doc_2',
      accountId,
      `/tmp/legacy-data-root/documents/${accountId}/codex方案_v2.md`,
    ]);

    reconcileDocumentPaths(db);

    expect(filePathOf(db, 'doc_2')).toBe(renamed);
    db.close();
  });

  it('does not guess when a missing file has no unique match', () => {
    const stalePath = `/tmp/legacy-data-root/documents/${accountId}/unknown-notes.md`;
    const db = createDocumentsDb();
    db.run('INSERT INTO documents VALUES (?, ?, ?)', ['doc_3', accountId, stalePath]);

    reconcileDocumentPaths(db);

    expect(filePathOf(db, 'doc_3')).toBe(stalePath);
    db.close();
  });

  it('normalizes separators out of file names', () => {
    expect(normalizeDocumentName('codex方案-v2.md')).toBe(normalizeDocumentName('codex方案_v2.md'));
    expect(normalizeDocumentName('个人简历.md')).not.toBe(normalizeDocumentName('个人简历（精简版）.md'));
  });
});
