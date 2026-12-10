import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import * as platformDB from '../db/platform.js';
import {
  handleCloneManagedAgent,
  handleCreateManagedAgent,
  handleDeleteManagedAgent,
  handleGetManagedAgent,
  handleListManagedAgents,
  handleReviewManagedAgent,
  handleSetAgentFeatured,
  handleUpdateManagedAgent,
} from './agent-handlers.js';
import { canUserAccessAgentWithRbac } from '../auth/rbac.js';
import {
  initAgentConfigStore,
  resetAgentConfigStoreForTests,
} from '../agent/agent-config-store.js';
import { SETTING_DEFAULT_PRIMARY } from '../engine/llm/model-registry.js';

function createMockReq(body?: unknown): http.IncomingMessage {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  return Readable.from(payload ? [payload] : []) as unknown as http.IncomingMessage;
}

function createMockRes() {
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

describe('Managed Agents HTTP Handlers & RBAC', () => {
  let tmpRoot = '';
  let dataDir = '';
  let prevDataDir: string | undefined;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-agents-test-'));
    dataDir = path.join(tmpRoot, 'data');
    prevDataDir = process.env.LOOMCRAFT_DATA_DIR;
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });

    platformDB.resetPlatformDbCacheForTests();
    resetAgentConfigStoreForTests();

    await platformDB.setPlatformSetting(SETTING_DEFAULT_PRIMARY, 'minimax/MiniMax-M3');
    // 默认主智能体（roster 首位）
    await platformDB.upsertManagedAgent({
      id: 'milo',
      name: '天衡',
      workspaceDir: path.join(dataDir, 'workspaces', 'milo'),
      modelRef: 'deepseek/deepseek-v4-flash',
    });
    await initAgentConfigStore();

    await platformDB.upsertUserProfile({ accountId: 'acc_admin', username: 'admin', nickname: '管理员' });
    await platformDB.setUserRoles('acc_admin', ['role_super_admin']);

    await platformDB.upsertUserProfile({ accountId: 'acc_creator', username: 'creator1', nickname: '创作者' });
    await platformDB.setUserRoles('acc_creator', ['role_creator']);

    await platformDB.upsertUserProfile({ accountId: 'acc_member', username: 'member1', nickname: '普通成员' });
    await platformDB.setUserRoles('acc_member', ['role_member']);

    await platformDB.upsertUserProfile({ accountId: 'acc_judge', username: 'judge1', nickname: '评委' });
    await platformDB.setUserRoles('acc_judge', ['role_judge_demo']);
  });

  afterEach(() => {
    platformDB.resetPlatformDbCacheForTests();
    resetAgentConfigStoreForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('allows creators to create private agents, isolates visibility, and supports role sharing + deletion', async () => {
    // 1. Creator creates a private agent
    const createRes = createMockRes();
    await handleCreateManagedAgent(
      createRes.res,
      createMockReq({
        id: 'my-coach',
        name: '我的答辩教练',
        model: 'minimax/MiniMax-M3',
        category: '演讲赋能',
        description: '专属比赛路演辅导助手',
        visibility: 'private',
        soul_content: '# 自定义人设\n专注比赛路演与问答演练。',
      }),
      { accountId: 'acc_creator', username: 'creator1', token: 't1' },
    );
    expect(createRes.getStatus()).toBe(201);
    expect(createRes.getJson().data.agent.id).toBe('my-coach');

    const soulPath = path.join(dataDir, 'workspaces', 'my-coach', 'SOUL.md');
    expect(fs.existsSync(soulPath)).toBe(true);
    expect(fs.readFileSync(soulPath, 'utf-8')).toContain('专注比赛路演与问答演练');

    // 2. Normal member automatically gets their own isolated locked built-in agent & cannot see creator's private agent
    const listMember = createMockRes();
    await handleListManagedAgents(
      listMember.res,
      createMockReq(),
      new URL('http://localhost/api/agents?scope=mine'),
      { accountId: 'acc_member', username: 'member1', token: 't2' },
    );
    const memberItems = listMember.getJson().data.items;
    expect(memberItems.length).toBe(1);
    expect(memberItems[0].isPlatformBuiltin).toBe(true);
    expect(memberItems[0].isLocked).toBe(true);
    expect(memberItems[0].canManage).toBe(false);
    expect(memberItems[0].canRun).toBe(true);

    // Locked built-in agent cannot be modified or deleted by the regular user
    const editLocked = createMockRes();
    await handleUpdateManagedAgent(
      editLocked.res,
      createMockReq({ name: '篡改内置助手', soul_content: 'malicious' }),
      new URL(`http://localhost/api/agents/${memberItems[0].id}`),
      { accountId: 'acc_member', username: 'member1', token: 't2' },
    );
    expect(editLocked.getStatus()).toBe(403);

    const delLocked = createMockRes();
    await handleDeleteManagedAgent(
      delLocked.res,
      createMockReq(),
      new URL(`http://localhost/api/agents/${memberItems[0].id}`),
      { accountId: 'acc_member', username: 'member1', token: 't2' },
    );
    expect(delLocked.getStatus()).toBe(403);

    const memberGet = createMockRes();
    await handleGetManagedAgent(
      memberGet.res,
      createMockReq(),
      new URL('http://localhost/api/agents/my-coach'),
      { accountId: 'acc_member', username: 'member1', token: 't2' },
    );
    expect(memberGet.getStatus()).toBe(403);

    // 3. Creator cannot bypass review via legacy 'authorized' role sharing; requesting public enters pending_review
    const creatorWs = path.join(dataDir, 'workspaces', 'my-coach');
    fs.writeFileSync(path.join(creatorWs, 'MEMORY.md'), 'SECRET_CREATOR_MEMORY_DO_NOT_LEAK', 'utf-8');
    fs.writeFileSync(path.join(creatorWs, 'USER.md'), 'CREATOR_PRIVATE_PROFILE', 'utf-8');
    fs.mkdirSync(path.join(creatorWs, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(creatorWs, 'memory', '2026-12-08.md'), 'SECRET_DAILY_LOG', 'utf-8');

    const tryBypass = createMockRes();
    await handleUpdateManagedAgent(
      tryBypass.res,
      createMockReq({
        name: '金牌答辩教练',
        visibility: 'authorized',
        allowed_role_ids: ['role_judge_demo'],
        soul_content: '# 升级人设\n新增商业模式问答模拟。',
      }),
      new URL('http://localhost/api/agents/my-coach'),
      { accountId: 'acc_creator', username: 'creator1', token: 't1' },
    );
    expect(tryBypass.getStatus()).toBe(200);
    expect(tryBypass.getJson().data.agent.visibility).toBe('private');
    expect(fs.readFileSync(soulPath, 'utf-8')).toContain('商业模式问答模拟');

    // Judge STILL cannot see it before public approval
    const listJudgeBefore = createMockRes();
    await handleListManagedAgents(
      listJudgeBefore.res,
      createMockReq(),
      new URL('http://localhost/api/agents?scope=plaza'),
      { accountId: 'acc_judge', username: 'judge1', token: 't3' },
    );
    expect(listJudgeBefore.getJson().data.items.some((a: any) => a.id === 'my-coach')).toBe(false);

    // 4. Creator requests public sharing -> enters pending_review (not visible until admin approves)
    const reqPub = createMockRes();
    await handleUpdateManagedAgent(
      reqPub.res,
      createMockReq({ visibility: 'public' }),
      new URL('http://localhost/api/agents/my-coach'),
      { accountId: 'acc_creator', username: 'creator1', token: 't1' },
    );
    expect(reqPub.getStatus()).toBe(200);
    expect(reqPub.getJson().data.pendingReviewSubmitted).toBe(true);
    expect(reqPub.getJson().data.agent.reviewStatus).toBe('pending_review');
    expect(reqPub.getJson().data.agent.visibility).toBe('private');

    // Admin approves & features the public template -> judge can now see it in plaza & clone it (without creator memory!)
    const approveRes = createMockRes();
    await handleReviewManagedAgent(
      approveRes.res,
      createMockReq({ decision: 'approve' }),
      new URL('http://localhost/api/agents/my-coach/review'),
      { accountId: 'acc_admin', username: 'admin', token: 't0' },
    );
    expect(approveRes.getStatus()).toBe(200);
    expect(approveRes.getJson().data.visibility).toBe('public');

    const featRes = createMockRes();
    await handleSetAgentFeatured(
      featRes.res,
      createMockReq({ featured: true }),
      new URL('http://localhost/api/agents/my-coach/featured'),
      { accountId: 'acc_admin', username: 'admin', token: 't0' },
    );
    expect(featRes.getStatus()).toBe(200);
    expect(featRes.getJson().data.featured).toBe(true);

    const listJudgePlaza = createMockRes();
    await handleListManagedAgents(
      listJudgePlaza.res,
      createMockReq(),
      new URL('http://localhost/api/agents?scope=plaza'),
      { accountId: 'acc_judge', username: 'judge1', token: 't3' },
    );
    const judgePlazaItem = listJudgePlaza.getJson().data.items.find((a: any) => a.id === 'my-coach');
    expect(judgePlazaItem).toBeTruthy();
    expect(judgePlazaItem.canRun).toBe(false);
    expect(judgePlazaItem.canClone).toBe(true);
    expect(await canUserAccessAgentWithRbac('acc_judge', 'my-coach')).toBe(false);

    // Judge clones the template -> gets isolated workspace with SOUL.md copied and ZERO creator memory files!
    const cloneRes = createMockRes();
    await handleCloneManagedAgent(
      cloneRes.res,
      createMockReq({ name: '评委专属答辩教练' }),
      new URL('http://localhost/api/agents/my-coach/clone'),
      { accountId: 'acc_judge', username: 'judge1', token: 't3' },
    );
    expect(cloneRes.getStatus()).toBe(201);
    const clonedAgent = cloneRes.getJson().data.agent;
    expect(clonedAgent.ownerAccountId).toBe('acc_judge');
    expect(clonedAgent.sourceAgentId).toBe('my-coach');
    expect(clonedAgent.isLocked).toBe(false);
    expect(await canUserAccessAgentWithRbac('acc_judge', clonedAgent.id)).toBe(true);
    expect(await canUserAccessAgentWithRbac('acc_creator', clonedAgent.id)).toBe(false);

    const clonedWs = path.join(dataDir, 'workspaces', clonedAgent.id);
    expect(fs.readFileSync(path.join(clonedWs, 'SOUL.md'), 'utf-8')).toContain('商业模式问答模拟');
    expect(fs.existsSync(path.join(clonedWs, 'MEMORY.md'))).toBe(false);
    expect(fs.existsSync(path.join(clonedWs, 'USER.md'))).toBe(false);
    expect(fs.existsSync(path.join(clonedWs, 'memory'))).toBe(false);

    // 5. Default agent cannot be deleted even by super_admin
    const delDefault = createMockRes();
    await handleDeleteManagedAgent(
      delDefault.res,
      createMockReq(),
      new URL('http://localhost/api/agents/milo'),
      { accountId: 'acc_admin', username: 'admin', token: 't0' },
    );
    expect(delDefault.getStatus()).toBe(400);

    // 6. Creator deletes their own custom agent -> unconditionally prunes BOTH workspace and agent state dir (no opt-out!)
    const delOwn = createMockRes();
    await handleDeleteManagedAgent(
      delOwn.res,
      createMockReq(),
      new URL('http://localhost/api/agents/my-coach'),
      { accountId: 'acc_creator', username: 'creator1', token: 't1' },
    );
    expect(delOwn.getStatus()).toBe(200);
    expect(delOwn.getJson().data.prunedWorkspace).toBe(true);
    expect(delOwn.getJson().data.prunedAgentDir).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'workspaces', 'my-coach'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'agents', 'my-coach'))).toBe(false);
  });

  it('rejects agent creation for roles without agent:create permission', async () => {
    const createRes = createMockRes();
    await handleCreateManagedAgent(
      createRes.res,
      createMockReq({ name: '未授权智能体' }),
      { accountId: 'acc_member', username: 'member1', token: 't2' },
    );
    expect(createRes.getStatus()).toBe(403);
  });
});
