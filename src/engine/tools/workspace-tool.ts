import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@sinclair/typebox';

import { logger } from '../../util/logger.js';
import { getFilePath, saveFile } from '../../media/fileStorage.js';
import { PathSandboxError, assertPathWithin } from './path-guard.js';
import { toolError, toolOk, type LoomToolDefinition } from './types.js';

/**
 * `workspace_file` — the agent's own scratch directory, with actual file operations.
 *
 * `<DATA_DIR>/workspaces/<agentId>` already existed but was never exposed as a file
 * surface: it was the shell `cwd` for `admin_exec`, the host of `MEMORY.md`, and the
 * landing spot of `download_file`. The agent could put a file there and then had no
 * way to look at it, rewrite it or remove it. Meanwhile every file operation lived in
 * the project sandbox (`loomcraft_miniprogram`), whose paths are policy-restricted by
 * design — the opposite of what a workspace is for.
 *
 * Boundaries kept deliberately narrow:
 *   - the root is always `ctx.workspaceDir`, closed over at construction time;
 *   - identity files (`SOUL.md`, `AGENTS.md`, `IDENTITY.md`, `MEMORY.md`) and the
 *     `memory/` subtree are read-only — they belong to the account owner and the
 *     memory tools, not to the model;
 *   - deletes move to `.trash/` instead of unlinking: the workspace has no version
 *     control, so a wrong `delete` would be unrecoverable. `restore` puts an entry
 *     back, `purge` is the only path that actually frees the bytes, and the trash is
 *     swept on a TTL and a size cap so it cannot grow forever;
 *   - text only, 1 MB per file. Binary assets are listed and inspected, not edited.
 */

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_SEND_BYTES = 20 * 1024 * 1024;
const MAX_LIST_ENTRIES = 500;
const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_DEPTH = 3;
const BINARY_SNIFF_BYTES = 4096;
const TRASH_DIR = '.trash';

/**
 * Trash is a safety net with a bounded lifetime, not an archive. Without a sweep
 * every `delete` would move bytes instead of freeing them, and a workspace that
 * churns images would grow without limit. Two independent limits apply:
 * batches older than the TTL go, and the whole trash never exceeds the cap
 * (oldest first when it does).
 */
const DEFAULT_TRASH_TTL_DAYS = 7;
const DEFAULT_TRASH_MAX_MB = 100;
const TRASH_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/** Only used for `send`: storage needs a content type to render or download properly. */
const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** Owned by the account owner (persona) and the memory tools — read-only to the model. */
const PROTECTED_ROOT_FILES = new Set(['soul.md', 'agents.md', 'identity.md', 'memory.md']);
const PROTECTED_ROOT_DIRS = new Set(['memory', TRASH_DIR]);

const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.jsonl', '.csv', '.tsv', '.yml', '.yaml',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.css', '.scss', '.less',
  '.html', '.htm', '.xml', '.svg', '.sql', '.sh', '.py', '.log', '.ini', '.toml', '.env',
]);

export interface WorkspaceFileParams {
  action: 'list' | 'read' | 'write' | 'delete' | 'restore' | 'purge' | 'send';
  path?: string;
  /** `restore` only: where to put it back, defaults to the path it was deleted from. */
  restore_to?: string;
  content?: string;
  start_line?: number;
  end_line?: number;
  depth?: number;
  limit?: number;
  overwrite?: boolean;
  caption?: string;
}

export interface WorkspaceFileOptions {
  /** Test seam: avoid real account storage when exercising `send`. */
  saveFileImpl?: typeof saveFile;
}

interface RelativeTarget {
  /** Path relative to the workspace root, POSIX separators, '' for the root itself. */
  relative: string;
  absolute: string;
}

function withinRoot(root: string, rawPath: string, allowMissingLeaf: boolean): RelativeTarget {
  const candidate = String(rawPath ?? '').trim() || '.';
  const absolute = assertPathWithin(path.isAbsolute(candidate) ? candidate : path.join(root, candidate), [root], {
    allowMissingLeaf,
  });
  const relative = path.relative(root, absolute).split(path.sep).join('/');
  return { relative, absolute };
}

