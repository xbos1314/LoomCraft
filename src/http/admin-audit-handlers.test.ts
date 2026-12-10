import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';

import * as platformDB from '../db/platform.js';
import type { ParsedUrl, RequestContext } from './server.js';
import { handleAdminAuditLogs, handleAdminAuditLogsDelete } from './admin-handlers.js';

const ADMIN_ACCOUNT = 'acc_admin_audit';
const REVIEWER_ACCOUNT = 'acc_reviewer_audit';

interface MockRes {
  res: http.ServerResponse;
  getStatus: () => number;
  getJson: () => any;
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

function parsedUrl(query: Record<string, string> = {}): ParsedUrl {
  return { pathname: '/api/admin/audit-logs', searchParams: new URLSearchParams(query) };
}

/** parseBody 走 req 的事件流，用可读流伪造一个只有 body 的请求。 */
function bodyReq(payload: unknown): http.IncomingMessage {
  return Readable.from([JSON.stringify(payload)]) as unknown as http.IncomingMessage;
}

describe('GET /api/admin/audit-logs permission gate', () => {
  let dataDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-audit-http-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    platformDB.resetPlatformDbCacheForTests();

    await platformDB.upsertUserProfile({ accountId: ADMIN_ACCOUNT, username: 'audit_admin', status: 'active' });
    await platformDB.setUserRoles(ADMIN_ACCOUNT, ['role_super_admin']);
    await platformDB.upsertUserProfile({ accountId: REVIEWER_ACCOUNT, username: 'audit_reviewer', status: 'active' });
    await platformDB.setUserRoles(REVIEWER_ACCOUNT, ['role_reviewer']);

    await platformDB.appendAuditLog({ accountId: ADMIN_ACCOUNT, username: 'audit_admin', action: 'role.update', targetId: 'role_reviewer' });
    await platformDB.appendAuditLog({ accountId: ADMIN_ACCOUNT, username: 'audit_admin', action: 'project.remix', targetId: 'mp_x' });
  });

  afterEach(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const asAdmin = (): RequestContext => ({ accountId: ADMIN_ACCOUNT, username: 'audit_admin' });
  const asReviewer = (): RequestContext => ({ accountId: REVIEWER_ACCOUNT, username: 'audit_reviewer' });

  it('returns items, pagination and action facets for a super admin', async () => {
    const { res, getStatus, getJson } = createMockRes();
    await handleAdminAuditLogs(res, {} as http.IncomingMessage, parsedUrl({ page: '1', page_size: '10' }), asAdmin());
    expect(getStatus()).toBe(200);
    const body = getJson();
    expect(body.code).toBe(0);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.total).toBe(2);
    expect(body.data.totalPages).toBe(1);
    expect(body.data.actions.map((a: any) => a.action).sort()).toEqual(['project.remix', 'role.update']);
  });

  it('rejects a reviewer who only holds system:view', async () => {
    const { res, getStatus, getJson } = createMockRes();
    await handleAdminAuditLogs(res, {} as http.IncomingMessage, parsedUrl(), asReviewer());
    expect(getStatus()).toBe(403);
    expect(getJson()).toMatchObject({ code: 4030, error: 'Permission denied: audit:view' });
  });

  it('rejects anonymous callers', async () => {
    // 未登录时 requireAuth 抛 HttpError，由外层路由统一转成 401 响应。
    const { res } = createMockRes();
    await expect(
      handleAdminAuditLogs(res, {} as http.IncomingMessage, parsedUrl(), null),
    ).rejects.toMatchObject({ statusCode: 401, message: 'Unauthorized' });
  });

  it('applies keyword, action prefix and time filters from the query string', async () => {
    const byKeyword = createMockRes();
    await handleAdminAuditLogs(
      byKeyword.res,
      {} as http.IncomingMessage,
      parsedUrl({ q: 'mp_x' }),
      asAdmin(),
    );
    expect(byKeyword.getStatus()).toBe(200);
    expect(byKeyword.getJson().data.items.map((r: any) => r.action)).toEqual(['project.remix']);

    const byPrefix = createMockRes();
    await handleAdminAuditLogs(
      byPrefix.res,
      {} as http.IncomingMessage,
      parsedUrl({ action_prefix: 'role' }),
      asAdmin(),
    );
    expect(byPrefix.getJson().data.items.map((r: any) => r.action)).toEqual(['role.update']);

    const future = createMockRes();
    await handleAdminAuditLogs(
      future.res,
      {} as http.IncomingMessage,
      parsedUrl({ start_time: String(Date.now() + 60_000) }),
      asAdmin(),
    );
    expect(future.getJson().data.total).toBe(0);
  });
});

