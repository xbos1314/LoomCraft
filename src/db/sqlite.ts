/**
 * node:sqlite 适配层。
 *
 * 数据层原来跑在 sql.js 上：整库读进内存，每次改一行就 `db.export()` 导出全量
 * 字节再 `writeFileSync` 覆盖原文件。两个后果——写入代价随库大小线性增长（实测
 * 65MB 时单次 40ms，同步阻塞 HTTP/WS），以及覆盖途中进程被杀会留下半截文件，
 * 下次启动 `database disk image is malformed`。
 *
 * 换成 Node 内置的 node:sqlite 后：WAL 下单条写入约 0.01ms、崩溃由 WAL 保证原子、
 * 写不阻塞读、多进程并发安全。适配层只做一件事——保留 sql.js 的调用风格
 * （`run(sql, params)` / `exec(sql, params)` 返回 `{ columns, values }`），
 * 让七个数据模块不必重写查询代码。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SqlValue = string | number | null | Uint8Array;

export interface SqlResultSet {
  columns: string[];
  values: SqlValue[][];
}

/** 调用方可以继续传 undefined / boolean，这里归一化成 SQLite 能绑定的值。 */
export type SqlParams = readonly unknown[] | undefined;

export interface SqlDatabase {
  readonly filePath: string;
  run(sql: string, params?: SqlParams): void;
  exec(sql: string, params?: SqlParams): SqlResultSet[];
  /** 把多次写入压成一次提交：批量导入、多表联动更新时用。 */
  transaction<T>(fn: () => T): T;
  close(): void;
}

const MULTI_STATEMENT = /more than one statement/i;

function normalizeParams(params: SqlParams): Array<string | number | bigint | null | Uint8Array> {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    // node:sqlite 拒绝 NaN/Infinity；sql.js 会把它们写成 NULL，这里保持同样结果。
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' || typeof value === 'bigint') return value;
    if (value instanceof Uint8Array) return value;
    if (value instanceof Date) return value.getTime();
    throw new TypeError(`不支持的 SQL 参数类型: ${Object.prototype.toString.call(value)}`);
  });
}

function isMultiStatementError(err: unknown): boolean {
  return err instanceof Error && MULTI_STATEMENT.test(err.message);
}

function toSqlValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}

export function openDatabase(filePath: string): SqlDatabase {
  if (filePath !== ':memory:') {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  const raw = new DatabaseSync(filePath);

  // journal_mode 会写进文件头，之后每次打开都生效。
  raw.exec('PRAGMA journal_mode = WAL');
  // WAL + NORMAL：一致性由 WAL 保证，进程被杀不会损坏文件。代价是断电可能丢最后
  // 一次已提交事务——原实现（writeFileSync 不带 fsync）同样不保证，且可能写坏。
  // 需要断电零丢失时改成 FULL，写入延迟会从 ~0.01ms 升到亚毫秒级。
  raw.exec('PRAGMA synchronous = NORMAL');
  // 多进程同时写（命令行工具、备份脚本）时等待而不是立刻抛 SQLITE_BUSY。
  raw.exec('PRAGMA busy_timeout = 5000');

  try {
    raw.prepare('SELECT count(*) FROM sqlite_master').get();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    raw.close();
    // 不自动重建：platform.db 里是账号与权限，静默清空比启动失败更糟。
    throw new Error(
      `数据库无法读取，可能已损坏：${filePath}\n` +
        `请从备份恢复，或把该文件移走后重启以重建空库。原始错误：${message}`,
    );
  }

  return {
    filePath,

    run(sql, params) {
      const args = normalizeParams(params);
      let stmt;
      try {
        stmt = raw.prepare(sql);
      } catch (err) {
        // 建表脚本这类多语句只能走 exec（无返回值）。
        if (args.length === 0 && isMultiStatementError(err)) {
          raw.exec(sql);
          return;
        }
        throw err;
      }
      stmt.run(...args);
    },

    exec(sql, params) {
      const args = normalizeParams(params);
      let stmt;
      try {
        stmt = raw.prepare(sql);
      } catch (err) {
        if (args.length === 0 && isMultiStatementError(err)) {
          raw.exec(sql);
          return [];
        }
        throw err;
      }
      const columns = stmt.columns().map((column) => column.name);
      const rows = stmt.all(...args) as Array<Record<string, unknown>>;
      // 对齐 sql.js 的行为：DDL/INSERT 返回 []，SELECT 无行也返回 []（不是带空 values 的结果集）。
      if (columns.length === 0 || rows.length === 0) return [];
      return [
        {
          columns,
          // 未开启 setReadBigInts 时不会出现 bigint；这里兜一层，避免类型与运行时漂移。
          values: rows.map((row) => columns.map((name) => toSqlValue(row[name]))),
        },
      ];
    },

    transaction(fn) {
      // IMMEDIATE：一开始就拿写锁，避免读事务升级为写事务时死锁。
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        raw.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // 回滚失败说明事务已不在活动状态，原始错误更重要。
        }
        throw err;
      }
    },

    close() {
      raw.close();
    },
  };
}
