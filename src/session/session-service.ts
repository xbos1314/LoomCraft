import * as sessionsDB from '../db/sessions.js';
import * as messageDB from '../db/message.js';
import * as miniprogramDB from '../db/miniprograms.js';
import { getSessionStore } from '../engine/session/session-store.js';
import { getAgentEngine } from '../engine/runtime-registry.js';
import { logger } from '../util/logger.js';
import type { SessionRecord, SessionStatus } from '../db/sessions.js';
import { newSessionId } from '../db/sessions.js';

/**
 * Conversation lifecycle: catalog rows (`sessions.db`), journals on disk and the
 * message transcript must agree. This module is the only place that mutates all
 * three, so HTTP handlers and dispatchers stay thin.
 */

export class SessionError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(message: string, statusCode = 400, code = 'SESSION_ERROR') {
    super(message);
    this.name = 'SessionError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SessionSummary extends SessionRecord {
  messageCount: number;
  lastMessageAt: number;
  preview: string;
  /** `inbound` = the human, `outbound` = the agent. Empty when unknown. */
  lastDirection: string;
  /** Any session of the agent currently runs a turn. */
  busy: boolean;
  /** This exact conversation is running a turn. */
  running: boolean;
}

function compileTitle(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** Adopts journals that exist on disk but have no catalog row yet. */
export async function syncAgentSessions(accountId: string, agentId: string): Promise<void> {
  const store = getSessionStore();
  let ids: string[] = [];
  try {
    ids = await store.listSessionIds(accountId, agentId);
  } catch {
    return;
  }
  if (ids.length === 0) return;
  for (const id of ids) {
    const existing = await sessionsDB.getSessionById(id);
    if (existing) {
      if (existing.accountId !== accountId || existing.agentId !== agentId) {
        logger.warn(`Session ${id} already owned by ${existing.accountId}/${existing.agentId}, skipping adopt`);
      }
      continue;
    }
    const header = await store.readSessionHeader(accountId, agentId, id);
    // A journal holding nothing but `session_start` is not a conversation: older
    // builds minted one on every `/new`. Listing it would show blank rows.
    if (!header.hasContent) continue;
    await sessionsDB.ensureSessionRecord({
      id,
      accountId,
      agentId,
      title: compileTitle(header.titleHint),
      createdAt: header.createdAt || undefined,
    });
  }
}

/** Session row for an id, adopting or creating the journal when needed. */
export async function ensureSession(
  accountId: string,
  agentId: string,
  sessionId: string,
): Promise<SessionRecord> {
  const id = String(sessionId || '').trim();
  if (!id) throw new SessionError('缺少会话标识', 400, 'SESSION_REQUIRED');
  const existing = await sessionsDB.getSessionForOwner(id, accountId, agentId);
  if (existing) return existing;

  // `sessions.id` is globally unique, so an id owned by someone else must be
  // rejected here — otherwise the INSERT below hits a primary-key collision and
  // the caller sees a 500 instead of a clear 403.
  if (await sessionsDB.getSessionById(id)) {
    throw new SessionError('会话不属于当前账号或智能体', 403, 'SESSION_FORBIDDEN');
  }

  const store = getSessionStore();
  const header = await store.readSessionHeader(accountId, agentId, id);
  if (!header.exists) throw new SessionError('会话不存在', 404, 'SESSION_NOT_FOUND');
  await store.ensureSession(accountId, agentId, id);
  return sessionsDB.ensureSessionRecord({
    id,
    accountId,
    agentId,
    title: compileTitle(header.titleHint),
    createdAt: header.createdAt || undefined,
  });
}

/** Creates a brand-new conversation with its own journal and catalog row. */
export async function createSession(params: {
  accountId: string;
  agentId: string;
  title?: string;
  projectId?: string;
}): Promise<SessionRecord> {
  const store = getSessionStore();
  const sessionId = await store.createSession(params.accountId, params.agentId);
  return sessionsDB.createSession({
    id: sessionId,
    accountId: params.accountId,
    agentId: params.agentId,
    title: compileTitle(params.title || ''),
    titleSource: params.title ? 'manual' : 'auto',
    projectId: params.projectId,
  });
}

/**
 * Sentinel a client sends when the user has not chosen a conversation yet ("start
 * fresh"). The session is only minted once real content arrives, so an abandoned
 * draft never leaves an empty row behind.
 */
export const NEW_SESSION_ID = '__new__';

/**
 * The conversation a request should run in.
 *
 * `requested` wins (after ownership/archive checks). Otherwise the most recently
 * used conversation of the agent, materialised from the journal if the catalog
 * is still empty. Legacy clients that never send a session id therefore keep
 * working against a real session instead of an implicit agent-wide bucket.
 */
export async function resolveSession(params: {
  accountId: string;
  agentId: string;
  requested?: string;
  allowArchived?: boolean;
}): Promise<SessionRecord> {
  const requested = String(params.requested || '').trim();
  // "Start fresh": the client wants a brand-new conversation, but the id only
  // exists once this request is actually persisted.
  if (requested === NEW_SESSION_ID) {
    return createSession({ accountId: params.accountId, agentId: params.agentId });
  }
  if (requested) {
    const record = await ensureSession(params.accountId, params.agentId, requested);
    if (record.accountId !== params.accountId || record.agentId !== params.agentId) {
      throw new SessionError('会话不属于当前账号或智能体', 403, 'SESSION_FORBIDDEN');
    }
    if (record.status === 'archived' && !params.allowArchived) {
      throw new SessionError('该会话已归档，取消归档后才能继续对话', 409, 'SESSION_ARCHIVED');
    }
    return record;
  }

  await syncAgentSessions(params.accountId, params.agentId);
  const latest = await sessionsDB.getLatestActiveSession(params.accountId, params.agentId);
  if (latest) {
    await getSessionStore().ensureSession(params.accountId, params.agentId, latest.id);
    return latest;
  }
  return createSession({ accountId: params.accountId, agentId: params.agentId });
}

export async function listSessionSummaries(params: {
  accountId: string;
  agentId?: string;
  status?: SessionStatus | 'all';
  limit?: number;
  offset?: number;
}): Promise<SessionSummary[]> {
  if (params.agentId) await syncAgentSessions(params.accountId, params.agentId);
  const rows = await sessionsDB.listSessions({
    accountId: params.accountId,
    agentId: params.agentId,
    status: params.status,
    limit: params.limit,
    offset: params.offset,
  });
  if (rows.length === 0) return [];

  const stats = await messageDB.getSessionMessageStats({
    accountId: params.accountId,
    agentId: params.agentId,
    sessionIds: rows.map((row) => row.id),
  });

  const runningByAgent = new Map<string, Set<string>>();
  if (params.agentId) {
    runningByAgent.set(params.agentId, new Set(getAgentEngine().runningSessionIds?.(params.accountId, params.agentId) || []));
  } else {
    for (const agentId of new Set(rows.map((row) => row.agentId))) {
      const ids = getAgentEngine().runningSessionIds?.(params.accountId, agentId) || [];
      runningByAgent.set(agentId, new Set(ids));
    }
  }

  return rows.map((row) => {
    const stat = stats.get(row.id);
    const running = runningByAgent.get(row.agentId)?.has(row.id) ?? false;
    return {
      ...row,
      messageCount: stat?.count ?? 0,
      lastMessageAt: stat?.lastAt ?? row.updatedAt,
      preview: stat?.preview ?? '',
      lastDirection: stat?.lastDirection ?? '',
      busy: running,
      running,
    };
  });
}

export async function getSessionSummary(accountId: string, agentId: string, sessionId: string): Promise<SessionSummary | null> {
  const rows = await listSessionSummaries({ accountId, agentId, status: 'all' });
  return rows.find((row) => row.id === sessionId) ?? null;
}

export async function renameSession(
  accountId: string,
  agentId: string,
  sessionId: string,
  title: string,
): Promise<SessionRecord> {
  const record = await requireOwned(accountId, agentId, sessionId);
  const next = compileTitle(title);
  if (!next) throw new SessionError('会话标题不能为空', 400, 'INVALID_TITLE');
  return (await sessionsDB.updateSession(record.id, { title: next, titleSource: 'manual' })) || record;
}

export async function setSessionArchived(
  accountId: string,
  agentId: string,
  sessionId: string,
  archived: boolean,
): Promise<SessionRecord> {
  const record = await requireOwned(accountId, agentId, sessionId);
  if (archived && getAgentEngine().isBusy(accountId, agentId, record.id)) {
    throw new SessionError('该会话正在执行任务，请先停止或等待完成后再归档', 409, 'SESSION_BUSY');
  }
  return (await sessionsDB.updateSession(record.id, { status: archived ? 'archived' : 'active' })) || record;
}

export async function setSessionPinned(
  accountId: string,
  agentId: string,
  sessionId: string,
  pinned: boolean,
): Promise<SessionRecord> {
  const record = await requireOwned(accountId, agentId, sessionId);
  return (await sessionsDB.updateSession(record.id, { pinned })) || record;
}

export async function bindSessionToProject(
  accountId: string,
  agentId: string,
  sessionId: string,
  projectId: string,
): Promise<void> {
  const record = await requireOwned(accountId, agentId, sessionId);
  await sessionsDB.updateSession(record.id, { projectId });
}

/**
 * Hard delete: transcript (with owned files), journal and catalog row.
 * Refuses while the conversation is mid-turn so a running agent never loses its
 * context underneath itself.
 */
export async function deleteSession(
  accountId: string,
  agentId: string,
  sessionId: string,
): Promise<{ messages: number }> {
  const record = await requireOwned(accountId, agentId, sessionId);
  if (getAgentEngine().isBusy(accountId, agentId, record.id)) {
    throw new SessionError('该会话正在执行任务，请先停止后再删除', 409, 'SESSION_BUSY');
  }
  const messages = await messageDB.deleteMessagesBySession(accountId, agentId, record.id);
  await getSessionStore().deleteSession(accountId, agentId, record.id);
  await sessionsDB.deleteSessionRecord(record.id);
  await miniprogramDB.detachProjectsFromSession(accountId, record.id);
  return { messages };
}

async function requireOwned(accountId: string, agentId: string, sessionId: string): Promise<SessionRecord> {
  const id = String(sessionId || '').trim();
  if (!id) throw new SessionError('缺少会话标识', 400, 'SESSION_REQUIRED');
  const record = await sessionsDB.getSessionForOwner(id, accountId, agentId);
  if (!record) throw new SessionError('会话不存在', 404, 'SESSION_NOT_FOUND');
  return record;
}

/** Used by migration: id generator re-exported for callers that need a hint. */
export { newSessionId };
