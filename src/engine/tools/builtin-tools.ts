import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@sinclair/typebox';
import { getTtsConfig, getWebSearchConfig, isAdminExecAllowed, resolveLoomCraftDataDir } from '../../config/env.js';
import { readSkill } from '../context/skills-loader.js';
import { createMemoryStore } from '../memory/memory-store.js';
import { assertPathWithin, assertPublicHttpUrlResolved } from './path-guard.js';
import { toolError, toolOk, type LoomToolDefinition, type ToolExecutionContext } from './types.js';
import { logger } from '../../util/logger.js';
import { createAsrTool, isAsrConfigured } from './asr-tool.js';
import { createBrowserFetchTool, isBrowserAvailable } from './browser-tool.js';
import { createDownloadFileTool, isDownloadEnabled } from './download-tool.js';
import { createWorkspaceFileTool, isWorkspaceFileEnabled } from './workspace-tool.js';
import { createTtsTool } from './tts-tool.js';

/**
 * Built-in managed tools (doc 04 §3.1).
 *
 * These replace the host's unrestricted `read/write/edit/exec/browser` toolbox:
 * skills, workspace memory, uploaded files, and — only when explicitly enabled
 * via `.env` — read-only web access and audited `admin_exec`.
 */

const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_FETCH_BYTES = 512 * 1024;
const MAX_ADMIN_EXEC_OUTPUT = 64 * 1024;
const ADMIN_EXEC_TIMEOUT_MS = 30_000;

const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.csv', '.tsv', '.yaml', '.yml', '.xml', '.html', '.htm',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '.py', '.sh', '.sql', '.log', '.ini', '.toml',
]);

function uploadRoots(accountId: string): string[] {
  const dataDir = resolveLoomCraftDataDir();
  return [path.join(dataDir, 'files', accountId), path.join(dataDir, 'datasets', accountId)];
}

function readTextFileSafe(target: string, startLine?: number, endLine?: number) {
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error('不是文件');
  if (stat.size > MAX_TEXT_FILE_BYTES) {
    throw new Error('文件超过 512KB，请使用 start_line/end_line 分段读取');
  }
  const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
  const total = lines.length;
  const from = Math.min(Math.max(1, startLine ?? 1), Math.max(1, total));
  const to = Math.min(Math.max(from, endLine ?? total), total);
  return { content: lines.slice(from - 1, to).join('\n'), startLine: from, endLine: to, totalLines: total };
}

// ============ read_skill ============

function createReadSkillTool(): LoomToolDefinition<{ name: string }> {
  return {
    name: 'read_skill',
    description: '按名称读取一项技能（skills/<name>/SKILL.md）的完整说明。执行任务前应先读取相关技能。',
    parameters: Type.Object({ name: Type.String({ description: '技能名称或目录名' }) }),
    requiredPermissions: ['agent:chat'],
    async execute(params) {
      const result = readSkill(params.name);
      if (!result.ok) return toolError(result.error || '读取技能失败', 'SKILL_NOT_FOUND');
      return toolOk({ name: result.name, content: result.content });
    },
  };
}

// ============ memory_* (D8) ============

function memoryStoreFor(ctx: ToolExecutionContext) {
  return createMemoryStore(ctx.workspaceDir);
}

function createMemorySearchTool(): LoomToolDefinition<{ query: string; limit?: number }> {
  return {
    name: 'memory_search',
    description: '在当前智能体工作区的 MEMORY.md 与 memory/*.md 中检索长期记忆片段。',
    parameters: Type.Object({
      query: Type.String({ description: '检索关键词' }),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 20 })),
    }),
    requiredPermissions: ['agent:chat'],
    async execute(params, ctx) {
      const store = memoryStoreFor(ctx);
      const hits = await store.search(ctx.agentId, params.query, params.limit ?? 5);
      return toolOk({ total: hits.length, hits });
    },
  };
}

