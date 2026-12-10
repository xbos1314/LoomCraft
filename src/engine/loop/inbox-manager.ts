import { randomUUID } from 'node:crypto';
import type {
  AgentActivityEvent,
  AgentActivityStatus,
  QueuedTurnSummary,
  SessionQueueSnapshot,
  SteerAttachmentMeta,
  SteerMessage,
  TurnMedia,
} from '../types.js';

/**
 * Per-(account, agent, session) concurrency control, structured follow-up queue,
 * and mid-turn steering buffer.
 *
 * Guarantees:
 *  - only one Turn runs per session at a time (mutual exclusion),
 *  - follow-up chat messages can be held in a visible, editable, cancellable FIFO queue,
 *  - mid-turn steering messages (`steerQueue`) can be injected between AgentLoop steps,
 *  - `/stop` aborts the in-flight turn via AbortController and pauses any remaining queue
 *    so queued items never fire unexpectedly after a manual stop,
 *  - different conversations of the same agent still run in parallel.
 */

export class AgentBusyError extends Error {
  readonly code = 'AGENT_BUSY';
  constructor(message = '智能体正在处理上一条消息，请稍后再试') {
    super(message);
    this.name = 'AgentBusyError';
  }
}

export interface AcquireOptions {
  /** Queue behind the running turn instead of failing fast. */
  queue?: boolean;
  turnId?: string;
  /** Conversation this turn belongs to. Omitted = agent-wide (legacy) key. */
  sessionId?: string;
}

export interface TurnLease {
  key: string;
  sessionId: string;
  controller: AbortController;
  release: () => void;
}

export interface EnqueueTurnPayload {
  requestId: string;
  text: string;
  displayText: string;
  attachmentCount?: number;
  media?: TurnMedia[];
  attachments?: SteerAttachmentMeta[];
  model?: string;
  thinkingLevel?: string;
  /** Called once the item is popped from the queue and ready to run. */
  run: (item: QueuedTurnSummary) => Promise<void>;
}

interface InternalQueuedJob {
  id: string;
  requestId: string;
  text: string;
  displayText: string;
  attachmentCount: number;
  media?: TurnMedia[];
  attachments?: SteerAttachmentMeta[];
  model?: string;
  thinkingLevel?: string;
  enqueuedAt: number;
  run: (item: QueuedTurnSummary) => Promise<void>;
}

interface SessionState {
  accountId: string;
  agentId: string;
  sessionId: string;
  queueTail: Promise<void>;
  releaseCurrent: (() => void) | null;
  controller: AbortController | null;
  pending: number;
  activity: AgentActivityEvent;
  lastTurnId: string;
  queuedJobs: InternalQueuedJob[];
  steerQueue: SteerMessage[];
  paused: boolean;
  pumping: boolean;
}

export type QueueChangeListener = (snapshot: SessionQueueSnapshot) => void;

export function sessionKey(accountId: string, agentId: string, sessionId?: string): string {
  const base = `${accountId}::${agentId}`;
  const resolved = String(sessionId || '').trim();
  return resolved ? `${base}::${resolved}` : base;
}

function toQueuedSummary(job: InternalQueuedJob): QueuedTurnSummary {
  return {
    id: job.id,
    requestId: job.requestId,
    text: job.text,
    displayText: job.displayText,
    attachmentCount: job.attachmentCount,
    model: job.model,
    enqueuedAt: job.enqueuedAt,
  };
}

export class InboxManager {
  private states = new Map<string, SessionState>();
  private queueListeners = new Set<QueueChangeListener>();

  private state(accountId: string, agentId: string, sessionId?: string): SessionState {
    const resolvedSessionId = String(sessionId || '').trim();
    const key = sessionKey(accountId, agentId, resolvedSessionId);
    let state = this.states.get(key);
    if (!state) {
      state = {
        accountId,
        agentId,
        sessionId: resolvedSessionId,
        queueTail: Promise.resolve(),
        releaseCurrent: null,
        controller: null,
        pending: 0,
        activity: { status: 'idle', updatedAt: Date.now() },
        lastTurnId: '',
        queuedJobs: [],
        steerQueue: [],
        paused: false,
        pumping: false,
      };
      this.states.set(key, state);
    }
    return state;
  }

  onQueueChange(listener: QueueChangeListener): () => void {
    this.queueListeners.add(listener);
    return () => {
      this.queueListeners.delete(listener);
    };
  }

