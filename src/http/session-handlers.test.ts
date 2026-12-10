import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';

import type * as ServerModule from './server.js';
import type * as SessionHandlersModule from './session-handlers.js';
import type * as PlatformDBModule from '../db/platform.js';
import type * as MessageDBModule from '../db/message.js';
import type * as SessionsDBModule from '../db/sessions.js';
import type * as StoreModule from '../engine/session/session-store.js';
import type * as RegistryModule from '../engine/runtime-registry.js';
import type * as LiveStoreModule from '../engine/loop/live-trace-store.js';

/**
 * Conversation management over HTTP. The invariants that matter to the UI:
 * a list that can be filtered by status, a PATCH that archives/renames/pins,
 * a DELETE that really removes everything, and proper 403/404/409 rejections.
 */

const ACCOUNT = 'acc_http';
const AGENT = 'milo';

let server: typeof ServerModule;
let handlers: typeof SessionHandlersModule;
let platformDB: typeof PlatformDBModule;
let messageDB: typeof MessageDBModule;
let sessionsDB: typeof SessionsDBModule;
let storeMod: typeof StoreModule;
let registry: typeof RegistryModule;
let liveStoreMod: typeof LiveStoreModule;

let dataDir = '';
let busyKeys = new Set<string>();
const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

type MockRes = { res: http.ServerResponse; getStatus: () => number; getJson: () => any };

function createMockReq(body?: unknown): http.IncomingMessage {
  const payload = body === undefined ? '' : JSON.stringify(body);
  return Readable.from(payload ? [payload] : []) as unknown as http.IncomingMessage;
}

function createMockRes(): MockRes {
  let status = 200;
  let raw = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    end(chunk?: string) {
      raw += chunk || '';
      return res;
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    getStatus: () => status,
    getJson: () => (raw ? JSON.parse(raw) : {}),
  };
}

function parsed(pathname: string, query: Record<string, string> = {}): ServerModule.ParsedUrl {
  return { pathname, searchParams: new URLSearchParams(query) };
}

const asOwner = (): ServerModule.RequestContext => ({ accountId: ACCOUNT, username: 'owner1' });

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-session-http-'));
  process.env.LOOMCRAFT_DATA_DIR = dataDir;
  busyKeys = new Set<string>();
  vi.resetModules();

  storeMod = await import('../engine/session/session-store.js');
  storeMod.setSessionStoreForTests(new storeMod.SessionStore(dataDir));

  platformDB = await import('../db/platform.js');
  platformDB.resetPlatformDbCacheForTests();
  sessionsDB = await import('../db/sessions.js');
  messageDB = await import('../db/message.js');
  registry = await import('../engine/runtime-registry.js');
  // Imported before the handlers so both resolve the same singleton instance.
  liveStoreMod = await import('../engine/loop/live-trace-store.js');
  server = await import('./server.js');
  handlers = await import('./session-handlers.js');

  registry.setAgentEngine({
    isBusy: (accountId: string, agentId: string, sessionId?: string) => {
      if (sessionId) return busyKeys.has(`${accountId}::${agentId}::${sessionId}`);
      return [...busyKeys].some((k) => k.startsWith(`${accountId}::${agentId}`));
    },
    runningSessionIds: (accountId: string, agentId: string) =>
      [...busyKeys]
        .filter((k) => k.startsWith(`${accountId}::${agentId}::`))
        .map((k) => k.slice(`${accountId}::${agentId}::`.length)),
  } as unknown as Parameters<typeof registry.setAgentEngine>[0]);

  // RBAC: a user may run an agent only when it owns its metadata.
  await platformDB.upsertUserProfile({ accountId: ACCOUNT, username: 'owner1', nickname: '所有者' });
  await platformDB.upsertManagedAgent({
    id: AGENT,
    name: '天衡',
    workspaceDir: path.join(dataDir, 'workspaces', AGENT),
    modelRef: 'deepseek/deepseek-v4-flash',
  });
  await platformDB.upsertAgentMetadata({ agentId: AGENT, ownerAccountId: ACCOUNT });
  await platformDB.upsertUserProfile({ accountId: 'acc_outsider', username: 'other', nickname: '路人' });
});

