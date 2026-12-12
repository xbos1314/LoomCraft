import os from 'node:os';
import path from 'node:path';

import { resolveLoomCraftDataDir } from '../../config/env.js';
import { redactSecrets } from '../tools/pipeline.js';
import type {
  ToolCallPresentation,
  TraceEditDiff,
  TraceFileChangeSummary,
  TraceStepItem,
  TraceToolCategory,
  TurnExecutionTrace,
  TurnTraceSummary,
} from '../types.js';

/**
 * TracePresenter — the single place where raw tool arguments/results become the
 * semantic `ToolCallPresentation` the console renders (spec `docs/plans/agent-execution-trace.md` §4).
 *
 * Three hard rules, enforced for every string that reaches the UI or `messages.db`:
 *
 * 1. `redactSecrets()` runs on everything (API keys, token secrets, `sk-…`).
 * 2. Host absolute paths never leak: `~/.loomcraft/miniprogram/<appId>/app/x.vue`
 *    becomes `app/x.vue`, `~/…` becomes a logical relative path.
 * 3. Every field is size-capped, and the whole trace is clipped to 64 KB before
 *    storage while keeping the complete "what was done" index intact.
 *
 * The module is pure (no DB writes, no WS), so it is trivially unit-testable and
 * reusable by future clients (mini-program / APP) without duplicating rules.
 */

/** Input-argument preview cap (chars). */
const MAX_ARGS_PREVIEW = 2000;
/** Output-result preview cap (chars). */
const MAX_RESULT_PREVIEW = 3000;
/** One-line result summary cap (chars). */
const MAX_RESULT_SUMMARY = 200;
/** One side of an `edit_file` diff (chars). */
const MAX_DIFF_SIDE = 1500;
/** `admin_exec` command display cap (chars). */
const MAX_COMMAND_CHARS = 160;
/** Whole-trace storage budget (UTF-8 bytes). */
const TRACE_BUDGET_BYTES = 64 * 1024;
/** Per-step thinking cap when persisting. */
const MAX_STEP_THINKING = 8000;
/** Whole-trace thinking cap when persisting. */
const MAX_TOTAL_THINKING = 16000;
/** Budget-trim stage 1 caps. */
const TRIM_STAGE1_RESULT = 600;
const TRIM_STAGE1_ARGS = 400;
/** Budget-trim stage 2 thinking window. */
const TRIM_THINKING_HEAD = 1200;
const TRIM_THINKING_TAIL = 600;

const ELLIPSIS = '\n…（已截断）';

// ============ text helpers ============

