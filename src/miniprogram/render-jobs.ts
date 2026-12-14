import { randomUUID } from 'node:crypto';
import { logger } from '../util/logger.js';
import type { PromoRenderProgress } from './promo-renderer.js';

/**
 * 服务端渲染是分钟级任务（一条 45 秒 1080p 宣传片要逐帧驱动无头 Chrome，
 * 实测 140 秒上下）。把它塞在一个同步 HTTP 请求里，任何中间层——nginx 的
 * proxy_read_timeout、浏览器、负载均衡——都可能先于任务结束把连接掐掉：
 * 前端看到 504 以为失败，后端其实还在跑，成品稍后才落盘。
 *
 * 所以渲染改成「登记一个进程内任务 → 立刻返回 job_id → 前端轮询进度」。
 * 任务状态只活在进程内存里，服务重启后查不到这个 job_id；调用方据此如实
 * 告诉用户「渲染被中断」，而不是凭空恢复或假装还在跑。
 */
export type PromoRenderJobKind = 'video' | 'poster';
export type PromoRenderJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type PromoRenderJobStage = 'queued' | PromoRenderProgress['stage'] | 'done';

export interface PromoRenderJobSnapshot {
  jobId: string;
  appId: string;
  kind: PromoRenderJobKind;
  status: PromoRenderJobStatus;
  stage: PromoRenderJobStage;
  doneFrames: number;
  totalFrames: number;
  fps: number;
  durationSec: number;
  /** 0~1，前端直接拿它画进度条 */
  percent: number;
  /** 排在当前任务前面的任务数，0 表示正在渲染 */
  queuePosition: number;
  elapsedMs: number;
  /** 按当前速率推算的剩余秒数，样本不足时为 null */
  etaSec: number | null;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  error: string | null;
}

export interface PromoRenderJobContext {
  /** 逐帧进度回调；任务已被放弃时忽略即可 */
  report: (progress: PromoRenderProgress) => void;
}

interface RenderJobRecord {
  snapshot: PromoRenderJobSnapshot;
  /** 任务开始计时（含排队），用于 elapsed 与 ETA */
  queuedAt: number;
  startedAtMs: number | null;
  /** 任务完成后的保留时间，过期就从内存里清掉 */
  expiresAt: number | null;
}

/** 一台机器同时跑两条 1080p 渲染只会互相拖慢，排成单通道。 */
const MAX_CONCURRENT_RENDER_JOBS = 1;
/** 结束后保留 30 分钟，够前端刷新页面把结果读回来。 */
const FINISHED_JOB_TTL_MS = 30 * 60 * 1000;

const jobs = new Map<string, RenderJobRecord>();
/** appId → 该工程当前未结束的任务 */
const activeJobByApp = new Map<string, string>();
/** 任务实现体不进 snapshot，避免把函数和 buffer 之类的对象泄露给调用方。 */
const renderExecutors = new Map<string, (ctx: PromoRenderJobContext) => Promise<void>>();
const queue: string[] = [];
let runningCount = 0;

function pruneExpired(now: number): void {
  for (const [jobId, record] of jobs) {
    if (record.expiresAt !== null && record.expiresAt <= now) {
      jobs.delete(jobId);
    }
  }
}

function snapshotOf(record: RenderJobRecord): PromoRenderJobSnapshot {
  const s = record.snapshot;
  const elapsedMs = (s.finishedAt ?? Date.now()) - record.queuedAt;
  const percent = s.totalFrames > 0
    ? Math.min(1, Math.max(0, s.doneFrames / s.totalFrames))
    : s.status === 'succeeded' ? 1 : 0;
  let etaSec: number | null = null;
  if (s.status === 'running' && record.startedAtMs !== null && s.doneFrames > 0) {
    const runningMs = Date.now() - record.startedAtMs;
    const perFrame = runningMs / s.doneFrames;
    etaSec = Math.max(0, Math.round((perFrame * (s.totalFrames - s.doneFrames)) / 1000));
  }
  return {
    ...s,
    percent,
    queuePosition: s.status === 'queued' ? Math.max(0, queue.indexOf(s.jobId)) : 0,
    elapsedMs,
    etaSec,
  };
}

