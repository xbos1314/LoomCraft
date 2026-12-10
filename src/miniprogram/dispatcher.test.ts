import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A dispatched project turn must run in the conversation the caller picked.
 * When `sessionId` is dropped on the floor the engine falls back to the agent's
 * active session, while delivery/streaming keep using the (empty) id they were
 * given — the reply then lands as `session_id = NULL` and looks deleted on refresh.
 */

const runSurfaceTurn = vi.fn(async () => ({
  turnId: 'turn_test',
  status: 'completed',
  finalText: '',
  steps: 0,
  usage: { inputTokens: 0, outputTokens: 0 },
}));

vi.mock('../agent/surface-runner.js', () => ({
  runSurfaceTurn: (options: unknown) => runSurfaceTurn(options),
}));

const { dispatchMiniprogramCreateToAgent, dispatchMiniprogramEditToAgent, dispatchMiniprogramContextToAgent } =
  await import('./dispatcher.js');

function sessionIds(): Array<string | undefined> {
  return runSurfaceTurn.mock.calls.map((call) => (call[0] as { sessionId?: string }).sessionId);
}

describe('miniprogram dispatcher session handoff', () => {
  beforeEach(() => {
    runSurfaceTurn.mockClear();
  });

  it('forwards the conversation id for create, edit and context dispatches', async () => {
    await dispatchMiniprogramCreateToAgent('acc_1', 'nova', {
      name: '投票小程序',
      prompt: '做一个投票',
      notes: '',
      taskId: 'task_1',
      sessionId: 'sess_create',
    });
    await dispatchMiniprogramEditToAgent('acc_1', 'mp_1', 'nova', {
      prompt: '改配色',
      notes: '',
      taskId: 'task_2',
      sessionId: 'sess_edit',
    });
    await dispatchMiniprogramContextToAgent('acc_1', 'mp_1', 'nova', {
      title: '投票小程序（同款）',
      summary: '复刻项目',
      kind: 'miniapp',
      sessionId: 'sess_context',
      remixedFromAppId: 'mp_origin',
      remixedFromName: '原项目',
    });

    expect(sessionIds()).toEqual(['sess_create', 'sess_edit', 'sess_context']);
  });

  it('serialises project turns on the project id so two sessions never edit one tree', async () => {
    await dispatchMiniprogramContextToAgent('acc_1', 'mp_9', 'nova', {
      title: 'T',
      summary: '',
      sessionId: 'sess_x',
    });
    expect(runSurfaceTurn.mock.calls[0][0]).toMatchObject({ projectId: 'mp_9', source: 'project' });
  });

  it('keeps the remix origin in the context prompt', async () => {
    await dispatchMiniprogramContextToAgent('acc_1', 'mp_2', 'nova', {
      title: '同款',
      summary: '',
      sessionId: 'sess_c',
      remixedFromAppId: 'mp_src',
      remixedFromName: '原作品',
    });
    const text = (runSurfaceTurn.mock.calls[0][0] as { text: string }).text;
    expect(text).toContain('原作品');
    expect(text).toContain('mp_2');
  });
});
