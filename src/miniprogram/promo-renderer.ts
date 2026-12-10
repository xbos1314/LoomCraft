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

function createCdpClient(wsUrl: string): Promise<{
  ws: WebSocket;
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { maxPayload: 64 * 1024 * 1024 });
    let nextId = 1;
    const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; method: string }>();
    ws.on('open', () => {
      const send = (method: string, params: Record<string, unknown> = {}) =>
        new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { res, rej, method });
          ws.send(JSON.stringify({ id, method, params }));
        });
      resolve({ ws, send });
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) entry.rej(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.res(msg.result);
      }
    });
    ws.on('error', reject);
  });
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

  let cdp: { ws: WebSocket; send: (m: string, p?: Record<string, unknown>) => Promise<any> } | null = null;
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

export async function renderPromoVideo(
  project: Miniprogram,
  options: { fps?: number; maxDurationSec?: number } = {},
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

  let cdp: { ws: WebSocket; send: (m: string, p?: Record<string, unknown>) => Promise<any> } | null = null;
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
    const maxDur = options.maxDurationSec ?? 45;
    const durationSec = Math.max(4, Math.min(maxDur, Number(rawMeta.duration || 18)));
    const fps = Math.max(15, Math.min(30, Number(options.fps || rawMeta.fps || 24)));
    const totalFrames = Math.round(durationSec * fps);

    writeProceduralAmbientWav(wavPath, durationSec);

    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-y',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-r', String(fps),
        '-i', '-',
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
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );

    let ffmpegErr = '';
    ffmpeg.stderr.on('data', (chunk) => {
      ffmpegErr += chunk.toString();
    });

    for (let frame = 0; frame < totalFrames; frame++) {
      const t = frame / fps;
      await cdp.send('Runtime.evaluate', {
        expression: `window.__renderAt && window.__renderAt(${t.toFixed(4)})`,
        awaitPromise: false,
      });
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 90,
        fromSurface: true,
      });
      const buf = Buffer.from(shot.data, 'base64');
      if (!ffmpeg.stdin.write(buf)) {
        await new Promise<void>((r) => ffmpeg.stdin.once('drain', () => r()));
      }
    }

    ffmpeg.stdin.end();
    const exitCode = await new Promise<number | null>((resolve) => ffmpeg.on('close', resolve));
    if (exitCode !== 0 || !fs.existsSync(mp4Path)) {
      logger.error(`renderPromoVideo ffmpeg failed: ${ffmpegErr.slice(-1000)}`);
      throw new Error(`FFmpeg 渲染失败（exit=${exitCode}）`);
    }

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
    try { cdp?.ws?.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}
