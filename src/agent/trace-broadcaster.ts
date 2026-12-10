import { getLiveTraceStore } from '../engine/loop/live-trace-store.js';
import type {
  ContextUsageEvent,
  SessionCompactedEvent,
  TurnLifecycleEvent,
  TurnStreamDelta,
  TurnToolEvent,
} from '../engine/types.js';

/**
 * Single forwarding path for execution-trace frames (spec §5.4).
 *
 * Both the WebSocket chat surface and `runSurfaceTurn` (project / document /
 * memo dispatchers) must behave identically: update the in-memory snapshot for
 * `GET /api/sessions/:id/live-trace`, then push the frame to the account's
 * sockets. Keeping it in one place means a new frame type can never be wired
 * into one surface and forgotten in the other.
 *
 * Frames are strictly additive: existing `stream_delta` gains an optional
 * `step`, and `turn_start` / `turn_end` / `tool_call_*` are new types that old
 * clients simply ignore.
 */

export interface TraceBroadcasterDeps {
  accountId: string;
  agentId: string;
  /** Resolved conversation; may be '' for legacy clients. */
  sessionId: string;
  send: (payload: Record<string, unknown>) => void;
}

export interface TraceBroadcaster {
  onTurnEvent(evt: TurnLifecycleEvent): void;
  onToolEvent(evt: TurnToolEvent): void;
  onStreamDelta(evt: TurnStreamDelta): void;
  /** Read-only context budget frame (`context_usage`). */
  onContextUsage(evt: ContextUsageEvent): void;
  /** Automatic compaction notice (`session_compacted`). */
  onSessionCompacted(evt: SessionCompactedEvent): void;
}

export function createTraceBroadcaster(deps: TraceBroadcasterDeps): TraceBroadcaster {
  const store = getLiveTraceStore();
  const base = (): Record<string, unknown> => ({
    agent_id: deps.agentId,
    session_id: deps.sessionId,
  });

  return {
    onTurnEvent(evt: TurnLifecycleEvent) {
      if (evt.phase === 'start') {
        try {
          store.startTurn({
            accountId: deps.accountId,
            agentId: deps.agentId,
            sessionId: deps.sessionId,
            turnId: evt.turnId,
            model: evt.model,
            thinkingLevel: evt.thinkingLevel,
            startedAt: evt.ts,
          });
        } catch {
          // A snapshot failure must never break the turn's event stream.
        }
        deps.send({
          type: 'turn_start',
          ...base(),
          turn_id: evt.turnId,
          model: evt.model,
          thinking_level: evt.thinkingLevel,
          timestamp: evt.ts,
        });
        return;
      }

      try {
        store.finishTurn({
          accountId: deps.accountId,
          agentId: deps.agentId,
          sessionId: deps.sessionId,
          turnId: evt.turnId,
          status: evt.status,
          durationMs: evt.durationMs,
        });
      } catch {
        // ditto
      }
      deps.send({
        type: 'turn_end',
        ...base(),
        turn_id: evt.turnId,
        status: evt.status,
        steps: evt.steps,
        duration_ms: evt.durationMs,
        timestamp: evt.ts,
      });
    },

    onToolEvent(evt: TurnToolEvent) {
      try {
        store.upsertTool({
          accountId: deps.accountId,
          agentId: deps.agentId,
          sessionId: deps.sessionId,
          turnId: evt.turnId,
          step: evt.step,
          toolCallId: evt.toolCallId,
          toolName: evt.toolName,
          status: evt.status,
          isError: evt.isError,
          durationMs: evt.durationMs,
          presentation: evt.presentation,
          startedAt: evt.phase === 'started' ? evt.ts : undefined,
          finishedAt: evt.phase === 'finished' ? evt.ts : undefined,
        });
      } catch {
        // ditto
      }
      deps.send({
        type: evt.phase === 'started' ? 'tool_call_started' : 'tool_call_finished',
        ...base(),
        turn_id: evt.turnId,
        step: evt.step,
        tool_call_id: evt.toolCallId,
        tool_name: evt.toolName,
        status: evt.status,
        is_error: evt.isError,
        duration_ms: evt.durationMs,
        presentation: evt.presentation,
        timestamp: evt.ts,
      });
    },

    onStreamDelta(evt: TurnStreamDelta) {
      try {
        store.appendDelta({
          accountId: deps.accountId,
          agentId: deps.agentId,
          sessionId: deps.sessionId,
          turnId: evt.turnId,
          step: evt.step,
          channel: evt.channel,
          delta: evt.delta,
        });
      } catch {
        // ditto
      }
      deps.send({
        type: 'stream_delta',
        ...base(),
        turn_id: evt.turnId,
        step: evt.step,
        channel: evt.channel,
        delta: evt.delta,
        timestamp: Date.now(),
      });
    },

    onContextUsage(evt: ContextUsageEvent) {
      deps.send({
        type: 'context_usage',
        agent_id: evt.agentId,
        session_id: evt.sessionId,
        estimated_tokens: evt.estimatedTokens,
        context_window: evt.contextWindow,
        usage_ratio: evt.usageRatio,
      });
    },

    onSessionCompacted(evt: SessionCompactedEvent) {
      deps.send({
        type: 'session_compacted',
        agent_id: evt.agentId,
        session_id: evt.sessionId,
        before_tokens: evt.beforeTokens,
        after_tokens: evt.afterTokens,
        summary_preview: evt.summaryPreview,
      });
    },
  };
}