function createMemoryGetTool(): LoomToolDefinition<{ path?: string; start_line?: number; end_line?: number }> {
  return {
    name: 'memory_get',
    description: '读取当前智能体工作区的 MEMORY.md 或 memory/*.md 指定行范围内容。',
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: 'MEMORY.md 或 memory/YYYY-MM-DD.md，默认 MEMORY.md' })),
      start_line: Type.Optional(Type.Number({ minimum: 1 })),
      end_line: Type.Optional(Type.Number({ minimum: 1 })),
    }),
    requiredPermissions: ['agent:chat'],
    async execute(params, ctx) {
      const store = memoryStoreFor(ctx);
      const result = store.readFile(params.path || 'MEMORY.md', params.start_line, params.end_line);
      if (!result.ok) return toolError(result.error || '读取记忆失败', 'MEMORY_READ_FAILED');
      return toolOk(result);
    },
  };
}

function createMemoryAppendTool(): LoomToolDefinition<{ note: string }> {
  return {
    name: 'memory_append',
    description: '向当前智能体的当日记忆日志（memory/YYYY-MM-DD.md）追加一条长期有效的笔记。',
    parameters: Type.Object({ note: Type.String({ description: '要记录的要点，建议一行以内' }) }),
    requiredPermissions: ['agent:chat'],
    audit: true,
    async execute(params, ctx) {
      const store = memoryStoreFor(ctx);
      const note = String(params.note || '').trim();
      if (!note) return toolError('note 不能为空', 'INVALID_ARGUMENTS');
      const result = store.appendNote(note);
      return toolOk(result);
    },
  };
}

// ============ read_uploaded_file ============

function createReadUploadedFileTool(): LoomToolDefinition<{
  path: string;
  start_line?: number;
  end_line?: number;
}> {
  return {
    name: 'read_uploaded_file',
    description:
      '读取当前账号已上传的文件（<DATA_DIR>/files/<accountId>/ 或 datasets/<accountId>/）。文本类文件返回内容，二进制文件返回元数据。',
    parameters: Type.Object({
      path: Type.String({ description: '文件绝对路径（必须位于本账号 files/ 或 datasets/ 目录内）' }),
      start_line: Type.Optional(Type.Number({ minimum: 1 })),
      end_line: Type.Optional(Type.Number({ minimum: 1 })),
    }),
    requiredPermissions: ['agent:chat'],
    pathArgs: ['path'],
    resolvePathRoots: (_params, ctx) => uploadRoots(ctx.accountId),
    async execute(params, ctx) {
      const roots = uploadRoots(ctx.accountId);
      let target: string;
      try {
        target = assertPathWithin(params.path, roots);
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err), 'PATH_DENIED');
      }
      const ext = path.extname(target).toLowerCase();
      try {
        if (!TEXT_EXTENSIONS.has(ext)) {
          const stat = fs.statSync(target);
          return toolOk({
            path: target,
            binary: true,
            size: stat.size,
            extension: ext,
            hint: '二进制文件仅返回元数据；结构化数据请使用对应解析工具（如 parse_dataset）。',
          });
        }
        return toolOk({ path: target, binary: false, ...readTextFileSafe(target, params.start_line, params.end_line) });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err), 'FILE_READ_FAILED');
      }
    },
  };
}

// ============ web_search / web_fetch (D5) ============

interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

