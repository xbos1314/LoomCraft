import { beforeEach, describe, expect, it } from 'vitest';
import {
  __resetPromoRenderJobsForTest,
  getActivePromoRenderJob,
  getPromoRenderJob,
  startPromoRenderJob,
  type PromoRenderJobContext,
} from './render-jobs.js';

function deferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 让出事件循环，等后台任务把状态推进到下一步 */
function tick(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('渲染任务注册表', () => {
  beforeEach(() => {
    __resetPromoRenderJobsForTest();
  });

  it('先把任务登记成 queued，再进入 running，进度回调能推进 percent', async () => {
    const gate = deferred();
    const started = startPromoRenderJob({
      appId: 'app_1',
      kind: 'video',
      run: async ({ report }: PromoRenderJobContext) => {
        report({ stage: 'prepare', done: 0, total: 100, fps: 30, durationSec: 3, elapsedMs: 0 });
        report({ stage: 'capture', done: 25, total: 100, fps: 30, durationSec: 3, elapsedMs: 1000 });
        await gate.promise;
        report({ stage: 'capture', done: 100, total: 100, fps: 30, durationSec: 3, elapsedMs: 4000 });
      },
    });

    expect(started.created).toBe(true);
    expect(started.job.jobId.startsWith('prj_')).toBe(true);
    // 队列空闲时任务被立即唤醒，run() 会同步跑到第一个 await
    expect(started.job.status).toBe('running');

    await tick(10);
    const midway = getPromoRenderJob(started.job.jobId)!;
    // 单通道、队列空闲时任务同步开跑，这里已经能看到 25/100 的进度
    expect(midway.doneFrames).toBe(25);
    expect(midway.percent).toBeCloseTo(0.25, 5);
    expect(midway.etaSec).not.toBeNull();

    gate.resolve();
    await tick(10);
    const done = getPromoRenderJob(started.job.jobId)!;
    expect(done.status).toBe('succeeded');
    expect(done.stage).toBe('done');
    expect(done.percent).toBe(1);
    expect(done.etaSec).toBeNull();
    expect(getActivePromoRenderJob('app_1')).toBeNull();
  });

  it('同一工程重复点击复用已在跑的任务，不会并发起第二条', async () => {
    const gate = deferred();
    const first = startPromoRenderJob({
      appId: 'app_2',
      kind: 'video',
      run: () => gate.promise,
    });
    const second = startPromoRenderJob({
      appId: 'app_2',
      kind: 'video',
      run: () => gate.promise,
    });

    expect(second.created).toBe(false);
    expect(second.job.jobId).toBe(first.job.jobId);
    expect(getActivePromoRenderJob('app_2')!.jobId).toBe(first.job.jobId);

    gate.resolve();
    await tick(10);
    expect(getPromoRenderJob(first.job.jobId)!.status).toBe('succeeded');
  });

  it('第二个工程的任务排队等待，前一个结束后自动开跑', async () => {
    const firstGate = deferred();
    const runs: string[] = [];
    const first = startPromoRenderJob({
      appId: 'app_a',
      kind: 'video',
      run: async () => {
        runs.push('a');
        await firstGate.promise;
      },
    });
    const second = startPromoRenderJob({
      appId: 'app_b',
      kind: 'video',
      run: async () => {
        runs.push('b');
      },
    });

    expect(second.created).toBe(true);
    expect(second.job.status).toBe('queued');
    expect(second.job.queuePosition).toBe(0);
    expect(runs).toEqual(['a']);

    firstGate.resolve();
    await tick(10);
    expect(getPromoRenderJob(first.job.jobId)!.status).toBe('succeeded');
    expect(getPromoRenderJob(second.job.jobId)!.status).toBe('succeeded');
    expect(runs).toEqual(['a', 'b']);
  });

  it('渲染抛错时任务标记 failed 并带回可读原因，不把异常抖给调用方', async () => {
    const started = startPromoRenderJob({
      appId: 'app_3',
      kind: 'video',
      run: async () => {
        throw new Error('分镜声明的时长是 60 秒，超过单条宣传片 45 秒的渲染上限');
      },
    });
    await tick(10);

    const job = getPromoRenderJob(started.job.jobId)!;
    expect(job.status).toBe('failed');
    expect(job.error).toContain('超过单条宣传片 45 秒');
    // 失败后工程不再被占用，可以立刻重试
    expect(getActivePromoRenderJob('app_3')).toBeNull();
  });

  it('未知 job_id 返回 null —— 服务重启后前端据此如实提示「已中断」', () => {
    expect(getPromoRenderJob('prj_not_exists')).toBeNull();
    expect(getActivePromoRenderJob('app_unknown')).toBeNull();
  });
});
