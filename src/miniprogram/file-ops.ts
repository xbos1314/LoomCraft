import fs from 'node:fs';
import path from 'node:path';
import * as miniprogramDB from '../db/miniprograms.js';
import { getMiniprogramProjectPaths } from './storage.js';
import { assertPathWithin, PathSandboxError } from '../engine/tools/path-guard.js';

/**
 * Managed project file operations (doc 04 §3.2).
 *
 * These replace the host's unrestricted `read/write/edit` tools: paths are
 * whitelisted per project, ownership is verified, and core build config files are
 * read-only for non-super-admins.
 */

export interface ProjectFileContext {
  accountId: string;
  agentId?: string;
  isSuperAdmin: boolean;
}

export interface FileOpResult {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

const READ_PREFIXES = ['app/', 'server/', 'README.md'];
const WRITE_PREFIXES = ['app/src/', 'app/public/', 'app/index.html', 'server/'];
const HARD_DENY_FOR_ALL = [
  'data/',
  'releases/',
  'node_modules/',
  'dist/',
  '.git/',
  '.env',
];
const ADMIN_ONLY_PATHS = ['app/vite.config.js', 'app/vite.config.ts', 'app/vite.config.mjs', 'app/package.json'];

const MAX_READ_BYTES = 512 * 1024;
const MAX_WRITE_BYTES = 512 * 1024;
const MAX_BATCH_FILES = 20;
const MAX_BATCH_BYTES = 1024 * 1024;

function normalizeRelPath(raw: string): string {
  const value = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!value) throw new PathSandboxError('path 不能为空');
  if (value.startsWith('/')) throw new PathSandboxError('path 必须是项目内相对路径');
  if (value.includes('\0')) throw new PathSandboxError('path 包含非法字符');
  return value;
}

function matchesPrefix(relPath: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) =>
    prefix.endsWith('/') ? relPath.startsWith(prefix) : relPath === prefix || relPath.startsWith(`${prefix}/`),
  );
}

