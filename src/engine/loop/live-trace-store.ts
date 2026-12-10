import { buildTurnTraceSummary } from './trace-presenter.js';
import type {
  ToolCallPresentation,
  TraceStepItem,
  TraceToolCallItem,
  TurnExecutionTrace,
  TurnStatus,
} from '../types.js';

/**
 * In-memory snapshot of *running* turns (spec §5.2).
 *
 * Why memory instead of the JSONL journal: `session.v1.jsonl` holds base64
 * images, full tool payloads and compaction checkpoints — parsing it on every
 * page refresh would be slow and would hand raw content to the browser. This
 * store keeps exactly what the trace panel needs, already redacted by
 * `TracePresenter`, keyed by `(accountId, agentId, sessionId)` so parallel
 * conversations can never leak into each other.
 *
 * Lifetime: created on `turn_start`, mutated by deltas/tool events, and purged
 * shortly after `turn_end` (the final message with `trace_json` is already in
 * `messages.db` by then).
 */

export interface LiveTurnSnapshot {
  turnId: string;
  accountId: string;
  agentId: string;
  sessionId: string;
  model?: string;
  thinkingLevel?: string;
  startedAt: number;
  updatedAt: number;
  activeStep: number;
  /** Already-streamed answer text (capped). */
  text: string;
  /** Growing trace: steps + per-step thinking + tool cards. */
  trace: TurnExecutionTrace;
}

/** Per-step live thinking cap (chars). */
const MAX_LIVE_THINKING_PER_STEP = 32 * 1024;
/** Live answer text cap (chars). */
const MAX_LIVE_TEXT = 64 * 1024;
/** How long a finished snapshot survives so a late refresh still sees it. */
const PURGE_DELAY_MS = 2000;

function liveKey(accountId: string, agentId: string, sessionId: string): string {
  return `${accountId}::${agentId}::${sessionId}`;
}

function capTail(value: string, max: number): string {
  if (value.length <= max) return value;
  const head = 4 * 1024;
  const tail = max - head - 32;
  return `${value.slice(0, head)}\n…（实时预览已截断）…\n${value.slice(-tail)}`;
}

export class LiveTurnTraceStore {
  private readonly snapshots = new Map<string, LiveTurnSnapshot>();
  private readonly purgeTimers = new Map<string, NodeJS.Timeout>();

  /** `turn_start` — creates (or overrides) the snapshot for the conversation. */
  startTurn(params: {
    accountId: string;
    agentId: string;
    sessionId: string;
    turnId: string;
    model?: string;
    thinkingLevel?: string;
    startedAt?: number;
  }): LiveTurnSnapshot {
    const key = liveKey(params.accountId, params.agentId, params.sessionId);
    this.cancelPurge(key);
    const startedAt = params.startedAt ?? Date.now();
    const trace: TurnExecutionTrace = {
      version: 1,
      turnId: params.turnId,
      model: params.model || undefined,
      thinkingLevel: params.thinkingLevel || undefined,
      status: 'running',
      startedAt,
      steps: [],
      summary: buildTurnTraceSummary([]),
    };
    const snapshot: LiveTurnSnapshot = {
      turnId: params.turnId,
      accountId: params.accountId,
      agentId: params.agentId,
      sessionId: params.sessionId,
      model: params.model || undefined,
      thinkingLevel: params.thinkingLevel || undefined,
      startedAt,
      updatedAt: startedAt,
      activeStep: 0,
      text: '',
      trace,
    };
    this.snapshots.set(key, snapshot);
    return snapshot;
  }

  /**
   * `stream_delta`. Lazily initialises on out-of-order frames: losing the first
   * token of a turn is far worse than a synthesized snapshot.
   */
  appendDelta(params: {
    accountId: string;
    agentId: string;
    sessionId: string;
    turnId: string;
    step?: number;
    channel: 'thinking' | 'text';
    delta: string;
  }): LiveTurnSnapshot {
    const snapshot = this.ensureSnapshot(params);
    const delta = String(params.delta ?? '');
    if (!delta) return snapshot;

    if (params.channel === 'text') {
      snapshot.text = capTail(`${snapshot.text}${delta}`, MAX_LIVE_TEXT);
    } else {
      const step = ensureStep(snapshot, params.step ?? Math.max(1, snapshot.activeStep));
      const next = `${step.thinking || ''}${delta}`;
      const growth = next.length - (step.thinking || '').length;
      step.thinking = capTail(next, MAX_LIVE_THINKING_PER_STEP);
      snapshot.trace.summary.thinkingChars += growth;
    }
    snapshot.updatedAt = Date.now();
    return snapshot;
  }

