import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * 授权选人的用户目录：只按「登录用户名」做**完整匹配**。
 *
 * 昵称是最容易被猜的词（真名、部门、常见词），模糊匹配则连用户名都能靠前缀/号段一点点
 * 试出来。两者都会把目录变成「按人名枚举全平台账号」的入口，而授权选人根本不需要这个
 * 能力——你得先知道对方账号。这份用例钉住：
 *   - 昵称命中不算命中
 *   - 用户名前缀/片段不算命中，必须完全一致
 *   - 命中时返回的用户名是脱敏的
 *   - 非管理员不带关键字只拿空列表（全量名单只给能管理用户/角色的管理员）
 */

let tmpHome = '';
const origHome = process.env.HOME;
const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

function createMockReq(url = '/'): any {
  const ee: any = new EventEmitter();
  ee.method = 'GET';
  ee.url = url;
  ee.headers = {};
  ee.destroy = () => {};
  process.nextTick(() => ee.emit('end'));
  return ee;
}

function createMockRes(): { res: any; getJson: () => any; done: Promise<void> } {
  const chunks: Buffer[] = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });
  const res: any = new EventEmitter();
  res.setHeader = () => {};
  res.getHeader = () => undefined;
  res.writeHead = () => res;
  res.write = (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    return true;
  };
  res.end = (chunk?: Buffer | string) => {
    if (chunk !== undefined) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    }
    res.emit('finish');
    resolveDone();
    return res;
  };
  return { res, getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf8')), done };
}

function makeParsedUrl(raw: string) {
  const u = new URL(raw, 'http://127.0.0.1:9788');
  return { pathname: u.pathname, searchParams: u.searchParams };
}

const CALLER = { accountId: 'acc_dir_caller', username: 'dir_caller' };
const ADMIN = { accountId: 'acc_dir_admin', username: 'dir_admin' };
const PEERS = [
  { accountId: 'acc_dir_zhang', username: 'zhangsan01', nickname: '张伟' },
  { accountId: 'acc_dir_li', username: 'lisi02', nickname: '张伟' },
  { accountId: 'acc_dir_wang', username: '15087491827', nickname: '王五' },
];

describe('用户目录：授权选人只能按登录用户名搜索', () => {
  let platformDB: typeof import('../db/platform.js');
  let adminHandlers: typeof import('./admin-handlers.js');

  async function search(keyword: string, caller = CALLER): Promise<any[]> {
    const r = createMockRes();
    await adminHandlers.handleDirectoryUsers(
      r.res,
      createMockReq(`/api/directory/users?keyword=${encodeURIComponent(keyword)}`),
      makeParsedUrl(`/api/directory/users?keyword=${encodeURIComponent(keyword)}`),
      caller,
    );
    await r.done;
    return r.getJson().data.items;
  }

  beforeAll(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-directory-test-'));
    process.env.HOME = tmpHome;
    process.env.LOOMCRAFT_DATA_DIR = path.join(tmpHome, '.loomcraft');
    fs.mkdirSync(process.env.LOOMCRAFT_DATA_DIR, { recursive: true });

    platformDB = await import('../db/platform.js');
    adminHandlers = await import('./admin-handlers.js');
    platformDB.resetPlatformDbCacheForTests();

    await platformDB.upsertUserProfile({
      accountId: CALLER.accountId,
      username: CALLER.username,
      nickname: '调用者',
    });
    await platformDB.setUserRoles(CALLER.accountId, ['role_member']);

    await platformDB.upsertUserProfile({
      accountId: ADMIN.accountId,
      username: ADMIN.username,
      nickname: '管理员',
    });
    await platformDB.setUserRoles(ADMIN.accountId, ['role_super_admin']);

    for (const peer of PEERS) {
      await platformDB.upsertUserProfile(peer);
      await platformDB.setUserRoles(peer.accountId, ['role_member']);
    }
  });

  afterAll(() => {
    platformDB.resetPlatformDbCacheForTests();
    if (prevDataDir === undefined) {
      delete process.env.LOOMCRAFT_DATA_DIR;
    } else {
      process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    }
    if (origHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = origHome;
    }
    if (tmpHome && fs.existsSync(tmpHome)) {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('昵称不参与匹配：拿真名搜不到任何人', async () => {
    const byNickname = await search('张伟');
    expect(byNickname).toHaveLength(0);

    // 同一批人用完整用户名就能搜到，说明上面的空结果确实是「昵称不参与」，不是数据没进去
    const byUsername = await search('zhangsan01');
    expect(byUsername).toHaveLength(1);
    expect(byUsername[0].accountId).toBe('acc_dir_zhang');
  });

  it('用户名必须完全一致：前缀与片段都不命中', async () => {
    expect(await search('zhangsan')).toHaveLength(0);
    expect(await search('zhang')).toHaveLength(0);
    expect(await search('angsan01')).toHaveLength(0);
    // 号段同样不行：只有完整手机号才命中
    expect(await search('150')).toHaveLength(0);
    expect(await search('1508749')).toHaveLength(0);
    expect(await search('15087491827')).toHaveLength(1);
  });

  it('用户名命中返回脱敏值，完整用户名不下发', async () => {
    const items = await search('15087491827');
    expect(items).toHaveLength(1);
    expect(items[0].accountId).toBe('acc_dir_wang');
    expect(items[0].username).toBe('150****1827');
    expect(JSON.stringify(items)).not.toContain('15087491827');
  });

  it('非管理员不带关键字只拿到空列表，管理员才拿全量', async () => {
    const rCaller = createMockRes();
    await adminHandlers.handleDirectoryUsers(
      rCaller.res,
      createMockReq('/api/directory/users'),
      makeParsedUrl('/api/directory/users'),
      CALLER,
    );
    await rCaller.done;
    expect(rCaller.getJson().data.items).toHaveLength(0);
    expect(rCaller.getJson().data.keywordRequired).toBe(true);

    const rAdmin = createMockRes();
    await adminHandlers.handleDirectoryUsers(
      rAdmin.res,
      createMockReq('/api/directory/users'),
      makeParsedUrl('/api/directory/users'),
      ADMIN,
    );
    await rAdmin.done;
    expect(rAdmin.getJson().data.items.length).toBe(PEERS.length + 2);
  });
});