/** Identity files and the memory store are readable but never writable/deletable. */
function protectedReason(relative: string): string | null {
  if (!relative) return null;
  const segments = relative.split('/');
  const head = segments[0].toLowerCase();
  if (PROTECTED_ROOT_DIRS.has(head)) {
    return `「${segments[0]}/」由记忆工具与系统维护，不能改写或删除`;
  }
  if (segments.length === 1 && PROTECTED_ROOT_FILES.has(head)) {
    return `「${segments[0]}」是智能体身份文件，由管理端维护，只能读取`;
  }
  return null;
}

/** Splits `.trash/<batch>/<inner>` — `null` when the path is not inside the trash. */
function trashEntryOf(relative: string): { batch: string; inner: string } | null {
  const segments = relative.split('/').filter(Boolean);
  if (segments[0] !== TRASH_DIR || segments.length < 2) return null;
  return { batch: segments[1], inner: segments.slice(2).join('/') };
}

/**
 * Moves a workspace entry into `.trash/<stamp>/<relative>`. Rename first; a copy
 * plus unlink only when the source sits on another device.
 */
function moveIntoTrash(root: string, absolute: string, relative: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const trashed = path.join(root, TRASH_DIR, stamp, relative);
  fs.mkdirSync(path.dirname(trashed), { recursive: true });
  try {
    fs.renameSync(absolute, trashed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    fs.cpSync(absolute, trashed, { recursive: true });
    fs.rmSync(absolute, { recursive: true, force: true });
  }
  return path.relative(root, trashed).split(path.sep).join('/');
}

function looksBinary(absolute: string, size: number): boolean {
  if (TEXT_EXTENSIONS.has(path.extname(absolute).toLowerCase())) return false;
  const handle = fs.openSync(absolute, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(BINARY_SNIFF_BYTES, size));
    fs.readSync(handle, buffer, 0, buffer.length, 0);
    return buffer.includes(0);
  } finally {
    fs.closeSync(handle);
  }
}

function describeEntry(absolute: string, relative: string): Record<string, unknown> {
  const stats = fs.lstatSync(absolute);
  if (stats.isSymbolicLink()) {
    // Not followed on purpose: a link is a fact about the workspace, not an invitation
    // to resolve it. Reads go through `assertPathWithin`, which rejects escapes anyway.
    return { path: relative, type: 'symlink', target: fs.readlinkSync(absolute) };
  }
  if (stats.isDirectory()) return { path: relative, type: 'dir' };
  return {
    path: relative,
    type: 'file',
    bytes: stats.size,
    modified: stats.mtime.toISOString(),
    text: TEXT_EXTENSIONS.has(path.extname(absolute).toLowerCase()) || !looksBinary(absolute, stats.size),
  };
}

