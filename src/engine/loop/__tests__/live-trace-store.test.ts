import { afterEach, describe, expect, it } from 'vitest';

import { LiveTurnTraceStore } from '../live-trace-store.js';

/**
 * The live snapshot is what a refresh reads back mid-turn. Its contract:
 * per-conversation isolation, monotonic growth of the trace, hard caps so a
 * runaway 50k-token stream cannot blow up memory, and a short post-turn purge.
 */

describe('LiveTurnTraceStore', () => {
  let store: LiveTurnTraceStore;

  afterEach(() => {
    store?.reset();
  });

  function presentation() {
    return {
      category: 'read' as const,
      title: '读取项目文件',
      target: 'app/src/App.vue',
      files: [{ path: 'app/src/App.vue', op: 'read' as const }],
    };
  }

  it('isolates snapshots per (account, agent, session)', () => {
    store = new LiveTurnTraceStore();
    store.startTurn({ accountId: 'acc_a', agentId: 'nova', sessionId: 'sess_1', turnId: 'turn_1' });
    store.startTurn({ accountId: 'acc_a', agentId: 'nova', sessionId: 'sess_2', turnId: 'turn_2' });

    expect(store.getLive('acc_a', 'nova', 'sess_1')?.turnId).toBe('turn_1');
    expect(store.getLive('acc_a', 'nova', 'sess_2')?.turnId).toBe('turn_2');
    expect(store.getLive('acc_b', 'nova', 'sess_1')).toBeNull();
    expect(store.getLive('acc_a', 'other', 'sess_1')).toBeNull();
  });

  it('accumulates thinking, text and tool cards, recomputing the summary', () => {
    store = new LiveTurnTraceStore();
    store.startTurn({ accountId: 'acc', agentId: 'nova', sessionId: 'sess', turnId: 'turn' });
    store.appendDelta({
      accountId: 'acc',
      agentId: 'nova',
      sessionId: 'sess',
      turnId: 'turn',
      step: 1,
      channel: 'thinking',
      delta: '先读文件',
    });
    store.upsertTool({
      accountId: 'acc',
      agentId: 'nova',
      sessionId: 'sess',
      turnId: 'turn',
      step: 1,
      toolCallId: 'c1',
      toolName: 'loomcraft_miniprogram',
      status: 'running',
      presentation: presentation(),
    });
    store.upsertTool({
      accountId: 'acc',
      agentId: 'nova',
      sessionId: 'sess',
      turnId: 'turn',
      step: 1,
      toolCallId: 'c1',
      toolName: 'loomcraft_miniprogram',
      status: 'success',
      durationMs: 42,
      presentation: { ...presentation(), resultSummary: '已读取 app/src/App.vue' },
    });
    store.appendDelta({
      accountId: 'acc',
      agentId: 'nova',
      sessionId: 'sess',
      turnId: 'turn',
      step: 1,
      channel: 'text',
      delta: '已经完成',
    });

    const snapshot = store.getLive('acc', 'nova', 'sess')!;
    expect(snapshot.activeStep).toBe(1);
    expect(snapshot.text).toBe('已经完成');
    expect(snapshot.trace.steps).toHaveLength(1);
    // Idempotent upsert by toolCallId: the finished card replaced the running one.
    expect(snapshot.trace.steps[0].toolCalls).toHaveLength(1);
    expect(snapshot.trace.steps[0].toolCalls[0]).toMatchObject({ status: 'success', durationMs: 42 });
    expect(snapshot.trace.summary).toMatchObject({
      stepCount: 1,
      toolCallCount: 1,
      thinkingChars: 4,
      filesRead: 1,
    });
    expect(snapshot.trace.status).toBe('running');
  });

  it('lazily initialises on out-of-order frames instead of dropping the turn', () => {
    store = new LiveTurnTraceStore();
    store.appendDelta({
      accountId: 'acc',
      agentId: 'nova',
      sessionId: 'sess',
      turnId: 'turn_late',
      step: 2,
      channel: 'thinking',
      delta: '迟到的增量',
    });
    const snapshot = store.getLive('acc', 'nova', 'sess');
    expect(snapshot?.turnId).toBe('turn_late');
    expect(snapshot?.trace.steps[0]).toMatchObject({ step: 2, thinking: '迟到的增量' });
  });

  it('caps runaway thinking and answer text', () => {
    store = new LiveTurnTraceStore();
    store.startTurn({ accountId: 'acc', agentId: 'nova', sessionId: 'sess', turnId: 'turn' });
    for (let i = 0; i < 40; i += 1) {
      store.appendDelta({
        accountId: 'acc',
        agentId: 'nova',
        sessionId: 'sess',
        turnId: 'turn',
        step: 1,
        channel: 'thinking',
        delta: 'x'.repeat(2000),
      });
      store.appendDelta({
        accountId: 'acc',
        agentId: 'nova',
        sessionId: 'sess',
        turnId: 'turn',
        channel: 'text',
        delta: 'y'.repeat(2000),
      });
    }
    const snapshot = store.getLive('acc', 'nova', 'sess')!;
    expect(snapshot.trace.steps[0].thinking!.length).toBeLessThanOrEqual(32 * 1024);
    expect(snapshot.text.length).toBeLessThanOrEqual(64 * 1024);
    // Bounded, but still growing content: the panel never shows an empty card.
    expect(snapshot.text.length).toBeGreaterThan(1024);
  });

  it('stops serving a snapshot once the turn finishes', () => {
    store = new LiveTurnTraceStore();
    store.startTurn({ accountId: 'acc', agentId: 'nova', sessionId: 'sess', turnId: 'turn' });
    store.finishTurn({
      accountId: 'acc',
      agentId: 'nova',
      sessionId: 'sess',
      turnId: 'turn',
      status: 'completed',
      durationMs: 900,
    });
    expect(store.getLive('acc', 'nova', 'sess')).toBeNull();
    expect(store.get('acc', 'nova', 'sess')?.trace.status).toBe('completed');
  });

  it('a new turn replaces the previous snapshot without waiting for the purge', () => {
    store = new LiveTurnTraceStore();
    store.startTurn({ accountId: 'acc', agentId: 'nova', sessionId: 'sess', turnId: 'turn_old' });
    store.finishTurn({ accountId: 'acc', agentId: 'nova', sessionId: 'sess', turnId: 'turn_old' });
    store.startTurn({ accountId: 'acc', agentId: 'nova', sessionId: 'sess', turnId: 'turn_new' });

    const snapshot = store.getLive('acc', 'nova', 'sess');
    expect(snapshot?.turnId).toBe('turn_new');
    expect(snapshot?.trace.steps).toHaveLength(0);
  });
});
