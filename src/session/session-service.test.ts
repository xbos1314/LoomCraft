import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type * as SessionServiceModule from './session-service.js';
import type * as SessionsDBModule from '../db/sessions.js';
import type * as MessageDBModule from '../db/message.js';
import type * as StoreModule from '../engine/session/session-store.js';
import type * as RegistryModule from '../engine/runtime-registry.js';
import type * as MiniprogramDBModule from '../db/miniprograms.js';
import type * as ActivityModule from './session-activity.js';

/**
 * Session lifecycle is the contract that keeps three stores in agreement:
 * the catalog row, the journal on disk and the message transcript. These tests
 * pin that contract — plus the isolation guarantees (two conversations of the
 * same agent never share context) that the UI relies on.
 */

const ACCOUNT = 'acc_life';
const AGENT = 'milo';

let service: typeof SessionServiceModule;
let sessionsDB: typeof SessionsDBModule;
let messageDB: typeof MessageDBModule;
let storeMod: typeof StoreModule;
let registry: typeof RegistryModule;
let miniprogramDB: typeof MiniprogramDBModule;
let activity: typeof ActivityModule;

let dataDir = '';
let busyKeys = new Set<string>();
const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

function key(accountId: string, agentId: string, sessionId: string): string {
  return `${accountId}::${agentId}::${sessionId}`;
}

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-session-service-'));
  process.env.LOOMCRAFT_DATA_DIR = dataDir;
  busyKeys = new Set<string>();
  vi.resetModules();

  storeMod = await import('../engine/session/session-store.js');
  storeMod.setSessionStoreForTests(new storeMod.SessionStore(dataDir));

  sessionsDB = await import('../db/sessions.js');
  messageDB = await import('../db/message.js');
  miniprogramDB = await import('../db/miniprograms.js');
  registry = await import('../engine/runtime-registry.js');
  activity = await import('./session-activity.js');
  service = await import('./session-service.js');

  registry.setAgentEngine({
    isBusy: (accountId: string, agentId: string, sessionId?: string) => {
      if (sessionId) return busyKeys.has(key(accountId, agentId, sessionId));
      return [...busyKeys].some((k) => k.startsWith(`${accountId}::${agentId}`));
    },
    runningSessionIds: (accountId: string, agentId: string) =>
      [...busyKeys]
        .filter((k) => k.startsWith(`${accountId}::${agentId}::`))
        .map((k) => k.slice(`${accountId}::${agentId}::`.length)),
  } as unknown as Parameters<typeof registry.setAgentEngine>[0]);
});

