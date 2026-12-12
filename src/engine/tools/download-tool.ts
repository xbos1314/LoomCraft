import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@sinclair/typebox';

import { getFilePath, saveFile, type LocalFileInfo } from '../../media/fileStorage.js';
import { logger } from '../../util/logger.js';
import { PathSandboxError, assertPathWithin, assertPublicHttpUrlResolved } from './path-guard.js';
import { toolError, toolOk, type LoomToolDefinition } from './types.js';

/**
 * `download_file` — fetch a public binary asset and actually keep it.
 *
 * `web_fetch` and `browser_fetch` both collapse a response into text, so there was
 * no way to obtain an image, PDF or archive: the agent could read an image URL but
 * not resolve it to bytes. This tool closes that gap — and it is the reason it takes
 * a byte budget, a content-type allowlist and the same SSRF guard as the others.
 *
 * Two sinks, and the default is the quiet one:
 *   - `workspace` (default): a sandboxed path inside the calling agent's workspace —
 *     nothing reaches the user, so a batch of search hits stays private until the
 *     agent has actually looked at it;
 *   - `storage`: the account's file storage, which also makes the asset addressable
 *     as an image bubble. This is the explicit "this one is for the user" signal.
 */

const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_FILE_NAME_LENGTH = 120;

const USER_AGENT = 'LoomCraft/1.0';

/**
 * SVG is deliberately absent: it is a scriptable document, and an image bubble
 * rendering untrusted markup in the console origin is not a risk worth taking.
 * HTML is rejected for the same reason — this tool stores assets, not pages.
 */
const ALLOWED_EXACT_TYPES = new Set([
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/json',
  'application/octet-stream',
  'text/plain',
  'text/csv',
  'text/markdown',
]);

const ALLOWED_PREFIXES = ['image/', 'audio/', 'video/'];

const DENIED_EXACT_TYPES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/x-sh',
  'text/x-shellscript',
]);

const EXT_BY_CONTENT_TYPE: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'image/tiff': '.tiff',
  'image/x-icon': '.ico',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/json': '.json',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/markdown': '.md',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

export type DownloadSink = 'storage' | 'workspace';

export interface DownloadFileParams {
  url: string;
  file_name?: string;
  target?: DownloadSink;
  path?: string;
}

export interface DownloadFileOptions {
  fetchImpl?: typeof fetch;
  saveFileImpl?: (
    buffer: Buffer,
    accountId: string,
    fileName: string,
    contentType: string,
  ) => Promise<LocalFileInfo>;
}

export interface DownloadedAsset {
  buffer: Buffer;
  contentType: string;
  finalUrl: string;
  fileName: string;
}

/** `false` hides the tool entirely; on by default since it needs no external key. */
export function isDownloadEnabled(): boolean {
  const flag = (process.env.LOOMCRAFT_DOWNLOAD_ENABLED || '').trim().toLowerCase();
  return !(flag === 'false' || flag === '0' || flag === 'off');
}

function baseContentType(raw: string): string {
  return String(raw || '').split(';')[0].trim().toLowerCase();
}

function assertAllowedContentType(contentType: string): void {
  const type = baseContentType(contentType);
  if (!type) return;
  if (DENIED_EXACT_TYPES.has(type)) throw new Error(`不允许下载该类型：${type}`);
  if (ALLOWED_EXACT_TYPES.has(type)) return;
  if (ALLOWED_PREFIXES.some((prefix) => type.startsWith(prefix))) return;
  throw new Error(`不允许下载该类型：${type}`);
}

function sanitizeFileName(raw: string, contentType: string, sourceUrl: string): string {
  let name = String(raw || '').trim();
  if (!name) {
    try {
      name = decodeURIComponent(new URL(sourceUrl).pathname.split('/').pop() || '');
    } catch {
      name = '';
    }
  }
  name = name
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s_]+/, '')
    .trim();
  if (!name) name = `download-${Date.now()}`;

  if (!path.extname(name)) {
    name += EXT_BY_CONTENT_TYPE[baseContentType(contentType)] || '.bin';
  }
  if (name.length > MAX_FILE_NAME_LENGTH) {
    const ext = path.extname(name);
    name = name.slice(0, Math.max(1, MAX_FILE_NAME_LENGTH - ext.length)) + ext;
  }
  return name;
}

function fileNameFromDisposition(header: string | null): string {
  const raw = String(header || '');
  if (!raw) return '';
  const encoded = raw.match(/filename\*\s*=\s*[^']*''([^;]+)/i);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* fall through to the plain form */
    }
  }
  const plain = raw.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plain ? plain[1].trim() : '';
}

