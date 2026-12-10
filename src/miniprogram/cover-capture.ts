import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import * as miniprogramDB from '../db/miniprograms.js';
import type { Miniprogram, ProjectKind } from '../db/miniprograms.js';
import { resolvePublishedDistDir } from './releases.js';
import { getProjectKindMeta } from './kind-meta.js';
import { generateAuthToken } from '../auth/token.js';
import { getHttpServerPort } from '../http/server.js';
import { logger } from '../util/logger.js';

export interface ProjectCoverMeta {
  filePath: string;
  size: number;
  mtimeMs: number;
  url: string;
}

export interface CaptureProjectCoverResult {
  filePath: string;
  url: string;
  width: number;
  height: number;
  size: number;
}

const COVER_FILENAME = 'cover.jpg';
const CAPTURE_TIMEOUT_MS = 22_000;
const FAILURE_COOLDOWN_MS = 2 * 60 * 1000;

const DEFAULT_CHROME_CANDIDATES = [
  process.env.CHROME_BIN || '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function resolveChromeBin(): string | null {
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function getProjectCoverFilePath(project: Pick<Miniprogram, 'rootDir'>): string {
  return path.join(project.rootDir, 'renders', COVER_FILENAME);
}

export function buildProjectCoverUrl(appId: string, versionMs?: number): string {
  const base = `/api/projects/${encodeURIComponent(appId)}/cover`;
  return versionMs ? `${base}?v=${Math.floor(versionMs)}` : base;
}

export function resolveProjectCoverMeta(
  project: Pick<Miniprogram, 'appId' | 'rootDir'>,
): ProjectCoverMeta | null {
  if (!project.rootDir) return null;
  const filePath = getProjectCoverFilePath(project);
  if (!fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 256) return null;
    const mtimeMs = Math.floor(stat.mtimeMs);
    return {
      filePath,
      size: stat.size,
      mtimeMs,
      url: buildProjectCoverUrl(project.appId, mtimeMs),
    };
  } catch {
    return null;
  }
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js' || ext === '.mjs') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.woff2') return 'font/woff2';
  if (ext === '.woff') return 'font/woff';
  return 'application/octet-stream';
}

function startDistStaticServer(distDir: string): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(distDir, rel);
      if (!fullPath.startsWith(path.resolve(distDir))) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const target =
        fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()
          ? fullPath
          : path.join(distDir, 'index.html');
      if (!fs.existsSync(target)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': getMimeType(target) });
      res.end(fs.readFileSync(target));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind cover capture static server'));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

async function waitForCdpWs(port: number, timeoutMs = 12_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (resp.ok) {
        const list = (await resp.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
      }
    } catch {
      // retry until Chrome CDP endpoint comes up
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for Headless Chrome CDP endpoint');
}

function createCdpClient(wsUrl: string): Promise<{
  ws: WebSocket;
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  waitForEvent: (method: string, timeoutMs?: number) => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { maxPayload: 64 * 1024 * 1024 });
    let nextId = 1;
    const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; method: string }>();
    const eventListeners = new Map<string, Array<() => void>>();

    ws.on('open', () => {
      const send = (method: string, params: Record<string, unknown> = {}) =>
        new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { res, rej, method });
          ws.send(JSON.stringify({ id, method, params }));
        });
      const waitForEvent = (method: string, timeoutMs = 8000) =>
        new Promise<void>((res) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            res();
          };
          const timer = setTimeout(finish, timeoutMs);
          const list = eventListeners.get(method) || [];
          list.push(finish);
          eventListeners.set(method, list);
        });
      resolve({ ws, send, waitForEvent });
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) entry.rej(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.res(msg.result);
      } else if (msg.method && eventListeners.has(msg.method)) {
        const listeners = eventListeners.get(msg.method)!;
        eventListeners.delete(msg.method);
        for (const fn of listeners) fn();
      }
    });

    ws.on('error', reject);
  });
}

