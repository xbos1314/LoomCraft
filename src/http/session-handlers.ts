import http from 'node:http';

import { HttpError, parseBody, requireAuth, sendJson, type ParsedUrl, type RequestContext } from './server.js';
import { canUserAccessAgentWithRbac } from '../auth/rbac.js';
import {
  SessionError,
  createSession,
  deleteSession,
  listSessionSummaries,
  renameSession,
  resolveSession,
  setSessionArchived,
  setSessionPinned,
} from '../session/session-service.js';
import { getSessionStore } from '../engine/session/session-store.js';
import { describeContextStatus } from '../engine/session/compactor.js';
import { resolveContextWindow } from '../engine/llm/model-registry.js';
import { getInboxManager } from '../engine/loop/inbox-manager.js';
import { getLiveTraceStore } from '../engine/loop/live-trace-store.js';
import { getAgentEngine } from '../engine/runtime-registry.js';
import { getSessionForOwner } from '../db/sessions.js';
import { logger } from '../util/logger.js';
import type { SessionSummary } from '../session/session-service.js';
import type { SessionStatus } from '../db/sessions.js';

/**
 * Conversation management endpoints.
 *
 * Every call is scoped to `(accountId, agentId)`; a session id alone is never
 * trusted, so one account can't probe another's conversations.
 */

function serialize(session: SessionSummary) {
  return {
    id: session.id,
    account_id: session.accountId,
    agent_id: session.agentId,
    title: session.title,
    title_source: session.titleSource,
    status: session.status,
    pinned: session.pinned,
    project_id: session.projectId,
    message_count: session.messageCount,
    last_message_at: session.lastMessageAt,
    preview: session.preview,
    /** `inbound` = the human, `outbound` = the agent. Lets clients label a preview. */
    last_direction: session.lastDirection,
    busy: session.busy,
    running: session.running,
    created_at: session.createdAt,
    updated_at: session.updatedAt,
    archived_at: session.archivedAt,
  };
}

async function assertAgentAccess(accountId: string, agentId: string): Promise<void> {
  if (!agentId) throw new SessionError('缺少 agent_id', 400, 'AGENT_REQUIRED');
  if (!(await canUserAccessAgentWithRbac(accountId, agentId))) {
    throw new SessionError('无权访问该智能体', 403, 'AGENT_FORBIDDEN');
  }
}

function handleSessionError(res: http.ServerResponse, err: unknown): void {
  if (err instanceof SessionError) {
    sendJson(res, err.statusCode, { error: err.message, code: err.code });
    return;
  }
  // `requireAuth` / `parseBody` raise HttpError: keep their status (401 with a
  // clear message) instead of reporting a generic 500.
  if (err instanceof HttpError) {
    sendJson(res, err.statusCode, { error: err.message, code: 'HTTP_ERROR' });
    return;
  }
  logger.error(`session handler failed: ${String(err)}`);
  sendJson(res, 500, { error: '会话操作失败' });
}

export async function handleSessionList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    const agentId = String(parsedUrl.searchParams.get('agent_id') || '').trim();
    if (agentId) await assertAgentAccess(accountId, agentId);
    const statusRaw = String(parsedUrl.searchParams.get('status') || 'active');
    const status: SessionStatus | 'all' =
      statusRaw === 'all' || statusRaw === 'archived' ? (statusRaw as 'all' | 'archived') : 'active';
    const limit = parseInt(parsedUrl.searchParams.get('limit') || '60', 10) || 60;
    const offset = parseInt(parsedUrl.searchParams.get('offset') || '0', 10) || 0;

    const sessions = await listSessionSummaries({ accountId, agentId: agentId || undefined, status, limit, offset });
    sendJson(res, 200, {
      code: 0,
      data: {
        sessions: sessions.map(serialize),
        total: sessions.length,
      },
    });
  } catch (err) {
    handleSessionError(res, err);
  }
}

