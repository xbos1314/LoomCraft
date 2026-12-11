import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import * as platformDB from '../db/platform.js';
import {
  getAgentSessionActivity,
  isAgentSessionBusy,
  publishAgentActivity,
} from './activity-publisher.js';
import { handleProjectCreate } from '../http/project-handlers.js';
import { createSession } from '../session/session-service.js';

function createMockReq(body?: unknown, method = 'POST'): http.IncomingMessage {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  const stream = Readable.from(payload ? [payload] : []) as unknown as http.IncomingMessage;
  (stream as any).method = method;
  (stream as any).headers = { 'content-type': 'application/json' };
  return stream;
}

function createMockRes() {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    setHeader() {
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return res;
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    getStatus: () => status,
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'),
  };
}

describe('Agent Session Busy Check & Project Create Guard', () => {
  let tmpRoot = '';
  let prevStateDir: string | undefined;
  const accountId = 'chatclaw_busy_guard_user';
  const agentId = 'nova';

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-busy-guard-'));
    prevStateDir = process.env.CHATCLAW_STATE_DIR;
    process.env.CHATCLAW_STATE_DIR = path.join(tmpRoot, 'state');
    process.env.LOOMCRAFT_DATA_DIR = path.join(tmpRoot, 'loomcraft-state');
    platformDB.resetPlatformDbCacheForTests();
    await platformDB.upsertUserProfile({ accountId, username: 'busy_tester', nickname: '测试员' });
    const roles = await platformDB.listRoles();
    const superRole = roles.find((r) => r.code === 'super_admin');
    if (superRole) {
      await platformDB.setUserRoles(accountId, [superRole.id]);
    }
    await platformDB.upsertAgentMetadata({
      agentId,
      ownerAccountId: accountId,
      visibility: 'private',
    });
    publishAgentActivity(accountId, agentId, 'idle');
  });

  afterEach(() => {
    publishAgentActivity(accountId, agentId, 'succeeded');
    platformDB.resetPlatformDbCacheForTests();
    if (prevStateDir === undefined) delete process.env.CHATCLAW_STATE_DIR;
    else process.env.CHATCLAW_STATE_DIR = prevStateDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('never blocks a brand-new conversation; only a reused busy one is guarded', async () => {
    // Agent-wide activity (no session id) is an overview signal: it says the
    // agent is doing something somewhere, not that a *specific* conversation is
    // occupied, so it must not make a fresh conversation un-dispatchable.
    publishAgentActivity(accountId, agentId, 'tool', { toolName: 'loomcraft_miniprogram' });
    expect(isAgentSessionBusy(accountId, agentId)).toBe(true);
    expect(isAgentSessionBusy(accountId, agentId, 'sess_brand_new')).toBe(false);

    // A conversation that is really running only blocks itself.
    const session = await createSession({ accountId, agentId });
    publishAgentActivity(accountId, agentId, 'thinking', { sessionId: session.id });
    expect(isAgentSessionBusy(accountId, agentId, session.id)).toBe(true);
    expect(getAgentSessionActivity(accountId, agentId, session.id)?.label).toBe('正在思考');
    expect(isAgentSessionBusy(accountId, agentId, 'sess_brand_new')).toBe(false);

    const blockedRes = createMockRes();
    await handleProjectCreate(
      blockedRes.res,
      createMockReq({
        kind: 'minigame',
        mode: 'ai',
        name: '星际跃迁测试',
        agent_id: agentId,
        model: 'minimax/MiniMax-M4',
        prompt: '请基于策划案创建一个流畅的星际躲避小游戏',
        session_id: session.id,
      }),
      { accountId, username: 'busy_tester' },
    );

    expect(blockedRes.getStatus()).toBe(409);
    expect(blockedRes.getJson().code).toBe(4091);
    expect(blockedRes.getJson().error).toContain('正在工作中');

    publishAgentActivity(accountId, agentId, 'succeeded', { sessionId: session.id });
    expect(isAgentSessionBusy(accountId, agentId, session.id)).toBe(false);
  });
});
