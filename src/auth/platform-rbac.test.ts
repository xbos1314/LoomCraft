import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as platformDB from '../db/platform.js';
import {
  canUserUseModel,
  filterAllowedModelsForProfile,
  getUserAuthProfile,
  getUserProjectAccessLevel,
  hasPermission,
} from './rbac.js';

const serverSource = fs.readFileSync(new URL('../http/server.ts', import.meta.url), 'utf8');

describe('织机智造平台 RBAC 权限与角色授权', () => {
  let tmpDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-rbac-test-'));
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    platformDB.resetPlatformDbCacheForTests();
  });

  afterAll(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) {
      delete process.env.LOOMCRAFT_DATA_DIR;
    } else {
      process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('自动初始化 5 个内置/演示角色并支持自定义角色与权限校验', async () => {
    const roles = await platformDB.listRoles();
    const codes = roles.map((r) => r.code);
    expect(codes).toContain('super_admin');
    expect(codes).toContain('creator');
    expect(codes).toContain('reviewer');
    expect(codes).toContain('member');
    expect(codes).toContain('judge_demo');

    const customRole = await platformDB.createRole({
      code: 'qa_team',
      name: '质量验收组',
      description: '用于验收测试小程序与小游戏',
      permissions: ['dashboard:view', 'project:use', 'project:review'],
    });
    expect(customRole.code).toBe('qa_team');

    await platformDB.upsertUserProfile({
      accountId: 'acc_tester_1',
      username: 'tester01',
      nickname: '测试员一号',
    });
    await platformDB.setUserRoles('acc_tester_1', [customRole.id]);

    const profile = await getUserAuthProfile('acc_tester_1');
    expect(profile?.roleCodes).toEqual(['qa_team']);
    expect(await hasPermission('acc_tester_1', 'project:review')).toBe(true);
    expect(await hasPermission('acc_tester_1', 'user:manage')).toBe(false);
  });

  it('ACL 授权只表达「可访问」：角色授权得到 view，作者与管理员才是 manage', async () => {
    const judgeRole = await platformDB.getRoleByCode('judge_demo');
    expect(judgeRole).not.toBeNull();

    await platformDB.upsertUserProfile({
      accountId: 'acc_owner',
      username: 'owner01',
      nickname: '创作者一号',
    });
    await platformDB.upsertUserProfile({
      accountId: 'acc_judge_1',
      username: 'judge01',
      nickname: '评委老师',
    });
    await platformDB.setUserRoles('acc_judge_1', [judgeRole!.id]);

    // Before ACL grant
    expect(await getUserProjectAccessLevel('acc_judge_1', 'mg_demo_game', 'acc_owner')).toBeNull();

    // Grant role access
    await platformDB.replaceProjectAcl(
      'mg_demo_game',
      [{ subjectType: 'role', subjectId: judgeRole!.id, accessLevel: 'view' }],
      'acc_owner',
    );
    expect(await getUserProjectAccessLevel('acc_judge_1', 'mg_demo_game', 'acc_owner')).toBe('view');

    // 历史遗留档位（use/edit/manage）一律按 view 解释：授权不再承载写权限
    await platformDB.replaceProjectAcl(
      'mg_demo_game',
      [{ subjectType: 'role', subjectId: judgeRole!.id, accessLevel: 'manage' }],
      'acc_owner',
    );
    expect(await getUserProjectAccessLevel('acc_judge_1', 'mg_demo_game', 'acc_owner')).toBe('view');

    // Owner always has manage access
    expect(await getUserProjectAccessLevel('acc_owner', 'mg_demo_game', 'acc_owner')).toBe('manage');
  });

  it('支持按角色限制允许使用的模型并在多角色及超管场景正确生效', async () => {
    const flashOnlyRole = await platformDB.createRole({
      code: 'flash_only_role',
      name: '轻量模型体验组',
      permissions: ['dashboard:view', 'agent:chat'],
      allowedModels: ['deepseek/deepseek-v4-flash', 'minimax/MiniMax-M3.1-Flash'],
    });
    expect(flashOnlyRole.allowedModels).toEqual([
      'deepseek/deepseek-v4-flash',
      'minimax/MiniMax-M3.1-Flash',
    ]);

    const proOnlyRole = await platformDB.createRole({
      code: 'pro_only_role',
      name: '旗舰模型组',
      permissions: ['dashboard:view', 'agent:chat'],
      allowedModels: ['minimax/MiniMax-M4'],
    });

    await platformDB.upsertUserProfile({
      accountId: 'acc_model_limited',
      username: 'limited_user',
      nickname: '受限成员',
    });
    await platformDB.setUserRoles('acc_model_limited', [flashOnlyRole.id]);

    expect(await canUserUseModel('acc_model_limited', 'deepseek/deepseek-v4-flash')).toBe(true);
    expect(await canUserUseModel('acc_model_limited', 'minimax/MiniMax-M4')).toBe(false);

    const limitedProfile = await getUserAuthProfile('acc_model_limited');
    const filtered = filterAllowedModelsForProfile(limitedProfile, [
      { model: 'deepseek/deepseek-v4-flash' },
      { model: 'minimax/MiniMax-M4' },
      { model: 'minimax/MiniMax-M3.1-Flash' },
    ]);
    expect(filtered.map((m) => m.model)).toEqual([
      'deepseek/deepseek-v4-flash',
      'minimax/MiniMax-M3.1-Flash',
    ]);

    // Multi-role union
    await platformDB.setUserRoles('acc_model_limited', [flashOnlyRole.id, proOnlyRole.id]);
    expect(await canUserUseModel('acc_model_limited', 'minimax/MiniMax-M4')).toBe(true);
    expect(await canUserUseModel('acc_model_limited', 'deepseek/deepseek-v4-pro')).toBe(false);

    // Updating role to empty allowedModels removes restriction
    const updated = await platformDB.updateRole(flashOnlyRole.id, { allowedModels: [] });
    expect(updated?.allowedModels).toEqual([]);
    expect(await canUserUseModel('acc_model_limited', 'deepseek/deepseek-v4-pro')).toBe(true);
  });

  it('网关已完整注册 Web 端托管、用户/角色管理、项目发布/授权与小游戏 SDK 路由', () => {
    expect(serverSource).toContain('parsedUrl.pathname.startsWith("/web/")');
    expect(serverSource).toContain('parsedUrl.pathname === "/api/admin/users"');
    expect(serverSource).toContain('parsedUrl.pathname === "/api/admin/roles"');
    expect(serverSource).toContain('parsedUrl.pathname === "/api/projects"');
    expect(serverSource).toContain('parsedUrl.pathname === "/api/showcase"');
    expect(serverSource).toContain('parsedUrl.pathname.startsWith("/minigame/")');
    expect(serverSource).toContain('parsedUrl.pathname.startsWith("/preview/minigame/")');
    expect(serverSource).toContain('/^\\/api\\/minigame\\/[^/]+\\/sdk\\/[^/]+$/');
    expect(serverSource).toContain('/^\\/document\\/[^/]+\\/acl$/');
  });
});