  /** `tool_call_started` / `tool_call_finished`. */
  upsertTool(params: {
    accountId: string;
    agentId: string;
    sessionId: string;
    turnId: string;
    step: number;
    toolCallId: string;
    toolName: string;
    status: TraceToolCallItem['status'];
    isError?: boolean;
    durationMs?: number;
    presentation: ToolCallPresentation;
    startedAt?: number;
    finishedAt?: number;
  }): LiveTurnSnapshot {
    const snapshot = this.ensureSnapshot(params);
    const step = ensureStep(snapshot, Math.max(1, params.step));
    const now = Date.now();
    let item = step.toolCalls.find((call) => call.id === params.toolCallId);
    if (!item) {
      item = {
        id: params.toolCallId,
        step: Math.max(1, params.step),
        toolName: params.toolName,
        status: params.status,
        startedAt: params.startedAt ?? now,
        presentation: params.presentation,
      };
      step.toolCalls.push(item);
    } else {
      item.toolName = params.toolName || item.toolName;
      item.status = params.status;
      item.presentation = params.presentation ?? item.presentation;
    }
    if (params.status !== 'running') {
      item.finishedAt = params.finishedAt ?? now;
      item.durationMs = params.durationMs ?? Math.max(0, item.finishedAt - item.startedAt);
    }
    if (typeof params.isError === 'boolean') item.isError = params.isError;

    snapshot.activeStep = Math.max(snapshot.activeStep, step.step);
    snapshot.trace.summary = buildTurnTraceSummary(snapshot.trace.steps);
    snapshot.updatedAt = now;
    return snapshot;
  }

  /** `turn_end` — finalises status and schedules a short-lived purge. */
  finishTurn(params: {
    accountId: string;
    agentId: string;
    sessionId: string;
    turnId: string;
    status?: TurnStatus;
    durationMs?: number;
  }): void {
    const key = liveKey(params.accountId, params.agentId, params.sessionId);
    const snapshot = this.snapshots.get(key);
    if (snapshot && snapshot.turnId === params.turnId) {
      snapshot.trace.status = params.status ?? 'completed';
      snapshot.trace.finishedAt = Date.now();
      snapshot.trace.durationMs = params.durationMs ?? Math.max(0, snapshot.trace.finishedAt - snapshot.startedAt);
      snapshot.trace.summary = buildTurnTraceSummary(snapshot.trace.steps);
      snapshot.updatedAt = snapshot.trace.finishedAt;
    }
    // The final message (with `trace_json`) lands in `messages.db` right after
    // this event, so the snapshot only needs to outlive the hand-off.
    this.cancelPurge(key);
    const timer = setTimeout(() => {
      this.purgeTimers.delete(key);
      this.snapshots.delete(key);
    }, PURGE_DELAY_MS);
    timer.unref?.();
    this.purgeTimers.set(key, timer);
  }

  /** Snapshot of a running turn, or `null` when the conversation is idle. */
  getLive(accountId: string, agentId: string, sessionId: string): LiveTurnSnapshot | null {
    const snapshot = this.snapshots.get(liveKey(accountId, agentId, sessionId));
    if (!snapshot) return null;
    if (snapshot.trace.status !== 'running') return null;
    return snapshot;
  }

  /** Raw snapshot regardless of state (tests / diagnostics). */
  get(accountId: string, agentId: string, sessionId: string): LiveTurnSnapshot | null {
    return this.snapshots.get(liveKey(accountId, agentId, sessionId)) ?? null;
  }

  clear(accountId: string, agentId: string, sessionId: string): void {
    const key = liveKey(accountId, agentId, sessionId);
    this.cancelPurge(key);
    this.snapshots.delete(key);
  }

  reset(): void {
    for (const timer of this.purgeTimers.values()) clearTimeout(timer);
    this.purgeTimers.clear();
    this.snapshots.clear();
  }

  private ensureSnapshot(params: {
    accountId: string;
    agentId: string;
    sessionId: string;
    turnId: string;
  }): LiveTurnSnapshot {
    const key = liveKey(params.accountId, params.agentId, params.sessionId);
    const existing = this.snapshots.get(key);
    if (existing && existing.turnId === params.turnId) return existing;
    return this.startTurn({
      accountId: params.accountId,
      agentId: params.agentId,
      sessionId: params.sessionId,
      turnId: params.turnId,
    });
  }

  private cancelPurge(key: string): void {
    const timer = this.purgeTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.purgeTimers.delete(key);
    }
  }
}

function ensureStep(snapshot: LiveTurnSnapshot, stepNumber: number): TraceStepItem {
  const existing = snapshot.trace.steps.find((step) => step.step === stepNumber);
  if (existing) return existing;
  const created: TraceStepItem = { step: stepNumber, toolCalls: [] };
  snapshot.trace.steps.push(created);
  snapshot.trace.steps.sort((a, b) => a.step - b.step);
  snapshot.trace.summary.stepCount = snapshot.trace.steps.length;
  snapshot.activeStep = Math.max(snapshot.activeStep, stepNumber);
  return created;
}

let singleton: LiveTurnTraceStore | null = null;

export function getLiveTraceStore(): LiveTurnTraceStore {
  if (!singleton) singleton = new LiveTurnTraceStore();
  return singleton;
}

/** Test hook: drop the singleton (its timers would leak between suites). */
export function setLiveTraceStoreForTests(store: LiveTurnTraceStore | null): void {
  if (singleton && singleton !== store) singleton.reset();
  singleton = store;
}