  private emitQueueChange(state: SessionState): void {
    if (this.queueListeners.size === 0) return;
    const snap = this.buildSnapshot(state);
    for (const listener of this.queueListeners) {
      try {
        listener(snap);
      } catch {
        // never let a listener error break scheduling
      }
    }
  }

  private buildSnapshot(state: SessionState): SessionQueueSnapshot {
    return {
      accountId: state.accountId,
      agentId: state.agentId,
      sessionId: state.sessionId,
      running: Boolean(state.controller),
      paused: state.paused,
      queued: state.queuedJobs.map(toQueuedSummary),
      pendingSteers: state.steerQueue.map((s) => ({
        id: s.id,
        requestId: s.requestId,
        text: s.text,
        displayText: s.displayText || s.text,
        enqueuedAt: s.enqueuedAt,
      })),
    };
  }

  getQueueSnapshot(accountId: string, agentId: string, sessionId?: string): SessionQueueSnapshot {
    const resolvedSessionId = String(sessionId || '').trim();
    const existing = this.states.get(sessionKey(accountId, agentId, resolvedSessionId));
    if (!existing) {
      return {
        accountId,
        agentId,
        sessionId: resolvedSessionId,
        running: false,
        paused: false,
        queued: [],
        pendingSteers: [],
      };
    }
    return this.buildSnapshot(existing);
  }

  async acquire(accountId: string, agentId: string, options: AcquireOptions = {}): Promise<TurnLease> {
    const resolvedSessionId = String(options.sessionId || '').trim();
    const key = sessionKey(accountId, agentId, resolvedSessionId);
    const state = this.state(accountId, agentId, resolvedSessionId);

    if (options.queue === false && state.controller) {
      throw new AgentBusyError();
    }

    const previous = state.queueTail;
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    state.queueTail = previous.then(() => gate);
    state.pending += 1;

    await previous;
    state.pending -= 1;

    const controller = new AbortController();
    state.controller = controller;
    state.lastTurnId = options.turnId || '';
    this.emitQueueChange(state);

    let released = false;
    state.releaseCurrent = () => {
      if (released) return;
      released = true;
      if (state.controller === controller) state.controller = null;
      releaseGate();
      if (state.pending === 0 && state.queuedJobs.length === 0) {
        this.setActivity(accountId, agentId, 'idle', undefined, resolvedSessionId);
      }
      this.emitQueueChange(state);
      this.schedulePump(state);
    };

    return {
      key,
      sessionId: resolvedSessionId,
      controller,
      release: () => {
        state.releaseCurrent?.();
      },
    };
  }

  // ============ Structured Follow-up Queue ============

  /**
   * Append a follow-up turn to this session's visible queue.
   * If the session is idle and not paused, the queue pump starts it automatically.
   */
  enqueueTurn(
    accountId: string,
    agentId: string,
    sessionId: string,
    payload: EnqueueTurnPayload,
  ): QueuedTurnSummary {
    const state = this.state(accountId, agentId, sessionId);
    const job: InternalQueuedJob = {
      id: `q_${randomUUID().slice(0, 12)}`,
      requestId: payload.requestId,
      text: payload.text,
      displayText: payload.displayText || payload.text,
      attachmentCount: payload.attachmentCount ?? payload.media?.length ?? 0,
      media: payload.media,
      attachments: payload.attachments,
      model: payload.model,
      thinkingLevel: payload.thinkingLevel,
      enqueuedAt: Date.now(),
      run: payload.run,
    };
    state.queuedJobs.push(job);
    const summary = toQueuedSummary(job);
    this.emitQueueChange(state);
    this.schedulePump(state);
    return summary;
  }