function listEntries(
  root: string,
  start: RelativeTarget,
  depth: number,
  limit: number,
): { entries: Record<string, unknown>[]; truncated: boolean } {
  const entries: Record<string, unknown>[] = [];
  let truncated = false;

  const walk = (absoluteDir: string, relativeDir: string, remaining: number): void => {
    if (truncated || remaining < 0) return;
    let names: string[];
    try {
      names = fs.readdirSync(absoluteDir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (entries.length >= limit) {
        truncated = true;
        return;
      }
      const absolute = path.join(absoluteDir, name);
      const relative = relativeDir ? `${relativeDir}/${name}` : name;
      // `.trash` is internal bookkeeping — the agent should not window-shop its own
      // deleted files, and listing it twice would double the output for no gain.
      if (relativeDir === '' && name === TRASH_DIR) continue;
      let entry: Record<string, unknown>;
      try {
        entry = describeEntry(absolute, relative);
      } catch {
        continue;
      }
      entries.push(entry);
      if (entry.type === 'dir' && remaining > 0) walk(absolute, relative, remaining - 1);
    }
  };

  // A file path is a single-entry listing rather than an error: the model asking
  // "is this here?" should get an answer either way.
  const stats = fs.statSync(start.absolute);
  if (!stats.isDirectory()) {
    return { entries: [describeEntry(start.absolute, start.relative)], truncated: false };
  }
  walk(start.absolute, start.relative, depth - 1);
  return { entries, truncated };
}

function toWorkspaceError(err: unknown): ReturnType<typeof toolError> {
  const errno = (err as NodeJS.ErrnoException)?.code;
  if (errno === 'ENOENT') return toolError('路径不存在', 'NOT_FOUND');
  if (errno === 'EISDIR') return toolError('目标是目录，请改用 list 或指定文件路径', 'IS_DIRECTORY');
  if (errno === 'EACCES' || errno === 'EPERM') return toolError('没有权限操作该路径', 'IO_ERROR');
  if (err instanceof PathSandboxError) {
    // The sandbox uses one error type for two outcomes; a missing leaf is a normal
    // lookup miss the model should be able to tell apart from a blocked escape.
    if (/路径不存在/.test(err.message)) return toolError('路径不存在', 'NOT_FOUND');
    return toolError(err.message, 'PATH_DENIED');
  }
  const message = err instanceof Error ? err.message : String(err);
  return toolError(message, 'IO_ERROR');
}

/** On unless an operator sets LOOMCRAFT_WORKSPACE_ENABLED=false. */
export function isWorkspaceFileEnabled(): boolean {
  const flag = (process.env.LOOMCRAFT_WORKSPACE_ENABLED || '').trim().toLowerCase();
  return !(flag === 'false' || flag === '0' || flag === 'off');
}

interface TrashBatch {
  name: string;
  absolute: string;
  mtimeMs: number;
  bytes: number;
}

interface TrashStats {
  batches: number;
  bytes: number;
  removedBatches: number;
  removedBytes: number;
}

/** TTL in ms; `0` disables the age limit and leaves only the size cap. */
function trashTtlMs(): number {
  const raw = Number(process.env.LOOMCRAFT_WORKSPACE_TRASH_TTL_DAYS);
  const days = Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TRASH_TTL_DAYS;
  return days * 24 * 60 * 60 * 1000;
}

function trashMaxBytes(): number {
  const raw = Number(process.env.LOOMCRAFT_WORKSPACE_TRASH_MAX_MB);
  const mb = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TRASH_MAX_MB;
  return mb * 1024 * 1024;
}

/** `du -sh` equivalent. Symlinks are skipped, never followed. */
function directoryBytes(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let names: string[];
    try {
      names = fs.readdirSync(current);
    } catch {
      continue;
    }
    for (const name of names) {
      const absolute = path.join(current, name);
      try {
        const stats = fs.lstatSync(absolute);
        if (stats.isDirectory()) stack.push(absolute);
        else if (stats.isFile()) total += stats.size;
      } catch {
        /* raced away — ignore */
      }
    }
  }
  return total;
}

