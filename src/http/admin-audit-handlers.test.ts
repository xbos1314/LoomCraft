import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';

import * as platformDB from '../db/platform.js';
import type { ParsedUrl, RequestContext } from './server.js';
import { handleAdminAuditLogs } from './admin-handlers.js';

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
