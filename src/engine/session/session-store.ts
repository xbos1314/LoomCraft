import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveLoomCraftDataDir } from '../../config/env.js';
import { logger } from '../../util/logger.js';
import type { SessionEvent } from './events.js';
import { parseEventLine, serializeEvent } from './events.js';

export interface SessionMeta {
  activeSessionId: string;
  modelOverride: string;
  thinkingLevel: string;
  createdAt: number;
  updatedAt: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

export interface SessionPreference {
  model: string;
  thinkingLevel: string;
}

const SESSION_FILE_SUFFIX = '.v1.jsonl';

function safeSegment(value: string): string {
  return String(value || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

function newSessionId(): string {
  return `sess_${Date.now().toString(36)}_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

function defaultMeta(): SessionMeta {
  const now = Date.now();
  return {
    activeSessionId: newSessionId(),
    modelOverride: '',
    thinkingLevel: 'medium',
    createdAt: now,
    updatedAt: now,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };
}

/**
 * Event-sourced session storage:
 *   <DATA_DIR>/sessions/<accountId>/<agentId>/meta.json
 *   <DATA_DIR>/sessions/<accountId>/<agentId>/<sessionId>.v1.jsonl
 *
 * `/new` never deletes the previous journal — it just switches `activeSessionId`
 * so the old conversation stays available for audit and debugging.
 */
export class SessionStore {
  private readonly baseDir: string;

  constructor(dataDir?: string) {
    this.baseDir = dataDir || resolveLoomCraftDataDir();
  }

  sessionDir(accountId: string, agentId: string): string {
    return path.join(this.baseDir, 'sessions', safeSegment(accountId), safeSegment(agentId));
  }

  metaPath(accountId: string, agentId: string): string {
    return path.join(this.sessionDir(accountId, agentId), 'meta.json');
  }

  journalPath(accountId: string, agentId: string, sessionId: string): string {
    return path.join(this.sessionDir(accountId, agentId), `${safeSegment(sessionId)}${SESSION_FILE_SUFFIX}`);
  }

  async readMeta(accountId: string, agentId: string): Promise<SessionMeta> {
    const file = this.metaPath(accountId, agentId);
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SessionMeta>;
      if (!parsed.activeSessionId) return defaultMeta();
      const now = Date.now();
      return {
        activeSessionId: String(parsed.activeSessionId),
        modelOverride: String(parsed.modelOverride || ''),
        thinkingLevel: String(parsed.thinkingLevel || 'medium'),
        createdAt: Number(parsed.createdAt || now),
        updatedAt: Number(parsed.updatedAt || now),
        totalInputTokens: Number(parsed.totalInputTokens || 0),
        totalOutputTokens: Number(parsed.totalOutputTokens || 0),
      };
    } catch {
      return defaultMeta();
    }
  }

  private async writeMeta(accountId: string, agentId: string, meta: SessionMeta): Promise<void> {
    const dir = this.sessionDir(accountId, agentId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(this.metaPath(accountId, agentId), JSON.stringify(meta, null, 2), 'utf8');
  }

  /**
   * Ensure the session directory/meta/journal exist.
   *
   * `sessionId` is explicit now that one agent can own many parallel sessions;
   * omitting it keeps the legacy behaviour of using `meta.activeSessionId`.
   * Opening a session also re-points `activeSessionId` so old clients (which
   * never send a session id) follow the conversation the user just picked.
   */
  async ensureSession(
    accountId: string,
    agentId: string,
    sessionId?: string,
  ): Promise<{ meta: SessionMeta; sessionId: string; created: boolean }> {
    const file = this.metaPath(accountId, agentId);
    let created = false;
    let meta: SessionMeta;
    try {
      await fs.access(file);
      meta = await this.readMeta(accountId, agentId);
    } catch {
      meta = defaultMeta();
      await this.writeMeta(accountId, agentId, meta);
      created = true;
    }

    const requested = String(sessionId || '').trim();
    const target = requested || meta.activeSessionId;
    if (requested && requested !== meta.activeSessionId) {
      meta = { ...meta, activeSessionId: requested, updatedAt: Date.now() };
      await this.writeMeta(accountId, agentId, meta);
    }

    try {
      await fs.access(this.journalPath(accountId, agentId, target));
    } catch {
      await fs.mkdir(this.sessionDir(accountId, agentId), { recursive: true });
      await fs.writeFile(this.journalPath(accountId, agentId, target), '', 'utf8');
      if (!created) created = true;
    }
    if (created) {
      await this.appendEvent(
        accountId,
        agentId,
        {
          type: 'session_start',
          id: target,
          accountId,
          agentId,
          ts: Date.now(),
        },
        target,
      );
    }
    return { meta, sessionId: target, created };
  }

  async appendEvent(accountId: string, agentId: string, event: SessionEvent, sessionId?: string): Promise<void> {
    const meta = await this.readMeta(accountId, agentId);
    const target = String(sessionId || meta.activeSessionId);
    const journal = this.journalPath(accountId, agentId, target);
    await fs.mkdir(path.dirname(journal), { recursive: true });
    await fs.appendFile(journal, serializeEvent(event), 'utf8');
    meta.updatedAt = Date.now();
    await this.writeMeta(accountId, agentId, meta);
  }

  /**
   * Cheap header read used by the session catalog: first user utterance (for the
   * auto title) and the creation timestamp, without loading a multi-MB journal.
   *
   * `hasContent` distinguishes a real conversation from a journal that only ever
   * received `session_start` (an artefact of older `/new` handling). Such empties
   * must never be listed or adopted as conversations.
   */
  async readSessionHeader(
    accountId: string,
    agentId: string,
    sessionId: string,
  ): Promise<{ titleHint: string; createdAt: number; hasContent: boolean; exists: boolean }> {
    const journal = this.journalPath(accountId, agentId, sessionId);
    let handle: FileHandle | null = null;
    try {
      handle = await fs.open(journal, 'r');
      const buffer = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const chunk = buffer.subarray(0, bytesRead).toString('utf8');
      let createdAt = 0;
      let titleHint = '';
      let hasContent = false;
      for (const line of chunk.split('\n')) {
        const event = parseEventLine(line);
        if (!event) continue;
        if (event.type !== 'session_start') hasContent = true;
        if (!createdAt && typeof (event as { ts?: number }).ts === 'number') {
          createdAt = (event as { ts: number }).ts;
        }
        if (event.type === 'user_message' && !titleHint) {
          const text = event.content
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join(' ')
            .trim();
          if (text && !text.startsWith('[系统提示]')) {
            titleHint = text.replace(/\s+/g, ' ').slice(0, 40);
          }
        }
      }
      return { titleHint, createdAt, hasContent, exists: true };
    } catch {
      return { titleHint: '', createdAt: 0, hasContent: false, exists: false };
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async readSessionEvents(accountId: string, agentId: string, sessionId: string): Promise<SessionEvent[]> {
    try {
      const raw = await fs.readFile(this.journalPath(accountId, agentId, sessionId), 'utf8');
      return raw
        .split('\n')
        .map((line) => parseEventLine(line))
        .filter((event): event is SessionEvent => event != null);
    } catch {
      return [];
    }
  }

  async readActiveEvents(accountId: string, agentId: string, sessionId?: string): Promise<SessionEvent[]> {
    const target = String(sessionId || '').trim();
    if (target) return this.readSessionEvents(accountId, agentId, target);
    const meta = await this.readMeta(accountId, agentId);
    return this.readSessionEvents(accountId, agentId, meta.activeSessionId);
  }

  async listSessionIds(accountId: string, agentId: string): Promise<string[]> {
    try {
      const dir = this.sessionDir(accountId, agentId);
      const entries = await fs.readdir(dir);
      return entries
        .filter((name) => name.endsWith(SESSION_FILE_SUFFIX))
        .map((name) => name.slice(0, -SESSION_FILE_SUFFIX.length))
        .sort();
    } catch {
      return [];
    }
  }

  /**
   * Explicitly opens (and creates when missing) a brand-new conversation.
   *
   * Deliberately does *not* go through `ensureSession()`: on a brand-new agent
   * that would first mint a throwaway journal for the default `activeSessionId`,
   * which later shows up as a phantom empty conversation in the session list.
   * Here the new id is chosen before anything is written, so exactly one
   * journal is created.
   */
  async createSession(accountId: string, agentId: string): Promise<string> {
    const meta = await this.readMeta(accountId, agentId);
    const sessionId = newSessionId();
    const next: SessionMeta = {
      ...meta,
      activeSessionId: sessionId,
      updatedAt: Date.now(),
    };
    await this.writeMeta(accountId, agentId, next);
    await fs.mkdir(this.sessionDir(accountId, agentId), { recursive: true });
    await fs.writeFile(this.journalPath(accountId, agentId, sessionId), '', 'utf8');
    await this.appendEvent(
      accountId,
      agentId,
      {
        type: 'session_start',
        id: sessionId,
        accountId,
        agentId,
        ts: Date.now(),
      },
      sessionId,
    );
    return sessionId;
  }

  /** Hard-deletes one journal. The caller owns catalog + message cleanup. */
  async deleteSession(accountId: string, agentId: string, sessionId: string): Promise<void> {
    const target = String(sessionId || '').trim();
    if (!target) return;
    try {
      await fs.rm(this.journalPath(accountId, agentId, target), { force: true });
    } catch (err) {
      logger.warn(`Failed to delete session journal ${accountId}/${agentId}/${target}: ${String(err)}`);
    }
    const meta = await this.readMeta(accountId, agentId);
    if (meta.activeSessionId === target) {
      const remaining = await this.listSessionIds(accountId, agentId);
      const next = remaining[0] || newSessionId();
      await this.writeMeta(accountId, agentId, { ...meta, activeSessionId: next, updatedAt: Date.now() });
    }
  }

  /** `/new`: keep the current journal on disk and start a clean context. */
  async resetSession(accountId: string, agentId: string): Promise<string> {
    const sessionId = await this.createSession(accountId, agentId);
    logger.info(`Session reset for ${accountId}/${agentId} -> ${sessionId}`);
    return sessionId;
  }

  async getPreference(accountId: string, agentId: string): Promise<SessionPreference> {
    const meta = await this.readMeta(accountId, agentId);
    return { model: meta.modelOverride, thinkingLevel: meta.thinkingLevel };
  }

  async setPreference(
    accountId: string,
    agentId: string,
    pref: { model?: string; thinkingLevel?: string },
  ): Promise<void> {
    const meta = await this.readMeta(accountId, agentId);
    if (pref.model !== undefined) {
      const next = String(pref.model || '').trim();
      // `__default__` explicitly clears the override (fixes "switch back to default
      // still uses the old model" regression).
      meta.modelOverride = next === '__default__' ? '' : next;
    }
    if (pref.thinkingLevel !== undefined && String(pref.thinkingLevel).trim()) {
      meta.thinkingLevel = String(pref.thinkingLevel).trim().toLowerCase();
    }
    meta.updatedAt = Date.now();
    await this.writeMeta(accountId, agentId, meta);
  }

  async recordUsage(accountId: string, agentId: string, usage: { inputTokens: number; outputTokens: number }): Promise<void> {
    const meta = await this.readMeta(accountId, agentId);
    meta.totalInputTokens += Math.max(0, Math.floor(usage.inputTokens || 0));
    meta.totalOutputTokens += Math.max(0, Math.floor(usage.outputTokens || 0));
    meta.updatedAt = Date.now();
    await this.writeMeta(accountId, agentId, meta);
  }
}

let sharedStore: SessionStore | null = null;

export function getSessionStore(): SessionStore {
  if (!sharedStore) sharedStore = new SessionStore();
  return sharedStore;
}

export function setSessionStoreForTests(store: SessionStore | null): void {
  sharedStore = store;
}