function clip(text: string, max: number): string {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const head = Math.max(0, max - ELLIPSIS.length);
  return `${value.slice(0, head)}${ELLIPSIS}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lineCount(text: unknown): number {
  const value = typeof text === 'string' ? text : '';
  if (!value) return 0;
  return value.split(/\r?\n/).length;
}

function byteLength(text: unknown): number {
  const value = typeof text === 'string' ? text : '';
  return value ? Buffer.byteLength(value, 'utf8') : 0;
}

function firstLine(text: unknown, max = MAX_RESULT_SUMMARY): string {
  const raw = String(text ?? '').replace(/\r/g, '');
  const line = raw.split('\n').map((item) => item.trim()).find((item) => item.length > 0) || '';
  return clip(line, max);
}

/**
 * Rewrites host paths into logical, relative ones. Applied to every string field
 * of a presentation, plus thinking text.
 */
export function sanitizeHostPaths(text: string): string {
  let out = String(text ?? '');
  if (!out) return out;

  const dataDir = resolveLoomCraftDataDir();
  const homeDir = os.homedir();
  const d = escapeRegExp(dataDir);

  // Per-tenant scoped roots: drop the root *and* the owning id segment so the
  // user only sees `<relative path>`.
  const scoped = ['miniprogram', 'files', 'documents', 'workspaces', 'datasets', 'pets', 'sessions'];
  for (const kind of scoped) {
    out = out.replace(new RegExp(`${d}/${kind}/[^/\\s"'()\\[\\]]+/`, 'g'), '');
    out = out.replace(new RegExp(`${d}/${kind}/`, 'g'), '');
  }
  // Remaining data-dir references (platform.db, logs…) keep a readable anchor.
  out = out.replace(new RegExp(d, 'g'), '');

  // Home directory: `~/.loomcraft/...` should already be handled above.
  out = out.replace(new RegExp(`${escapeRegExp(path.join(homeDir, '.loomcraft'))}/?`, 'g'), '');
  out = out.replace(new RegExp(`${escapeRegExp(homeDir)}/`, 'g'), '~/');

  // Collapse artifacts left by the replacements (`//app/x.vue`, ` /app/x.vue`).
  // `https://` is masked first: the collapse rules below would otherwise eat the
  // protocol separator and render the card as `https:example.com`.
  const protocol = '\u0000proto\u0000';
  out = out.replace(/:\/\//g, protocol);
  out = out.replace(/[/\\]{2,}/g, '/');
  out = out.replace(/(^|[\s"'([{=:,])\/+([A-Za-z0-9_.-]+\/)/g, '$1$2');
  out = out.replace(/(^|[\s"'([{=:,])\/+([A-Za-z0-9_.-]+\.[A-Za-z0-9]+)/g, '$1$2');
  out = out.split(protocol).join('://');
  return out;
}

/** Converts a possibly-absolute path into a display-safe logical path. */
export function toLogicalPath(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  const dataDir = resolveLoomCraftDataDir();
  const homeDir = os.homedir();
  const wasAbsolute = value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(value);
  // Only paths anchored at a root we understand may keep their internal
  // structure; an unknown absolute path degrades to its basename, because we
  // have no way to know whether its leading segments name the host.
  const underKnownRoot = value.startsWith(dataDir) || value.startsWith(homeDir);

  let out = sanitizeHostPaths(value).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (/^[A-Za-z]:\//.test(out)) out = out.replace(/^[A-Za-z]:\//, '');
  if (wasAbsolute && !underKnownRoot) {
    out = path.basename(out);
  }
  return out;
}

async function redact(text: string): Promise<string> {
  const safe = sanitizeHostPaths(String(text ?? ''));
  if (!safe) return '';
  try {
    return sanitizeHostPaths(await redactSecrets(safe));
  } catch {
    return safe;
  }
}

// ============ argument parsing ============

function asRecord(raw: string | Record<string, unknown> | undefined): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // malformed arguments: the pipeline reports the error, we just show nothing
  }
  return {};
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function num(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function parseJsonObject(text: unknown): Record<string, unknown> | null {
  if (text && typeof text === 'object' && !Array.isArray(text)) return text as Record<string, unknown>;
  if (typeof text !== 'string') return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // plain-text tool output (build logs, command stdout…)
  }
  return null;
}

function lineRangeFrom(args: Record<string, unknown>): string | undefined {
  const start = num(args, 'start_line');
  const end = num(args, 'end_line');
  if (start && end) return `L${start}-L${end}`;
  if (start) return `L${start}+`;
  if (end) return `L1-L${end}`;
  return undefined;
}

interface EditPair {
  target: string;
  replacement: string;
}

function readEdits(args: Record<string, unknown>): EditPair[] {
  const raw = args.edits;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      target: typeof item.target === 'string' ? item.target : '',
      replacement: typeof item.replacement === 'string' ? item.replacement : '',
    }))
    .filter((item) => item.target.length > 0 || item.replacement.length > 0);
}

function readBatchFiles(args: Record<string, unknown>): Array<{ path: string; content: string }> {
  const raw = args.files;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      path: typeof item.path === 'string' ? item.path : '',
      content: typeof item.content === 'string' ? item.content : '',
    }))
    .filter((item) => item.path.length > 0);
}

// ============ per-tool semantics (§4.1) ============

interface ToolShape {
  category: TraceToolCategory;
  title: string;
  target?: string;
  action?: string;
  files?: TraceFileChangeSummary[];
  diff?: TraceEditDiff;
}

function fileSummary(
  rawPath: string,
  op: TraceFileChangeSummary['op'],
  extra: Partial<TraceFileChangeSummary> = {},
): TraceFileChangeSummary {
  return { path: toLogicalPath(rawPath) || rawPath, op, ...extra };
}

/** `loomcraft_miniprogram` — the multi-action project toolbox. */
function shapeMiniprogram(args: Record<string, unknown>): ToolShape {
  const action = str(args, 'action');
  const appId = str(args, 'app_id');
  const relPath = toLogicalPath(str(args, 'path'));

  switch (action) {
    case 'read_file': {
      const range = lineRangeFrom(args);
      return {
        category: 'read',
        title: '读取项目文件',
        target: relPath || action,
        action,
        files: [fileSummary(relPath, 'read', range ? { lineRange: range } : {})],
      };
    }
    case 'write_file': {
      const content = str(args, 'content');
      return {
        category: 'write',
        title: '写入项目文件',
        target: relPath || action,
        action,
        files: [
          fileSummary(relPath, 'write', {
            addedLines: lineCount(content),
            bytes: byteLength(content),
          }),
        ],
      };
    }
    case 'edit_file': {
      const edits = readEdits(args);
      const oldText = edits.map((item) => item.target).join('\n');
      const newText = edits.map((item) => item.replacement).join('\n');
      const addedLines = edits.reduce((sum, item) => sum + lineCount(item.replacement), 0);
      const removedLines = edits.reduce((sum, item) => sum + lineCount(item.target), 0);
      return {
        category: 'edit',
        title: '编辑项目文件',
        target: relPath || action,
        action,
        files: [fileSummary(relPath, 'edit', { addedLines, removedLines })],
        diff: oldText || newText ? { path: relPath, oldText, newText } : undefined,
      };
    }
    case 'batch_write_files': {
      const files = readBatchFiles(args);
      const summaries = files.map((item) =>
        fileSummary(item.path, 'write', { addedLines: lineCount(item.content), bytes: byteLength(item.content) }),
      );
      return {
        category: 'write',
        title: `批量写入 ${files.length || 0} 个文件`,
        target: files.length > 0 ? `${summaries[0].path}${files.length > 1 ? ` 等 ${files.length} 个文件` : ''}` : action,
        action,
        files: summaries,
      };
    }
    case 'import_file': {
      // 源与目的分属两个沙箱（工作区 / 账号存储 ↔ 项目目录），把源写在箭头上，
      // 卡片才说得清"这份字节是从哪儿搬来的"。
      const sourcePath = toLogicalPath(str(args, 'source_path'));
      const fromStorage = str(args, 'source') === 'storage';
      return {
        category: 'write',
        title: fromStorage ? '从账号存储导入资源' : '从工作区导入资源',
        target: sourcePath ? `${sourcePath} → ${relPath}` : relPath || action,
        action,
        files: [fileSummary(relPath, 'write')],
      };
    }
    case 'delete_file':
      return {
        category: 'delete',
        title: '删除项目文件',
        target: relPath || action,
        action,
        files: [fileSummary(relPath, 'delete')],
      };
    case 'list_files':
      return {
        category: 'search',
        title: '浏览项目目录',
        target: toLogicalPath(str(args, 'dir')) || '.',
        action,
      };
    case 'validate':
    case 'validate_project':
      return { category: 'build', title: '校验项目代码', target: appId || action, action };
    case 'build':
      return { category: 'build', title: '构建项目', target: appId || action, action };
    case 'publish':
    case 'submit_review':
      return {
        category: 'build',
        title: action === 'publish' ? '发布项目' : '提交审核',
        target: appId || action,
        action,
      };
    case 'parse_dataset':
      return {
        category: 'other',
        title: '解析数据集',
        target: toLogicalPath(str(args, 'dataset_file_path')) || str(args, 'sheet_name') || action,
        action,
      };
    case 'create':
      return { category: 'other', title: '创建作品项目', target: str(args, 'name') || appId || action, action };
    case 'update':
    case 'update_profile':
      return {
        category: 'other',
        title: action === 'update' ? '更新项目信息' : '修改项目名称/简介',
        target: str(args, 'name') || appId || action,
        action,
      };
    case 'get':
      return { category: 'other', title: '查询项目详情', target: appId || action, action };
    case 'list':
      return { category: 'other', title: '列出作品项目', target: action, action };
    case 'set_ready':
    case 'set_failed':
    case 'create_task':
    case 'update_task':
      return {
        category: 'other',
        title: action === 'update_task' ? '更新任务状态' : action === 'create_task' ? '创建任务' : '更新作品状态',
        target: appId || str(args, 'task_id') || action,
        action,
      };
    default:
      return { category: 'other', title: '操作作品项目', target: appId || action, action: action || undefined };
  }
}

/** `loomcraft_document` — cloud documents. */
function shapeDocument(args: Record<string, unknown>): ToolShape {
  const action = str(args, 'action');
  const name = str(args, 'file_name') || str(args, 'document_id') || str(args, 'title');
  const target = name;
  const content = str(args, 'content');

  switch (action) {
    case 'read_content':
    case 'get':
      return { category: 'read', title: '读取云文档', target, action };
    case 'write_content':
    case 'update':
      return {
        category: 'write',
        title: '写入云文档',
        target,
        action,
        files: [fileSummary(target, 'write', { addedLines: lineCount(content), bytes: byteLength(content) })],
      };
    case 'create':
      return {
        category: 'write',
        title: '创建云文档',
        target,
        action,
        files: [fileSummary(target, 'write', { addedLines: lineCount(content), bytes: byteLength(content) })],
      };
    case 'convert_to_word':
    case 'upload_word':
      return { category: 'build', title: '导出 Word 文档', target, action };
    case 'list':
      return { category: 'search', title: '列出云文档', target: str(args, 'query') || action, action };
    case 'delete':
      return { category: 'delete', title: '删除云文档', target, action, files: [fileSummary(target, 'delete')] };
    default:
      return { category: 'other', title: '操作云文档', target, action: action || undefined };
  }
}

/** `loomcraft_memo` — voice memos. */
function shapeMemo(args: Record<string, unknown>): ToolShape {
  const action = str(args, 'action');
  const memoId = str(args, 'memo_id') || str(args, 'title');
  if (action === 'transcribe') {
    return { category: 'media', title: '语音备忘转写', target: memoId || action, action };
  }
  if (action === 'delete') {
    return { category: 'delete', title: '删除语音备忘', target: memoId || action, action };
  }
  if (action === 'get') {
    return { category: 'read', title: '读取语音备忘', target: memoId || action, action };
  }
  if (action === 'list') {
    return { category: 'search', title: '列出语音备忘', target: action, action };
  }
  return { category: 'other', title: '处理语音备忘', target: memoId || action, action: action || undefined };
}

function shapeGeneric(toolName: string, args: Record<string, unknown>): ToolShape {
  const basenameOf = (value: string) => (value ? path.basename(value.replace(/\\/g, '/')) : '');

  switch (toolName) {
    case 'read_uploaded_file': {
      const fileName = basenameOf(str(args, 'file_name') || str(args, 'path'));
      return {
        category: 'read',
        title: '读取上传文件',
        target: fileName || '上传文件',
        files: [fileSummary(fileName || '上传文件', 'read', lineRangeFrom(args) ? { lineRange: lineRangeFrom(args) } : {})],
      };
    }
    case 'read_skill':
      return { category: 'read', title: '加载技能指南', target: str(args, 'name') || str(args, 'skill_name') };
    case 'memory_search':
      return { category: 'memory', title: '检索长期记忆', target: str(args, 'query') };
    case 'memory_get':
      return {
        category: 'memory',
        title: '读取记忆文件',
        target: toLogicalPath(str(args, 'path')) || 'MEMORY.md',
      };
    case 'memory_append':
      return {
        category: 'memory',
        title: '记录长期记忆',
        target: toLogicalPath(str(args, 'path')) || 'MEMORY.md',
      };
    case 'web_search':
      return { category: 'search', title: '联网搜索', target: str(args, 'query') };
    case 'web_fetch':
      return { category: 'web', title: '抓取网页', target: stripUrlSecrets(str(args, 'url')) };
    case 'browser_fetch':
      return {
        category: 'web',
        title: '浏览器渲染页面',
        target: stripUrlSecrets(str(args, 'url')),
      };
    case 'download_file': {
      // `target=storage` is the "send it to the user" variant; the default stays quiet.
      const fileName = basenameOf(str(args, 'path') || str(args, 'file_name'));
      return {
        category: 'write',
        title: str(args, 'target') === 'storage' ? '下载并发送文件' : '下载文件',
        target: fileName || stripUrlSecrets(str(args, 'url')),
        files: fileName ? [fileSummary(fileName, 'write')] : undefined,
      };
    }
    case 'workspace_file': {
      const action = str(args, 'action') || 'list';
      const relPath = toLogicalPath(str(args, 'path')) || '';
      const isTrashPath = relPath.split('/')[0] === '.trash';
      switch (action) {
        case 'read':
          return {
            category: 'read',
            title: '读取工作区文件',
            target: relPath,
            files: relPath ? [fileSummary(relPath, 'read', lineRangeFrom(args) ? { lineRange: lineRangeFrom(args) } : {})] : undefined,
          };
        case 'write':
          return {
            category: 'write',
            title: '写入工作区文件',
            target: relPath,
            files: relPath ? [fileSummary(relPath, 'write')] : undefined,
          };
        case 'delete':
          return {
            category: 'delete',
            title: '移入回收站',
            target: relPath,
            files: relPath ? [fileSummary(relPath, 'delete')] : undefined,
          };
        case 'restore': {
          // Show where it goes back to, not the batch id it came out of.
          const inner = relPath.replace(/^\.trash\/[^/]+\//, '');
          return {
            category: 'write',
            title: '从回收站还原',
            target: toLogicalPath(str(args, 'restore_to')) || inner,
          };
        }
        case 'purge':
          return {
            category: 'delete',
            // Purge is the only destructive path, so the card must not look like a
            // reversible delete.
            title: isTrashPath ? '彻底删除回收站内容' : '彻底删除',
            target: isTrashPath ? relPath : '.trash',
          };
        case 'send':
          return {
            category: 'write',
            title: '把工作区文件发给用户',
            target: relPath,
          };
        default:
          return {
            category: 'search',
            title: '查看工作区目录',
            target: isTrashPath ? '回收站' : relPath || '工作区',
          };
      }
    }
    case 'transcribe_audio': {
      const fileName = basenameOf(str(args, 'file_path') || str(args, 'filePath') || str(args, 'file_name'));
      return { category: 'media', title: '语音转文字', target: fileName || '音频文件' };
    }
    case 'tts_synthesize': {
      const text = str(args, 'text');
      return {
        category: 'media',
        title: '语音合成',
        target: [str(args, 'voice'), text ? text.slice(0, 24) : ''].filter(Boolean).join(' · '),
      };
    }
    case 'admin_exec':
      return {
        category: 'command',
        title: '执行宿主机命令',
        target: clip(str(args, 'command'), MAX_COMMAND_CHARS),
      };
    default: {
      const target =
        toLogicalPath(str(args, 'path')) ||
        str(args, 'file_name') ||
        str(args, 'query') ||
        stripUrlSecrets(str(args, 'url')) ||
        str(args, 'id') ||
        '';
      // Unknown future tool: infer the coarse category from its name so the card
      // still lands in the right colour group and file counters stay honest.
      const category: TraceToolCategory = /delete|remove/i.test(toolName)
        ? 'delete'
        : /(read|view|load|fetch|get)/i.test(toolName)
          ? 'read'
          : /(edit|replace|patch|update)/i.test(toolName)
            ? 'edit'
            : /(write|save|create|append|upload)/i.test(toolName)
              ? 'write'
              : /search|list|find/i.test(toolName)
                ? 'search'
                : 'other';
      const filePath = toLogicalPath(str(args, 'path')) || str(args, 'file_name');
      const fileOp: TraceFileChangeSummary['op'] | null =
        category === 'read' || category === 'write' || category === 'edit' || category === 'delete'
          ? category
          : null;
      return {
        category,
        title: `调用 ${toolName}`,
        target,
        files: filePath && fileOp ? [fileSummary(filePath, fileOp, lineRangeFrom(args) ? { lineRange: lineRangeFrom(args) } : {})] : undefined,
      };
    }
  }
}

/** Removes credentials carried in query strings before showing a URL. */
export function stripUrlSecrets(raw: string): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  return value
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret|signature|sig|password|passwd)=)[^&#]*/gi, '$1***')
    .replace(/\/\/[^/@\s]+@/g, '//***@');
}

