import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as sessionsDB from './sessions.js';

const ACCOUNT = 'acc_cat';
const AGENT = 'milo';
const OTHER_ACCOUNT = 'acc_other';

describe('session catalog (sessions.db)', () => {
  let dataDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-sessions-db-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    sessionsDB.resetSessionsDbForTests();
  });

  afterEach(() => {
    sessionsDB.resetSessionsDbForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('creates an active, auto-titled session by default', async () => {
    const record = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    expect(record.id).toMatch(/^sess_/);
    expect(record).toMatchObject({
      accountId: ACCOUNT,
      agentId: AGENT,
      title: '',
      titleSource: 'auto',
      status: 'active',
      pinned: false,
      projectId: '',
      archivedAt: 0,
    });
    expect(fs.existsSync(path.join(dataDir, 'sessions.db'))).toBe(true);
  });

  it('persists across a database reload', async () => {
    const created = await sessionsDB.createSession({
      accountId: ACCOUNT,
      agentId: AGENT,
      title: '做个小游戏',
      titleSource: 'manual',
      projectId: 'app_1',
    });
    sessionsDB.resetSessionsDbForTests();
    const reloaded = await sessionsDB.getSessionById(created.id);
    expect(reloaded?.title).toBe('做个小游戏');
    expect(reloaded?.titleSource).toBe('manual');
    expect(reloaded?.projectId).toBe('app_1');
  });

  it('ensureSessionRecord is idempotent and adopts an earlier timestamp', async () => {
    const early = Date.now() - 86_400_000;
    const first = await sessionsDB.ensureSessionRecord({
      id: 'sess_legacy',
      accountId: ACCOUNT,
      agentId: AGENT,
      title: '历史会话',
      createdAt: early,
    });
    expect(first.createdAt).toBe(early);

    const again = await sessionsDB.ensureSessionRecord({
      id: 'sess_legacy',
      accountId: ACCOUNT,
      agentId: AGENT,
      title: '不该覆盖',
    });
    expect(again.id).toBe('sess_legacy');
    expect(again.title).toBe('历史会话');
    expect(again.createdAt).toBe(early);
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(1);
  });

  it('orders pinned sessions first, then by most recent activity', async () => {
    const a = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT, title: 'A' });
    const b = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT, title: 'B' });
    const c = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT, title: 'C' });

    // Make the ordering deterministic regardless of millisecond collisions.
    await sessionsDB.updateSession(a.id, {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    await sessionsDB.updateSession(b.id, {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    await sessionsDB.updateSession(c.id, {});
    expect((await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT })).map((s) => s.id)).toEqual([
      c.id,
      b.id,
      a.id,
    ]);

    await sessionsDB.updateSession(a.id, { pinned: true });
    expect((await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT })).map((s) => s.id)).toEqual([
      a.id,
      c.id,
      b.id,
    ]);
  });

  it('filters by agent, account and status', async () => {
    const mine = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const sibling = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: 'nova' });
    const foreign = await sessionsDB.createSession({ accountId: OTHER_ACCOUNT, agentId: AGENT });

    expect((await sessionsDB.listSessions({ accountId: ACCOUNT })).map((s) => s.id).sort()).toEqual(
      [mine.id, sibling.id].sort(),
    );
    expect((await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT })).map((s) => s.id)).toEqual([mine.id]);
    // Same session id space is per-account: another account never sees these.
    expect(await sessionsDB.listSessions({ accountId: OTHER_ACCOUNT, agentId: AGENT })).toHaveLength(1);
    expect((await sessionsDB.getSessionForOwner(foreign.id, ACCOUNT, AGENT))).toBeNull();

    await sessionsDB.updateSession(mine.id, { status: 'archived' });
    expect(await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'active' })).toHaveLength(0);
    expect(await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'archived' })).toHaveLength(1);
    expect(await sessionsDB.listSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toHaveLength(1);
  });

  it('stamps archivedAt on archive and clears it on unarchive', async () => {
    const record = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const archived = await sessionsDB.updateSession(record.id, { status: 'archived' });
    expect(archived?.status).toBe('archived');
    expect(archived?.archivedAt).toBeGreaterThan(0);

    const restored = await sessionsDB.updateSession(record.id, { status: 'active' });
    expect(restored?.status).toBe('active');
    expect(restored?.archivedAt).toBe(0);
  });

  it('only fills an auto title while it is still empty', async () => {
    const record = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    expect(await sessionsDB.setAutoTitleIfEmpty(record.id, '帮我做一个贪吃蛇')).toBe('帮我做一个贪吃蛇');
    expect((await sessionsDB.getSessionById(record.id))?.title).toBe('帮我做一个贪吃蛇');

    // A second inbound message must not rename the conversation.
    expect(await sessionsDB.setAutoTitleIfEmpty(record.id, '再改一下配色')).toBe('帮我做一个贪吃蛇');
    expect((await sessionsDB.getSessionById(record.id))?.title).toBe('帮我做一个贪吃蛇');

    const manual = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT, title: '人工命名' });
    expect(await sessionsDB.setAutoTitleIfEmpty(manual.id, '自动命名')).toBe('人工命名');
  });

  it('binds sessions to projects and finds them again', async () => {
    const record = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT, projectId: 'app_1' });
    expect((await sessionsDB.findSessionsByProject('app_1')).map((s) => s.id)).toEqual([record.id]);
    expect(await sessionsDB.findSessionsByProject('  ')).toEqual([]);

    await sessionsDB.updateSession(record.id, { projectId: 'app_2' });
    expect(await sessionsDB.findSessionsByProject('app_1')).toEqual([]);
    expect((await sessionsDB.findSessionsByProject('app_2')).map((s) => s.id)).toEqual([record.id]);
  });

  it('getLatestActiveSession skips archived conversations', async () => {
    const older = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });

    expect((await sessionsDB.getLatestActiveSession(ACCOUNT, AGENT))?.id).toBe(newer.id);
    await sessionsDB.updateSession(newer.id, { status: 'archived' });
    expect((await sessionsDB.getLatestActiveSession(ACCOUNT, AGENT))?.id).toBe(older.id);
    await sessionsDB.updateSession(older.id, { status: 'archived' });
    expect(await sessionsDB.getLatestActiveSession(ACCOUNT, AGENT)).toBeNull();
  });

  it('deletes a record without touching its siblings', async () => {
    const keep = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    const drop = await sessionsDB.createSession({ accountId: ACCOUNT, agentId: AGENT });
    expect(await sessionsDB.deleteSessionRecord(drop.id)).toBe(true);
    expect(await sessionsDB.getSessionById(drop.id)).toBeNull();
    expect(await sessionsDB.getSessionById(keep.id)).not.toBeNull();
  });
});
