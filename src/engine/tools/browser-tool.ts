import fs from 'node:fs';
import { Type } from '@sinclair/typebox';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import TurndownService from 'turndown';

import { logger } from '../../util/logger.js';
import { PathSandboxError, assertPublicHttpUrlResolved, isPrivateHost } from './path-guard.js';
import { toolError, toolOk, type LoomToolDefinition } from './types.js';

/**
 * `browser_fetch` — render a public page in headless Chrome and hand the model
 * Markdown (doc 04 §3.1, D5 companion to `web_fetch`).
 *
 * `web_fetch` strips tags with regexes, which is enough for server-rendered HTML
 * but returns an empty shell for client-rendered pages. This tool exists only for
 * those: Playwright drives a real Chrome, waits for the app to paint, then
 * Turndown converts the DOM. Static pages should keep using `web_fetch`.
 *
 * Headless is not configurable. A visible window would steal focus from the
 * operator, and this runs inside a server process. Each call gets a fresh browser
 * context so one site's cookies never leak into the next.
 */

const NAV_TIMEOUT_MS = 20_000;
const LOAD_TIMEOUT_MS = 10_000;
const DEFAULT_SETTLE_MS = 300;
const MAX_SETTLE_MS = 5_000;
const MAX_TEXT_CHARS = 32_000;
const MIN_TEXT_CHARS = 100;
const IDLE_TTL_MS = 5 * 60_000;
const MAX_CONCURRENT_PAGES = 2;
const QUEUE_TIMEOUT_MS = 30_000;
const CHROME_LAUNCH_TIMEOUT_MS = 20_000;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/** Content roots, most specific first. Falls back to `<body>` when none match. */
const CONTENT_SELECTORS = ['article', 'main', '[role="main"]', '#content', '.post-content', '.article-content'];

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '_',
});
turndown.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'template']);

// ============ availability ============

const CHROME_PATH_CANDIDATES: Record<string, string[]> = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
};

/** `LOOMCRAFT_CHROME_PATH` wins; otherwise probe the platform's default install. */
export function resolveChromePath(): string | null {
  const override = (process.env.LOOMCRAFT_CHROME_PATH || '').trim();
  if (override) return override;
  for (const candidate of CHROME_PATH_CANDIDATES[process.platform] || []) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* unreadable path — try the next one */
    }
  }
  return null;
}

/** Off via `LOOMCRAFT_BROWSER_ENABLED=false`, on when a Chrome binary exists. */
export function isBrowserAvailable(): boolean {
  const flag = (process.env.LOOMCRAFT_BROWSER_ENABLED || '').trim().toLowerCase();
  if (flag === 'false' || flag === '0' || flag === 'off') return false;
  return resolveChromePath() !== null;
}

// ============ browser singleton ============

export type BrowserLauncher = () => Promise<Browser>;

function defaultLauncher(): Promise<Browser> {
  const executablePath = resolveChromePath();
  return chromium.launch({
    headless: true,
    // Prefer the operator's installed Chrome: no 150MB Chromium download, and the
    // version matches what the sites already expect.
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    args: [
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--no-first-run',
      '--no-default-browser-check',
    ],
    timeout: CHROME_LAUNCH_TIMEOUT_MS,
  });
}

let browserPromise: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let activePages = 0;
/** Set while we are the one closing the browser, to keep the event log quiet. */
let intentionalShutdown = false;

async function ensureBrowser(launch: BrowserLauncher): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = launch()
      .then((browser) => {
        // Without this the singleton stays cached after Chrome dies (OS reclaim,
        // crash, manual kill) and every later fetch fails forever.
        browser.on('disconnected', () => {
          browserPromise = null;
          if (!intentionalShutdown) {
            logger.warn('browser_fetch: headless Chrome disconnected; relaunching on next call');
          }
        });
        return browser;
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  scheduleIdleClose();
  return browserPromise;
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    void closeBrowser();
  }, IDLE_TTL_MS);
  // Never hold the process open just to shut a browser down.
  idleTimer.unref?.();
}

async function closeBrowser(): Promise<void> {
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  intentionalShutdown = true;
  try {
    const browser = await pending;
    await browser.close();
  } catch {
    /* already gone */
  } finally {
    intentionalShutdown = false;
  }
}

/** Release the singleton (tests and shutdown). */
export async function shutdownBrowser(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  await closeBrowser();
}