afterEach(() => {
  registry?.setAgentEngine(null);
  storeMod?.setSessionStoreForTests(null);
  liveStoreMod?.getLiveTraceStore().reset();
  platformDB?.resetPlatformDbCacheForTests();
  if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
  else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createViaApi(title?: string): Promise<string> {
  const { res, getStatus, getJson } = createMockRes();
  await handlers.handleSessionCreate(
    res,
    createMockReq({ agent_id: AGENT, title }),
    parsed('/sessions'),
    asOwner(),
  );
  expect(getStatus()).toBe(200);
  return getJson().data.session.id as string;
}

describe('session HTTP API', () => {
  it('creates a conversation and lists it with derived counters', async () => {
    const id = await createViaApi();

    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      direction: 'inbound',
      contentType: 'text',
      content: '帮我做一个打卡日历',
    });

    const { res, getStatus, getJson } = createMockRes();
    await handlers.handleSessionList(res, createMockReq(), parsed('/sessions', { agent_id: AGENT }), asOwner());

    expect(getStatus()).toBe(200);
    const body = getJson();
    expect(body.code).toBe(0);
    expect(body.data.sessions).toHaveLength(1);
    expect(body.data.sessions[0]).toMatchObject({
      id,
      agent_id: AGENT,
      account_id: ACCOUNT,
      status: 'active',
      title_source: 'auto',
      message_count: 1,
      preview: '帮我做一个打卡日历',
      busy: false,
      running: false,
    });
    expect(body.data.total).toBe(1);
  });

  it('separates active and archived conversations in the listing', async () => {
    const active = await createViaApi('仍在进行');
    const archived = await createViaApi('已经结束');

    const patch = createMockRes();
    await handlers.handleSessionUpdate(
      patch.res,
      createMockReq({ agent_id: AGENT, archived: true }),
      parsed(`/sessions/${archived}`),
      asOwner(),
    );
    expect(patch.getStatus()).toBe(200);
    expect(patch.getJson().data.session.status).toBe('archived');
    expect(patch.getJson().data.session.archived_at).toBeGreaterThan(0);

    const activeList = createMockRes();
    await handlers.handleSessionList(
      activeList.res,
      createMockReq(),
      parsed('/sessions', { agent_id: AGENT }),
      asOwner(),
    );
    expect(activeList.getJson().data.sessions.map((s: any) => s.id)).toEqual([active]);

    const archivedList = createMockRes();
    await handlers.handleSessionList(
      archivedList.res,
      createMockReq(),
      parsed('/sessions', { agent_id: AGENT, status: 'archived' }),
      asOwner(),
    );
    expect(archivedList.getJson().data.sessions.map((s: any) => s.id)).toEqual([archived]);

    const allList = createMockRes();
    await handlers.handleSessionList(
      allList.res,
      createMockReq(),
      parsed('/sessions', { agent_id: AGENT, status: 'all' }),
      asOwner(),
    );
    expect(allList.getJson().data.sessions).toHaveLength(2);
  });

  it('renames and pins through a single PATCH', async () => {
    const id = await createViaApi();

    const renamed = createMockRes();
    await handlers.handleSessionUpdate(
      renamed.res,
      createMockReq({ agent_id: AGENT, title: '  改名后的会话  ', pinned: true }),
      parsed(`/sessions/${id}`),
      asOwner(),
    );

    expect(renamed.getStatus()).toBe(200);
    expect(renamed.getJson().data.session).toMatchObject({
      id,
      title: '改名后的会话',
      title_source: 'manual',
      pinned: true,
    });
  });

  it('deletes the conversation, its messages and its journal', async () => {
    const id = await createViaApi('要删掉的会话');
    await messageDB.createMessage({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      direction: 'inbound',
      contentType: 'text',
      content: '这是一条将被删除的消息',
    });
    const store = storeMod.getSessionStore();
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, id))).toBe(true);

    const { res, getStatus, getJson } = createMockRes();
    await handlers.handleSessionDelete(res, createMockReq(), parsed(`/sessions/${id}`, { agent_id: AGENT }), asOwner());

    expect(getStatus()).toBe(200);
    expect(getJson().data).toMatchObject({ deleted: true, messages: 1 });
    expect(await sessionsDB.getSessionById(id)).toBeNull();
    expect(fs.existsSync(store.journalPath(ACCOUNT, AGENT, id))).toBe(false);
    const rows = await messageDB.queryMessages({ accountId: ACCOUNT, agentId: AGENT, page: 1, pageSize: 50 });
    expect(rows.data).toHaveLength(0);
  });

  it('rejects requests without auth, for foreign agents, or on unknown sessions', async () => {
    const anonymous = createMockRes();
    await handlers.handleSessionList(anonymous.res, createMockReq(), parsed('/sessions'), null);
    expect(anonymous.getStatus()).toBe(401);

    const outsider = createMockRes();
    await handlers.handleSessionList(
      outsider.res,
      createMockReq(),
      parsed('/sessions', { agent_id: AGENT }),
      { accountId: 'acc_outsider', username: 'other' },
    );
    expect(outsider.getStatus()).toBe(403);
    expect(outsider.getJson().code).toBe('AGENT_FORBIDDEN');

    const missingAgent = createMockRes();
    await handlers.handleSessionCreate(missingAgent.res, createMockReq({}), parsed('/sessions'), asOwner());
    expect(missingAgent.getStatus()).toBe(400);
    expect(missingAgent.getJson().code).toBe('AGENT_REQUIRED');

    const missingSession = createMockRes();
    await handlers.handleSessionUpdate(
      missingSession.res,
      createMockReq({ agent_id: AGENT, title: 'x' }),
      parsed('/sessions/sess_does_not_exist'),
      asOwner(),
    );
    expect(missingSession.getStatus()).toBe(404);
    expect(missingSession.getJson().code).toBe('SESSION_NOT_FOUND');
  });

  it('refuses to archive or delete a conversation that is running', async () => {
    const id = await createViaApi();
    busyKeys.add(`${ACCOUNT}::${AGENT}::${id}`);

    const archive = createMockRes();
    await handlers.handleSessionUpdate(
      archive.res,
      createMockReq({ agent_id: AGENT, status: 'archived' }),
      parsed(`/sessions/${id}`),
      asOwner(),
    );
    expect(archive.getStatus()).toBe(409);
    expect(archive.getJson().code).toBe('SESSION_BUSY');

    const remove = createMockRes();
    await handlers.handleSessionDelete(remove.res, createMockReq(), parsed(`/sessions/${id}`, { agent_id: AGENT }), asOwner());
    expect(remove.getStatus()).toBe(409);

    // The conversation is intact afterwards.
    expect(await sessionsDB.getSessionById(id)).not.toBeNull();
  });

  it('exposes running state per conversation in the list', async () => {
    const idle = await createViaApi('空闲会话');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const running = await createViaApi('运行中会话');
    busyKeys.add(`${ACCOUNT}::${AGENT}::${running}`);

    const { res, getJson } = createMockRes();
    await handlers.handleSessionList(res, createMockReq(), parsed('/sessions', { agent_id: AGENT }), asOwner());

    const rows = getJson().data.sessions as any[];
    expect(rows.find((row) => row.id === idle)).toMatchObject({ running: false, busy: false });
    expect(rows.find((row) => row.id === running)).toMatchObject({ running: true, busy: true });
  });

  it('resolves a request session for dispatchers and falls back for legacy clients', async () => {
    const created = await handlers.resolveRequestSession({ accountId: ACCOUNT, agentId: AGENT });
    expect(created).toMatch(/^sess_/);

    // No id supplied -> same conversation, not a new one.
    expect(await handlers.resolveRequestSession({ accountId: ACCOUNT, agentId: AGENT })).toBe(created);
    expect(
      await handlers.resolveRequestSession({ accountId: ACCOUNT, agentId: AGENT, sessionId: created }),
    ).toBe(created);
    expect(await sessionsDB.countSessions({ accountId: ACCOUNT, agentId: AGENT, status: 'all' })).toBe(1);
  });
});

