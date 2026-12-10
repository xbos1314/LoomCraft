import { getAgentEngine } from '../engine/runtime-registry.js';
import { publishAgentActivity } from './activity-publisher.js';
import { deliverOutboundMessage } from './outbound-delivery.js';
import { createTraceBroadcaster } from './trace-broadcaster.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import { resolveSession } from '../session/session-service.js';
import type { DeliveredMessage, ThinkingLevel, TurnInput, TurnResult } from '../engine/types.js';
import { logger } from '../util/logger.js';

/**
 * Shared surface adapter (doc 05 §3.2).
 *
 * A "surface" (WebSocket chat, project/document/memo dispatcher, future CLI) turns
 * ~120 lines of host-reply plumbing into one `runTurn()` call: typing state,
 * activity broadcasting, message persistence and streaming all live here.
 */

export interface SurfaceTurnOptions {
  accountId: string;
  agentId: string;
  /** Resolved conversation. Callers pass a concrete id; omitted = legacy default. */
  sessionId?: string;
  /** Project this turn works on, so parallel sessions queue instead of colliding. */
  projectId?: string;
  text: string;
  source: TurnInput['source'];
  model?: string;
  thinkingLevel?: string;
  media?: TurnInput['media'];
  /** Custom delivery (attachments, document cards…). Defaults to a plain text message. */
  deliver?: (msg: DeliveredMessage) => Promise<void>;
}

async function defaultDeliver(
  accountId: string,
  agentId: string,
  sessionId: string,
  msg: DeliveredMessage,
): Promise<void> {
  // Same delivery rules as the websocket surface: text in its own bubble and
  // every attachment (voice, image…) as a dedicated message row.
  await deliverOutboundMessage({
    accountId,
    agentId,
    sessionId,
    message: msg,
    deps: { send: (account, payload) => sendToClientByAccountId(account, payload) },
  });
}

export async function runSurfaceTurn(options: SurfaceTurnOptions): Promise<TurnResult> {
  const { accountId, source } = options;
  const agentId = String(options.agentId || '').trim();
  if (!agentId) throw new Error('agentId is required');

  // The engine falls back to the agent's *active* session when no id is given, but
  // delivery and every trace frame use this value. If the two disagree, the reply
  // is persisted with `session_id = NULL` — an orphan row that disappears on the
  // next transcript load. So pin the conversation down before the turn starts.
  let sessionId = String(options.sessionId || '').trim();
  if (!sessionId) {
    const resolved = await resolveSession({ accountId, agentId, requested: '' });
    sessionId = resolved.id;
  }

  sendToClientByAccountId(accountId, { type: 'typing_start', agent_id: agentId, session_id: sessionId });
  publishAgentActivity(accountId, agentId, 'thinking', { sessionId });

  // Non-chat surfaces (project / document / memo) reuse the exact same trace
  // contract as the websocket chat: same frames, same live snapshot.
  const trace = createTraceBroadcaster({
    accountId,
    agentId,
    sessionId,
    send: (payload) => sendToClientByAccountId(accountId, payload),
  });

  try {
    const result = await getAgentEngine().runTurn({
      accountId,
      agentId,
      sessionId,
      projectId: options.projectId,
      text: options.text,
      source,
      media: options.media,
      modelOverride: options.model,
      thinkingLevelOverride: options.thinkingLevel as ThinkingLevel | undefined,
      onActivity: (evt) => {
        publishAgentActivity(accountId, agentId, evt.status, { toolName: evt.toolName, sessionId });
      },
      onStreamDelta: (evt) => trace.onStreamDelta(evt),
      onTurnEvent: (evt) => trace.onTurnEvent(evt),
      onToolEvent: (evt) => trace.onToolEvent(evt),
      onContextUsage: (evt) => trace.onContextUsage(evt),
      onSessionCompacted: (evt) => trace.onSessionCompacted(evt),
      onDeliverMessage: options.deliver
        ? async (msg) => {
            await options.deliver!(msg);
          }
        : async (msg) => {
            await defaultDeliver(accountId, agentId, sessionId, msg);
          },
    });

    if (result.status === 'failed' || result.status === 'max_tokens') {
      publishAgentActivity(accountId, agentId, 'failed', { sessionId });
    } else if (result.status === 'aborted') {
      publishAgentActivity(accountId, agentId, 'idle', { sessionId });
    } else {
      publishAgentActivity(accountId, agentId, 'succeeded', { sessionId });
    }
    return result;
  } catch (err) {
    publishAgentActivity(accountId, agentId, 'failed', { sessionId });
    logger.error(`surface turn failed (${source}/${agentId}/${sessionId || '-'}): ${String(err)}`);
    throw err;
  } finally {
    sendToClientByAccountId(accountId, { type: 'typing_stop', agent_id: agentId, session_id: sessionId });
  }
}