  cancelQueued(accountId: string, agentId: string, sessionId: string, queueId: string): boolean {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state) return false;
    const idx = state.queuedJobs.findIndex((j) => j.id === queueId);
    if (idx < 0) return false;
    state.queuedJobs.splice(idx, 1);
    if (state.queuedJobs.length === 0) state.paused = false;
    this.emitQueueChange(state);
    return true;
  }

  updateQueued(
    accountId: string,
    agentId: string,
    sessionId: string,
    queueId: string,
    text: string,
    displayText?: string,
  ): QueuedTurnSummary | null {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state) return null;
    const job = state.queuedJobs.find((j) => j.id === queueId);
    if (!job) return null;
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    job.text = trimmed;
    job.displayText = String(displayText || trimmed).trim();
    const summary = toQueuedSummary(job);
    this.emitQueueChange(state);
    return summary;
  }

  /**
   * Promote a queued follow-up item into an immediate mid-turn steer message.
   * - If a turn is running: moves the item into `steerQueue` and returns `{ mode: 'steer', steer }`.
   * - If the session is idle/paused: moves it to the front, unpauses, and triggers immediate execution.
   */
  promoteQueuedToSteer(
    accountId: string,
    agentId: string,
    sessionId: string,
    queueId: string,
  ): { mode: 'steer'; steer: SteerMessage } | { mode: 'started'; item: QueuedTurnSummary } | null {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state) return null;
    const idx = state.queuedJobs.findIndex((j) => j.id === queueId);
    if (idx < 0) return null;
    const [job] = state.queuedJobs.splice(idx, 1);

    if (state.controller && !state.controller.signal.aborted) {
      const steer: SteerMessage = {
        id: `steer_${randomUUID().slice(0, 12)}`,
        requestId: job.requestId,
        text: job.text,
        displayText: job.displayText,
        media: job.media,
        attachments: job.attachments,
        enqueuedAt: Date.now(),
      };
      state.steerQueue.push(steer);
      if (state.queuedJobs.length === 0) state.paused = false;
      this.emitQueueChange(state);
      return { mode: 'steer', steer };
    }

    // Idle or paused: place at head, unpause, and pump immediately.
    state.queuedJobs.unshift(job);
    state.paused = false;
    const summary = toQueuedSummary(job);
    this.emitQueueChange(state);
    this.schedulePump(state);
    return { mode: 'started', item: summary };
  }

  clearQueue(accountId: string, agentId: string, sessionId: string): number {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state) return 0;
    const count = state.queuedJobs.length;
    state.queuedJobs = [];
    state.paused = false;
    this.emitQueueChange(state);
    return count;
  }

  resumeQueue(accountId: string, agentId: string, sessionId: string): boolean {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state) return false;
    const wasPaused = state.paused;
    state.paused = false;
    this.emitQueueChange(state);
    this.schedulePump(state);
    return wasPaused || state.queuedJobs.length > 0;
  }

  private schedulePump(state: SessionState): void {
    if (state.pumping || state.paused || state.controller || state.pending > 0 || state.queuedJobs.length === 0) {
      return;
    }
    state.pumping = true;
    queueMicrotask(() => {
      void this.pumpNext(state);
    });
  }

  private async pumpNext(state: SessionState): Promise<void> {
    try {
      while (!state.paused && !state.controller && state.pending === 0 && state.queuedJobs.length > 0) {
        const job = state.queuedJobs.shift()!;
        const summary = toQueuedSummary(job);
        this.emitQueueChange(state);
        try {
          await job.run(summary);
        } catch {
          // errors are handled/reported inside job.run; continue draining unless paused
        }
      }
    } finally {
      state.pumping = false;
      if (!state.paused && !state.controller && state.pending === 0 && state.queuedJobs.length > 0) {
        this.schedulePump(state);
      }
    }
  }

  // ============ Mid-Turn Steering Buffer ============

  /**
   * Push a mid-turn steering message for an active turn.
   * Returns `null` if no turn is currently running (caller should dispatch as a normal turn).
   */
  pushSteer(
    accountId: string,
    agentId: string,
    sessionId: string,
    steer: Omit<SteerMessage, 'id' | 'enqueuedAt'>,
  ): SteerMessage | null {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state?.controller || state.controller.signal.aborted) {
      return null;
    }
    const item: SteerMessage = {
      ...steer,
      id: `steer_${randomUUID().slice(0, 12)}`,
      enqueuedAt: Date.now(),
    };
    state.steerQueue.push(item);
    this.emitQueueChange(state);
    return item;
  }

  drainSteers(accountId: string, agentId: string, sessionId?: string): SteerMessage[] {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state || state.steerQueue.length === 0) return [];
    const items = state.steerQueue.splice(0, state.steerQueue.length);
    this.emitQueueChange(state);
    return items;
  }

  // ============ Status & Abort ============

  isBusy(accountId: string, agentId: string, sessionId?: string): boolean {
    const resolved = String(sessionId || '').trim();
    if (resolved) return Boolean(this.states.get(sessionKey(accountId, agentId, resolved))?.controller);
    return this.anyBusy(accountId, agentId);
  }

  /** True when *any* session of this agent is running a turn. */
  anyBusy(accountId: string, agentId: string): boolean {
    const prefix = `${accountId}::${agentId}`;
    for (const [key, state] of this.states) {
      if (key === prefix || key.startsWith(`${prefix}::`)) {
        if (state.controller) return true;
      }
    }
    return false;
  }

  /** Session ids currently holding a turn, for the UI's per-conversation dots. */
  runningSessionIds(accountId: string, agentId: string): string[] {
    const prefix = `${accountId}::${agentId}::`;
    const ids: string[] = [];
    for (const [key, state] of this.states) {
      if (key.startsWith(prefix) && state.controller) ids.push(key.slice(prefix.length));
    }
    return ids;
  }

  pendingCount(accountId: string, agentId: string, sessionId?: string): number {
    const state = this.states.get(sessionKey(accountId, agentId, sessionId));
    if (!state) return 0;
    return state.pending + state.queuedJobs.length;
  }

  /** Abort the running turn. Pauses any queued follow-ups so stopping never triggers the next item unexpectedly. */
  abort(accountId: string, agentId: string, sessionId?: string): boolean {
    const resolved = String(sessionId || '').trim();
    if (!resolved) {
      let aborted = false;
      for (const key of this.runningKeys(accountId, agentId)) {
        const state = this.states.get(key);
        if (state?.controller && !state.controller.signal.aborted) {
          state.steerQueue = [];
          if (state.queuedJobs.length > 0) state.paused = true;
          state.controller.abort();
          this.emitQueueChange(state);
          aborted = true;
        }
      }
      if (aborted) this.setActivity(accountId, agentId, 'stopping', undefined, undefined);
      return aborted;
    }
    const state = this.states.get(sessionKey(accountId, agentId, resolved));
    if (!state?.controller || state.controller.signal.aborted) return false;
    state.steerQueue = [];
    if (state.queuedJobs.length > 0) state.paused = true;
    state.controller.abort();
    this.setActivity(accountId, agentId, 'stopping', undefined, resolved);
    this.emitQueueChange(state);
    return true;
  }

  private runningKeys(accountId: string, agentId: string): string[] {
    const prefix = `${accountId}::${agentId}`;
    return [...this.states.keys()].filter((key) => key === prefix || key.startsWith(`${prefix}::`));
  }

  setActivity(
    accountId: string,
    agentId: string,
    status: AgentActivityStatus,
    extra?: Partial<AgentActivityEvent>,
    sessionId?: string,
  ): void {
    const state = this.state(accountId, agentId, sessionId);
    state.activity = {
      status,
      updatedAt: Date.now(),
      ...(extra?.label !== undefined ? { label: extra.label } : {}),
      ...(extra?.toolName !== undefined ? { toolName: extra.toolName } : {}),
    };
  }

  getActivity(accountId: string, agentId: string, sessionId?: string): AgentActivityEvent | null {
    const resolved = String(sessionId || '').trim();
    if (resolved) {
      const state = this.states.get(sessionKey(accountId, agentId, resolved));
      return state ? state.activity : null;
    }
    // Legacy callers expect the agent-wide state: return the busiest session.
    const prefix = `${accountId}::${agentId}`;
    const candidates = [...this.states.entries()].filter(
      ([key]) => key === prefix || key.startsWith(`${prefix}::`),
    );
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b[1].activity.updatedAt - a[1].activity.updatedAt);
    return candidates[0][1].activity;
  }

  lastTurnId(accountId: string, agentId: string, sessionId?: string): string {
    return this.states.get(sessionKey(accountId, agentId, sessionId))?.lastTurnId || '';
  }

  /** Test helper: drop all in-memory scheduling state. */
  reset(): void {
    for (const state of this.states.values()) {
      if (state.controller && !state.controller.signal.aborted) {
        state.controller.abort();
      }
    }
    this.states.clear();
  }
}

let sharedInbox: InboxManager | null = null;

export function getInboxManager(): InboxManager {
  if (!sharedInbox) sharedInbox = new InboxManager();
  return sharedInbox;
}

export function resetInboxManagerForTests(): void {
  sharedInbox = null;
}