describe('GET /api/sessions/:id/live-trace', () => {
  const livePath = (sessionId: string) => `/api/sessions/${sessionId}/live-trace`;

  async function getLiveTrace(
    sessionId: string,
    agentId: string,
    ctx: ServerModule.RequestContext | null,
    pathname = livePath(sessionId),
  ) {
    const mock = createMockRes();
    await handlers.handleSessionLiveTrace(
      mock.res,
      createMockReq(),
      parsed(pathname, { agent_id: agentId }),
      ctx,
    );
    return mock;
  }

  it('returns live:null for an idle conversation', async () => {
    const id = await createViaApi('空闲会话');
    const mock = await getLiveTrace(id, AGENT, asOwner());
    expect(mock.getStatus()).toBe(200);
    expect(mock.getJson()).toEqual({ code: 0, data: { live: null } });
  });

  it('returns the running snapshot with thinking, text and tool cards', async () => {
    const id = await createViaApi('运行中会话');
    const store = liveStoreMod.getLiveTraceStore();
    store.startTurn({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      turnId: 'turn_live_1',
      model: 'deepseek/deepseek-chat',
      thinkingLevel: 'medium',
      startedAt: 1000,
    });
    store.appendDelta({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      turnId: 'turn_live_1',
      step: 1,
      channel: 'thinking',
      delta: '先检查项目目录结构…',
    });
    store.upsertTool({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      turnId: 'turn_live_1',
      step: 1,
      toolCallId: 'call_01',
      toolName: 'loomcraft_miniprogram',
      status: 'running',
      presentation: {
        category: 'edit',
        title: '编辑项目文件',
        action: 'edit_file',
        target: 'app/src/App.vue',
        files: [{ path: 'app/src/App.vue', op: 'edit', addedLines: 12, removedLines: 4 }],
      },
    });
    store.appendDelta({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      turnId: 'turn_live_1',
      step: 1,
      channel: 'text',
      delta: '已经完成首页布局',
    });

    try {
      const mock = await getLiveTrace(id, AGENT, asOwner());
      expect(mock.getStatus()).toBe(200);
      const live = mock.getJson().data.live;
      expect(live).toMatchObject({
        turnId: 'turn_live_1',
        activeStep: 1,
        model: 'deepseek/deepseek-chat',
        text: '已经完成首页布局',
      });
      expect(live.trace.steps[0].thinking).toContain('先检查项目目录结构');
      expect(live.trace.steps[0].toolCalls[0].presentation.target).toBe('app/src/App.vue');

      // Serving the bare `/sessions/...` prefix must behave identically.
      const legacy = await getLiveTrace(id, AGENT, asOwner(), `/sessions/${id}/live-trace`);
      expect(legacy.getStatus()).toBe(200);
      expect(legacy.getJson().data.live.turnId).toBe('turn_live_1');
    } finally {
      store.clear(ACCOUNT, AGENT, id);
    }
  });

  it('hides a snapshot as soon as the turn ends', async () => {
    const id = await createViaApi('刚结束的会话');
    const store = liveStoreMod.getLiveTraceStore();
    store.startTurn({ accountId: ACCOUNT, agentId: AGENT, sessionId: id, turnId: 'turn_live_2' });
    store.finishTurn({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: id,
      turnId: 'turn_live_2',
      status: 'completed',
      durationMs: 1200,
    });
    try {
      const mock = await getLiveTrace(id, AGENT, asOwner());
      expect(mock.getJson().data.live).toBeNull();
    } finally {
      store.clear(ACCOUNT, AGENT, id);
    }
  });

  it('rejects anonymous callers and agents the caller does not own', async () => {
    const id = await createViaApi();

    const anonymous = await getLiveTrace(id, AGENT, null);
    expect(anonymous.getStatus()).toBe(401);

    const missingAgent = await getLiveTrace(id, '', asOwner());
    expect(missingAgent.getStatus()).toBe(400);
    expect(missingAgent.getJson().code).toBe('AGENT_REQUIRED');

    const outsider = await getLiveTrace(id, AGENT, { accountId: 'acc_outsider', username: 'other' });
    expect(outsider.getStatus()).toBe(403);
    expect(outsider.getJson().code).toBe('AGENT_FORBIDDEN');
  });

  it('never leaks another account’s conversation, even through an agent it owns', async () => {
    const foreignSession = await createViaApi('账号 A 的会话');

    // Give the outsider a legitimate agent of its own: RBAC passes, so only the
    // (accountId, agentId, sessionId) triple can stop the read.
    await platformDB.upsertManagedAgent({
      id: 'milo_outsider',
      name: '外账号智能体',
      workspaceDir: path.join(dataDir, 'workspaces', 'milo_outsider'),
      modelRef: 'deepseek/deepseek-v4-flash',
    });
    await platformDB.upsertAgentMetadata({ agentId: 'milo_outsider', ownerAccountId: 'acc_outsider' });

    const store = liveStoreMod.getLiveTraceStore();
    store.startTurn({ accountId: ACCOUNT, agentId: AGENT, sessionId: foreignSession, turnId: 'turn_private' });

    try {
      const probe = await getLiveTrace(foreignSession, 'milo_outsider', {
        accountId: 'acc_outsider',
        username: 'other',
      });
      expect(probe.getStatus()).toBe(404);
      expect(probe.getJson().code).toBe('SESSION_NOT_FOUND');
      expect(JSON.stringify(probe.getJson())).not.toContain('turn_private');
    } finally {
      store.clear(ACCOUNT, AGENT, foreignSession);
    }
  });
});