function getViewportSpec(kind: ProjectKind): {
  width: number;
  height: number;
  deviceScaleFactor: number;
  clipScale: number;
  settleMs: number;
} {
  switch (kind) {
    case 'dashboard':
    case 'slides':
      return { width: 1280, height: 720, deviceScaleFactor: 1, clipScale: 0.75, settleMs: 1600 };
    case 'scene3d':
      return { width: 1280, height: 720, deviceScaleFactor: 1, clipScale: 0.75, settleMs: 2000 };
    case 'promo':
      return { width: 1280, height: 720, deviceScaleFactor: 1, clipScale: 0.75, settleMs: 300 };
    case 'minigame':
      return { width: 960, height: 540, deviceScaleFactor: 1, clipScale: 1, settleMs: 1300 };
    case 'miniapp':
    default:
      // Balanced width so both mobile-card miniapps and responsive web apps fill the cover cleanly
      return { width: 760, height: 440, deviceScaleFactor: 1.25, clipScale: 1, settleMs: 1100 };
  }
}

export async function captureProjectCover(
  project: Miniprogram,
  options: { gatewayPort?: number | null } = {},
): Promise<CaptureProjectCoverResult | null> {
  const chromeBin = resolveChromeBin();
  if (!chromeBin) {
    logger.warn(`[cover-capture] Chrome/Chromium not found; skipping cover capture for ${project.appId}`);
    return null;
  }

  const publishedDist = project.publishStatus === 'published' ? resolvePublishedDistDir(project) : '';
  const distDir =
    publishedDist && fs.existsSync(path.join(publishedDist, 'index.html'))
      ? publishedDist
      : project.distDir;
  if (!distDir || !fs.existsSync(path.join(distDir, 'index.html'))) {
    return null;
  }

  const spec = getViewportSpec(project.kind);
  const livePort = options.gatewayPort !== undefined ? options.gatewayPort : getHttpServerPort();
  let staticServer: http.Server | null = null;
  let targetUrl = '';
  const extraHeaders: Record<string, string> = {
    'X-LoomCraft-Cover-Capture': '1',
  };

  if (livePort && livePort > 0) {
    const usePublishedRoute =
      project.publishStatus === 'published' &&
      publishedDist &&
      fs.existsSync(path.join(publishedDist, 'index.html'));
    const routePrefix = getProjectKindMeta(project.kind).routePrefix;
    const basePath = usePublishedRoute
      ? `${routePrefix}/${encodeURIComponent(project.appId)}/`
      : `/preview/${project.kind}/${encodeURIComponent(project.appId)}/`;
    const query = project.kind === 'promo' ? '?export=1&mode=video' : '';
    targetUrl = `http://127.0.0.1:${livePort}${basePath}${query}`;

    if (project.accountId) {
      const { token } = generateAuthToken(project.accountId, project.accountId);
      extraHeaders.Authorization = `Bearer ${token}`;
    }
  } else {
    const started = await startDistStaticServer(distDir);
    staticServer = started.server;
    const query = project.kind === 'promo' ? '?export=1&mode=video' : '';
    targetUrl = `http://127.0.0.1:${started.port}/${query}`;
  }

  const cdpPort = 9400 + Math.floor(Math.random() * 550);
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-cover-'));
  const chromeArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--hide-scrollbars',
    '--mute-audio',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    `--window-size=${spec.width},${spec.height}`,
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ];

  const chrome = spawn(chromeBin, chromeArgs, { stdio: 'ignore' });
  let cdp: Awaited<ReturnType<typeof createCdpClient>> | null = null;
  const hardTimeout = setTimeout(() => {
    try {
      chrome.kill('SIGKILL');
    } catch {
      // ignore
    }
  }, CAPTURE_TIMEOUT_MS);

  try {
    const wsUrl = await waitForCdpWs(cdpPort);
    cdp = await createCdpClient(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.setExtraHTTPHeaders', { headers: extraHeaders });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: spec.width,
      height: spec.height,
      deviceScaleFactor: spec.deviceScaleFactor,
      mobile: false,
    });

    const loadPromise = cdp.waitForEvent('Page.loadEventFired', 10_000);
    await cdp.send('Page.navigate', { url: targetUrl });
    await loadPromise;

    if (project.kind === 'promo') {
      for (let i = 0; i < 45; i++) {
        const ready = await cdp.send('Runtime.evaluate', {
          expression: 'Boolean(window.__stageReady)',
          returnByValue: true,
        });
        if (ready?.result?.value === true) break;
        await new Promise((r) => setTimeout(r, 120));
      }
      await cdp.send('Runtime.evaluate', {
        expression: `window.__setPromoMode && window.__setPromoMode('video'); window.__renderAt && window.__renderAt(1.6);`,
        awaitPromise: false,
      });
    }

    // Wait for fonts, charts, canvases, and initial API responses to settle
    await cdp.send('Runtime.evaluate', {
      expression: 'document.fonts ? document.fonts.ready.then(() => true).catch(() => true) : true',
      awaitPromise: true,
    });
    await new Promise((r) => setTimeout(r, spec.settleMs));

    // Advance 2 animation frames so Three.js / Canvas / ECharts flush latest pixels
    await cdp.send('Runtime.evaluate', {
      expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
      awaitPromise: true,
    });

    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 86,
      fromSurface: true,
      clip: {
        x: 0,
        y: 0,
        width: spec.width,
        height: spec.height,
        scale: spec.clipScale,
      },
    });
    const buffer = Buffer.from(shot.data, 'base64');
    if (buffer.length < 256) {
      throw new Error('Captured cover screenshot buffer is unexpectedly small');
    }

    const coverPath = getProjectCoverFilePath(project);
    fs.mkdirSync(path.dirname(coverPath), { recursive: true });
    const tmpPath = `${coverPath}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, coverPath);

    const stat = fs.statSync(coverPath);
    const url = buildProjectCoverUrl(project.appId, Math.floor(stat.mtimeMs));
    try {
      await miniprogramDB.updateMiniprogram(project.appId, { coverUrl: url });
    } catch {
      // Non-fatal if DB isn't initialized in standalone test
    }

    logger.info(
      `[cover-capture] Captured cover for ${project.appId} (${project.kind}, ${(buffer.length / 1024).toFixed(1)} KB)`,
    );

    return {
      filePath: coverPath,
      url,
      width: Math.round(spec.width * spec.clipScale * spec.deviceScaleFactor),
      height: Math.round(spec.height * spec.clipScale * spec.deviceScaleFactor),
      size: buffer.length,
    };
  } finally {
    clearTimeout(hardTimeout);
    try {
      cdp?.ws.close();
    } catch {
      // ignore
    }
    try {
      chrome.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (chrome.exitCode === null) chrome.kill('SIGKILL');
      } catch {
        // ignore
      }
      try {
        fs.rmSync(userDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }, 500);
    if (staticServer) {
      await new Promise<void>((resolve) => staticServer!.close(() => resolve()));
    }
  }
}

// ============ Singleton Serial Background Queue ============

interface QueueEntry {
  appId: string;
  force: boolean;
  reason: string;
}

const pendingQueue: QueueEntry[] = [];
const queuedAppIds = new Map<string, QueueEntry>();
const failedCooldowns = new Map<string, number>();
let activeAppId: string | null = null;
let workerRunning = false;

async function drainCoverCaptureQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (pendingQueue.length > 0) {
      const next = pendingQueue.shift()!;
      queuedAppIds.delete(next.appId);
      activeAppId = next.appId;
      try {
        const project = await miniprogramDB.getMiniprogramByAppId(next.appId);
        if (!project) continue;
        if (!next.force && resolveProjectCoverMeta(project)) {
          continue;
        }
        const res = await captureProjectCover(project);
        if (res) {
          failedCooldowns.delete(next.appId);
        } else {
          failedCooldowns.set(next.appId, Date.now());
        }
      } catch (err: any) {
        failedCooldowns.set(next.appId, Date.now());
        logger.warn(
          `[cover-capture] Failed for ${next.appId} (${next.reason}): ${err?.message || err}`,
        );
      } finally {
        activeAppId = null;
      }
    }
  } finally {
    workerRunning = false;
  }
}

export function scheduleProjectCoverCapture(
  appId: string,
  options: { force?: boolean; reason?: string } = {},
): boolean {
  if (!appId) return false;
  // Avoid spawning Chrome automatically during unit tests
  if (process.env.VITEST && process.env.CHATCLAW_ENABLE_COVER_CAPTURE_IN_TEST !== '1') {
    return false;
  }
  const force = Boolean(options.force);
  const reason = options.reason || 'auto';

  if (!force) {
    const lastFail = failedCooldowns.get(appId);
    if (lastFail && Date.now() - lastFail < FAILURE_COOLDOWN_MS) {
      return false;
    }
    if (activeAppId === appId) return false;
  }

  const existing = queuedAppIds.get(appId);
  if (existing) {
    if (force) existing.force = true;
    return true;
  }

  const entry: QueueEntry = { appId, force, reason };
  queuedAppIds.set(appId, entry);
  pendingQueue.push(entry);
  void drainCoverCaptureQueue();
  return true;
}
