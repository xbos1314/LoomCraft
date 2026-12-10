import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type * as MigrateModule from './migrate.js';
import type * as SessionsDBModule from '../db/sessions.js';
import type * as MessageDBModule from '../db/message.js';
import type * as StoreModule from '../engine/session/session-store.js';

/**
 * Migration must turn the pre-session world (one implicit conversation per agent
 * + `messages` rows without `session_id`) into real conversations without losing
 * or duplicating anything, and it must be safe to run on every boot.
 */

const ACCOUNT = 'acc_migrate';
const AGENT = 'milo';

let migrate: typeof MigrateModule;
let sessionsDB: typeof SessionsDBModule;
let messageDB: typeof MessageDBModule;
let storeMod: typeof StoreModule;
let dataDir = '';
const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-session-migrate-'));
  process.env.LOOMCRAFT_DATA_DIR = dataDir;
  vi.resetModules();

  storeMod = await import('../engine/session/session-store.js');
  storeMod.setSessionStoreForTests(new storeMod.SessionStore(dataDir));
  sessionsDB = await import('../db/sessions.js');
  messageDB = await import('../db/message.js');
  migrate = await import('./migrate.js');
});

afterEach(() => {
  storeMod?.setSessionStoreForTests(null);
  if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
  else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function writeLegacyJournal(sessionId: string, firstUtterance: string, startedAt: number) {
  const store = storeMod.getSessionStore();
  // Legacy layout: meta.json already points at the one implicit conversation.
  const dir = store.sessionDir(ACCOUNT, AGENT);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    store.metaPath(ACCOUNT, AGENT),
    JSON.stringify(
      {
        activeSessionId: sessionId,
        modelOverride: '',
        thinkingLevel: 'medium',
        createdAt: startedAt,
        updatedAt: startedAt,
        totalInputTokens: 0,
        totalOutputTokens: 0,
      },
      null,
      2,
    ),
    'utf8',
  );
  await store.appendEvent(
    ACCOUNT,
    AGENT,
    { type: 'session_start', id: sessionId, accountId: ACCOUNT, agentId: AGENT, ts: startedAt },
    sessionId,
  );
  await store.appendEvent(
    ACCOUNT,
    AGENT,
    {
      type: 'user_message',
      turnId: 'turn_legacy',
      content: [{ type: 'text', text: firstUtterance }],
      ts: startedAt + 5,
    },
    sessionId,
  );
  return store;
}

describe('session migration', () => {
  it('adopts a journal that predates the catalog and derives its title', async () => {
    const startedAt = Date.now() - 7 * 86_400_000;
    await writeLegacyJournal('sess_old_1', '帮我做一个番茄钟', startedAt);
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(0);

    // Legacy transcript rows for the same owner make the account discoverable.
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      direction: 'inbound',
      contentType: 'text',
      content: '帮我做一个番茄钟',
    });

    const report = await migrate.migrateSessions();
    expect(report.adopted).toBe(1);

    const adopted = await sessionsDB.getSessionById('sess_old_1');
    expect(adopted).toMatchObject({
      accountId: ACCOUNT,
      agentId: AGENT,
      title: '帮我做一个番茄钟',
      titleSource: 'auto',
      status: 'active',
    });
    // Creation time comes from the journal's first event, not from migration time.
    expect(adopted?.createdAt).toBe(startedAt);
  });

  it('attaches pre-session message rows to the agent active conversation', async () => {
    const startedAt = Date.now() - 3_600_000;
    const store = await writeLegacyJournal('sess_old_2', '做一个倒计时卡片', startedAt);
    const meta = await store.readMeta(ACCOUNT, AGENT);
    expect(meta.activeSessionId).toBe('sess_old_2');

    for (const content of ['做一个倒计时卡片', '字体大一点']) {
      await messageDB.createMessage({
        accountId: ACCOUNT,
        agentId: AGENT,
        direction: 'inbound',
        contentType: 'text',
        content,
      });
    }

    const report = await migrate.migrateSessions();
    expect(report.backfilled).toBe(2);

    const rows = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, page: 1, pageSize: 50 });
    expect(rows.data).toHaveLength(2);
    for (const row of rows.data) expect(row.sessionId).toBe('sess_old_2');
    expect(await messageDB.listUnassignedSessionOwners()).toEqual([]);
  });

  it('is idempotent when the boot runs it again', async () => {
    await writeLegacyJournal('sess_old_3', '帮我做个测试报告', Date.now() - 60_000);
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      direction: 'inbound',
      contentType: 'text',
      content: '帮我做个测试报告',
    });

    const first = await migrate.migrateSessions();
    expect(first.adopted).toBe(1);
    expect(first.backfilled).toBe(1);

    const second = await migrate.migrateSessions();
    expect(second.adopted).toBe(0);
    expect(second.backfilled).toBe(0);
    expect(second.owners).toBe(0);

    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(1);
  });

  it('synthesises a conversation from the transcript when no journal exists', async () => {
    const createdAt = Date.now() - 2 * 86_400_000;
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      direction: 'inbound',
      contentType: 'text',
      content: '做个喝水提醒',
    });

    const before = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, page: 1, pageSize: 10 });
    expect(before.data[0].sessionId).toBe('');
    expect(createdAt).toBeLessThan(Date.now());

    const report = await migrate.migrateSessions();
    expect(report.backfilled).toBe(1);

    const sessions = await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].title).toBe('做个喝水提醒');

    const rows = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, page: 1, pageSize: 10 });
    expect(rows.data[0].sessionId).toBe(sessions[0].id);
    // The journal is materialised on disk as well.
    const store = storeMod.getSessionStore();
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, sessions[0].id))).toBe(true);
  });

  it('prunes empty journals and repoints the active session', async () => {
    const startedAt = Date.now() - 120_000;
    const store = await writeLegacyJournal('sess_real', '做个汇率换算器', startedAt);
    // Old `/new` handling left this behind: one line, no conversation.
    await store.appendEvent(
      ACCOUNT,
      AGENT,
      { type: 'session_start', id: 'sess_ghost', accountId: ACCOUNT, agentId: AGENT, ts: startedAt },
      'sess_ghost',
    );
    await store.ensureSession(ACCOUNT, AGENT, 'sess_ghost');
    expect((await store.readMeta(ACCOUNT, AGENT)).activeSessionId).toBe('sess_ghost');
    // Migration only touches owners it can discover through the transcript.
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      direction: 'inbound',
      contentType: 'text',
      content: '做个汇率换算器',
    });

    const report = await migrate.migrateSessions();
    expect(report.pruned).toBe(1);
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, 'sess_ghost'))).toBe(false);
    expect(await sessionsDB.getSessionById('sess_ghost')).toBeNull();

    // Legacy clients must not keep landing on the deleted journal.
    expect((await store.readMeta(ACCOUNT, AGENT)).activeSessionId).toBe('sess_real');
    const listed = await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' });
    expect(listed.map((row) => row.id)).toEqual(['sess_real']);
  });

  it('keeps an empty journal that the user legitimately opened', async () => {
    const record = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT, title: '刚建的空会话' });
    const store = storeMod.getSessionStore();
    await store.appendEvent(
      ACCOUNT,
      AGENT,
      { type: 'session_start', id: record.id, accountId: ACCOUNT, agentId: AGENT, ts: Date.now() },
      record.id,
    );

    const report = await migrate.migrateSessions();
    expect(report.pruned).toBe(0);
    expect(await sessionsDB.getSessionById(record.id)).not.toBeNull();
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, record.id))).toBe(true);
  });

  it('never adopts journals of an unknown owner', async () => {
    const orphanDir = path.join(dataDir, 'sessions', 'acc_unknown', AGENT);
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, 'sess_orphan.v1.jsonl'), '', 'utf8');

    const report = await migrate.migrateSessions();
    expect(report.adopted).toBe(0);
    expect(await sessionsDB.getSessionById('sess_orphan')).toBeNull();
  });
});