afterEach(() => {
  registry?.setAgentEngine(null);
  storeMod?.setSessionStoreForTests(null);
  if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
  else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('session lifecycle', () => {
  it('materialises a journal and a catalog row when a session is created', async () => {
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT, title: '第一个会话' });

    expect(record.status).toBe('active');
    expect(record.title).toBe('第一个会话');
    expect(record.titleSource).toBe('manual');
    expect(await sessionsDB.getSessionById(record.id)).not.toBeNull();

    const store = storeMod.getSessionStore();
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, record.id))).toBe(true);
    expect((await store.readMeta(ACCOUNT, AGENT)).activeSessionId).toBe(record.id);

    const events = await store.readSessionEvents(ACCOUNT, AGENT, record.id);
    expect(events.map((event) => event.type)).toEqual(['session_start']);
  });

  it('falls back to the most recently active conversation when the client sends no id', async () => {
    const older = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });

    const resolved = await service.resolveSession({ accountId: ACCOUNT, agentId: AGENT });
    expect(resolved.id).toBe(newer.id);
    // Legacy callers must not create extra conversations on every message.
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(2);
    expect(older.id).not.toBe(newer.id);
  });

  it('creates a first conversation on demand for a brand-new agent', async () => {
    const resolved = await service.resolveSession({ accountId: ACCOUNT, agentId: 'fresh-agent' });
    expect(resolved.id).toMatch(/^sess_/);
    expect(resolved.status).toBe('active');
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: 'fresh-agent', status: 'all' })).toBe(1);
  });

  it('mints a brand-new conversation for the draft sentinel on every send', async () => {
    const first = await service.resolveSession({
      accountId: ACCOUNT,
      agentId: AGENT,
      requested: service.NEW_SESSION_ID,
    });
    const second = await service.resolveSession({
      accountId: ACCOUNT,
      agentId: AGENT,
      requested: service.NEW_SESSION_ID,
    });

    // "New conversation" must never be a silent alias of the latest one.
    expect(first.id).not.toBe(second.id);
    expect(second.status).toBe('active');
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(2);
    // Both are real conversations: journal on disk plus catalog row.
    const store = storeMod.getSessionStore();
    expect((await store.listSessionIds(ACCOUNT, AGENT)).sort()).toEqual([first.id, second.id].sort());
  });

  it('adopts a journal that exists on disk but has no catalog row', async () => {
    const store = storeMod.getSessionStore();
    const legacyId = 'sess_legacy_on_disk';
    await store.appendEvent(
      ACCOUNT,
      AGENT,
      {
        type: 'user_message',
        turnId: 'turn_1',
        content: [{ type: 'text', text: '帮我做一个记账本' }],
        ts: Date.now() - 60_000,
      },
      legacyId,
    );

    const listed = await service.listSessionSummaries({ accountId: ACCOUNT, agentId: AGENT, status: 'all' });
    expect(listed.map((row) => row.id)).toContain(legacyId);
    const adopted = listed.find((row) => row.id === legacyId)!;
    expect(adopted.title).toBe('帮我做一个记账本');
    expect(adopted.titleSource).toBe('auto');
  });

  it('keeps two conversations of the same agent completely isolated', async () => {
    const a = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const b = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const store = storeMod.getSessionStore();

    await store.appendEvent(
      ACCOUNT,
      AGENT,
      { type: 'user_message', turnId: 'turn_a', content: [{ type: 'text', text: '会话 A 的需求' }], ts: 1 },
      a.id,
    );
    await store.appendEvent(
      ACCOUNT,
      AGENT,
      { type: 'user_message', turnId: 'turn_b', content: [{ type: 'text', text: '会话 B 的需求' }], ts: 2 },
      b.id,
    );

    const eventsA = await store.readSessionEvents(ACCOUNT, AGENT, a.id);
    const eventsB = await store.readSessionEvents(ACCOUNT, AGENT, b.id);
    expect(eventsA).toHaveLength(2);
    expect(eventsB).toHaveLength(2);
    expect(JSON.stringify(eventsA)).not.toContain('会话 B 的需求');
    expect(JSON.stringify(eventsB)).not.toContain('会话 A 的需求');

    // Explicit resolution returns exactly the requested conversation.
    expect((await service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: b.id })).id).toBe(b.id);
    expect((await service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: a.id })).id).toBe(a.id);
  });

  it('refuses to continue an archived conversation until it is unarchived', async () => {
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    await service.setSessionArchived(ACCOUNT, AGENT, record.id, true);

    await expect(
      service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: record.id }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'SESSION_ARCHIVED' });

    // Read paths may still open it (history preview, project context).
    await expect(
      service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: record.id, allowArchived: true }),
    ).resolves.toMatchObject({ id: record.id });

    await service.setSessionArchived(ACCOUNT, AGENT, record.id, false);
    await expect(
      service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: record.id }),
    ).resolves.toMatchObject({ id: record.id, status: 'active' });
  });

  it('rejects a session id that belongs to another account instead of duplicating it', async () => {
    const foreign = await service.createSession({ accountId: 'acc_someone_else', agentId: AGENT });

    await expect(
      service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: foreign.id }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'SESSION_FORBIDDEN' });

    // The intruder must not have created a second row under the same id.
    expect((await sessionsDB.getSessionById(foreign.id))?.accountId).toBe('acc_someone_else');
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(0);
  });

  it('reports 404 for management operations on an unknown conversation', async () => {
    await expect(service.renameSession(ACCOUNT, AGENT, 'sess_missing', 'x')).rejects.toMatchObject({
      statusCode: 404,
      code: 'SESSION_NOT_FOUND',
    });
    await expect(service.deleteSession(ACCOUNT, AGENT, 'sess_missing')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setSessionPinned(ACCOUNT, AGENT, 'sess_missing', true)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('derives counters, previews and running flags for the directory list', async () => {
    const a = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const b = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });

    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: a.id,
      direction: 'inbound',
      contentType: 'text',
      content: '帮我做一个待办清单',
    });
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: a.id,
      direction: 'outbound',
      contentType: 'text',
      content: '好的，这就开始',
    });
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: b.id,
      direction: 'inbound',
      contentType: 'text',
      content: '配色改成深色',
    });

    busyKeys.add(key(ACCOUNT, AGENT, b.id));

    const listed = await service.listSessionSummaries({ accountId: ACCOUNT, agentId: AGENT, status: 'all' });
    const rowA = listed.find((row) => row.id === a.id)!;
    const rowB = listed.find((row) => row.id === b.id)!;

    expect(rowA.messageCount).toBe(2);
    expect(rowA.preview).toBe('好的，这就开始');
    expect(rowA.lastMessageAt).toBeGreaterThan(0);
    expect(rowA.running).toBe(false);
    expect(rowA.busy).toBe(false);

    expect(rowB.messageCount).toBe(1);
    expect(rowB.preview).toBe('配色改成深色');
    expect(rowB.running).toBe(true);
    expect(rowB.busy).toBe(true);
  });

  it('archives, pins and renames without touching other conversations', async () => {
    const a = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const b = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });

    await service.renameSession(ACCOUNT, AGENT, a.id, '  重命名后的标题  ');
    expect((await sessionsDB.getSessionById(a.id))?.title).toBe('重命名后的标题');
    expect((await sessionsDB.getSessionById(a.id))?.titleSource).toBe('manual');

    await expect(service.renameSession(ACCOUNT, AGENT, a.id, '   ')).rejects.toMatchObject({ code: 'INVALID_TITLE' });

    await service.setSessionPinned(ACCOUNT, AGENT, a.id, true);
    await service.setSessionArchived(ACCOUNT, AGENT, b.id, true);

    const all = await service.listSessionSummaries({ accountId: ACCOUNT, agentId: AGENT, status: 'all' });
    // Pinned first, then most recent.
    expect(all[0].id).toBe(a.id);
    expect(all[0].pinned).toBe(true);
    expect(all.find((row) => row.id === b.id)?.status).toBe('archived');

    const activeOnly = await service.listSessionSummaries({ accountId: ACCOUNT, agentId: AGENT, status: 'active' });
    expect(activeOnly.map((row) => row.id)).toEqual([a.id]);
  });

  it('auto-titles a conversation from its first inbound message only', async () => {
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    await activity.noteSessionActivity({ sessionId: record.id, direction: 'inbound', content: '第一句需求：做个天气卡片\n带定位' });

    const titled = await sessionsDB.getSessionById(record.id);
    expect(titled?.title).toBe('第一句需求：做个天气卡片 带定位');
    expect(titled?.titleSource).toBe('auto');

    await activity.noteSessionActivity({ sessionId: record.id, direction: 'inbound', content: '第二句需求' });
    expect((await sessionsDB.getSessionById(record.id))?.title).toBe('第一句需求：做个天气卡片 带定位');

    // Outbound text never names a conversation.
    const other = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    await activity.noteSessionActivity({ sessionId: other.id, direction: 'outbound', content: '智能体的回答' });
    expect((await sessionsDB.getSessionById(other.id))?.title).toBe('');
  });

  it('binds a conversation to a project and unbinds it when the conversation dies', async () => {
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    await miniprogramDB.createMiniprogram({
      appId: 'app_bound',
      accountId: ACCOUNT,
      agentId: AGENT,
      agentSessionId: record.id,
      name: '记账本',
      rootDir: path.join(dataDir, 'projects', 'app_bound'),
      appDir: path.join(dataDir, 'projects', 'app_bound'),
      dataDir: path.join(dataDir, 'projects', 'app_bound', 'data'),
      distDir: path.join(dataDir, 'projects', 'app_bound', 'dist'),
      publicPath: '/p/app_bound/',
      publicUrl: 'https://example.test/p/app_bound/',
    });

    await service.bindSessionToProject(ACCOUNT, AGENT, record.id, 'app_bound');
    expect((await sessionsDB.getSessionById(record.id))?.projectId).toBe('app_bound');
    expect((await miniprogramDB.getMiniprogramByAppId('app_bound'))?.agentSessionId).toBe(record.id);

    await service.deleteSession(ACCOUNT, AGENT, record.id);
    expect((await miniprogramDB.getMiniprogramByAppId('app_bound'))?.agentSessionId).toBe('');
  });

  it('deletes the transcript, the journal and the catalog row together', async () => {
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const survivor = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const store = storeMod.getSessionStore();

    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: record.id,
      direction: 'inbound',
      contentType: 'text',
      content: '要被删掉的消息',
    });
    await store.appendEvent(
      ACCOUNT,
      AGENT,
      { type: 'user_message', turnId: 'turn_x', content: [{ type: 'text', text: '要被删掉的消息' }], ts: 1 },
      record.id,
    );

    const result = await service.deleteSession(ACCOUNT, AGENT, record.id);
    expect(result.messages).toBe(1);

    expect(await sessionsDB.getSessionById(record.id)).toBeNull();
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, record.id))).toBe(false);
    const remaining = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, page: 1, pageSize: 100 });
    expect(remaining.data.filter((row) => row.sessionId === record.id)).toHaveLength(0);

    // The sibling conversation is untouched.
    expect(await sessionsDB.getSessionById(survivor.id)).not.toBeNull();
    expect((await store.readMeta(ACCOUNT, AGENT)).activeSessionId).toBe(survivor.id);
  });

  it('creates exactly one journal for the first conversation of a fresh agent', async () => {
    const store = storeMod.getSessionStore();
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });

    // Regression: `ensureSession()` used to mint a throwaway journal first, which
    // then surfaced as a blank conversation in the list.
    expect(await store.listSessionIds(ACCOUNT, AGENT)).toEqual([record.id]);
    expect((await store.readMeta(ACCOUNT, AGENT)).activeSessionId).toBe(record.id);
  });

  it('never lists a journal that holds nothing but session_start', async () => {
    const store = storeMod.getSessionStore();
    await store.appendEvent(
      ACCOUNT,
      AGENT,
      { type: 'session_start', id: 'sess_only_start', accountId: ACCOUNT, agentId: AGENT, ts: Date.now() },
      'sess_only_start',
    );

    const listed = await service.listSessionSummaries({ accountId: ACCOUNT, agentId: AGENT, status: 'all' });
    expect(listed.map((row) => row.id)).not.toContain('sess_only_start');
    expect(await sessionsDB.getSessionById('sess_only_start')).toBeNull();
  });

  it('answers 404 instead of silently minting a conversation for an unknown id', async () => {
    await expect(
      service.resolveSession({ accountId: ACCOUNT, agentId: AGENT, requested: 'sess_never_existed' }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'SESSION_NOT_FOUND' });
    // Nothing was created behind the client's back.
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(0);
    expect(await storeMod.getSessionStore().listSessionIds(ACCOUNT, AGENT)).toEqual([]);
  });

  it('keeps transcripts separated when queried per conversation', async () => {
    const a = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const b = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });

    for (const [sessionId, text] of [
      [a.id, 'A 的第一条'],
      [b.id, 'B 的第一条'],
      [a.id, 'A 的第二条'],
    ] as const) {
      await messageDB.createMessage({
        accountId: ACCOUNT,
        agentId: AGENT,
        sessionId,
        direction: 'inbound',
        contentType: 'text',
        content: text,
      });
    }

    const onlyA = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, sessionId: a.id, page: 1, pageSize: 50 });
    expect(onlyA.data.map((row) => row.content).sort()).toEqual(['A 的第一条', 'A 的第二条']);
    expect(onlyA.total).toBe(2);

    const onlyB = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, sessionId: b.id, page: 1, pageSize: 50 });
    expect(onlyB.data.map((row) => row.content)).toEqual(['B 的第一条']);

    // Without a session filter the whole agent history is returned (legacy views).
    const all = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, page: 1, pageSize: 50 });
    expect(all.total).toBe(3);
  });

  it('protects a running conversation from being archived or deleted', async () => {
    const record = await service.createSession({ accountId: ACCOUNT, agentId: AGENT });
    busyKeys.add(key(ACCOUNT, AGENT, record.id));

    await expect(service.setSessionArchived(ACCOUNT, AGENT, record.id, true)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SESSION_BUSY',
    });
    await expect(service.deleteSession(ACCOUNT, AGENT, record.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SESSION_BUSY',
    });

    // Unarchiving (i.e. freeing an archived conversation) is always allowed.
    busyKeys.delete(key(ACCOUNT, AGENT, record.id));
    await expect(service.setSessionArchived(ACCOUNT, AGENT, record.id, false)).resolves.toMatchObject({
      status: 'active',
    });
  });
});
