import { describe, it, expect, beforeEach } from 'vitest';
import { AgentBusyError, InboxManager, resetInboxManagerForTests, sessionKey } from '../inbox-manager.js';

const ACCOUNT = 'acc_inbox';
const AGENT = 'milo';
const S1 = 'sess_one';
const S2 = 'sess_two';

describe('InboxManager per-session scheduling', () => {
  let inbox: InboxManager;

  beforeEach(() => {
    resetInboxManagerForTests();
    inbox = new InboxManager();
  });

  it('lets two sessions of the same agent run in parallel', async () => {
    const leaseA = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S1 });
    const leaseB = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S2, queue: false });

    expect(leaseA.key).not.toBe(leaseB.key);
    expect(inbox.isBusy(ACCOUNT, AGENT, S1)).toBe(true);
    expect(inbox.isBusy(ACCOUNT, AGENT, S2)).toBe(true);
    expect(inbox.runningSessionIds(ACCOUNT, AGENT).sort()).toEqual([S1, S2].sort());
    expect(inbox.anyBusy(ACCOUNT, AGENT)).toBe(true);

    leaseA.release();
    expect(inbox.isBusy(ACCOUNT, AGENT, S1)).toBe(false);
    // Releasing one conversation must not stop the other.
    expect(inbox.isBusy(ACCOUNT, AGENT, S2)).toBe(true);
    leaseB.release();
    expect(inbox.anyBusy(ACCOUNT, AGENT)).toBe(false);
  });

  it('fails fast with AgentBusyError when the same session is busy and queueing is off', async () => {
    const lease = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S1 });
    await expect(inbox.acquire(ACCOUNT, AGENT, { sessionId: S1, queue: false })).rejects.toBeInstanceOf(
      AgentBusyError,
    );
    // Another conversation of the same agent is still accepted.
    const other = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S2, queue: false });
    other.release();
    lease.release();
  });

  it('queues a second turn on the same session behind the first', async () => {
    const order: string[] = [];
    const first = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S1 });
    order.push('first:start');

    const secondPromise = inbox.acquire(ACCOUNT, AGENT, { sessionId: S1 }).then((lease) => {
      order.push('second:start');
      return lease;
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(['first:start']);
    expect(inbox.pendingCount(ACCOUNT, AGENT, S1)).toBe(1);

    first.release();
    const second = await secondPromise;
    expect(order).toEqual(['first:start', 'second:start']);
    expect(inbox.pendingCount(ACCOUNT, AGENT, S1)).toBe(0);
    second.release();
  });

  it('aborts only the requested conversation', async () => {
    const leaseA = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S1 });
    const leaseB = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S2 });

    expect(inbox.abort(ACCOUNT, AGENT, S1)).toBe(true);
    expect(leaseA.controller.signal.aborted).toBe(true);
    expect(leaseB.controller.signal.aborted).toBe(false);
    expect(inbox.getActivity(ACCOUNT, AGENT, S1)?.status).toBe('stopping');
    expect(inbox.getActivity(ACCOUNT, AGENT, S2)?.status).toBe('idle');

    // Without a session id, /stop aborts every running conversation of the agent.
    expect(inbox.abort(ACCOUNT, AGENT)).toBe(true);
    expect(leaseB.controller.signal.aborted).toBe(true);

    leaseA.release();
    leaseB.release();
  });

  it('keeps activity state separate per conversation', async () => {
    const leaseA = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S1 });
    const leaseB = await inbox.acquire(ACCOUNT, AGENT, { sessionId: S2 });
    inbox.setActivity(ACCOUNT, AGENT, 'acting', { toolName: 'write_file' }, S1);
    inbox.setActivity(ACCOUNT, AGENT, 'thinking', undefined, S2);

    expect(inbox.getActivity(ACCOUNT, AGENT, S1)).toMatchObject({ status: 'acting', toolName: 'write_file' });
    expect(inbox.getActivity(ACCOUNT, AGENT, S2)).toMatchObject({ status: 'thinking' });

    // Legacy (agent-wide) readers still get *something* meaningful.
    expect(inbox.getActivity(ACCOUNT, AGENT)?.status).toBeTruthy();

    leaseA.release();
    leaseB.release();
  });

  it('falls back to the agent-wide key when no session id is given', async () => {
    expect(sessionKey(ACCOUNT, AGENT)).toBe(`${ACCOUNT}::${AGENT}`);
    expect(sessionKey(ACCOUNT, AGENT, S1)).toBe(`${ACCOUNT}::${AGENT}::${S1}`);
    expect(sessionKey(ACCOUNT, AGENT, '  ')).toBe(`${ACCOUNT}::${AGENT}`);

    const legacy = await inbox.acquire(ACCOUNT, AGENT);
    // A legacy turn holds the agent-wide key: the agent looks busy, but it does
    // not claim any concrete conversation, so a session-scoped turn may still run.
    expect(inbox.isBusy(ACCOUNT, AGENT)).toBe(true);
    expect(inbox.isBusy(ACCOUNT, AGENT, S1)).toBe(false);
    expect(inbox.runningSessionIds(ACCOUNT, AGENT)).toEqual([]);
    legacy.release();
  });

  it('isolates identical session ids across accounts and agents', async () => {
    const leaseA = await inbox.acquire('acc_a', 'milo', { sessionId: S1 });
    const leaseB = await inbox.acquire('acc_b', 'milo', { sessionId: S1, queue: false });
    expect(inbox.isBusy('acc_a', 'milo', S1)).toBe(true);
    expect(inbox.isBusy('acc_b', 'milo', S1)).toBe(true);
    leaseA.release();
    expect(inbox.isBusy('acc_a', 'milo', S1)).toBe(false);
    leaseB.release();
  });
});