function shapeFor(toolName: string, args: Record<string, unknown>): ToolShape {
  switch (toolName) {
    case 'loomcraft_miniprogram':
      return shapeMiniprogram(args);
    case 'loomcraft_document':
      return shapeDocument(args);
    case 'loomcraft_memo':
      return shapeMemo(args);
    default:
      return shapeGeneric(toolName, args);
  }
}

// ============ argument preview ============

/**
 * Compact, human-scannable rendering of a call's arguments. File content is
 * shown directly (that is the interesting part) instead of as one long JSON line.
 */
function argsPreviewText(toolName: string, args: Record<string, unknown>): string {
  const action = str(args, 'action');
  const relPath = toLogicalPath(str(args, 'path'));

  if (toolName === 'loomcraft_miniprogram' && action === 'write_file') {
    const content = str(args, 'content');
    return [
      `path: ${relPath || '(未指定)'}`,
      `content（${lineCount(content)} 行 / ${byteLength(content)} B）:`,
      content,
    ].join('\n');
  }
  if (toolName === 'loomcraft_miniprogram' && action === 'edit_file') {
    const edits = readEdits(args);
    return [
      `path: ${relPath || '(未指定)'}`,
      ...edits.flatMap((edit, index) => [
        `--- edit[${index}] target ---`,
        edit.target,
        `--- edit[${index}] replacement ---`,
        edit.replacement,
      ]),
    ].join('\n');
  }
  if (toolName === 'loomcraft_miniprogram' && action === 'batch_write_files') {
    const files = readBatchFiles(args);
    return [
      `files（${files.length} 个）:`,
      ...files.map((item) => `  ${toLogicalPath(item.path)} · ${lineCount(item.content)} 行 / ${byteLength(item.content)} B`),
    ].join('\n');
  }
  if (toolName === 'admin_exec') {
    return str(args, 'command');
  }
  if (toolName === 'tts_synthesize') {
    return [`voice: ${str(args, 'voice') || '(默认)'}`, `text: ${str(args, 'text')}`].join('\n');
  }

  const clone: Record<string, unknown> = { ...args };
  // Account/agent identity is noise for the reader and is pinned by the pipeline.
  delete clone.accountId;
  delete clone.agentId;
  for (const key of Object.keys(clone)) {
    const value = clone[key];
    if (typeof value === 'string' && value.length > 800) {
      clone[key] = `${value.slice(0, 800)}${ELLIPSIS}`;
    }
  }
  try {
    return JSON.stringify(clone, null, 2);
  } catch {
    return String(Object.keys(args).join(', '));
  }
}