function readTrashBatches(root: string): TrashBatch[] {
  const trashRoot = path.join(root, TRASH_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(trashRoot);
  } catch {
    return [];
  }
  const batches: TrashBatch[] = [];
  for (const name of names) {
    const absolute = path.join(trashRoot, name);
    try {
      const stats = fs.lstatSync(absolute);
      if (!stats.isDirectory()) continue;
      batches.push({ name, absolute, mtimeMs: stats.mtimeMs, bytes: directoryBytes(absolute) });
    } catch {
      continue;
    }
  }
  return batches.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

/**
 * Enforces the TTL and the size cap, oldest batch first, then reports what is
 * left. Returns `null` only when the trash directory does not exist yet.
 */
function sweepTrash(root: string): TrashStats {
  const batches = readTrashBatches(root);
  const ttl = trashTtlMs();
  const max = trashMaxBytes();
  const now = Date.now();

  let liveBytes = batches.reduce((sum, batch) => sum + batch.bytes, 0);
  let removedBatches = 0;
  let removedBytes = 0;

  for (const batch of batches) {
    // A batch with no bytes left is a husk (everything inside was restored or
    // purged) — it costs an inode and makes the trash summary look wrong.
    const husk = batch.bytes === 0;
    const expired = ttl > 0 && now - batch.mtimeMs > ttl;
    if (!husk && !expired && liveBytes <= max) continue;
    try {
      fs.rmSync(batch.absolute, { recursive: true, force: true });
      removedBatches += 1;
      removedBytes += batch.bytes;
      liveBytes -= batch.bytes;
    } catch (err) {
      logger.warn(`workspace_file trash sweep failed on ${batch.name}: ${(err as Error).message}`);
    }
  }

  if (removedBatches > 0) {
    logger.info(
      `workspace_file trash sweep removed ${removedBatches} batch(es), ${removedBytes} bytes`,
    );
  }
  return {
    batches: batches.length - removedBatches,
    bytes: liveBytes,
    removedBatches,
    removedBytes,
  };
}

/** A full walk on every tool call would be wasteful; ten minutes is enough. */
const lastTrashSweep = new Map<string, number>();

function sweepTrashThrottled(root: string): void {
  const now = Date.now();
  const last = lastTrashSweep.get(root);
  if (last !== undefined && now - last < TRASH_SWEEP_INTERVAL_MS) return;
  // One entry per workspace; a long-lived process could see many, so cap it.
  if (lastTrashSweep.size > 512) lastTrashSweep.clear();
  lastTrashSweep.set(root, now);
  try {
    sweepTrash(root);
  } catch (err) {
    logger.warn(`workspace_file trash sweep skipped: ${(err as Error).message}`);
  }
}

export function createWorkspaceFileTool(
  options: WorkspaceFileOptions = {},
): LoomToolDefinition<WorkspaceFileParams> {
  return {
    name: 'workspace_file',
    description:
      '你的工作区文件操作：查看目录、读写文本文件、删除文件、还原或彻底删除回收站内容、把文件发给用户。' +
      '工作区是你的草稿区，可随意读写；用户看不到工作区里的东西，只有 action=send 才会真正发出去。' +
      'delete 是移入回收站（可 restore 还原，也可 purge 彻底删除），list path=.trash depth=3 可查看回收站明细。' +
      '作品源码不在这里——改小程序/大屏等作品请用 loomcraft_miniprogram 的 read_file / write_file / edit_file。' +
      '身份文件（SOUL.md、AGENTS.md、IDENTITY.md、MEMORY.md）与 memory/ 目录只读。',
    parameters: Type.Object({
      action: Type.Union(
        [
          Type.Literal('list'),
          Type.Literal('read'),
          Type.Literal('write'),
          Type.Literal('delete'),
          Type.Literal('restore'),
          Type.Literal('purge'),
          Type.Literal('send'),
        ],
        {
          description:
            'list=列目录，read=读文件，write=写/覆盖文本文件，delete=移入回收站，' +
            'restore=从回收站还原，purge=从磁盘彻底删除回收站内容（不可恢复），send=把工作区文件发给用户（图片会作为图片气泡）',
        },
      ),
      path: Type.Optional(
        Type.String({ description: '工作区内的相对路径，例如 notes/plan.md；省略时 list 列出工作区根目录' }),
      ),
      restore_to: Type.Optional(
        Type.String({
          description: 'action=restore 时还原到哪个相对路径，省略则回到被删除时的原位置',
        }),
      ),
      content: Type.Optional(
        Type.String({ maxLength: MAX_TEXT_BYTES, description: 'action=write 时的完整文件内容（文本）' }),
      ),
      start_line: Type.Optional(Type.Number({ minimum: 1, description: 'action=read 的起始行（含）' })),
      end_line: Type.Optional(Type.Number({ minimum: 1, description: 'action=read 的结束行（含）' })),
      depth: Type.Optional(
        Type.Number({ minimum: 1, maximum: MAX_LIST_DEPTH, description: 'action=list 的递归层数，默认 1' }),
      ),
      limit: Type.Optional(
        Type.Number({ minimum: 1, maximum: MAX_LIST_ENTRIES, description: `action=list 的条目上限，默认 ${DEFAULT_LIST_LIMIT}` }),
      ),
      overwrite: Type.Optional(
        Type.Boolean({
          description: 'action=write 是否允许覆盖已存在文件；action=restore 是否允许覆盖目标（被覆盖的也会移入回收站）。默认 false',
        }),
      ),
      caption: Type.Optional(
        Type.String({ maxLength: 500, description: 'action=send 时附在图片气泡上的说明（可选）' }),
      ),
    }),
    requiredPermissions: ['agent:chat'],
    audit: true,
    concurrency: 'serial',
    pathArgs: ['path'],
    resolvePathRoots: (_params, ctx) => [ctx.workspaceDir],
    async execute(params, ctx) {
      const root = String(ctx.workspaceDir || '').trim();
      if (!root) return toolError('当前会话没有工作区', 'WORKSPACE_UNAVAILABLE');

      sweepTrashThrottled(root);

      try {
        switch (params.action) {
          case 'list': {
            const depth = Math.min(Math.max(1, Number(params.depth ?? 1)), MAX_LIST_DEPTH);
            const limit = Math.min(Math.max(1, Number(params.limit ?? DEFAULT_LIST_LIMIT)), MAX_LIST_ENTRIES);
            const rawPath = String(params.path ?? '').trim().replace(/^\.\/+/, '');
            const wantsTrash = rawPath === TRASH_DIR || rawPath.startsWith(`${TRASH_DIR}/`);
            if (wantsTrash && !fs.existsSync(path.join(root, TRASH_DIR))) {
              // Never deleted anything yet — an empty trash is a valid answer.
              return toolOk({ root: TRASH_DIR, depth, count: 0, truncated: false, entries: [] });
            }
            const start = withinRoot(root, params.path || '.', false);
            const { entries, truncated } = listEntries(root, start, depth, limit);
            return toolOk({
              root: start.relative ? start.relative : '.',
              depth,
              count: entries.length,
              truncated,
              entries,
              ...(start.relative === ''
                ? { trash: (() => {
                    const batches = readTrashBatches(root);
                    return {
                      batches: batches.length,
                      bytes: batches.reduce((sum, batch) => sum + batch.bytes, 0),
                      ttl_days: Math.round(trashTtlMs() / 86400000),
                      note: '回收站内容不出现在上面的 entries 里，用 path=.trash depth=3 查看，restore 还原，purge 彻底删除。',
                    };
                  })() }
                : {}),
            });
          }

          case 'read': {
            const target = withinRoot(root, params.path || '', false);
            const stats = fs.statSync(target.absolute);
            if (stats.isDirectory()) {
              return toolError('目标是目录，请用 action=list', 'IS_DIRECTORY');
            }
            const binary = looksBinary(target.absolute, stats.size);
            const base = {
              path: target.relative,
              bytes: stats.size,
              modified: stats.mtime.toISOString(),
              binary,
            };
            if (binary) {
              return toolOk({
                ...base,
                content: null,
                hint: '这是二进制文件，不返回内容。可以 list 确认它存在，或 download_file 重新下载一份。',
              });
            }
            if (stats.size > MAX_TEXT_BYTES) {
              return toolOk({
                ...base,
                content: null,
                hint: `文件超过 ${MAX_TEXT_BYTES / 1024 / 1024}MB，请用 start_line / end_line 分段读取。`,
              });
            }
            const lines = fs.readFileSync(target.absolute, 'utf8').split(/\r?\n/);
            const total = lines.length;
            const from = Math.min(Math.max(1, Number(params.start_line ?? 1)), Math.max(1, total));
            const to = Math.min(Math.max(from, Number(params.end_line ?? total)), total);
            return toolOk({
              ...base,
              start_line: from,
              end_line: to,
              total_lines: total,
              content: lines.slice(from - 1, to).join('\n'),
            });
          }

          case 'write': {
            if (typeof params.content !== 'string') {
              return toolError('action=write 需要 content（字符串）', 'INVALID_ARGUMENTS');
            }
            const bytes = Buffer.byteLength(params.content, 'utf8');
            if (bytes > MAX_TEXT_BYTES) {
              return toolError(`内容超过 ${MAX_TEXT_BYTES / 1024 / 1024}MB，工作区只存放文本`, 'TOO_LARGE');
            }
            const target = withinRoot(root, params.path || '', true);
            if (!target.relative) return toolError('path 不能为空', 'INVALID_ARGUMENTS');
            const denied = protectedReason(target.relative);
            if (denied) return toolError(denied, 'PROTECTED_PATH');

            const exists = fs.existsSync(target.absolute);
            if (exists) {
              const stats = fs.statSync(target.absolute);
              if (stats.isDirectory()) {
                return toolError('目标是已存在的目录，不能写文件', 'IS_DIRECTORY');
              }
              // Overwriting a PNG with text would silently corrupt it; deleting first is
              // a deliberate act the model can choose, not an accident it can stumble into.
              if (looksBinary(target.absolute, stats.size)) {
                return toolError('目标是二进制文件，不能以文本覆盖；需要替换请先 delete', 'PATH_DENIED');
              }
              if (!params.overwrite) {
                return toolError('文件已存在，如需覆盖请传 overwrite=true', 'ALREADY_EXISTS');
              }
            }

            fs.mkdirSync(path.dirname(target.absolute), { recursive: true });
            fs.writeFileSync(target.absolute, params.content, 'utf8');
            logger.info(`workspace_file write ${target.relative} (${bytes} bytes)`);
            return toolOk({
              path: target.relative,
              bytes,
              created: !exists,
              overwritten: exists,
            });
          }

          case 'delete': {
            const target = withinRoot(root, params.path || '', false);
            if (!target.relative) return toolError('不能删除工作区根目录', 'INVALID_ARGUMENTS');
            if (target.relative.split('/')[0] === TRASH_DIR) {
              return toolError('回收站里的内容请用 action=purge 彻底删除，或 action=restore 还原', 'PATH_DENIED');
            }
            const denied = protectedReason(target.relative);
            if (denied) return toolError(denied, 'PROTECTED_PATH');

            const movedTo = moveIntoTrash(root, target.absolute, target.relative);
            logger.info(`workspace_file delete ${target.relative} → ${movedTo}`);
            // Sweep right away rather than waiting for the throttle: the file that was
            // just moved is the one that pushed the trash over the cap.
            const trash = sweepTrash(root);
            return toolOk({
              path: target.relative,
              moved_to: movedTo,
              trash: {
                batches: trash.batches,
                bytes: trash.bytes,
                ttl_days: Math.round(trashTtlMs() / 86400000),
                max_mb: Math.round(trashMaxBytes() / 1024 / 1024),
                purged_now: trash.removedBatches,
              },
              hint:
                `已移入工作区回收站，可用 action=restore 还原（path=${movedTo}），` +
                '或 action=purge 彻底删除。回收站也按保留期和容量上限自动清理，' +
                `当前 ${trash.batches} 批 / ${Math.round(trash.bytes / 1024)}KB。`,
            });
          }

          case 'restore': {
            const source = withinRoot(root, params.path || '', false);
            const entry = trashEntryOf(source.relative);
            if (!entry) {
              return toolError(
                'restore 只接受回收站内的路径，例如 .trash/<批次>/assets/cover.png；用 action=list path=.trash depth=3 查看',
                'INVALID_ARGUMENTS',
              );
            }
            if (!entry.inner) {
              return toolError('不能整批还原，请指定批次内的文件或目录', 'INVALID_ARGUMENTS');
            }

            const relativeTarget = String(params.restore_to || entry.inner).trim();
            const denied = protectedReason(relativeTarget);
            if (denied) return toolError(denied, 'PROTECTED_PATH');

            const target = withinRoot(root, relativeTarget, true);
            if (fs.existsSync(target.absolute)) {
              if (!params.overwrite) {
                return toolError(
                  `「${target.relative}」已存在，换一个 restore_to，或加 overwrite=true 把现有文件也移入回收站`,
                  'TARGET_EXISTS',
                );
              }
              // Never destroy silently: the file being replaced also goes to the trash.
              moveIntoTrash(root, target.absolute, target.relative);
            }

            fs.mkdirSync(path.dirname(target.absolute), { recursive: true });
            try {
              fs.renameSync(source.absolute, target.absolute);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
              fs.cpSync(source.absolute, target.absolute, { recursive: true });
              fs.rmSync(source.absolute, { recursive: true, force: true });
            }

            logger.info(`workspace_file restore ${source.relative} → ${target.relative}`);
            // A restored file often leaves an empty batch behind; drop it so the trash
            // reflects reality instead of filling with husks.
            const batchDir = path.join(root, TRASH_DIR, entry.batch);
            try {
              if (fs.readdirSync(batchDir).length === 0) fs.rmdirSync(batchDir);
            } catch {
              /* batch already gone or shared with other entries */
            }
            return toolOk({
              restored_from: source.relative,
              restored_to: target.relative,
              bytes: directoryBytes(target.absolute),
            });
          }

          case 'purge': {
            const target = withinRoot(root, params.path || TRASH_DIR, false);
            const whole = target.relative === TRASH_DIR;
            if (!whole && !trashEntryOf(target.relative)) {
              return toolError('purge 只能清理回收站内的内容（path=.trash 或 .trash/<批次>/...）', 'PATH_DENIED');
            }
            const bytes = fs.lstatSync(target.absolute).isDirectory()
              ? directoryBytes(target.absolute)
              : fs.lstatSync(target.absolute).size;
            fs.rmSync(target.absolute, { recursive: true, force: true });
            logger.info(`workspace_file purge ${target.relative} (${bytes} bytes)`);
            // Purging one entry inside a batch leaves the batch dir behind; drop it
            // when nothing else lives there.
            const entry = trashEntryOf(target.relative);
            if (entry) {
              const batchDir = path.join(root, TRASH_DIR, entry.batch);
              try {
                if (fs.readdirSync(batchDir).length === 0) fs.rmdirSync(batchDir);
              } catch {
                /* batch still holds other entries */
              }
            }
            const trash = sweepTrash(root);
            return toolOk({
              path: target.relative,
              freed_bytes: bytes,
              trash: { batches: trash.batches, bytes: trash.bytes },
              hint: '已从磁盘彻底删除，不可恢复。',
            });
          }

          case 'send': {
            // The "this one goes to the user" step. Downloading defaults to the
            // workspace precisely so this stays a separate, deliberate decision.
            const target = withinRoot(root, params.path || '', false);
            if (!target.relative) return toolError('path 不能为空', 'INVALID_ARGUMENTS');
            if (target.relative.split('/')[0] === TRASH_DIR) {
              return toolError('回收站里的文件不发送，请先恢复', 'PATH_DENIED');
            }
            const stats = fs.statSync(target.absolute);
            if (stats.isDirectory()) return toolError('只能发送文件，不能发送目录', 'IS_DIRECTORY');
            if (stats.size > MAX_SEND_BYTES) {
              return toolError(`文件超过 ${MAX_SEND_BYTES / 1024 / 1024}MB，无法发送`, 'TOO_LARGE');
            }

            const fileName = path.basename(target.absolute);
            const contentType =
              MIME_BY_EXTENSION[path.extname(fileName).toLowerCase()] || 'application/octet-stream';
            const buffer = fs.readFileSync(target.absolute);
            const saver = options.saveFileImpl ?? saveFile;
            const stored = await saver(buffer, ctx.accountId, fileName, contentType);
            const isImage = contentType.startsWith('image/') && contentType !== 'image/svg+xml';

            logger.info(
              `workspace_file send ${target.relative} → storage ${buffer.length} bytes (${contentType})`,
            );

            return {
              ...toolOk({
                path: target.relative,
                file_id: stored.id,
                file_name: stored.fileName,
                url: stored.fileUrl,
                bytes: stored.fileSize,
                content_type: contentType,
                sent_to_user: true,
                // SVG is scriptable markup: stored and downloadable, but not rendered as a
                // bubble in the console origin (same reason `download_file` rejects it).
                hint: isImage
                  ? '已作为图片气泡发给用户，回复里不要再贴路径或链接。'
                  : '已发送给用户，可用 file_id 引用。',
              }),
              ...(isImage
                ? {
                    artifacts: [
                      {
                        type: 'image' as const,
                        filePath: getFilePath(stored.id, ctx.accountId),
                        fileName: stored.fileName,
                        caption: params.caption,
                      },
                    ],
                  }
                : {}),
            };
          }

          default:
            return toolError(`未知 action：${String(params.action)}`, 'INVALID_ARGUMENTS');
        }
      } catch (err) {
        return toWorkspaceError(err);
      }
    },
  };
}