export async function handleSessionCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  _parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    const body = await parseBody<{ agent_id?: string; title?: string; project_id?: string }>(req);
    const agentId = String(body.agent_id || '').trim();
    await assertAgentAccess(accountId, agentId);
    const session = await createSession({
      accountId,
      agentId,
      title: String(body.title || '').trim() || undefined,
      projectId: String(body.project_id || '').trim() || undefined,
    });
    const summaries = await listSessionSummaries({ accountId, agentId, status: 'all' });
    const summary = summaries.find((item) => item.id === session.id);
    sendJson(res, 200, { code: 0, data: { session: summary ? serialize(summary) : serialize({ ...session, messageCount: 0, lastMessageAt: session.updatedAt, preview: '', lastDirection: '', busy: false, running: false }) } });
  } catch (err) {
    handleSessionError(res, err);
  }
}

export async function handleSessionUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    const match = /^\/sessions\/([^/]+)$/.exec(parsedUrl.pathname);
    const sessionId = decodeURIComponent(match?.[1] || '');
    const body = await parseBody<{
      agent_id?: string;
      title?: string;
      status?: SessionStatus;
      pinned?: boolean;
      archived?: boolean;
    }>(req);
    const agentId = String(body.agent_id || parsedUrl.searchParams.get('agent_id') || '').trim();
    await assertAgentAccess(accountId, agentId);

    const requestedStatus: SessionStatus | undefined =
      body.status === 'archived' || body.status === 'active'
        ? body.status
        : typeof body.archived === 'boolean'
          ? body.archived
            ? 'archived'
            : 'active'
          : undefined;
    if (requestedStatus) {
      await setSessionArchived(accountId, agentId, sessionId, requestedStatus === 'archived');
    }
    if (typeof body.pinned === 'boolean') {
      await setSessionPinned(accountId, agentId, sessionId, body.pinned);
    }
    if (typeof body.title === 'string' && body.title.trim()) {
      await renameSession(accountId, agentId, sessionId, body.title);
    }

    const summaries = await listSessionSummaries({ accountId, agentId, status: 'all' });
    const summary = summaries.find((item) => item.id === sessionId);
    if (!summary) throw new SessionError('会话不存在', 404, 'SESSION_NOT_FOUND');
    sendJson(res, 200, { code: 0, data: { session: serialize(summary) } });
  } catch (err) {
    handleSessionError(res, err);
  }
}

export async function handleSessionDelete(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    const match = /^\/sessions\/([^/]+)$/.exec(parsedUrl.pathname);
    const sessionId = decodeURIComponent(match?.[1] || '');
    const agentId = String(
      parsedUrl.searchParams.get('agent_id') ||
        (await readBodyField(req, 'agent_id')) ||
        '',
    ).trim();
    await assertAgentAccess(accountId, agentId);
    const result = await deleteSession(accountId, agentId, sessionId);
    sendJson(res, 200, { code: 0, data: { deleted: true, messages: result.messages } });
  } catch (err) {
    handleSessionError(res, err);
  }
}

export async function handleSessionQueueGet(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    const match = /^\/sessions\/([^/]+)\/queue$/.exec(parsedUrl.pathname);
    const sessionId = decodeURIComponent(match?.[1] || '');
    const agentId = String(parsedUrl.searchParams.get('agent_id') || '').trim();
    await assertAgentAccess(accountId, agentId);
    const snapshot = getInboxManager().getQueueSnapshot(accountId, agentId, sessionId);
    sendJson(res, 200, {
      code: 0,
      data: {
        agent_id: snapshot.agentId,
        session_id: snapshot.sessionId,
        running: snapshot.running,
        paused: snapshot.paused,
        queued: snapshot.queued,
        pending_steers: snapshot.pendingSteers,
      },
    });
  } catch (err) {
    handleSessionError(res, err);
  }
}

/**
 * `GET /api/sessions/:id/live-trace?agent_id=…` (spec §5.4).
 *
 * Read-only recovery path for a page refresh mid-turn. Isolation is enforced
 * three times over: RBAC on the agent, ownership of the conversation record,
 * and the store key itself being `(accountId, agentId, sessionId)` — a wrong
 * agent id can therefore never read a snapshot even by guessing a session id.
 */