// ============ public API ============

/**
 * Presentation for a call that has just started (no result yet).
 * All text fields are already redacted and path-stripped.
 */
export async function presentToolCallStart(
  toolName: string,
  argumentsJson: string | Record<string, unknown>,
): Promise<ToolCallPresentation> {
  const args = asRecord(argumentsJson);
  const shape = shapeFor(toolName, args);
  const presentation: ToolCallPresentation = {
    category: shape.category,
    title: clip(sanitizeHostPaths(shape.title), 120),
  };
  if (shape.action) presentation.action = shape.action;
  if (shape.target) presentation.target = clip(await redact(shape.target), 240);

  if (shape.files?.length) {
    presentation.files = shape.files.map((file) => ({
      ...file,
      path: clip(sanitizeHostPaths(file.path), 240),
    }));
  }
  if (shape.diff) {
    presentation.diff = {
      path: clip(sanitizeHostPaths(shape.diff.path), 240),
      oldText: clip(await redact(shape.diff.oldText), MAX_DIFF_SIDE),
      newText: clip(await redact(shape.diff.newText), MAX_DIFF_SIDE),
    };
  }
  const preview = argsPreviewText(toolName, args);
  if (preview.trim()) presentation.argsPreview = clip(await redact(preview), MAX_ARGS_PREVIEW);

  return presentation;
}