async function readBounded(response: Response, limit: number): Promise<Buffer> {
  const body = response.body;
  if (!body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > limit) throw new Error(`文件超过 ${Math.round(limit / 1024 / 1024)}MB 上限`);
    return buffer;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new Error(`文件超过 ${Math.round(limit / 1024 / 1024)}MB 上限`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 400;

/**
 * DNS/connect flaps are routine on a laptop (Wi-Fi roaming, proxy hiccups). Only
 * these are retried: a 4xx/5xx, a blocked address or a cancelled signal is a
 * verdict, and repeating it would just burn the timeout twice.
 */
function isTransientNetworkError(err: unknown): boolean {
  const message = `${(err as Error)?.message || ''} ${(err as any)?.cause?.code || ''}`;
  return /fetch failed|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|EAI_AGAIN|ETIMEDOUT|socket hang up/i.test(
    message,
  );
}

/**
 * Redirects are followed by hand, re-running the DNS-aware guard on every hop:
 * a public URL that 302s to `http://169.254.169.254/` must not be followed.
 */
async function downloadOnce(
  start: URL,
  doFetch: typeof fetch,
  signal?: AbortSignal,
): Promise<DownloadedAsset> {
  let current = start;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (signal?.aborted) throw new Error('下载已取消');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await doFetch(current.href, {
        redirect: 'manual',
        headers: { Accept: '*/*', 'User-Agent': USER_AGENT },
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('重定向缺少 Location');
        current = await assertPublicHttpUrlResolved(new URL(location, current.href).href);
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const contentType = String(
        response.headers.get('content-type') || 'application/octet-stream',
      );
      assertAllowedContentType(contentType);

      const declared = Number(response.headers.get('content-length') || 0);
      if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
        throw new Error(`文件超过 ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)}MB 上限`);
      }

      const buffer = await readBounded(response, MAX_DOWNLOAD_BYTES);
      if (buffer.length === 0) throw new Error('响应内容为空');

      return {
        buffer,
        contentType,
        finalUrl: current.href,
        fileName: sanitizeFileName(
          fileNameFromDisposition(response.headers.get('content-disposition')),
          contentType,
          current.href,
        ),
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw new Error('重定向次数过多');
}

export async function fetchAsset(
  rawUrl: string,
  options: DownloadFileOptions = {},
  signal?: AbortSignal,
): Promise<DownloadedAsset> {
  const doFetch = options.fetchImpl ?? fetch;
  const start = await assertPublicHttpUrlResolved(rawUrl);

  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw new Error('下载已取消');
    try {
      return await downloadOnce(start, doFetch, signal);
    } catch (err) {
      lastError = err;
      if (attempt >= MAX_ATTEMPTS || signal?.aborted || !isTransientNetworkError(err)) throw err;
      logger.warn(`download_file: 网络抖动，重试一次（${(err as Error)?.message || err}）`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
  throw lastError;
}

function toDownloadError(err: unknown): ReturnType<typeof toolError> {
  const message = err instanceof Error ? err.message : String(err);
  // `PathSandboxError` covers both the URL guard and the filesystem sandbox; the
  // message is what tells them apart, and the two deserve different codes.
  if (/路径|越界|软链|上跳/.test(message)) return toolError(message, 'WRITE_DENIED');
  if (err instanceof PathSandboxError) {
    // Same error type serves the URL guard and the filesystem sandbox; only the
    // private-network refusal is an SSRF verdict, everything else is a plain failure.
    if (/内网|私网/.test(message)) return toolError(message, 'BLOCKED_PRIVATE_ADDRESS');
    return toolError(`下载失败：${message}`, 'DOWNLOAD_FAILED');
  }
  if (/不允许下载该类型/.test(message)) return toolError(message, 'UNSUPPORTED_CONTENT');
  if (/超过 .*MB 上限/.test(message)) return toolError(message, 'TOO_LARGE');
  if (/重定向次数过多/.test(message)) return toolError(message, 'TOO_MANY_REDIRECTS');
  if (/^HTTP \d{3}/.test(message)) return toolError(`下载失败：${message}`, 'DOWNLOAD_HTTP_STATUS');
  if (/已取消/.test(message)) return toolError(message, 'ABORTED');
  if (/aborted|Timeout|timed out/i.test(message)) return toolError('下载超时', 'TIMEOUT');
  return toolError(`下载失败：${message}`, 'DOWNLOAD_FAILED');
}

export function createDownloadFileTool(
  options: DownloadFileOptions = {},
): LoomToolDefinition<DownloadFileParams> {
  return {
    name: 'download_file',
    description:
      '下载公网上的文件（图片、PDF、Word/Excel/PPT、压缩包、音视频）并保存下来。' +
      '默认存进你的工作区，不会打扰用户——先下载、用 workspace_file 看清楚，再决定哪些要给用户看。' +
      '确认要展示的那一份，传 target=storage（或用 workspace_file 的 action=send），它才会作为图片气泡发给用户。' +
      '只读取网页文字请用 web_fetch 或 browser_fetch；本工具用于需要留下文件的场景。',
    parameters: Type.Object({
      url: Type.String({ description: '公网 http(s) 直链' }),
      file_name: Type.Optional(
        Type.String({ maxLength: MAX_FILE_NAME_LENGTH, description: '保存的文件名（含扩展名），默认沿用链接或响应头里的名字' }),
      ),
      target: Type.Optional(
        Type.Union([Type.Literal('workspace'), Type.Literal('storage')], {
          description:
            'workspace（默认）=写入你的工作区，用户看不到；storage=存入账号文件存储，图片会立刻作为气泡发给用户。只在确认要展示时用 storage',
        }),
      ),
      path: Type.Optional(
        Type.String({ description: 'target=workspace 时的相对路径，例如 assets/cover.png；省略则落在 downloads/<文件名>' }),
      ),
    }),
    requiredPermissions: ['agent:chat'],
    audit: true,
    concurrency: 'parallel',
    async execute(params, ctx) {
      const url = String(params.url || '').trim();
      if (!url) return toolError('url 不能为空', 'INVALID_ARGUMENTS');

      // Downloading and showing are separate decisions. Defaulting to the workspace
      // keeps a batch of search results private until the agent has actually looked
      // at them; `storage` is the explicit "this one is for the user" signal.
      const sink: DownloadSink = params.target ?? 'workspace';

      try {
        const asset = await fetchAsset(url, options, ctx.signal);
        const fileName = params.file_name
          ? sanitizeFileName(params.file_name, asset.contentType, asset.finalUrl)
          : asset.fileName;

        logger.info(
          `download_file ${asset.finalUrl} → ${sink} ${asset.buffer.length} bytes (${asset.contentType})`,
        );

        if (sink === 'workspace') {
          // `assertPathWithin` rejects `..` and symlink escapes; the leaf may not exist yet.
          const root = ctx.workspaceDir;
          const relative = String(params.path || '').trim() || path.join('downloads', fileName);
          const absolute = assertPathWithin(path.join(root, relative), [root], {
            allowMissingLeaf: true,
          });
          await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
          await fs.promises.writeFile(absolute, asset.buffer);
          return toolOk({
            path: absolute,
            // 同一份文件的两种写法：绝对路径给人看，相对路径给下一条工具用。
            // `import_file` 的 source_path 收的就是这个相对值。
            relative_path: relative.split(path.sep).join('/'),
            file_name: path.basename(absolute),
            bytes: asset.buffer.length,
            content_type: asset.contentType,
            source_url: asset.finalUrl,
            saved_to: 'workspace',
            hint: '已存入工作区，用户还看不到。要展示给用户用 workspace_file 的 action=send；要放进作品用 loomcraft_miniprogram 的 action=import_file（source=workspace，source_path 取上面的 relative_path）。',
          });
        }

        const saver = options.saveFileImpl ?? saveFile;
        const stored = await saver(asset.buffer, ctx.accountId, fileName, asset.contentType);
        const absolute = getFilePath(stored.id, ctx.accountId);
        const isImage = baseContentType(asset.contentType).startsWith('image/');

        return {
          ...toolOk({
            file_id: stored.id,
            file_name: stored.fileName,
            url: stored.fileUrl,
            bytes: stored.fileSize,
            content_type: asset.contentType,
            source_url: asset.finalUrl,
            saved_to: 'storage',
            hint: isImage
              ? '图片已作为独立的图片气泡发给用户，回复里不要再贴链接或路径。'
              : '文件已存入账号文件存储，可用 file_id 引用。',
          }),
          ...(isImage
            ? {
                artifacts: [
                  {
                    type: 'image' as const,
                    filePath: absolute,
                    fileName: stored.fileName,
                  },
                ],
              }
            : {}),
        };
      } catch (err) {
        return toDownloadError(err);
      }
    },
  };
}
