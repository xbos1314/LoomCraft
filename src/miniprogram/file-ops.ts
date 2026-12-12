import fs from 'node:fs';
import path from 'node:path';
import * as miniprogramDB from '../db/miniprograms.js';
import { getMiniprogramProjectPaths } from './storage.js';
import { assertPathWithin, PathSandboxError } from '../engine/tools/path-guard.js';
import {
  normalizeProjectRelPath,
  projectDenyReason,
  type ProjectPathMode,
} from './project-path-policy.js';

/**
 * Managed project file operations (doc 04 §3.2).
 *
 * These replace the host's unrestricted `read/write/edit` tools: paths are
 * whitelisted per project, ownership is verified, and core build config files are
 * read-only for non-super-admins.
 *
 * The allowlist itself lives in `project-path-policy.ts` so the source viewer and
 * the agent cannot disagree about the same path.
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

const MAX_READ_BYTES = 512 * 1024;
const MAX_WRITE_BYTES = 512 * 1024;
const MAX_BATCH_FILES = 20;
const MAX_BATCH_BYTES = 1024 * 1024;

/**
 * 二进制资源导入上限。`download_file` 的字节预算与它保持一致：下载下来的东西
 * 应该能原样搬进项目，不必因为项目这侧更小再走一遍缩放。
 */
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

/**
 * 可导入的资源类型白名单。
 *
 * 只放"被当作资源引用"的类型：图片、音视频、字体、PDF。HTML / SVG / JS 不在名单里
 * ——它们是被浏览器执行的形状，公开目录下同源访问即等于给页面注入脚本的入口；
 * 需要写这些类型请走 `write_file`（文本通道，且有独立的内容校验）。
 */
const IMPORTABLE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.ico', '.bmp',
  '.mp3', '.wav', '.m4a', '.ogg', '.aac', '.flac',
  '.mp4', '.webm', '.mov',
  '.woff', '.woff2', '.ttf', '.otf',
  '.pdf',
]);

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

function denyReason(relPath: string, ctx: ProjectFileContext, mode: ProjectPathMode): string | null {
  return projectDenyReason(relPath, { isSuperAdmin: ctx.isSuperAdmin }, mode);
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
    relPath = normalizeProjectRelPath(relPathRaw);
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
    relPath = normalizeProjectRelPath(relPathRaw);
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
    relPath = normalizeProjectRelPath(relPathRaw);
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
    relPath = normalizeProjectRelPath(relPathRaw);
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

/**
 * 把一份已经存在的二进制文件搬进项目（doc 04 §3.2 的补充通道）。
 *
 * 为什么必须有这条通道：`write_file` 只接受字符串、且限 512KB，`download_file`
 * 又与项目目录分属两个沙箱（工作区 `<workspace>/`、账号存储 `~/.loomcraft/files/`）。
 * 于是"智能体下载了一张图，却贴不进 `app/public/`"——只能让模型把字节 base64
 * 塞进 JSON，既超出 token 预算也必然失真。这里改成服务端 `copyFile`：字节永不
 * 经过模型上下文。
 *
 * 源路径由调用方（`miniprogram/tools.ts`）完成沙箱校验后传入，本函数只负责
 * 目的侧的路径策略、体积、类型与覆盖判定。
 */
export async function importProjectFile(
  appId: string,
  ctx: ProjectFileContext,
  sourceAbsolutePath: string,
  relPathRaw: string,
  options: { overwrite?: boolean; sourceLabel?: string } = {},
): Promise<FileOpResult> {
  const resolved = await resolveProject(appId, ctx);
  if (!resolved.ok) return { ok: false, error: resolved.error };

  let relPath: string;
  try {
    relPath = normalizeProjectRelPath(relPathRaw);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const reason = denyReason(relPath, ctx, 'write');
  if (reason) return { ok: false, error: reason };

  const ext = path.extname(relPath).toLowerCase();
  if (!IMPORTABLE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `不支持导入该类型资源：${relPath}（可导入 ${[...IMPORTABLE_EXTENSIONS].join(' / ')}；文本与源码请用 write_file）`,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(sourceAbsolutePath);
  } catch {
    return {
      ok: false,
      error: `源文件不存在：${options.sourceLabel || sourceAbsolutePath}`,
    };
  }
  if (!stat.isFile()) {
    return { ok: false, error: `源路径不是文件：${options.sourceLabel || sourceAbsolutePath}` };
  }
  if (stat.size > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: `源文件超过 ${MAX_IMPORT_BYTES / 1024 / 1024}MB，无法导入：${options.sourceLabel || sourceAbsolutePath}`,
    };
  }

  const joined = safeJoin(resolved.paths.rootDir, relPath);
  if (!joined.ok) return { ok: false, error: joined.error };
  const target = joined.target;

  const existed = fs.existsSync(target);
  if (existed && !options.overwrite) {
    return {
      ok: false,
      error: `目标文件已存在：${relPath}（确认要覆盖请传 overwrite=true）`,
    };
  }

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(sourceAbsolutePath, target);
    return {
      ok: true,
      path: relPath,
      source: options.sourceLabel || sourceAbsolutePath,
      bytes: stat.size,
      overwritten: existed,
      // 静态资源由构建原样拷进 dist，运行时相对该品类的 base 路径解析。
      hint: `资源就位：在源码里用相对路径 ${relPath.replace(/^app\/public\//, '')} 引用（app/public 下的文件按站点根相对路径暴露）。`,
    };
  } catch (err) {
    return { ok: false, error: `导入失败：${err instanceof Error ? err.message : String(err)}` };
  }
}