/**
 * Presentation for a finished call: the start shape plus a one-line summary and
 * a detailed, redacted output preview.
 */
export async function presentToolCallResult(params: {
  toolName: string;
  argumentsJson: string | Record<string, unknown>;
  content: string;
  isError: boolean;
}): Promise<ToolCallPresentation> {
  const { toolName, content, isError } = params;
  const args = asRecord(params.argumentsJson);
  const shape = shapeFor(toolName, args);
  const presentation = await presentToolCallStart(toolName, args);
  const result = parseJsonObject(content);

  presentation.resultSummary = clip(
    await redact(summarizeResult(toolName, shape, args, result, content, isError)),
    MAX_RESULT_SUMMARY,
  );

  const errorText =
    (result && typeof result.error === 'string' && result.error) ||
    (isError ? firstLine(content, 400) : '');
  if (isError && errorText) {
    // Errors are the most valuable thing to keep, so they lead the preview.
    const detail = firstLine(content, 800);
    const combined = [`错误：${firstLine(errorText, 800)}`, detail !== firstLine(errorText, 800) ? detail : '']
      .filter(Boolean)
      .join('\n');
    presentation.resultPreview = clip(await redact(combined), MAX_RESULT_PREVIEW);
    return presentation;
  }

  const raw = String(content ?? '');
  if (raw.trim()) presentation.resultPreview = clip(await redact(raw), MAX_RESULT_PREVIEW);
  return presentation;
}