export function getPromoRenderJob(jobId: string): PromoRenderJobSnapshot | null {
  pruneExpired(Date.now());
  const record = jobs.get(jobId);
  return record ? snapshotOf(record) : null;
}

/** 该工程当前是否有未结束的渲染任务（前端刷新页面后靠它接上进度）。 */
export function getActivePromoRenderJob(appId: string): PromoRenderJobSnapshot | null {
  pruneExpired(Date.now());
  const jobId = activeJobByApp.get(appId);
  if (!jobId) return null;
  const record = jobs.get(jobId);
  return record ? snapshotOf(record) : null;
}

function pumpQueue(): void {
  while (runningCount < MAX_CONCURRENT_RENDER_JOBS && queue.length > 0) {
    const jobId = queue.shift()!;
    const record = jobs.get(jobId);
    if (!record || record.snapshot.status !== 'queued') continue;
    runningCount += 1;
    void runJob(jobId, record);
  }
}

async function runJob(jobId: string, record: RenderJobRecord): Promise<void> {
  const { snapshot } = record;
  record.startedAtMs = Date.now();
  snapshot.status = 'running';
  snapshot.stage = 'prepare';
  snapshot.updatedAt = record.startedAtMs;
  try {
    await renderExecutors.get(jobId)!({
      report: (progress) => {
        const current = jobs.get(jobId);
        if (!current || current.snapshot.status !== 'running') return;
        current.snapshot.stage = progress.stage;
        current.snapshot.doneFrames = progress.done;
        current.snapshot.totalFrames = progress.total;
        current.snapshot.fps = progress.fps;
        current.snapshot.durationSec = progress.durationSec;
        current.snapshot.updatedAt = Date.now();
      },
    });
    const finishedAt = Date.now();
    snapshot.status = 'succeeded';
    snapshot.stage = 'done';
    snapshot.doneFrames = snapshot.totalFrames || snapshot.doneFrames;
    snapshot.finishedAt = finishedAt;
    snapshot.updatedAt = finishedAt;
  } catch (err: unknown) {
    const finishedAt = Date.now();
    snapshot.status = 'failed';
    snapshot.stage = 'done';
    snapshot.error = err instanceof Error ? err.message : String(err);
    snapshot.finishedAt = finishedAt;
    snapshot.updatedAt = finishedAt;
    logger.error(`promo render job ${jobId} (${snapshot.kind}, ${snapshot.appId}) failed: ${snapshot.error}`);
  } finally {
    runningCount -= 1;
    if (activeJobByApp.get(snapshot.appId) === jobId) activeJobByApp.delete(snapshot.appId);
    record.expiresAt = Date.now() + FINISHED_JOB_TTL_MS;
    renderExecutors.delete(jobId);
    pumpQueue();
  }
}

export interface StartPromoRenderJobResult {
  /** false 表示该工程已有任务在跑，返回的是既有的那个 */
  created: boolean;
  job: PromoRenderJobSnapshot;
}

export function startPromoRenderJob(params: {
  appId: string;
  kind: PromoRenderJobKind;
  run: (ctx: PromoRenderJobContext) => Promise<void>;
}): StartPromoRenderJobResult {
  const existing = getActivePromoRenderJob(params.appId);
  if (existing) return { created: false, job: existing };

  const now = Date.now();
  const jobId = `prj_${randomUUID()}`;
  const record: RenderJobRecord = {
    snapshot: {
      jobId,
      appId: params.appId,
      kind: params.kind,
      status: 'queued',
      stage: 'queued',
      doneFrames: 0,
      totalFrames: 0,
      fps: 0,
      durationSec: 0,
      percent: 0,
      queuePosition: 0,
      elapsedMs: 0,
      etaSec: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      error: null,
    },
    queuedAt: now,
    startedAtMs: null,
    expiresAt: null,
  };
  jobs.set(jobId, record);
  renderExecutors.set(jobId, params.run);
  activeJobByApp.set(params.appId, jobId);
  queue.push(jobId);
  pumpQueue();
  return { created: true, job: snapshotOf(jobs.get(jobId)!) };
}

/** 仅供测试：清空内存状态。 */
export function __resetPromoRenderJobsForTest(): void {
  jobs.clear();
  activeJobByApp.clear();
  renderExecutors.clear();
  queue.length = 0;
  runningCount = 0;
}
