import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import type { Miniprogram } from '../db/miniprograms.js';
import { resolvePublishedDistDir } from './releases.js';
import { logger } from '../util/logger.js';

export interface PromoRenderOutput {
  buffer: Buffer;
  fileName: string;
  contentType: string;
  width: number;
  height: number;
  durationSec?: number;
}

/**
 * 逐帧截图进度。调用方据此把长任务做成可观测的异步任务，
 * 而不是让一次 HTTP 请求在那里干等几分钟。
 */
export interface PromoRenderProgress {
  stage: 'prepare' | 'capture' | 'encode';
  done: number;
  total: number;
  fps: number;
  durationSec: number;
  elapsedMs: number;
}

/**
 * 单条宣传片的时长上下限。帧数 = 时长 × 帧率，直接决定渲染耗时：
 * 30fps 下每帧实测约 100ms，所以 120 秒 ≈ 3600 帧 ≈ 6 分钟。
 * 上限不是"产品口味"，而是单次任务的耗时护栏——异步任务可以慢慢跑，
 * 但同一条机器上只跑一条渲染时，六分钟已经是能接受的上限。
 */
export const PROMO_RENDER_MIN_DURATION_SEC = 4;
export const PROMO_RENDER_MAX_DURATION_SEC = 120;

/**
 * 逐帧截图的 JPEG 质量。90 与 88 的成片肉眼无差，
 * 但每帧的编码开销低一点，1350 帧累积起来就是几十秒。
 */
const PROMO_FRAME_JPEG_QUALITY = 88;

export type PromoRenderAssetKind = 'video' | 'poster';

export interface PromoRenderAssetMeta {
  kind: PromoRenderAssetKind;
  fileName: string;
  relPath: string;
  contentType: string;
  fileSize: number;
  width: number;
  height: number;
  durationSec?: number;
  renderedAt: number;
  renderedBy: string;
}

export interface PromoRendersManifest {
  video: PromoRenderAssetMeta | null;
  poster: PromoRenderAssetMeta | null;
}

const PROMO_ASSET_FILENAMES: Record<PromoRenderAssetKind, string> = {
  video: 'promo.mp4',
  poster: 'poster.png',
};

const PROMO_ASSET_CONTENT_TYPES: Record<PromoRenderAssetKind, string> = {
  video: 'video/mp4',
  poster: 'image/png',
};

export function getPromoRendersDir(project: Miniprogram): string {
  return path.join(project.rootDir, 'renders');
}

function getPromoManifestPath(project: Miniprogram): string {
  return path.join(getPromoRendersDir(project), 'manifest.json');
}

function normalizeAssetMeta(
  project: Miniprogram,
  kind: PromoRenderAssetKind,
  raw: Partial<PromoRenderAssetMeta> | null | undefined,
): PromoRenderAssetMeta | null {
  const rendersDir = getPromoRendersDir(project);
  const relPath = PROMO_ASSET_FILENAMES[kind];
  const fullPath = path.join(rendersDir, relPath);
  if (!fs.existsSync(fullPath)) return null;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }
  const stem = safeFileStem(project.name, project.appId);
  const defaultFileName = kind === 'video' ? `${stem}-promo.mp4` : `${stem}-poster.png`;
  return {
    kind,
    fileName: String(raw?.fileName || defaultFileName),
    relPath,
    contentType: String(raw?.contentType || PROMO_ASSET_CONTENT_TYPES[kind]),
    fileSize: stat.size,
    width: Number(raw?.width || (kind === 'video' ? 1920 : 1080)),
    height: Number(raw?.height || (kind === 'video' ? 1080 : 1920)),
    durationSec: kind === 'video' && raw?.durationSec ? Number(raw.durationSec) : undefined,
    renderedAt: Number(raw?.renderedAt || Math.floor(stat.mtimeMs)),
    renderedBy: String(raw?.renderedBy || project.accountId || ''),
  };
}