function summarizeResult(
  toolName: string,
  shape: ToolShape,
  args: Record<string, unknown>,
  result: Record<string, unknown> | null,
  content: string,
  isError: boolean,
): string {
  const target = shape.target || '';
  const action = shape.action || '';
  const ok = result ? result.ok !== false : !isError;
  const errorText = (result && (result.error as string)) || (isError ? firstLine(content) : '');

  if (isError || !ok) {
    return `失败：${firstLine(errorText || content) || '未知错误'}`;
  }

  if (toolName === 'loomcraft_miniprogram') {
    const file = shape.files?.[0];
    switch (action) {
      case 'read_file': {
        const total = typeof result?.total_lines === 'number' ? `（共 ${result.total_lines} 行）` : '';
        return `已读取 ${file?.path || target || '文件'}${total}`;
      }
      case 'write_file':
        return `已写入 ${file?.path || target}（${file?.addedLines ?? 0} 行）`;
      case 'edit_file':
        return `已更新 ${file?.path || target}（+${file?.addedLines ?? 0} / -${file?.removedLines ?? 0} 行）`;
      case 'batch_write_files':
        return `已写入 ${shape.files?.length ?? 0} 个文件`;
      case 'delete_file':
        return `已删除 ${file?.path || target}`;
      case 'list_files': {
        const count = Array.isArray(result?.files) ? result!.files.length : Array.isArray(result?.items) ? result!.items.length : 0;
        return count > 0 ? `已列出 ${count} 个条目` : '目录已列出';
      }
      case 'validate':
      case 'validate_project': {
        const errors = Array.isArray(result?.errors) ? result!.errors.length : Number(result?.error_count ?? 0) || 0;
        return errors > 0 ? `校验未通过：${errors} 处错误` : '校验通过';
      }
      case 'build': {
        if (result?.ok === false) return `构建失败：${firstLine(result.error || content)}`;
        const ms = typeof result?.durationMs === 'number' ? result.durationMs : undefined;
        return ms ? `构建成功（${Math.round(ms / 100) / 10}s）` : '构建成功';
      }
      case 'publish':
        return '已发布';
      case 'submit_review':
        return '已提交审核';
      case 'create':
        return `已创建「${str(args, 'name') || str(result ?? {}, 'app_id') || '作品'}」`;
      default:
        break;
    }
  }

  if (toolName === 'loomcraft_document' && shape.category === 'build') {
    return '已导出 Word 文档';
  }
  if (toolName === 'memory_search') {
    const total = Number(result?.total ?? 0) || (Array.isArray(result?.hits) ? result.hits.length : 0);
    return total > 0 ? `命中 ${total} 条记忆` : '未命中记忆';
  }
  if (toolName === 'web_search') {
    const total = Array.isArray(result?.results) ? result.results.length : Number(result?.total ?? 0) || 0;
    return total > 0 ? `返回 ${total} 条结果` : '搜索完成';
  }
  if (toolName === 'web_fetch') {
    const status = Number(result?.status ?? 0) || 0;
    return status ? `HTTP ${status}` : '已抓取网页';
  }
  if (toolName === 'admin_exec') {
    const code = result && typeof result.exit_code !== 'undefined' ? Number(result.exit_code) : undefined;
    return Number.isFinite(code) ? `退出码 ${code}` : '命令执行完成';
  }
  if (toolName === 'tts_synthesize') return '语音已合成';
  if (toolName === 'transcribe_audio') return '转写完成';

  if (result) {
    if (typeof result.message === 'string' && result.message.trim()) return firstLine(result.message);
    return '执行成功';
  }
  return firstLine(content) || '执行成功';
}