export async function handleSessionLiveTrace(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    // Accepts both `/sessions/:id/live-trace` and `/api/sessions/:id/live-trace`.
    const match = /^\/(?:api\/)?sessions\/([^/]+)\/live-trace$/.exec(parsedUrl.pathname);
    const sessionId = decodeURIComponent(match?.[1] || '');
    const agentId = String(parsedUrl.searchParams.get('agent_id') || '').trim();
    await assertAgentAccess(accountId, agentId);
    if (!sessionId) throw new SessionError('缺少会话 id', 400, 'SESSION_REQUIRED');

    // The conversation must belong to this (account, agent) pair. A miss is
    // reported as 404 so probing someone else's session id reveals nothing.
    const session = await getSessionForOwner(sessionId, accountId, agentId);
    if (!session) {
      throw new SessionError('会话不存在', 404, 'SESSION_NOT_FOUND');
    }

    const snapshot = getLiveTraceStore().getLive(accountId, agentId, sessionId);
    sendJson(res, 200, {
      code: 0,
      data: {
        live: snapshot
          ? {
              turnId: snapshot.turnId,
              startedAt: snapshot.startedAt,
              updatedAt: snapshot.updatedAt,
              activeStep: snapshot.activeStep,
              model: snapshot.model,
              thinkingLevel: snapshot.thinkingLevel,
              text: snapshot.text,
              trace: snapshot.trace,
            }
          : null,
      },
    });
  } catch (err) {
    handleSessionError(res, err);
  }
}

/**
 * `GET /api/sessions/:id/context?agent_id=…&model=…` (doc 03 §2.3).
 *
 * Read-only view of the compaction state of one conversation: how full the
 * context window is right now, at what ratio auto-compaction fires, and how many
 * checkpoints the journal holds. Isolation mirrors `live-trace`: RBAC on the
 * agent + ownership of the conversation + the store key itself being
 * `(accountId, agentId, sessionId)`. A wrong agent id can never read a snapshot
 * even by guessing a session id, and a miss reports 404.
 */
export async function handleSessionContext(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  try {
    const { accountId } = requireAuth(ctx);
    // Accepts both `/sessions/:id/context` and `/api/sessions/:id/context`.
    const match = /^\/(?:api\/)?sessions\/([^/]+)\/context$/.exec(parsedUrl.pathname);
    const sessionId = decodeURIComponent(match?.[1] || '');
    if (!sessionId) throw new SessionError('缺少会话 id', 400, 'SESSION_REQUIRED');
    const agentId = String(parsedUrl.searchParams.get('agent_id') || '').trim();
    await assertAgentAccess(accountId, agentId);

    const session = await getSessionForOwner(sessionId, accountId, agentId);
    if (!session) throw new SessionError('会话不存在', 404, 'SESSION_NOT_FOUND');

    const store = getSessionStore();
    const events = await store.readSessionEvents(accountId, agentId, sessionId);
    // The caller may preview a model it has not switched to yet, so an explicit
    // `model` wins over the persisted session preference.
    const requestedModel = String(parsedUrl.searchParams.get('model') || '').trim();
    const preference = await store.getPreference(accountId, agentId);
    const contextWindow = await resolveContextWindow({
      accountId,
      agentId,
      override: requestedModel || preference.model || undefined,
    });
    const status = describeContextStatus({ events, contextWindow });

    sendJson(res, 200, {
      code: 0,
      data: {
        session_id: sessionId,
        agent_id: agentId,
        ...status,
      },
    });
  } catch (err) {
    handleSessionError(res, err);
  }
}

/** DELETE bodies are legal but rarely used; tolerate a missing/!JSON body. */
async function readBodyField(req: http.IncomingMessage, field: string): Promise<string> {
  try {
    const body = await parseBody<Record<string, unknown>>(req);
    const value = body?.[field];
    return value == null ? '' : String(value);
  } catch {
    return '';
  }
}

/**
 * Resolves (or lazily creates) the conversation for a request that may not carry
 * a session id. Also the single entry point dispatchers use for project work.
 */
export async function resolveRequestSession(params: {
  accountId: string;
  agentId: string;
  sessionId?: string;
}): Promise<string> {
  const record = await resolveSession({
    accountId: params.accountId,
    agentId: params.agentId,
    requested: params.sessionId,
  });
  return record.id;
}

/** Opens the active conversation without mutating anything, for read paths. */
export async function peekActiveSessionId(accountId: string, agentId: string): Promise<string> {
  return (await getSessionStore().ensureSession(accountId, agentId)).sessionId;
}

export function engineBusy(accountId: string, agentId: string, sessionId?: string): boolean {
  return getAgentEngine().isBusy(accountId, agentId, sessionId);
}
