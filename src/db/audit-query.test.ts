import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as platformDB from './platform.js';

const ACCOUNT = 'acc_audit';

describe('audit log queries (platform.db)', () => {
  let dataDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-audit-db-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    platformDB.resetPlatformDbCacheForTests();
    // 每条待查记录都带上可区分的操作人，便于验证关键词命中范围。
    await platformDB.appendAuditLog({
      accountId: ACCOUNT,
      username: 'admin',
      action: 'user.create',
      targetType: 'account',
      targetId: 'acc_new_1',
      detail: { note: '邀请新成员' },
    });
    await platformDB.appendAuditLog({
      accountId: ACCOUNT,
      username: 'reviewer_lily',
      action: 'project.remix',
      targetType: 'project',
      targetId: 'mp_demo',
      detail: { from: 'mp_origin' },
    });
    await platformDB.appendAuditLog({
      accountId: ACCOUNT,
      username: 'creator_bo',
      action: 'tool.denied_path',
      targetType: 'tool',
      targetId: 'read_file',
      detail: { path: '../../etc/passwd' },
    });
  });

  afterEach(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('returns newest first with pagination metadata', async () => {
    const res = await platformDB.queryAuditLogs({ page: 1, pageSize: 2 });
    expect(res.total).toBe(3);
    expect(res.totalPages).toBe(2);
    expect(res.data).toHaveLength(2);
    const newer = res.data[0].createdAt;
    expect(newer).toBeGreaterThanOrEqual(res.data[1].createdAt);
  });

  it('matches keyword against username, action, target id and detail', async () => {
    const byUser = await platformDB.queryAuditLogs({ keyword: 'lily' });
    expect(byUser.data.map((r) => r.action)).toEqual(['project.remix']);

    const byAction = await platformDB.queryAuditLogs({ keyword: 'denied_path' });
    expect(byAction.data.map((r) => r.targetId)).toEqual(['read_file']);

    const byTarget = await platformDB.queryAuditLogs({ keyword: 'acc_new_1' });
    expect(byTarget.data.map((r) => r.action)).toEqual(['user.create']);

    const byDetail = await platformDB.queryAuditLogs({ keyword: 'etc/passwd' });
    expect(byDetail.data.map((r) => r.action)).toEqual(['tool.denied_path']);
  });

  it('treats % and _ in the keyword as literals', async () => {
    const res = await platformDB.queryAuditLogs({ keyword: '%' });
    expect(res.total).toBe(0);
  });

  it('filters by action prefix without leaking sibling namespaces', async () => {
    const res = await platformDB.queryAuditLogs({ actionPrefix: 'user' });
    expect(res.data.map((r) => r.action)).toEqual(['user.create']);

    const denied = await platformDB.queryAuditLogs({ actionPrefix: 'tool' });
    expect(denied.data.map((r) => r.action)).toEqual(['tool.denied_path']);

    const none = await platformDB.queryAuditLogs({ actionPrefix: 'model' });
    expect(none.total).toBe(0);
  });

  it('prefers exact action over prefix when both are supplied', async () => {
    const res = await platformDB.queryAuditLogs({ action: 'project.remix', actionPrefix: 'user' });
    expect(res.data.map((r) => r.action)).toEqual(['project.remix']);
  });

  it('filters by inclusive time range', async () => {
    const all = await platformDB.queryAuditLogs({});
    const middle = all.data[1].createdAt;

    const fromMiddle = await platformDB.queryAuditLogs({ startTime: middle });
    expect(fromMiddle.data.every((r) => r.createdAt >= middle)).toBe(true);

    const untilMiddle = await platformDB.queryAuditLogs({ endTime: middle });
    expect(untilMiddle.data.every((r) => r.createdAt <= middle)).toBe(true);

    // 同一毫秒内的多条记录会同时命中，因此只校验边界闭合，不断言确切条数。
    const both = await platformDB.queryAuditLogs({ startTime: middle, endTime: middle });
    expect(both.total).toBeGreaterThanOrEqual(1);
    expect(both.data.every((r) => r.createdAt === middle)).toBe(true);
  });

  it('lists action facets sorted by frequency', async () => {
    const actions = await platformDB.listAuditActions();
    expect(actions).toHaveLength(3);
    expect(actions.every((a) => a.count === 1)).toBe(true);
    expect(actions.map((a) => a.action)).toEqual([...actions.map((a) => a.action)].sort());
  });

  it('grants audit:view to super admins only', async () => {
    // 审计日志页面依赖独立权限，不能沿用 reviewer 也持有的 system:view。
    const codes = platformDB.PERMISSION_CATALOG.map((p) => p.code);
    expect(codes).toContain('audit:view');

    const roles = await platformDB.listRoles();
    const auditHolders = roles.filter((r) => r.permissions.includes('audit:view') || r.permissions.includes('*'));
    expect(auditHolders.map((r) => r.code).sort()).toEqual(['super_admin']);

    const reviewer = roles.find((r) => r.code === 'reviewer');
    expect(reviewer?.permissions).toContain('system:view');
    expect(reviewer?.permissions).not.toContain('audit:view');
  });
});