async function resolveProject(appId: string, ctx: ProjectFileContext) {
  if (!appId || !appId.trim()) {
    return { ok: false as const, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(appId.trim());
  if (!project) return { ok: false as const, error: `Project not found: ${appId}` };
  if (project.accountId !== ctx.accountId && !ctx.isSuperAdmin) {
    return { ok: false as const, error: 'Not authorized' };
  }
  return { ok: true as const, project, paths: getMiniprogramProjectPaths(project.appId) };
}

function denyReason(relPath: string, ctx: ProjectFileContext, mode: 'read' | 'write' | 'delete'): string | null {
  if (matchesPrefix(relPath, HARD_DENY_FOR_ALL)) {
    return `禁止访问项目保留目录：${relPath}`;
  }
  if (ADMIN_ONLY_PATHS.includes(relPath) && !ctx.isSuperAdmin && mode !== 'read') {
    return `非管理员禁止改写构建配置：${relPath}（如需新增依赖请联系管理员在共享依赖池中审核放行）`;
  }
  if (mode === 'read') {
    if (!matchesPrefix(relPath, READ_PREFIXES)) {
      return `仅允许读取 app/**、server/** 与 README.md：${relPath}`;
    }
    return null;
  }
  if (matchesPrefix(relPath, ['app/vite.config.js', 'app/vite.config.ts']) && !ctx.isSuperAdmin) {
    return `非管理员禁止改写构建配置：${relPath}`;
  }
  if (!matchesPrefix(relPath, WRITE_PREFIXES)) {
    return `仅允许写入 app/src/**、app/public/**、app/index.html 与 server/**：${relPath}`;
  }
  return null;
}

function safeJoin(
  rootDir: string,
  relPath: string,
): { ok: true; target: string } | { ok: false; error: string } {
  try {
    return { ok: true, target: assertPathWithin(path.join(rootDir, relPath), [rootDir], { allowMissingLeaf: true }) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof PathSandboxError ? err.message : `路径校验失败：${String(err)}`,
    };
  }
}

export async function readProjectFile(
  appId: string,
  ctx: ProjectFileContext,
  relPathRaw: string,
  startLine?: number,
  endLine?: number,
): Promise<FileOpResult> {
  const resolved = await resolveProject(appId, ctx);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  let relPath: string;
  try {
    relPath = normalizeRelPath(relPathRaw);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const reason = denyReason(relPath, ctx, 'read');
  if (reason) return { ok: false, error: reason };
  const joined = safeJoin(resolved.paths.rootDir, relPath);
  if (!joined.ok) return { ok: false, error: joined.error };
  const target = joined.target;
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: `不是文件：${relPath}` };
    if (stat.size > MAX_READ_BYTES) {
      return { ok: false, error: `文件超过 512KB，请使用 start_line/end_line 分段读取：${relPath}` };
    }
    const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
    const total = lines.length;
    const from = Math.min(Math.max(1, startLine ?? 1), Math.max(1, total));
    const to = Math.min(Math.max(from, endLine ?? total), total);
    return {
      ok: true,
      path: relPath,
      start_line: from,
      end_line: to,
      total_lines: total,
      content: lines.slice(from - 1, to).join('\n'),
    };
  } catch (err) {
    if (err instanceof PathSandboxError) return { ok: false, error: err.message };
    return { ok: false, error: `读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function writeProjectFile(
  appId: string,
  ctx: ProjectFileContext,
  relPathRaw: string,
  content: string,
): Promise<FileOpResult> {
  const resolved = await resolveProject(appId, ctx);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  let relPath: string;
  try {
    relPath = normalizeRelPath(relPathRaw);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const reason = denyReason(relPath, ctx, 'write');
  if (reason) return { ok: false, error: reason };
  const text = String(content ?? '');
  if (relPath.endsWith('.json')) {
    try {
      JSON.parse(text);
    } catch {
      return { ok: false, error: `JSON 文件内容不合法：${relPath}` };
    }
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_WRITE_BYTES) {
    return { ok: false, error: `单文件写入超过 512KB：${relPath}` };
  }
  const joined = safeJoin(resolved.paths.rootDir, relPath);
  if (!joined.ok) return { ok: false, error: joined.error };
  const target = joined.target;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, 'utf8');
    return { ok: true, path: relPath, bytes: Buffer.byteLength(text, 'utf8') };
  } catch (err) {
    return { ok: false, error: `写入失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function editProjectFile(
  appId: string,
  ctx: ProjectFileContext,
  relPathRaw: string,
  edits: Array<{ target: string; replacement: string }>,
): Promise<FileOpResult> {
  const resolved = await resolveProject(appId, ctx);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  let relPath: string;
  try {
    relPath = normalizeRelPath(relPathRaw);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const reason = denyReason(relPath, ctx, 'write');
  if (reason) return { ok: false, error: reason };
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, error: 'edits 不能为空' };
  }
  const joined = safeJoin(resolved.paths.rootDir, relPath);
  if (!joined.ok) return { ok: false, error: joined.error };
  const target = joined.target;
  try {
    let current = fs.readFileSync(target, 'utf8');
    let applied = 0;
    for (const edit of edits) {
      const needle = String(edit?.target ?? '');
      if (!needle) continue;
      if (!current.includes(needle)) {
        return { ok: false, error: `未找到待替换片段：${needle.slice(0, 80)}` };
      }
      current = current.split(needle).join(String(edit?.replacement ?? ''));
      applied += 1;
    }
    if (applied === 0) return { ok: false, error: '没有有效的 edits' };
    fs.writeFileSync(target, current, 'utf8');
    return { ok: true, path: relPath, applied, bytes: Buffer.byteLength(current, 'utf8') };
  } catch (err) {
    return { ok: false, error: `编辑失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function deleteProjectFile(
  appId: string,
  ctx: ProjectFileContext,
  relPathRaw: string,
): Promise<FileOpResult> {
  const resolved = await resolveProject(appId, ctx);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  let relPath: string;
  try {
    relPath = normalizeRelPath(relPathRaw);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const reason = denyReason(relPath, ctx, 'delete');
  if (reason) return { ok: false, error: reason };
  if (relPath === 'app/index.html') {
    return { ok: false, error: '禁止删除前端入口文件 app/index.html' };
  }
  const joined = safeJoin(resolved.paths.rootDir, relPath);
  if (!joined.ok) return { ok: false, error: joined.error };
  const target = joined.target;
  try {
    if (!fs.existsSync(target)) return { ok: false, error: `文件不存在：${relPath}` };
    fs.unlinkSync(target);
    return { ok: true, path: relPath, deleted: true };
  } catch (err) {
    return { ok: false, error: `删除失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function batchWriteProjectFiles(
  appId: string,
  ctx: ProjectFileContext,
  files: Array<{ path: string; content: string }>,
): Promise<FileOpResult> {
  if (!Array.isArray(files) || files.length === 0) return { ok: false, error: 'files 不能为空' };
  if (files.length > MAX_BATCH_FILES) {
    return { ok: false, error: `单批最多写入 ${MAX_BATCH_FILES} 个文件，当前 ${files.length} 个` };
  }
  const totalBytes = files.reduce((sum, file) => sum + Buffer.byteLength(String(file?.content ?? ''), 'utf8'), 0);
  if (totalBytes > MAX_BATCH_BYTES) {
    return { ok: false, error: `单批总大小不得超过 1MB，当前 ${totalBytes} 字节` };
  }
  const written: string[] = [];
  for (const file of files) {
    const result = await writeProjectFile(appId, ctx, String(file?.path ?? ''), String(file?.content ?? ''));
    if (!result.ok) {
      return { ok: false, error: `批量写入失败：${result.error}`, written };
    }
    written.push(String(result.path));
  }
  return { ok: true, written, count: written.length };
}