describe('POST /api/admin/audit-logs/batch-delete', () => {
  const VIEWER_ACCOUNT = 'acc_audit_viewer';
  let dataDir = '';
  const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;
  let ids: string[] = [];

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-audit-del-http-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    platformDB.resetPlatformDbCacheForTests();

    await platformDB.upsertUserProfile({ accountId: ADMIN_ACCOUNT, username: 'audit_admin', status: 'active' });
    await platformDB.setUserRoles(ADMIN_ACCOUNT, ['role_super_admin']);

    // 只读角色：能看审计日志但不能删，正是本次要锁住的边界。
    const viewOnly = await platformDB.createRole({
      code: 'audit_viewer_only',
      name: '审计只读',
      permissions: ['audit:view'],
    });
    await platformDB.upsertUserProfile({ accountId: VIEWER_ACCOUNT, username: 'audit_viewer', status: 'active' });
    await platformDB.setUserRoles(VIEWER_ACCOUNT, [viewOnly.id]);

    const a = await platformDB.appendAuditLog({ accountId: ADMIN_ACCOUNT, username: 'audit_admin', action: 'role.update', targetId: 'role_x' });
    const b = await platformDB.appendAuditLog({ accountId: ADMIN_ACCOUNT, username: 'audit_admin', action: 'project.remix', targetId: 'mp_x' });
    ids = [a.id, b.id];
  });

  afterEach(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const asAdmin = (): RequestContext => ({ accountId: ADMIN_ACCOUNT, username: 'audit_admin' });
  const asViewer = (): RequestContext => ({ accountId: VIEWER_ACCOUNT, username: 'audit_viewer' });

  it('deletes the selected records and writes a purge trail', async () => {
    const { res, getStatus, getJson } = createMockRes();
    await handleAdminAuditLogsDelete(res, bodyReq({ ids }), asAdmin());

    expect(getStatus()).toBe(200);
    const body = getJson();
    expect(body.code).toBe(0);
    expect(body.data.deleted.sort()).toEqual([...ids].sort());
    expect(body.data.protectedCount).toBe(0);
    expect(body.data.traced).toBe(true);

    const left = await platformDB.queryAuditLogs({});
    expect(left.total).toBe(1);
    const purge = left.data[0];
    expect(purge.action).toBe(platformDB.AUDIT_PURGE_ACTION);
    expect(purge.accountId).toBe(ADMIN_ACCOUNT);
    expect((purge.detail as any).deletedCount).toBe(2);
  });

  it('refuses a caller who can view but not manage', async () => {
    const { res, getStatus, getJson } = createMockRes();
    await handleAdminAuditLogsDelete(res, bodyReq({ ids }), asViewer());
    expect(getStatus()).toBe(403);
    expect(getJson()).toMatchObject({ code: 4030, error: 'Permission denied: audit:manage' });
    expect((await platformDB.queryAuditLogs({})).total).toBe(2);
  });

  it('rejects anonymous callers', async () => {
    const { res } = createMockRes();
    await expect(handleAdminAuditLogsDelete(res, bodyReq({ ids }), null)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Unauthorized',
    });
  });

  it('rejects an empty selection', async () => {
    for (const payload of [{ ids: [] }, { ids: ['  ', ''] }, {}]) {
      const { res, getStatus, getJson } = createMockRes();
      await handleAdminAuditLogsDelete(res, bodyReq(payload), asAdmin());
      expect(getStatus()).toBe(400);
      expect(getJson()).toMatchObject({ code: 4001 });
    }
    expect((await platformDB.queryAuditLogs({})).total).toBe(2);
  });

  it('rejects oversized batches instead of truncating silently', async () => {
    const tooMany = Array.from({ length: platformDB.MAX_AUDIT_DELETE_BATCH + 1 }, (_, i) => `aud_${i}`);
    const { res, getStatus, getJson } = createMockRes();
    await handleAdminAuditLogsDelete(res, bodyReq({ ids: tooMany }), asAdmin());
    expect(getStatus()).toBe(400);
    expect(getJson().error).toContain(String(platformDB.MAX_AUDIT_DELETE_BATCH));
    expect((await platformDB.queryAuditLogs({})).total).toBe(2);
  });

  it('protects the purge trail from a second delete', async () => {
    const first = createMockRes();
    await handleAdminAuditLogsDelete(first.res, bodyReq({ ids }), asAdmin());
    expect(first.getStatus()).toBe(200);

    const purgeId = (await platformDB.queryAuditLogs({})).data[0].id;
    const second = createMockRes();
    await handleAdminAuditLogsDelete(second.res, bodyReq({ ids: [purgeId] }), asAdmin());

    expect(second.getStatus()).toBe(200);
    const body = second.getJson();
    expect(body.data.deleted).toEqual([]);
    expect(body.data.protectedCount).toBe(1);
    expect(body.data.skipped).toEqual([{ id: purgeId, reason: 'protected' }]);
    // 删不掉，留痕仍在；第二次清理没有真的删东西，所以不会新增留痕。
    expect((await platformDB.queryAuditLogs({})).total).toBe(1);
  });
});
