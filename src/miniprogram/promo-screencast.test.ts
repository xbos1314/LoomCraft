import { describe, expect, it } from 'vitest';
import { startScreencast } from './promo-renderer.js';

/**
 * screencast 是「收到 ack 才继续推」的流控流。这里锁住三条不变量：
 * 1. 推过来的帧必须无条件 ack，不管有没有人在等；
 * 2. 等待超时后不能在队列里留下僵尸 waiter；
 * 3. 超时期间到达的帧要在下一次等待里被立刻取走，不能丢。
 */
function createFakeCdp() {
  const handlers = new Map<string, Array<(params: any) => void>>();
  const sent: Array<{ method: string; params: any }> = [];
  return {
    sent,
    send: async (method: string, params: Record<string, unknown> = {}) => {
      sent.push({ method, params });
      return {};
    },
    on: (method: string, handler: (params: any) => void) => {
      const list = handlers.get(method) || [];
      list.push(handler);
      handlers.set(method, list);
    },
    emit: (method: string, params: any) => {
      for (const handler of handlers.get(method) || []) handler(params);
    },
  };
}

function frameOf(sessionId: number, text = 'x') {
  return { sessionId, data: Buffer.from(text).toString('base64'), metadata: {} };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('screencast 取帧器的 ack 流控', () => {
  it('没有任何等待者时推来的帧也会被 ack', async () => {
    const cdp = createFakeCdp();
    await startScreencast(cdp as any, 1920, 1080, 88);

    cdp.emit('Page.screencastFrame', frameOf(7));
    await flush();

    const acks = cdp.sent.filter((c) => c.method === 'Page.screencastFrameAck');
    expect(acks).toHaveLength(1);
    expect(acks[0].params).toEqual({ sessionId: 7 });
  });

  it('等待超时后不会留下僵尸等待者，后续帧照常 ack', async () => {
    const cdp = createFakeCdp();
    const grabber = await startScreencast(cdp as any, 1920, 1080, 88);

    await expect(grabber.next(20)).resolves.toBeNull();
    cdp.emit('Page.screencastFrame', frameOf(11));
    await flush();

    const acks = cdp.sent.filter((c) => c.method === 'Page.screencastFrameAck');
    expect(acks.map((c) => c.params.sessionId)).toEqual([11]);
  });

  it('超时期间到达的帧会被 ack，但不会被当成新一帧（避免用 seek 之前的画面）', async () => {
    const cdp = createFakeCdp();
    const grabber = await startScreencast(cdp as any, 1920, 1080, 88);

    await expect(grabber.next(20)).resolves.toBeNull();
    cdp.emit('Page.screencastFrame', frameOf(21, 'stale'));
    await flush();

    const pending = grabber.next(200);
    cdp.emit('Page.screencastFrame', frameOf(22, 'fresh'));
    const buf = await pending;
    await flush();

    expect(buf?.toString()).toBe('fresh');
    expect(cdp.sent.filter((c) => c.method === 'Page.screencastFrameAck').map((c) => c.params.sessionId)).toEqual([21, 22]);
  });

  it('正常路径：帧到达即返回，并且只 ack 一次', async () => {
    const cdp = createFakeCdp();
    const grabber = await startScreencast(cdp as any, 1920, 1080, 88);

    const pending = grabber.next(200);
    cdp.emit('Page.screencastFrame', frameOf(31, 'world'));
    const buf = await pending;
    await flush();

    expect(buf?.toString()).toBe('world');
    const acks = cdp.sent.filter((c) => c.method === 'Page.screencastFrameAck');
    expect(acks).toHaveLength(1);
    expect(acks[0].params).toEqual({ sessionId: 31 });
  });
});