/** Aggregates counters for the collapsed summary header. */
export function buildTurnTraceSummary(steps: TraceStepItem[]): TurnTraceSummary {
  const readPaths = new Set<string>();
  const writtenPaths = new Set<string>();
  let toolCallCount = 0;
  let errorCount = 0;
  let thinkingChars = 0;

  for (const step of steps) {
    thinkingChars += (step.thinking || '').length;
    for (const call of step.toolCalls) {
      toolCallCount += 1;
      if (call.status === 'error' || call.isError) errorCount += 1;
      for (const file of call.presentation.files || []) {
        if (file.op === 'read') readPaths.add(file.path);
        if (file.op === 'write' || file.op === 'edit' || file.op === 'delete') writtenPaths.add(file.path);
      }
    }
  }

  return {
    stepCount: steps.length,
    toolCallCount,
    errorCount,
    thinkingChars,
    filesRead: readPaths.size,
    filesWritten: writtenPaths.size,
  };
}

/** Builds the full trace object (before storage budget trimming). */
export function buildTurnTrace(params: {
  turnId: string;
  model?: string;
  thinkingLevel?: string;
  status: TurnExecutionTrace['status'];
  startedAt: number;
  finishedAt?: number;
  usage?: { inputTokens: number; outputTokens: number };
  steps: TraceStepItem[];
}): TurnExecutionTrace {
  const steps = params.steps
    .map((step) => ({
      ...step,
      thinking: step.thinking && step.thinking.trim() ? step.thinking : undefined,
      toolCalls: [...step.toolCalls],
    }))
    .filter((step) => Boolean(step.thinking) || step.toolCalls.length > 0);

  const finishedAt = params.finishedAt ?? Date.now();
  return {
    version: 1,
    turnId: params.turnId,
    model: params.model || undefined,
    thinkingLevel: params.thinkingLevel || undefined,
    status: params.status,
    startedAt: params.startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - params.startedAt),
    usage: params.usage
      ? {
          inputTokens: Math.max(0, Math.floor(params.usage.inputTokens || 0)),
          outputTokens: Math.max(0, Math.floor(params.usage.outputTokens || 0)),
        }
      : undefined,
    steps,
    summary: buildTurnTraceSummary(steps),
  };
}