export function readPromoRendersManifest(project: Miniprogram): PromoRendersManifest {
  const manifestPath = getPromoManifestPath(project);
  let parsed: Record<string, any> = {};
  if (fs.existsSync(manifestPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (raw && typeof raw === 'object') parsed = raw;
    } catch {
      parsed = {};
    }
  }
  return {
    video: normalizeAssetMeta(project, 'video', parsed.video),
    poster: normalizeAssetMeta(project, 'poster', parsed.poster),
  };
}

function writePromoRendersManifest(project: Miniprogram, manifest: PromoRendersManifest): void {
  const rendersDir = getPromoRendersDir(project);
  fs.mkdirSync(rendersDir, { recursive: true });
  fs.writeFileSync(getPromoManifestPath(project), JSON.stringify(manifest, null, 2), 'utf8');
}

export function savePromoRenderAsset(
  project: Miniprogram,
  kind: PromoRenderAssetKind,
  rendered: PromoRenderOutput,
  renderedBy: string,
): PromoRenderAssetMeta {
  const rendersDir = getPromoRendersDir(project);
  fs.mkdirSync(rendersDir, { recursive: true });
  const relPath = PROMO_ASSET_FILENAMES[kind];
  const targetPath = path.join(rendersDir, relPath);
  const tmpPath = `${targetPath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, rendered.buffer);
  fs.renameSync(tmpPath, targetPath);

  const meta: PromoRenderAssetMeta = {
    kind,
    fileName: rendered.fileName,
    relPath,
    contentType: rendered.contentType || PROMO_ASSET_CONTENT_TYPES[kind],
    fileSize: rendered.buffer.length,
    width: rendered.width,
    height: rendered.height,
    durationSec: rendered.durationSec,
    renderedAt: Date.now(),
    renderedBy,
  };
  const current = readPromoRendersManifest(project);
  current[kind] = meta;
  writePromoRendersManifest(project, current);
  return meta;
}

export function resolvePromoRenderAssetFile(
  project: Miniprogram,
  kind: PromoRenderAssetKind,
): { meta: PromoRenderAssetMeta; filePath: string } | null {
  const manifest = readPromoRendersManifest(project);
  const meta = manifest[kind];
  if (!meta) return null;
  const filePath = path.join(getPromoRendersDir(project), meta.relPath);
  if (!fs.existsSync(filePath)) return null;
  return { meta, filePath };
}

export function deletePromoRenderAsset(
  project: Miniprogram,
  kind: PromoRenderAssetKind,
): boolean {
  const filePath = path.join(getPromoRendersDir(project), PROMO_ASSET_FILENAMES[kind]);
  let existed = false;
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
    existed = true;
  }
  const current = readPromoRendersManifest(project);
  if (current[kind]) {
    current[kind] = null;
    existed = true;
  }
  if (fs.existsSync(getPromoManifestPath(project))) {
    writePromoRendersManifest(project, current);
  }
  return existed;
}

const DEFAULT_CHROME_CANDIDATES = [
  process.env.CHROME_BIN || '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function resolveChromeBin(): string {
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未检测到本地 Chrome/Chromium，无法执行服务端视频或海报渲染（可通过 CHROME_BIN 指定路径）');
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
      const target = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()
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
        reject(new Error('Failed to bind ephemeral promo render server'));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

async function waitForCdpWs(port: number, timeoutMs = 15000): Promise<string> {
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
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('等待 Headless Chrome CDP 端口超时');
}

/**
 * 逐帧截图的成本几乎全是"每帧一次往返"，而不是编码。
 *
 * 实测 1080p、JPEG q88 单帧 `Page.captureScreenshot` 要 55~85ms（长尾到 300ms）；
 * 把质量从 88 降到 70 只省 0.1ms，分辨率降到 480x270 仍要 45ms，说明开销是固定的一轮
 * 「强制合成 → 读回 → base64」。改用 `Page.startScreencast` 让 Chrome 在画面变化时主动
 * 推帧，同一帧只要 21~31ms，且推来的字节与 `captureScreenshot` 逐字节一致（PSNR = inf）。
 *
 * 代价是持续 ack：不 ack Chrome 就不再推帧，所以取帧必须「等到新帧 + 立刻 ack」，
 * 并且要能超时兜底——画面真的没变化时复用上一帧，保证输出帧数恒定、时间轴不塌。
 */
interface ScreencastGrabber {
  next: (timeoutMs: number) => Promise<Buffer | null>;
  stop: () => Promise<void>;
}

/**
 * 前若干帧用来判断当前进程有没有被系统当后台任务节流。
 *
 * 正常 22~27ms/帧；被节流时 120ms 以上（launchd 起服务实测 307ms）。只有确认变慢
 * 才启用 keep-awake —— 它在正常环境下反而有害：实测同一条片子 62 秒变 826 秒，
 * 所以不能无条件打开。
 */
const PROMO_THROTTLE_PROBE_FRAMES = 30;
const PROMO_THROTTLE_PROBE_SLOW_MS = 60;

/**
 * 单帧等待上限。正常一帧 22ms 就会推过来，这里留二十倍余量；
 * 只有画面真的没有变化（Chrome 不再推帧）才会走超时，复用上一帧把时间轴补上。
 */
const PROMO_SCREENCAST_FRAME_TIMEOUT_MS = 500;

/**
 * 连续两次等不到新帧后，改用这个更短的等待。
 *
 * 画面真的静止时（一张图定格几秒）Chrome 不会再推帧，每帧都干等 500ms 会把
 * 76 秒的片子拖到 19 分钟。缩短到 120ms 仍然是正常帧间隔（约 22ms）的五倍多，
 * 足够覆盖偶发的延迟合成；万一真的漏掉一帧，它会在下一次等待里被立刻取走，
 * 不会丢画面。
 */
const PROMO_SCREENCAST_IDLE_TIMEOUT_MS = 120;

// 导出只为单测：screencast 的 ack 流控很容易被"顺手优化"成只在消费时 ack，
// 那会让 Chrome 停推、成片从某一帧起冻结，且每帧还要空等一个超时。
export async function startScreencast(
  cdp: {
    send: (method: string, params?: Record<string, unknown>) => Promise<any>;
    on: (method: string, handler: (params: any) => void) => void;
  },
  width: number,
  height: number,
  quality: number,
): Promise<ScreencastGrabber> {
  const waiters: Array<(frame: any) => void> = [];
  cdp.on('Page.screencastFrame', (frame: any) => {
    // 必须无条件 ack：screencast 是「确认了才继续推」的流控流。只在被消费时 ack，
    // 会让 Chrome 在一次等待超时之后就彻底停推——此后每一帧都只能复用旧画面，
    // 成片从那一刻起冻结，而且每帧还要空等一个超时。
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    const waiter = waiters.shift();
    if (waiter) waiter(frame);
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality,
    maxWidth: width,
    maxHeight: height,
    everyNthFrame: 1,
  });
  return {
    async next(timeoutMs: number): Promise<Buffer | null> {
      const frame = await new Promise<any>((resolve) => {
        let settled = false;
        let timer: NodeJS.Timeout;
        const settle = (value: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // 超时后必须把自己从队列里摘掉：否则下一帧会唤醒一个已经 resolve 的
          // waiter，这一帧既没人消费也没人 ack，等于白丢一帧。
          const idx = waiters.indexOf(settle);
          if (idx >= 0) waiters.splice(idx, 1);
          resolve(value);
        };
        waiters.push(settle);
        timer = setTimeout(() => settle(null), timeoutMs);
      });
      if (!frame) return null;
      return Buffer.from(frame.data, 'base64');
    },
    async stop() {
      try {
        await cdp.send('Page.stopScreencast');
      } catch {}
    },
  };
}

function createCdpClient(wsUrl: string): Promise<{
  ws: WebSocket;
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  on: (method: string, handler: (params: any) => void) => void;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { maxPayload: 64 * 1024 * 1024 });
    let nextId = 1;
    const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; method: string }>();
    const listeners = new Map<string, Array<(params: any) => void>>();
    ws.on('open', () => {
      const send = (method: string, params: Record<string, unknown> = {}) =>
        new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { res, rej, method });
          ws.send(JSON.stringify({ id, method, params }));
        });
      const on = (method: string, handler: (params: any) => void) => {
        const arr = listeners.get(method) || [];
        arr.push(handler);
        listeners.set(method, arr);
      };
      resolve({ ws, send, on });
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) entry.rej(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.res(msg.result);
      } else if (msg.method) {
        // 事件（如 Page.screencastFrame）没有 id，交给订阅方处理
        for (const fn of listeners.get(msg.method) || []) fn(msg.params);
      }
    });
    ws.on('error', reject);
  });
}

/**
 * `optimizeForSpeed` 让 Chrome 用更快的 JPEG 编码路径（牺牲一点体积换吞吐），
 * 逐帧截图时每帧都省。老版本 Chrome 不认识这个参数会直接报错，所以只探测一次：
 * 失败后整进程退回默认编码，不在每帧上重复试错。
 */
let captureOptimizeForSpeedSupported = true;

async function captureJpegFrame(
  cdp: { send: (method: string, params?: Record<string, unknown>) => Promise<any> },
  quality: number,
): Promise<Buffer> {
  if (captureOptimizeForSpeedSupported) {
    try {
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality,
        fromSurface: true,
        optimizeForSpeed: true,
      });
      return Buffer.from(shot.data, 'base64');
    } catch (err) {
      captureOptimizeForSpeedSupported = false;
      logger.warn(`Page.captureScreenshot 不支持 optimizeForSpeed，退回默认编码：${err}`);
    }
  }
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'jpeg',
    quality,
    fromSurface: true,
  });
  return Buffer.from(shot.data, 'base64');
}

/**
 * Generates a warm ambient keynote synth WAV in pure Node.js (zero external audio tools needed).
 */
function writeProceduralAmbientWav(outPath: string, durationSec: number): void {
  const sr = 44100;
  const numSamples = Math.max(sr, Math.round(sr * durationSec));
  const dataBytes = numSamples * 4;
  const buf = Buffer.alloc(44 + dataBytes);

  // RIFF/WAV header
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  const chords = [
    [130.81, 196.0, 246.94, 329.63],
    [110.0, 164.81, 220.0, 329.63],
    [87.31, 174.61, 220.0, 261.63],
    [98.0, 196.0, 246.94, 293.66],
  ];
  const twoPi = Math.PI * 2;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sr;
    let env = 1;
    if (t < 1.0) env = t;
    else if (t > durationSec - 1.5) env = Math.max(0, (durationSec - t) / 1.5);

    const chord = chords[Math.floor(t / 3.0) % chords.length];
    let l = 0;
    let r = 0;
    for (let n = 0; n < chord.length; n++) {
      const f = chord[n];
      const w = n === 0 ? 0.08 : 0.04;
      l += Math.sin(twoPi * f * t) * w;
      r += Math.sin(twoPi * f * 1.002 * t) * w;
    }
    const pulse = 0.85 + 0.15 * Math.sin(twoPi * 1.5 * t);
    const lv = Math.max(-1, Math.min(1, l * pulse * env));
    const rv = Math.max(-1, Math.min(1, r * pulse * env));
    buf.writeInt16LE(Math.round(lv * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(rv * 32767), 44 + i * 4 + 2);
  }
  fs.writeFileSync(outPath, buf);
}

function safeFileStem(name: string, fallback: string): string {
  const cleaned = String(name || fallback)
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
    .slice(0, 48);
  return cleaned || fallback;
}

export async function renderPromoPoster(
  project: Miniprogram,
  options: { mode?: 'poster' | 'video'; timestamp?: number } = {},
): Promise<PromoRenderOutput> {
  const distDir = fs.existsSync(path.join(project.distDir, 'index.html'))
    ? project.distDir
    : resolvePublishedDistDir(project);
  const chromeBin = resolveChromeBin();
  const isPoster = options.mode !== 'video';
  const width = isPoster ? 1080 : 1920;
  const height = isPoster ? 1920 : 1080;

  const { server, port } = await startDistStaticServer(distDir);
  const cdpPort = 9300 + Math.floor(Math.random() * 450);
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-promo-poster-'));
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--hide-scrollbars',
      '--mute-audio',
      '--force-device-scale-factor=1',
      `--window-size=${width},${height}`,
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp: {
    ws: WebSocket;
    send: (m: string, p?: Record<string, unknown>) => Promise<any>;
    on: (m: string, h: (params: any) => void) => void;
  } | null = null;
  try {
    const wsUrl = await waitForCdpWs(cdpPort);
    cdp = await createCdpClient(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const url = `http://127.0.0.1:${port}/?export=1&mode=${isPoster ? 'poster' : 'video'}`;
    await cdp.send('Page.navigate', { url });

    for (let i = 0; i < 60; i++) {
      const ready = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.__stageReady)',
        returnByValue: true,
      });
      if (ready?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 120));
    }

    const t = Math.max(0, Number(options.timestamp || 0));
    await cdp.send('Runtime.evaluate', {
      expression: `window.__setPromoMode && window.__setPromoMode('${isPoster ? 'poster' : 'video'}'); window.__renderAt && window.__renderAt(${t.toFixed(3)});`,
      awaitPromise: false,
    });
    await new Promise((r) => setTimeout(r, 120));

    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    });
    const buffer = Buffer.from(shot.data, 'base64');
    const stem = safeFileStem(project.name, project.appId);
    return {
      buffer,
      fileName: `${stem}-${isPoster ? 'poster' : 'frame'}.png`,
      contentType: 'image/png',
      width,
      height,
    };
  } finally {
    try { cdp?.ws?.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * 渲染期间阻止系统把进程当成后台任务节流。
 *
 * launchd 起的服务长时间没有用户交互，macOS 会把它判定为后台进程：合并定时器、
 * 降低 CPU 调度优先级。逐帧截图依赖 Chrome 的 BeginFrame 节奏，一旦被合并，单帧
 * 从 22ms 掉到 200ms 以上——同一条 79 秒的片子，前台跑 73 秒，launchd 起跑 732 秒。
 * `caffeinate -u` 周期性声明「有用户活动」，让系统不进入这个状态；进程退出即失效。
 */
function startRenderKeepAwake(seconds: number): () => void {
  // 排障开关：置 0 可关掉，用来对照「系统节流」与「代码本身」的差别。
  if (process.platform !== 'darwin' || process.env.LOOMCRAFT_PROMO_KEEPAWAKE === '0') return () => {};
  try {
    const child = spawn('caffeinate', ['-d', '-i', '-u', '-t', String(Math.max(60, Math.ceil(seconds)))], {
      stdio: 'ignore',
    });
    child.on('error', () => {});
    return () => {
      try {
        child.kill('SIGKILL');
      } catch {}
    };
  } catch {
    return () => {};
  }
}

/**
 * 把进程移出「后台」调度优先级（PRIO_DARWIN_BG）。
 *
 * launchd 起的服务，以及任何被系统判定为后台工作的进程，都会落在 BG 优先级上：
 * 只在其他任务空闲时才拿到 CPU，Chrome 的合成帧因此被拖到 200ms 以上。用户点一次
 * 渲染是显式要求「现在就要结果」，这段时间把渲染链路拉出 BG 是合理的；子进程在
 * fork 时继承，所以先处理自身，再处理 Chrome 与 ffmpeg。
 */
function moveOutOfBackgroundPriority(pid: number): void {
  if (process.platform !== 'darwin' || process.env.LOOMCRAFT_PROMO_RAISE_QOS === '0') return;
  try {
    const child = spawn('taskpolicy', ['-B', '-p', String(pid)], { stdio: 'ignore' });
    child.on('error', () => {});
  } catch {}
}

export async function renderPromoVideo(
  project: Miniprogram,
  options: {
    fps?: number;
    maxDurationSec?: number;
    onProgress?: (progress: PromoRenderProgress) => void;
  } = {},
): Promise<PromoRenderOutput> {
  const distDir = fs.existsSync(path.join(project.distDir, 'index.html'))
    ? project.distDir
    : resolvePublishedDistDir(project);
  const chromeBin = resolveChromeBin();
  const width = 1920;
  const height = 1080;

  const { server, port } = await startDistStaticServer(distDir);
  const cdpPort = 9300 + Math.floor(Math.random() * 450);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-promo-video-'));
  const chromeUserDir = path.join(workDir, 'chrome');
  const wavPath = path.join(workDir, 'bgm.wav');
  const mp4Path = path.join(workDir, 'output.mp4');

  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--hide-scrollbars',
      '--mute-audio',
      '--disable-background-timer-throttling',
      '--force-device-scale-factor=1',
      `--window-size=${width},${height}`,
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${chromeUserDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp: {
    ws: WebSocket;
    send: (m: string, p?: Record<string, unknown>) => Promise<any>;
    on: (m: string, h: (params: any) => void) => void;
  } | null = null;
  let stopKeepAwake: (() => void) | null = null;
  try {
    const wsUrl = await waitForCdpWs(cdpPort);
    cdp = await createCdpClient(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/?export=1&mode=video` });

    for (let i = 0; i < 80; i++) {
      const ready = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.__stageReady)',
        returnByValue: true,
      });
      if (ready?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 120));
    }

    const metaEval = await cdp.send('Runtime.evaluate', {
      expression: 'window.__promoMeta || { duration: 18, fps: 30 }',
      returnByValue: true,
    });
    const rawMeta = metaEval?.result?.value || {};
    const maxDur = options.maxDurationSec ?? PROMO_RENDER_MAX_DURATION_SEC;
    const requestedDur = Number(rawMeta.duration || 18);
    // 超长分镜以前会被静默截断：作者拿到一条 45 秒的片子，后 34 秒内容凭空消失，
    // 还查不出原因（昆明那条 79.4 秒的分镜就是这么丢的尾巴）。宁可直接报错。
    if (Number.isFinite(requestedDur) && requestedDur > maxDur) {
      throw new Error(
        `分镜声明的时长是 ${requestedDur} 秒，超过单条宣传片 ${maxDur} 秒的渲染上限，` +
          `继续渲染只会截掉后 ${requestedDur - maxDur} 秒的内容。请压缩 data/storyboard.json 的时间轴后重试。`,
      );
    }
    const durationSec = Math.max(
      PROMO_RENDER_MIN_DURATION_SEC,
      Math.min(maxDur, Number.isFinite(requestedDur) ? requestedDur : 18),
    );
    const fps = Math.max(15, Math.min(30, Number(options.fps || rawMeta.fps || 24)));
    const totalFrames = Math.round(durationSec * fps);
    const startedAt = Date.now();
    const reportProgress = (stage: PromoRenderProgress['stage'], done: number) => {
      options.onProgress?.({
        stage,
        done,
        total: totalFrames,
        fps,
        durationSec,
        elapsedMs: Date.now() - startedAt,
      });
    };
    reportProgress('prepare', 0);
    // 提前把整个渲染窗口的「保持唤醒」开出来，结束时立刻撤销。
    // 先不启用 keep-awake：等探测出确实被节流再说（见 PROMO_THROTTLE_PROBE_*）。
    let probeWindow = Math.min(totalFrames, PROMO_THROTTLE_PROBE_FRAMES);
    let probeArrived = 0;
    let probeElapsedMs = 0;
    const progressEvery = Math.max(1, Math.round(totalFrames / 40));

    writeProceduralAmbientWav(wavPath, durationSec);

    /**
     * 截帧与编码必须分开跑，不能一边截图一边往 ffmpeg 的 stdin 灌。
     *
     * 实测：单跑 screencast 是 22ms/帧（2382 帧 53 秒，零超时）；接上实时管道后
     * 变成 250ms/帧，其中大半是 ffmpeg 抢走 8 个核后 Chrome 合成跟不上，我们只能
     * 等超时。先落盘再编码把两者解耦：截帧阶段 Chrome 独占 CPU，编码阶段 ffmpeg
     * 独占 CPU，79 秒的片子 53 + 8 ≈ 61 秒，而原来要 385 秒。
     * 代价是中间产生一份 409MB 的 JPEG 序列，落在渲染任务的临时目录里，结束即删。
     */
    const framesDir = path.join(workDir, 'frames');
    fs.mkdirSync(framesDir, { recursive: true });
    const framePath = (index: number) => path.join(framesDir, `${String(index).padStart(6, '0')}.jpg`);

    // 一帧 1080p JPEG 实测约 170~280KB，按 200KB 估：79 秒的片子约 470MB。
    // 空间不够要在这里就说清楚，否则写到一半 ENOSPC 只会留下半条片子。
    const neededBytes = totalFrames * 200 * 1024;
    try {
      const stat = fs.statfsSync(workDir);
      const freeBytes = Number(stat.bavail) * Number(stat.bsize);
      if (freeBytes > 0 && freeBytes < neededBytes) {
        throw new Error(
          `本次渲染需要约 ${(neededBytes / 1024 / 1024).toFixed(0)}MB 临时磁盘空间，` +
            `当前可用 ${(freeBytes / 1024 / 1024).toFixed(0)}MB。请清理磁盘后重试。`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('临时磁盘空间')) throw err;
    }

    // 优先用 screencast（Chrome 主动推帧），启动失败则整条任务退回逐帧截图，
    // 而不是每帧都试一次：一次失败会让所有帧都付探测代价。
    let grabber: ScreencastGrabber | null = null;
    try {
      grabber = await startScreencast(cdp, width, height, PROMO_FRAME_JPEG_QUALITY);
    } catch (err) {
      logger.warn(`Page.startScreencast 不可用，回退逐帧截图：${err}`);
    }

    let lastFrame: Buffer | null = null;
    let reusedFrames = 0;
    const captureStartedAt = Date.now();
    // 同一份代码在不同环境里能差一个数量级：headless Chrome 落到软件光栅化
    // （拿不到 GPU）或者进程被系统按后台任务降优先级时，单帧会从 22ms 涨到 200ms 以上。
    // 把后端和实测帧耗时记进日志，下次对比不必再靠猜。
    const glBackend = await cdp
      .send('Runtime.evaluate', {
        expression:
          "(()=>{const c=document.createElement('canvas');const g=c.getContext('webgl2')||c.getContext('webgl');" +
          "if(!g)return 'no-webgl';const d=g.getExtension('WEBGL_debug_renderer_info');" +
          "return d?g.getParameter(d.UNMASKED_RENDERER_WEBGL):'webgl-unknown'})()",
        returnByValue: true,
      })
      .then((r: any) => String(r?.result?.value || 'unknown'))
      .catch(() => 'unknown');
    let consecutiveReuses = 0;
    for (let frame = 0; frame < totalFrames; frame++) {
      const t = frame / fps;
      const frameStartedAt = Date.now();
      await cdp.send('Runtime.evaluate', {
        expression: `window.__renderAt && window.__renderAt(${t.toFixed(4)})`,
        awaitPromise: false,
      });
      let buf: Buffer | null;
      let reused = false;
      if (grabber) {
        // 首帧给更长的等待：页面要完成第一次合成，超时会直接拿不到任何可复用画面。
        // 之后如果画面连续静止，就切到更短的等待，避免每帧空耗一个 500ms 超时。
        const waitMs =
          frame === 0
            ? 4000
            : consecutiveReuses >= 2
              ? PROMO_SCREENCAST_IDLE_TIMEOUT_MS
              : PROMO_SCREENCAST_FRAME_TIMEOUT_MS;
        buf = await grabber.next(waitMs);
        if (!buf) {
          reused = true;
          consecutiveReuses += 1;
          reusedFrames += 1;
          buf = lastFrame;
        } else {
          consecutiveReuses = 0;
        }
      } else {
        buf = await captureJpegFrame(cdp, PROMO_FRAME_JPEG_QUALITY);
      }
      if (!buf) throw new Error('没有取到任何画面帧，无法开始编码');
      lastFrame = buf;
      fs.writeFileSync(framePath(frame), buf);
      // 节流判定只统计「真的推过来」的帧：静止画面本来就要等超时，把它算进去
      // 会把静态分镜误判成系统节流，然后白开一遍 keep-awake。
      if (frame < probeWindow && !reused) {
        probeArrived += 1;
        probeElapsedMs += Date.now() - frameStartedAt;
        const enoughSamples = probeArrived >= Math.max(8, Math.ceil(probeWindow * 0.3));
        if (enoughSamples && probeElapsedMs / probeArrived > PROMO_THROTTLE_PROBE_SLOW_MS) {
          const avgMs = (probeElapsedMs / probeArrived).toFixed(1);
          logger.info(`渲染前 ${probeArrived} 帧平均 ${avgMs}ms，判定为被系统节流，启用 keep-awake 与优先级修正`);
          stopKeepAwake = startRenderKeepAwake(totalFrames * 0.4 + 120);
          moveOutOfBackgroundPriority(process.pid);
          if (typeof chrome.pid === 'number') moveOutOfBackgroundPriority(chrome.pid);
          probeWindow = 0;
        }
      }
      // 每帧都回调没必要，40 次左右的采样足以让前端画出连续的进度条
      if ((frame + 1) % progressEvery === 0 || frame + 1 === totalFrames) {
        reportProgress('capture', frame + 1);
      }
    }
    await grabber?.stop();
    if (reusedFrames > 0) {
      logger.info(
        `渲染 ${totalFrames} 帧，其中 ${reusedFrames} 帧画面未变化、复用上一帧（${(
          (reusedFrames / totalFrames) * 100
        ).toFixed(1)}%）`,
      );
    }

    reportProgress('encode', totalFrames);
    const encodeStartedAt = Date.now();

    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-y',
        '-framerate', String(fps),
        '-i', path.join(framesDir, '%06d.jpg'),
        '-i', wavPath,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '18',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        '-shortest',
        mp4Path,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    if (stopKeepAwake && typeof ffmpeg.pid === 'number') moveOutOfBackgroundPriority(ffmpeg.pid);

    let ffmpegErr = '';
    ffmpeg.stderr.on('data', (chunk) => {
      ffmpegErr += chunk.toString();
    });

    const exitCode = await new Promise<number | null>((resolve) => ffmpeg.on('close', resolve));
    if (exitCode !== 0 || !fs.existsSync(mp4Path)) {
      logger.error(`renderPromoVideo ffmpeg failed: ${ffmpegErr.slice(-1000)}`);
      throw new Error(`FFmpeg 渲染失败（exit=${exitCode}）`);
    }

    logger.info(
      `promo render ${project.appId}: ${totalFrames} 帧，截帧 ${(
        (captureStartedAt ? encodeStartedAt - captureStartedAt : 0) /
        1000 /
        totalFrames *
        1000
      ).toFixed(1)}ms/帧，模式=${grabber ? 'screencast' : 'captureScreenshot'}，GPU=${glBackend}，` +
        `复用 ${reusedFrames} 帧，编码 ${(Date.now() - encodeStartedAt) / 1000}s`,
    );

    const buffer = fs.readFileSync(mp4Path);
    const stem = safeFileStem(project.name, project.appId);
    return {
      buffer,
      fileName: `${stem}-promo.mp4`,
      contentType: 'video/mp4',
      width,
      height,
      durationSec,
    };
  } finally {
    try { stopKeepAwake?.(); } catch {}
    try { cdp?.ws?.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}