/**
 * `GET /api/sessions/:id/context` — the read-only budget badge.
 *
 * Same isolation model as `live-trace`: RBAC on the agent + ownership of the
 * conversation + the `(accountId, agentId, sessionId)` store key.
 */
describe('GET /api/sessions/:id/context', () => {
  const contextPath = (sessionId: string) => `/api/sessions/${sessionId}/context`;

  async function getContext(
    sessionId: string,
    agentId: string,
    ctx: ServerModule.RequestContext | null,
    pathname = contextPath(sessionId),
    query: Record<string, string> = {},
  ) {
    const mock = createMockRes();
    await handlers.handleSessionContext(
      mock.res,
      createMockReq(),
      parsed(pathname, { agent_id: agentId, ...query }),
      ctx,
    );
    return mock;
  }

  it('returns the estimated usage, window, threshold and checkpoint state', async () => {
    const id = await createViaApi('有上下文的会话');
    const store = storeMod.getSessionStore();
    await store.appendEvent(ACCOUNT, AGENT, {
      type: 'user_message',
      turnId: 'turn_ctx_1',
      content: [{ type: 'text', text: '帮我做一个打卡日历，app_id=app_demo_1' }],
      ts: Date.now(),
    }, id);
    await store.appendEvent(ACCOUNT, AGENT, {
      type: 'compaction_checkpoint',
      summary: '前几轮已完成首页',
      coveredUntilLine: 3,
      estimatedTokens: 120,
      ts: 1700000000000,
    }, id);

    const mock = await getContext(id, AGENT, asOwner());
    expect(mock.getStatus()).toBe(200);
    const data = mock.getJson().data;
    expect(data).toMatchObject({
      session_id: id,
      agent_id: AGENT,
      threshold_ratio: 0.75,
      checkpoint_count: 1,
      last_compacted_at: 1700000000000,
    });
    expect(data.estimated_tokens).toBeGreaterThan(0);
    expect(data.context_window).toBeGreaterThan(0);
    expect(data.usage_ratio).toBeCloseTo(data.estimated_tokens / data.context_window, 2);

    // The `/sessions/...` (no `/api`) prefix is served identically.
    const legacy = await getContext(id, AGENT, asOwner(), `/sessions/${id}/context`);
    expect(legacy.getStatus()).toBe(200);
    expect(legacy.getJson().data.checkpoint_count).toBe(1);

    // A model in the query previews that model's window without switching.
    const previewed = await getContext(id, AGENT, asOwner(), contextPath(id), { model: 'test/unknown' });
    expect(previewed.getStatus()).toBe(200);
    expect(previewed.getJson().data.context_window).toBeGreaterThan(0);
  });

  it('rejects anonymous callers, foreign agents and unknown sessions', async () => {
    const id = await createViaApi();

    const anonymous = await getContext(id, AGENT, null);
    expect(anonymous.getStatus()).toBe(401);

    const missingAgent = await getContext(id, '', asOwner());
    expect(missingAgent.getStatus()).toBe(400);
    expect(missingAgent.getJson().code).toBe('AGENT_REQUIRED');

    const outsider = await getContext(id, AGENT, { accountId: 'acc_outsider', username: 'other' });
    expect(outsider.getStatus()).toBe(403);
    expect(outsider.getJson().code).toBe('AGENT_FORBIDDEN');

    const unknown = await getContext('sess_does_not_exist', AGENT, asOwner());
    expect(unknown.getStatus()).toBe(404);
    expect(unknown.getJson().code).toBe('SESSION_NOT_FOUND');
  });

  it('never leaks another account’s conversation through an agent it owns', async () => {
    const foreignSession = await createViaApi('账号 A 的会话');
    await platformDB.upsertManagedAgent({
      id: 'milo_outsider_ctx',
      name: '外账号智能体',
      workspaceDir: path.join(dataDir, 'workspaces', 'milo_outsider_ctx'),
      modelRef: 'deepseek/deepseek-v4-flash',
    });
    await platformDB.upsertAgentMetadata({ agentId: 'milo_outsider_ctx', ownerAccountId: 'acc_outsider' });
    const store = storeMod.getSessionStore();
    await store.appendEvent(ACCOUNT, AGENT, {
      type: 'user_message',
      turnId: 'turn_private_ctx',
      content: [{ type: 'text', text: '机密内容' }],
      ts: Date.now(),
    }, foreignSession);

    const probe = await getContext(foreignSession, 'milo_outsider_ctx', {
      accountId: 'acc_outsider',
      username: 'other',
    });
    expect(probe.getStatus()).toBe(404);
    expect(probe.getJson().code).toBe('SESSION_NOT_FOUND');
    expect(JSON.stringify(probe.getJson())).not.toContain('机密内容');
  });
});
