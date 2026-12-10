import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as platformDB from './platform.js';

const ACCOUNT = 'acc_audit_del';

describe('audit log batch delete (platform.db)', () => {
  let dataDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;
  let ids: string[] = [];

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-audit-del-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    platformDB.resetPlatformDbCacheForTests();

    const created = [];
    created.push(await platformDB.appendAuditLog({ accountId: ACCOUNT, username: 'admin', action: 'user.create', targetType: 'account', targetId: 'acc_1' }));
    created.push(await platformDB.appendAuditLog({ accountId: ACCOUNT, username: 'admin', action: 'project.remix', targetType: 'project', targetId: 'mp_1' }));
    created.push(await platformDB.appendAuditLog({ accountId: ACCOUNT, username: 'admin', action: 'role.update', targetType: 'role', targetId: 'role_1' }));
    ids = created.map((r) => r.id);
  });

  afterEach(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('deletes exactly the requested records', async () => {
    const res = await platformDB.deleteAuditLogs([ids[0], ids[1]]);
    expect(res.deleted.sort()).toEqual([ids[0], ids[1]].sort());
    expect(res.skipped).toEqual([]);

    const left = await platformDB.queryAuditLogs({});
    expect(left.total).toBe(1);
    expect(left.data[0].id).toBe(ids[2]);
  });

  it('dedupes repeated and padded ids', async () => {
    const res = await platformDB.deleteAuditLogs([ids[0], ids[0], ` ${ids[0]} `]);
    expect(res.deleted).toEqual([ids[0]]);
    expect((await platformDB.queryAuditLogs({})).total).toBe(2);
  });

  it('reports missing ids instead of throwing', async () => {
    const res = await platformDB.deleteAuditLogs([ids[0], 'aud_missing']);
    expect(res.deleted).toEqual([ids[0]]);
    expect(res.skipped).toEqual([{ id: 'aud_missing', reason: 'not_found' }]);
  });

  it('never deletes the purge trail itself', async () => {
    const purge = await platformDB.appendAuditLog({
      accountId: ACCOUNT,
      username: 'admin',
      action: platformDB.AUDIT_PURGE_ACTION,
      targetType: 'audit_log',
      targetId: '2 records',
    });

    const res = await platformDB.deleteAuditLogs([purge.id, ids[0]]);
    expect(res.deleted).toEqual([ids[0]]);
    expect(res.skipped).toEqual([{ id: purge.id, reason: 'protected' }]);

    const left = await platformDB.queryAuditLogs({});
    expect(left.data.map((r) => r.id)).toContain(purge.id);
  });

  it('is idempotent across repeated calls', async () => {
    await platformDB.deleteAuditLogs([ids[0]]);
    const again = await platformDB.deleteAuditLogs([ids[0]]);
    expect(again.deleted).toEqual([]);
    expect(again.skipped).toEqual([{ id: ids[0], reason: 'not_found' }]);
  });

  it('treats empty input as a no-op', async () => {
    expect(await platformDB.deleteAuditLogs([])).toEqual({ deleted: [], skipped: [] });
    expect((await platformDB.queryAuditLogs({})).total).toBe(3);
  });

  it('drops deleted actions from the facet list', async () => {
    await platformDB.deleteAuditLogs([ids[0]]);
    const actions = await platformDB.listAuditActions();
    expect(actions.map((a) => a.action).sort()).toEqual(['project.remix', 'role.update']);
  });
});

describe('audit:manage permission catalog', () => {
  let dataDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-audit-perm-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    platformDB.resetPlatformDbCacheForTests();
  });

  afterEach(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps delete rights separate from view rights', async () => {
    const codes = platformDB.PERMISSION_CATALOG.map((p) => p.code);
    expect(codes).toContain('audit:view');
    expect(codes).toContain('audit:manage');

    // 只有超管通过通配符拥有清理权，内置角色都不显式持有它。
    const roles = await platformDB.listRoles();
    expect(roles.filter((r) => r.permissions.includes('*')).map((r) => r.code)).toEqual(['super_admin']);
    expect(roles.filter((r) => r.permissions.includes('audit:manage'))).toEqual([]);

    const reviewer = roles.find((r) => r.code === 'reviewer');
    expect(reviewer?.permissions).not.toContain('audit:view');
    expect(reviewer?.permissions).not.toContain('audit:manage');
  });
});