/**
 * Chrome happily runs several pages in one process, but each is 100–200MB of
 * heap. Two at a time keeps a burst from one agent from starving the others.
 */
async function acquirePageSlot(): Promise<() => void> {
  const deadline = Date.now() + QUEUE_TIMEOUT_MS;
  while (activePages >= MAX_CONCURRENT_PAGES) {
    if (Date.now() > deadline) throw new Error('浏览器忙（并发抓取已满），请稍后重试');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  activePages += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activePages -= 1;
  };
}

// ============ rendering ============

export interface RenderOptions {
  url: string;
  settleMs?: number;
  waitForSelector?: string;
  maxChars?: number;
  signal?: AbortSignal;
}

export interface RenderResult {
  url: string;
  requestedUrl: string;
  status: number | null;
  title: string;
  markdown: string;
  truncated: boolean;
  chars: number;
  durationMs: number;
}

function normalizeMarkdown(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Every request the page makes goes through here. The initial `goto` was already
 * DNS-checked, but a rendered page pulls images, fonts, XHR and iframes on its
 * own — without this filter `<img src="http://169.254.169.254/">` would reach the
 * metadata service from inside the browser.
 */
async function installNetworkGuard(context: BrowserContext, rootUrl: URL): Promise<void> {
  await context.route('**/*', async (route) => {
    let protocol = '';
    let host = '';
    try {
      const parsed = new URL(route.request().url());
      protocol = parsed.protocol;
      host = parsed.hostname.replace(/^\[|\]$/g, '');
    } catch {
      return route.abort('blockedbyclient');
    }
    // data:/blob:/about: carry no network destination.
    if (protocol !== 'http:' && protocol !== 'https:') return route.continue();
    if (host && isPrivateHost(host)) {
      logger.warn(`browser_fetch: blocked private subresource ${host} (page ${rootUrl.hostname})`);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
}

/**
 * Runs inside the page context, so it must not close over module scope — Playwright
 * serialises the function body and every free variable would be undefined there.
 * The selector list is passed as an argument for that reason.
 */
function extractMainHtmlInPage(selectors: string[]): string {
  const doc = (globalThis as unknown as { document?: any }).document;
  if (!doc) return '';
  for (const selector of selectors) {
    const node = doc.querySelector(selector);
    if (node) return String(node.innerHTML || '');
  }
  return String(doc.body?.innerHTML || '');
}

export async function renderPage(
  options: RenderOptions,
  launch: BrowserLauncher = defaultLauncher,
): Promise<RenderResult> {
  const started = Date.now();
  const { signal } = options;
  if (signal?.aborted) throw new Error('抓取已取消');

  const target = await assertPublicHttpUrlResolved(options.url);

  const settleMs = Math.min(
    Math.max(0, Number(options.settleMs ?? DEFAULT_SETTLE_MS)),
    MAX_SETTLE_MS,
  );
  const maxChars = Math.min(
    Math.max(MIN_TEXT_CHARS, Number(options.maxChars ?? MAX_TEXT_CHARS)),
    MAX_TEXT_CHARS,
  );

  const release = await acquirePageSlot();
  try {
    // Inside the try: a failed launch must still give the concurrency slot back,
    // otherwise every later call queues behind a phantom in-flight page.
    const browser = await ensureBrowser(launch);
    const context = await browser.newContext({
      userAgent: USER_AGENT,
      viewport: { width: 1280, height: 900 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      javaScriptEnabled: true,
      acceptDownloads: false,
      // A fresh context per call: no cookie, storage or login state can cross pages.
    });

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      void context.close().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      await installNetworkGuard(context, target);

      const page = await context.newPage();
      page.on('dialog', (dialog) => {
        // An alert would block the render until timeout; nothing here needs the answer.
        void dialog.dismiss().catch(() => {});
      });

      const response = await page.goto(target.href, {
        waitUntil: 'domcontentloaded',
        timeout: NAV_TIMEOUT_MS,
      });

      if (aborted) throw new Error('抓取已取消');

      const status = response?.status() ?? null;
      if (status !== null && status >= 400) throw new Error(`HTTP ${status}`);

      const contentType = String(response?.headers()['content-type'] || '');
      if (contentType && !/html|xml|text\/plain/i.test(contentType)) {
        throw new Error(`不支持的内容类型：${contentType.split(';')[0]}`);
      }

      // `networkidle` would add ~2.5s to every page. `load` plus a short settle is
      // the cheaper default; callers that need more can pass `wait_for_selector`.
      await page.waitForLoadState('load', { timeout: LOAD_TIMEOUT_MS }).catch(() => {});

      if (options.waitForSelector) {
        await page.waitForSelector(options.waitForSelector, { timeout: NAV_TIMEOUT_MS });
      }
      if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));

      const title = await page.title().catch(() => '');
      const html = await page.evaluate(extractMainHtmlInPage, CONTENT_SELECTORS);
      const finalUrl = page.url();
      const markdown = normalizeMarkdown(turndown.turndown(html || ''));
      const truncated = markdown.length > maxChars;

      return {
        url: finalUrl,
        requestedUrl: target.href,
        status,
        title,
        markdown: truncated ? markdown.slice(0, maxChars) : markdown,
        truncated,
        chars: Math.min(markdown.length, maxChars),
        durationMs: Date.now() - started,
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      await context.close().catch(() => {});
    }
  } finally {
    release();
  }
}

// ============ tool ============

function toToolError(err: unknown): ReturnType<typeof toolError> {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof PathSandboxError) return toolError(message, 'BLOCKED_PRIVATE_ADDRESS');
  if (/抓取已取消/.test(message)) return toolError(message, 'ABORTED');
  if (/并发抓取已满/.test(message)) return toolError(message, 'BROWSER_BUSY');
  if (/not found|Executable doesn't exist|distribution.*chrome/i.test(message)) {
    return toolError(`未找到可用的 Chrome：${message}。请安装 Google Chrome 或设置 LOOMCRAFT_CHROME_PATH`, 'CHROME_NOT_FOUND');
  }
  if (/Timeout|timed out/i.test(message)) return toolError(`页面加载超时：${message}`, 'NAV_TIMEOUT');
  if (/^HTTP \d{3}/.test(message)) return toolError(`页面返回错误：${message}`, 'HTTP_STATUS');
  if (/不支持的内容类型/.test(message)) return toolError(message, 'UNSUPPORTED_CONTENT');
  return toolError(`渲染失败：${message}`, 'RENDER_FAILED');
}

export interface BrowserFetchParams {
  url: string;
  wait_for_selector?: string;
  settle_ms?: number;
  max_chars?: number;
}

export interface BrowserToolOptions {
  /** Injected launcher so tests never need a real Chrome. */
  launch?: BrowserLauncher;
}

export function createBrowserFetchTool(
  options: BrowserToolOptions = {},
): LoomToolDefinition<BrowserFetchParams> {
  return {
    name: 'browser_fetch',
    description:
      '用无头浏览器打开公网页面并转为 Markdown，适用于依赖 JavaScript 渲染的页面。静态页面请优先使用 web_fetch（更快）。仅能访问公网地址，且看不到需要登录的内容。',
    parameters: Type.Object({
      url: Type.String({ description: '公网 http(s) 链接' }),
      wait_for_selector: Type.Optional(
        Type.String({ description: '可选，等待该 CSS 选择器出现后再提取，用于内容异步加载的页面' }),
      ),
      settle_ms: Type.Optional(
        Type.Number({ minimum: 0, maximum: MAX_SETTLE_MS, description: '可选，点击加载后额外等待的毫秒数，默认 300' }),
      ),
      max_chars: Type.Optional(
        Type.Number({ minimum: MIN_TEXT_CHARS, maximum: MAX_TEXT_CHARS, description: '返回 Markdown 的最大字符数' }),
      ),
    }),
    requiredPermissions: ['agent:chat'],
    concurrency: 'parallel',
    async execute(params, ctx) {
      const url = String(params.url || '').trim();
      if (!url) return toolError('url 不能为空', 'INVALID_ARGUMENTS');
      try {
        const result = await renderPage(
          {
            url,
            waitForSelector: params.wait_for_selector ? String(params.wait_for_selector) : undefined,
            settleMs: params.settle_ms,
            maxChars: params.max_chars,
            signal: ctx.signal,
          },
          options.launch ?? defaultLauncher,
        );
        logger.info(
          `browser_fetch ${result.url} status=${result.status} chars=${result.chars} ${result.durationMs}ms`,
        );
        return toolOk({
          url: result.url,
          requested_url: result.requestedUrl,
          status: result.status,
          title: result.title,
          render: 'browser',
          truncated: result.truncated,
          chars: result.chars,
          markdown: result.markdown,
        });
      } catch (err) {
        return toToolError(err);
      }
    },
  };
}