function trimThinking(text: string, head: number, tail: number): string {
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)}\n…（思考内容过长已省略中间部分）…\n${text.slice(-tail)}`;
}

/**
 * Enforces the 64 KB `trace_json` budget (§4.3). Trimming is progressive and
 * always keeps the complete index of steps/tools/files — "what the agent did"
 * is never lost, only verbose details.
 */
export function compactTraceForStorage(trace: TurnExecutionTrace): TurnExecutionTrace {
  const out: TurnExecutionTrace = JSON.parse(JSON.stringify(trace)) as TurnExecutionTrace;
  const sizeOf = () => byteLength(JSON.stringify(out));
  const finish = () => {
    out.summary = buildTurnTraceSummary(out.steps);
    return out;
  };

  // Per-step thinking cap (independent of the byte budget).
  for (const step of out.steps) {
    if (step.thinking && step.thinking.length > MAX_STEP_THINKING) {
      step.thinking = trimThinking(step.thinking, MAX_STEP_THINKING - 700, 600);
      out.truncated = true;
    }
  }

  // Total thinking cap: keep the most recent steps intact, clip older ones.
  let budget = MAX_TOTAL_THINKING;
  for (let index = out.steps.length - 1; index >= 0; index -= 1) {
    const step = out.steps[index];
    if (!step.thinking) continue;
    if (step.thinking.length <= budget) {
      budget -= step.thinking.length;
      continue;
    }
    out.truncated = true;
    step.thinking = budget > 200 ? trimThinking(step.thinking, Math.max(0, budget - 200), 0) : undefined;
    budget = 0;
  }

  if (sizeOf() <= TRACE_BUDGET_BYTES) return finish();

  // Stage 1: shrink tool detail previews.
  for (const step of out.steps) {
    for (const call of step.toolCalls) {
      const presentation = call.presentation;
      if (presentation.resultPreview) presentation.resultPreview = clip(presentation.resultPreview, TRIM_STAGE1_RESULT);
      if (presentation.argsPreview) presentation.argsPreview = clip(presentation.argsPreview, TRIM_STAGE1_ARGS);
    }
  }
  out.truncated = true;
  if (sizeOf() <= TRACE_BUDGET_BYTES) return finish();

  // Stage 2: shrink thinking windows.
  for (const step of out.steps) {
    if (step.thinking) step.thinking = trimThinking(step.thinking, TRIM_THINKING_HEAD, TRIM_THINKING_TAIL);
  }
  if (sizeOf() <= TRACE_BUDGET_BYTES) return finish();

  // Stage 3: drop bulky detail blocks but keep the index intact.
  for (const step of out.steps) {
    for (const call of step.toolCalls) {
      const presentation = call.presentation;
      if (call.isError) {
        presentation.resultPreview = clip(presentation.resultPreview || presentation.resultSummary || '失败', 300);
      } else {
        delete presentation.resultPreview;
      }
      delete presentation.argsPreview;
      if (presentation.diff) {
        presentation.diff = {
          path: presentation.diff.path,
          oldText: clip(presentation.diff.oldText, 200),
          newText: clip(presentation.diff.newText, 200),
        };
      }
    }
  }
  if (sizeOf() <= TRACE_BUDGET_BYTES) return finish();

  // Stage 4: drop diffs (files[]/title/target still describe the change) and
  // narrow the thinking window further.
  for (const step of out.steps) {
    for (const call of step.toolCalls) delete call.presentation.diff;
    if (step.thinking) step.thinking = trimThinking(step.thinking, 400, 200);
  }
  if (sizeOf() <= TRACE_BUDGET_BYTES) return finish();

  // Stage 5: keep thinking only for the tail of the turn (the part a reader
  // scrolls back to), then a skeleton-only last resort.
  out.steps.forEach((step, index) => {
    if (index < out.steps.length - 3 && step.thinking) step.thinking = trimThinking(step.thinking, 200, 100);
  });
  if (sizeOf() <= TRACE_BUDGET_BYTES) return finish();

  for (const step of out.steps) delete step.thinking;
  return finish();
}