async function runWebSearch(query: string, maxResults: number): Promise<WebSearchHit[]> {
  const config = getWebSearchConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    if (config.provider === 'brave') {
      const url = new URL(`${config.baseUrl}/res/v1/web/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(maxResults));
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': config.apiKey },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
      const payload = (await response.json()) as {
        web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
      };
      return (payload.web?.results || []).slice(0, maxResults).map((item) => ({
        title: String(item.title || ''),
        url: String(item.url || ''),
        snippet: String(item.description || ''),
      }));
    }
    const response = await fetch(`${config.baseUrl}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        api_key: config.apiKey,
        query,
        max_results: maxResults,
        search_depth: 'basic',
        include_answer: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
    const payload = (await response.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (payload.results || []).slice(0, maxResults).map((item) => ({
      title: String(item.title || ''),
      url: String(item.url || ''),
      snippet: String(item.content || '').slice(0, 800),
    }));
  } finally {
    clearTimeout(timer);
  }
}

function createWebSearchTool(): LoomToolDefinition<{ query: string; max_results?: number }> {
  return {
    name: 'web_search',
    description: '联网检索（只读）。仅在管理员配置了搜索服务后可用，返回标题、链接与摘要。',
    parameters: Type.Object({
      query: Type.String({ description: '检索关键词' }),
      max_results: Type.Optional(Type.Number({ minimum: 1, maximum: 10 })),
    }),
    requiredPermissions: ['agent:chat'],
    async execute(params) {
      const query = String(params.query || '').trim();
      if (!query) return toolError('query 不能为空', 'INVALID_ARGUMENTS');
      try {
        const results = await runWebSearch(query, Math.min(Math.max(1, params.max_results ?? 5), 10));
        return toolOk({ query, total: results.length, results });
      } catch (err) {
        return toolError(`联网检索失败：${err instanceof Error ? err.message : String(err)}`, 'WEB_SEARCH_FAILED');
      }
    },
  };
}

const MAX_REDIRECTS = 3;

async function fetchPublicUrl(rawUrl: string): Promise<{ url: string; contentType: string; body: string }> {
  let current = await assertPublicHttpUrlResolved(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(current, {
        redirect: 'manual',
        headers: { Accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.5', 'User-Agent': 'LoomCraft/1.0' },
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('重定向缺少 Location');
        // Re-validate every hop (including DNS resolution) so a redirect cannot tunnel into the intranet.
        current = await assertPublicHttpUrlResolved(new URL(location, current).href);
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer()).subarray(0, MAX_FETCH_BYTES);
      return {
        url: current.href,
        contentType: String(response.headers.get('content-type') || ''),
        body: buffer.toString('utf8'),
      };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('重定向次数过多');
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function createWebFetchTool(): LoomToolDefinition<{ url: string; max_chars?: number }> {
  return {
    name: 'web_fetch',
    description: '抓取公网 http(s) 页面并转为纯文本（内置 SSRF 防护，禁止访问内网与环回地址）。',
    parameters: Type.Object({
      url: Type.String({ description: '公网 http(s) 链接' }),
      max_chars: Type.Optional(Type.Number({ minimum: 100, maximum: 32000 })),
    }),
    requiredPermissions: ['agent:chat'],
    async execute(params) {
      try {
        const result = await fetchPublicUrl(String(params.url || ''));
        const isHtml = result.contentType.includes('html');
        const text = isHtml ? htmlToText(result.body) : result.body;
        const limit = Math.min(Math.max(100, params.max_chars ?? 16000), 32000);
        return toolOk({
          url: result.url,
          content_type: result.contentType,
          truncated: text.length > limit,
          text: text.slice(0, limit),
        });
      } catch (err) {
        return toolError(`抓取失败：${err instanceof Error ? err.message : String(err)}`, 'WEB_FETCH_FAILED');
      }
    },
  };
}

// ============ admin_exec (D7) ============

const ADMIN_EXEC_DENY_PATTERNS = [
  /\brm\s+(-[a-zA-Z]*\s+)*\/(\s|$)/,
  /\bmkfs\b/,
  /\bdd\s+if=/,
  /:\(\)\s*\{.*\}\s*;\s*:/,
  /\bshutdown\b/,
  /\breboot\b/,
];

function createAdminExecTool(): LoomToolDefinition<{ command: string; timeout_ms?: number }> {
  return {
    name: 'admin_exec',
    description: '【仅超级管理员·默认关闭】在宿主机执行受限 Shell 命令，所有调用强制写入审计日志。',
    parameters: Type.Object({
      command: Type.String({ description: '要执行的命令' }),
      timeout_ms: Type.Optional(Type.Number({ minimum: 1000, maximum: ADMIN_EXEC_TIMEOUT_MS })),
    }),
    superAdminOnly: true,
    audit: true,
    concurrency: 'serial',
    async execute(params, ctx) {
      if (!ctx.isSuperAdmin) return toolError('该工具仅超级管理员可用', 'PERMISSION_DENIED');
      if (!isAdminExecAllowed()) {
        return toolError('admin_exec 已被禁用（需设置 LOOMCRAFT_ALLOW_ADMIN_EXEC=true）', 'PERMISSION_DENIED');
      }
      const command = String(params.command || '').trim();
      if (!command) return toolError('command 不能为空', 'INVALID_ARGUMENTS');
      if (ADMIN_EXEC_DENY_PATTERNS.some((pattern) => pattern.test(command))) {
        return toolError('命令被安全策略拒绝', 'COMMAND_DENIED');
      }
      const { spawn } = await import('node:child_process');
      const timeoutMs = Math.min(Math.max(1000, params.timeout_ms ?? 15_000), ADMIN_EXEC_TIMEOUT_MS);
      return await new Promise((resolve) => {
        const child = spawn('/bin/sh', ['-c', command], {
          cwd: ctx.workspaceDir,
          env: {
            PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
            HOME: ctx.workspaceDir,
            TZ: process.env.TZ || 'Asia/Shanghai',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        let settled = false;
        const finish = (code: number | null, timedOut: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const text = output.slice(-MAX_ADMIN_EXEC_OUTPUT);
          logger.warn(`admin_exec by ${ctx.username || ctx.accountId}: exit=${code} timedOut=${timedOut}`);
          resolve(
            toolOk({ command, exit_code: code, timed_out: timedOut, output: text }),
          );
        };
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          finish(null, true);
        }, timeoutMs);
        child.stdout?.on('data', (chunk) => {
          output += chunk.toString();
        });
        child.stderr?.on('data', (chunk) => {
          output += chunk.toString();
        });
        child.on('error', (err) => {
          output += `\n${String(err)}`;
          finish(null, false);
        });
        child.on('close', (code) => finish(code, false));
      });
    },
  };
}

// ============ Registration ============

export interface BuiltinToolOptions {
  /** D5: read-only web access, off unless a search key is configured. */
  web?: boolean;
  /** D5-b: headless-browser rendering for JS-heavy pages, on when Chrome is installed. */
  browser?: boolean;
  /** D5-c: binary asset download, on unless LOOMCRAFT_DOWNLOAD_ENABLED=false. */
  download?: boolean;
  /** D5-d: workspace CRUD with a real trash (list/read/write/delete/restore/purge/send),
   *  on unless LOOMCRAFT_WORKSPACE_ENABLED=false. */
  workspaceFile?: boolean;
  /** D6: speech-to-text, on when a remote endpoint or the on-box whisper exists. */
  asr?: boolean;
  /** D6-b: text-to-speech, on when a MiniMax TTS key is configured. */
  tts?: boolean;
  /** D7: super-admin shell, off unless LOOMCRAFT_ALLOW_ADMIN_EXEC=true. */
  adminExec?: boolean;
}

export function createBuiltinTools(options: BuiltinToolOptions = {}): LoomToolDefinition<any>[] {
  const web = options.web ?? getWebSearchConfig().enabled;
  const browser = options.browser ?? isBrowserAvailable();
  const download = options.download ?? isDownloadEnabled();
  const asr = options.asr ?? isAsrConfigured();
  const tts = options.tts ?? getTtsConfig().enabled;
  const adminExec = options.adminExec ?? (isAdminExecAllowed());
  const tools: LoomToolDefinition<any>[] = [
    createReadSkillTool(),
    createMemorySearchTool(),
    createMemoryGetTool(),
    createMemoryAppendTool(),
    createReadUploadedFileTool(),
  ];
  if (web) {
    tools.push(createWebSearchTool(), createWebFetchTool());
  }
  if (browser) {
    tools.push(createBrowserFetchTool());
  }
  if (download) {
    tools.push(createDownloadFileTool());
  }
  // The workspace is the agent's own scratch directory: no external capability, so
  // it is on by default. Off only when an operator explicitly disables it.
  const workspaceFile = options.workspaceFile ?? isWorkspaceFileEnabled();
  if (workspaceFile) {
    tools.push(createWorkspaceFileTool());
  }
  if (asr) {
    tools.push(createAsrTool());
  }
  if (tts) {
    tools.push(createTtsTool());
  }
  if (adminExec) {
    tools.push(createAdminExecTool());
  }
  return tools;
}

export function registerBuiltinTools(
  registry: { register(tool: LoomToolDefinition<any>): void },
  options: BuiltinToolOptions = {},
): void {
  for (const tool of createBuiltinTools(options)) {
    registry.register(tool);
  }
}
