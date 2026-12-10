import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The engine resolves a conversation itself when no id is given, but delivery and
 * every trace frame use the id this adapter holds. If they disagree the reply is
 * written with `session_id = NULL` and vanishes from the transcript on refresh.
 * These tests pin the id *before* the turn starts.
 */

const mocks = vi.hoisted(() => ({
  runTurn: vi.fn(),
  resolveSession: vi.fn(),
  deliverOutboundMessage: vi.fn(),
  sendToClientByAccountId: vi.fn(),
  publishAgentActivity: vi.fn(),
  trace: {
    onStreamDelta: vi.fn(),
    onTurnEvent: vi.fn(),
    onToolEvent: vi.fn(),
    onContextUsage: vi.fn(),
    onSessionCompacted: vi.fn(),
  },
}));

vi.mock('../engine/runtime-registry.js', () => ({ getAgentEngine: () => ({ runTurn: mocks.runTurn }) }));
vi.mock('../session/session-service.js', () => ({ resolveSession: mocks.resolveSession }));
vi.mock('./outbound-delivery.js', () => ({ deliverOutboundMessage: mocks.deliverOutboundMessage }));
vi.mock('./trace-broadcaster.js', () => ({ createTraceBroadcaster: () => mocks.trace }));
vi.mock('../websocket/server.js', () => ({ sendToClientByAccountId: mocks.sendToClientByAccountId }));
vi.mock('./activity-publisher.js', () => ({ publishAgentActivity: mocks.publishAgentActivity }));

const { runSurfaceTurn } = await import('./surface-runner.js');

const COMPLETED_TURN = {
  turnId: 'turn_1',
  status: 'completed' as const,
  finalText: '好',
  steps: 1,
  usage: { inputTokens: 0, outputTokens: 0 },
};

describe('runSurfaceTurn conversation pinning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveSession.mockResolvedValue({ id: 'sess_resolved' });
    mocks.runTurn.mockResolvedValue(COMPLETED_TURN);
    mocks.deliverOutboundMessage.mockResolvedValue(undefined);
  });

  it('resolves a conversation up front and delivers into that same one', async () => {
    mocks.runTurn.mockImplementation(async (input: any) => {
      await input.onDeliverMessage({ text: '你好', kind: 'final' });
      return COMPLETED_TURN;
    });

    await runSurfaceTurn({ accountId: 'acc_1', agentId: 'nova', text: 'hi', source: 'project' });

    expect(mocks.resolveSession).toHaveBeenCalledWith({ accountId: 'acc_1', agentId: 'nova', requested: '' });
    expect((mocks.runTurn.mock.calls[0][0] as any).sessionId).toBe('sess_resolved');
    expect(mocks.deliverOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acc_1', agentId: 'nova', sessionId: 'sess_resolved' }),
    );
    expect(mocks.sendToClientByAccountId).toHaveBeenCalledWith(
      'acc_1',
      expect.objectContaining({ type: 'typing_start', session_id: 'sess_resolved' }),
    );
    expect(mocks.trace.onTurnEvent).toBeDefined();
  });

  it('keeps an explicit session id instead of re-resolving', async () => {
    mocks.runTurn.mockImplementation(async (input: any) => {
      await input.onDeliverMessage({ text: '好', kind: 'final' });
      return COMPLETED_TURN;
    });

    await runSurfaceTurn({
      accountId: 'acc_1',
      agentId: 'nova',
      sessionId: 'sess_given',
      text: 'hi',
      source: 'project',
    });

    expect(mocks.resolveSession).not.toHaveBeenCalled();
    expect((mocks.runTurn.mock.calls[0][0] as any).sessionId).toBe('sess_given');
    expect(mocks.deliverOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess_given' }),
    );
  });

  it('publishes activity against the pinned conversation', async () => {
    await runSurfaceTurn({ accountId: 'acc_1', agentId: 'nova', text: 'hi', source: 'document' });

    const sessions = mocks.publishAgentActivity.mock.calls.map((call) => (call[3] as any)?.sessionId);
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((id) => id === 'sess_resolved')).toBe(true);
  });
});
