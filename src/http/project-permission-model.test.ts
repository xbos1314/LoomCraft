import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * 项目权限模型：作者拥有作品，授权只读，治理动作（发布/授权）归作者与管理员。
 *
 * 这份用例盯的是「谁能写」这条边界，而不是单个接口的实现细节：
 *   - ACL 授权者：能访问（预览/产物），读不到源码、不能构建、不能派发改版
 *   - 作者（非管理员）：不能按角色批量授权，不能直接放开可见性
 *   - 放开可见性必须过审核；审核通过才真正落到项目上
 *   - 发布接口不再接受 ACL（曾经的「提交发布 = 改授权」自提权路径）
 *   - 审核员可读未发布版本的源码，但只能读
 */

let tmpHome = '';
const origHome = process.env.HOME;
const prevDataDir = process.env.LOOMCRAFT_DATA_DIR;

function createMockReq(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
} = {}): any {
  const ee: any = new EventEmitter();
  ee.method = options.method || 'GET';
  ee.url = options.url || '/';
  ee.headers = options.headers || {};
  ee.destroy = () => {};
  const payload =
    options.body === undefined
      ? ''
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);
  process.nextTick(() => {
    if (payload) ee.emit('data', Buffer.from(payload, 'utf8'));
    ee.emit('end');
  });
  return ee;
}

function createMockRes(): {
  res: any;
  getStatus: () => number;
  getJson: () => any;
  done: Promise<void>;
} {
  let statusCode = 200;
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });

  const res: any = new EventEmitter();
  res.setHeader = (k: string, v: string | string[]) => {
    headers[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : String(v);
  };
  res.getHeader = (k: string) => headers[k.toLowerCase()];
  res.writeHead = (code: number) => {
    statusCode = code;
    return res;
  };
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

  return {
    res,
    getStatus: () => statusCode,
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
    done,
  };
}

function makeParsedUrl(raw: string) {
  const u = new URL(raw, 'http://127.0.0.1:9788');
  return { pathname: u.pathname, searchParams: u.searchParams };
}

const OWNER = { accountId: 'acc_perm_owner', username: 'owner_perm' };
const VIEWER = { accountId: 'acc_perm_viewer', username: 'viewer_perm' };
const REVIEWER = { accountId: 'acc_perm_reviewer', username: 'reviewer_perm' };
const ADMIN = { accountId: 'acc_perm_admin', username: 'admin_perm' };

describe('项目权限模型：作者拥有作品，授权只读，发布与授权需审核', () => {
  let miniprogramDB: typeof import('../db/miniprograms.js');
  let platformDB: typeof import('../db/platform.js');
  let storage: typeof import('../miniprogram/storage.js');
  let projectHandlers: typeof import('./project-handlers.js');
  let mpHandlers: typeof import('./miniprogram-handlers.js');

  const privateAppId = 'mp_perm_private';
  const draftAppId = 'mp_perm_draft';

  beforeAll(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-perm-test-'));
    process.env.HOME = tmpHome;
    process.env.LOOMCRAFT_DATA_DIR = path.join(tmpHome, '.loomcraft');
    fs.mkdirSync(process.env.LOOMCRAFT_DATA_DIR, { recursive: true });

    miniprogramDB = await import('../db/miniprograms.js');
    platformDB = await import('../db/platform.js');
    storage = await import('../miniprogram/storage.js');
    projectHandlers = await import('./project-handlers.js');
    mpHandlers = await import('./miniprogram-handlers.js');

    platformDB.resetPlatformDbCacheForTests();

    for (const user of [OWNER, VIEWER, REVIEWER, ADMIN]) {
      await platformDB.upsertUserProfile({
        accountId: user.accountId,
        username: user.username,
        nickname: user.username,
      });
    }
    await platformDB.setUserRoles(OWNER.accountId, ['role_creator']);
    await platformDB.setUserRoles(VIEWER.accountId, ['role_member']);
    await platformDB.setUserRoles(REVIEWER.accountId, ['role_reviewer']);
    await platformDB.setUserRoles(ADMIN.accountId, ['role_super_admin']);

    // 私有已发布作品：作者 OWNER
    const privPaths = storage.ensureProjectSkeleton(privateAppId);
    fs.mkdirSync(path.join(privPaths.appDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(privPaths.appDir, 'src', 'App.vue'),
      `<script>const SECRET = 'owner-only-source';</script>`,
    );
    fs.writeFileSync(path.join(privPaths.distDir, 'index.html'), '<html>private</html>');
    await miniprogramDB.createMiniprogram({
      appId: privateAppId,
      accountId: OWNER.accountId,
      agentId: 'nova',
      kind: 'miniapp',
      name: '私有作品',
      status: 'ready',
      publishStatus: 'published',
      visibility: 'private',
      rootDir: privPaths.rootDir,
      appDir: privPaths.appDir,
      dataDir: privPaths.dataDir,
      distDir: privPaths.distDir,
      publicPath: `/miniprogram/${privateAppId}/`,
      publicUrl: `/miniprogram/${privateAppId}/`,
    });

    // 未发布草稿：给审核员读源码用
    const draftPaths = storage.ensureProjectSkeleton(draftAppId);
    fs.mkdirSync(path.join(draftPaths.appDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(draftPaths.appDir, 'src', 'App.vue'), '<script>draft</script>');
    fs.writeFileSync(path.join(draftPaths.distDir, 'index.html'), '<html>draft</html>');
    await miniprogramDB.createMiniprogram({
      appId: draftAppId,
      accountId: OWNER.accountId,
      agentId: 'nova',
      kind: 'miniapp',
      name: '草稿作品',
      status: 'ready',
      publishStatus: 'unpublished',
      visibility: 'private',
      rootDir: draftPaths.rootDir,
      appDir: draftPaths.appDir,
      dataDir: draftPaths.dataDir,
      distDir: draftPaths.distDir,
      publicPath: `/miniprogram/${draftAppId}/`,
      publicUrl: `/miniprogram/${draftAppId}/`,
    });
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

  it('ACL 授权只有 view 一档：能访问预览与产物，但读不到源码、不能构建、不能派发改版', async () => {
    const rAcl = createMockRes();
    await projectHandlers.handleProjectAclUpdate(
      rAcl.res,
      createMockReq({
        method: 'PUT',
        body: {
          visibility: 'authorized',
          entries: [{ subjectType: 'user', subjectId: VIEWER.accountId }],
        },
      }),
      makeParsedUrl(`/api/projects/${privateAppId}/acl`),
      OWNER,
    );
    await rAcl.done;
    expect(rAcl.getStatus()).toBe(200);
    // 落库一律是 view，不保留任何写权限语义
    expect(rAcl.getJson().data.acl.every((e: any) => e.accessLevel === 'view')).toBe(true);

    // 预览与产物照常
    const project = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;
    const runtime = await projectHandlers.checkProjectRuntimeAccess(
      project,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/data`),
      VIEWER,
    );
    expect(runtime.allowed).toBe(true);

    // 源码：拒绝
    const rSource = createMockRes();
    await mpHandlers.handleMiniprogramProjectFiles(
      rSource.res,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/project-files`),
      VIEWER,
    );
    await rSource.done;
    expect(rSource.getStatus()).toBe(403);

    // 构建：拒绝
    const rBuild = createMockRes();
    await mpHandlers.handleMiniprogramBuild(
      rBuild.res,
      createMockReq({ method: 'POST', body: {} }),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/build`),
      VIEWER,
    );
    await rBuild.done;
    expect(rBuild.getStatus()).toBe(403);

    // 派发改版：拒绝
    const rRevise = createMockRes();
    await mpHandlers.handleMiniprogramRevise(
      rRevise.res,
      createMockReq({ method: 'POST', body: { prompt: '帮我改一下首页布局' } }),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/revise`),
      VIEWER,
    );
    await rRevise.done;
    expect(rRevise.getStatus()).toBe(403);

    // 任务列表（含作者的 prompt）与授权名单：都不给
    const rTasks = createMockRes();
    await mpHandlers.handleMiniprogramTasks(
      rTasks.res,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/tasks`),
      VIEWER,
    );
    await rTasks.done;
    expect(rTasks.getStatus()).toBe(403);

    const rDetail = createMockRes();
    await projectHandlers.handleProjectGet(
      rDetail.res,
      createMockReq(),
      makeParsedUrl(`/api/projects/${privateAppId}`),
      VIEWER,
    );
    await rDetail.done;
    expect(rDetail.getStatus()).toBe(200);
    expect(rDetail.getJson().data.acl).toEqual([]);
    expect(rDetail.getJson().data.tasks).toEqual([]);
  });

  it('作者不是管理员：不能按角色批量授权，也不能直接把作品放开为公开', async () => {
    const rRole = createMockRes();
    await projectHandlers.handleProjectAclUpdate(
      rRole.res,
      createMockReq({
        method: 'PUT',
        body: { entries: [{ subjectType: 'role', subjectId: 'role_member' }] },
      }),
      makeParsedUrl(`/api/projects/${privateAppId}/acl`),
      OWNER,
    );
    await rRole.done;
    expect(rRole.getStatus()).toBe(403);

    const rPublic = createMockRes();
    await projectHandlers.handleProjectAclUpdate(
      rPublic.res,
      createMockReq({ method: 'PUT', body: { visibility: 'public' } }),
      makeParsedUrl(`/api/projects/${privateAppId}/acl`),
      OWNER,
    );
    await rPublic.done;
    expect(rPublic.getStatus()).toBe(403);
    // 保持上一条用例设置的 authorized，未被这次请求改动
    expect((await miniprogramDB.getMiniprogramByAppId(privateAppId))!.visibility).toBe('authorized');

    // 管理员可以按角色批量授权
    const rAdminRole = createMockRes();
    await projectHandlers.handleProjectAclUpdate(
      rAdminRole.res,
      createMockReq({
        method: 'PUT',
        body: { entries: [{ subjectType: 'role', subjectId: 'role_member' }] },
      }),
      makeParsedUrl(`/api/projects/${privateAppId}/acl`),
      ADMIN,
    );
    await rAdminRole.done;
    expect(rAdminRole.getStatus()).toBe(200);
  });

  it('放开可见性必须过审核：发布时申请的 public 只在审核通过后落到项目上，且发布接口不再写 ACL', async () => {
    // 先把角色授权清掉，避免上一条用例的影响
    const rReset = createMockRes();
    await projectHandlers.handleProjectAclUpdate(
      rReset.res,
      createMockReq({ method: 'PUT', body: { entries: [] } }),
      makeParsedUrl(`/api/projects/${privateAppId}/acl`),
      OWNER,
    );
    await rReset.done;

    const rPublish = createMockRes();
    await projectHandlers.handleProjectPublish(
      rPublish.res,
      createMockReq({
        method: 'POST',
        body: {
          changelog: '申请公开',
          visibility: 'public',
          acl: [{ subjectType: 'user', subjectId: VIEWER.accountId }],
        },
      }),
      makeParsedUrl(`/api/projects/${privateAppId}/publish`),
      OWNER,
    );
    await rPublish.done;
    expect(rPublish.getStatus()).toBe(200);

    // 未审核：可见性不动，ACL 也没被发布接口改写
    let project = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;
    expect(project.visibility).toBe('authorized');
    expect(project.publishStatus).toBe('pending_review');
    expect(await platformDB.listProjectAcl(privateAppId)).toEqual([]);

    const pendingRelease = (await miniprogramDB.listMiniprogramReleases(privateAppId)).find(
      (r) => r.status === 'pending',
    )!;
    expect(pendingRelease.requestedVisibility).toBe('public');

    // 审核通过 → 申请的可见性生效
    const rReview = createMockRes();
    await projectHandlers.handleProjectReview(
      rReview.res,
      createMockReq({ method: 'POST', body: { decision: 'approve', release_id: pendingRelease.id } }),
      makeParsedUrl(`/api/projects/${privateAppId}/review`),
      REVIEWER,
    );
    await rReview.done;
    expect(rReview.getStatus()).toBe(200);

    project = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;
    expect(project.visibility).toBe('public');
    expect(project.publishStatus).toBe('published');
  });

  it('审核员能读未发布版本的源码，但只能读', async () => {
    const rRead = createMockRes();
    await mpHandlers.handleMiniprogramProjectFiles(
      rRead.res,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${draftAppId}/project-files?path=app/src/App.vue`),
      REVIEWER,
    );
    await rRead.done;
    expect(rRead.getStatus()).toBe(200);

    const rWrite = createMockRes();
    await mpHandlers.handleMiniprogramProjectFiles(
      rWrite.res,
      createMockReq({
        method: 'PUT',
        body: { path: 'app/src/App.vue', content: '<script>reviewer was here</script>' },
      }),
      makeParsedUrl(`/api/miniprogram/${draftAppId}/project-files`),
      REVIEWER,
    );
    await rWrite.done;
    expect(rWrite.getStatus()).toBe(403);
  });

  it('形态类型创建后固定：改 kind 整次请求被拒绝，其余字段照常可改', async () => {
    const before = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;
    expect(before.kind).toBe('miniapp');

    const rBad = createMockRes();
    await projectHandlers.handleProjectUpdateMeta(
      rBad.res,
      createMockReq({ method: 'PATCH', body: { name: '改个名', kind: 'slides' } }),
      makeParsedUrl(`/api/projects/${privateAppId}/meta`),
      OWNER,
    );
    await rBad.done;
    expect(rBad.getStatus()).toBe(400);

    // 显式报错而不是静默忽略：整次请求不落库，避免调用方以为改成功了
    const afterBad = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;
    expect(afterBad.kind).toBe('miniapp');
    expect(afterBad.name).toBe(before.name);

    // 带上当前 kind（前端已不再提交，这里验证兼容路径）仍可正常保存其它字段
    const rOk = createMockRes();
    await projectHandlers.handleProjectUpdateMeta(
      rOk.res,
      createMockReq({ method: 'PATCH', body: { name: '改个名', kind: 'miniapp', summary: '新简介' } }),
      makeParsedUrl(`/api/projects/${privateAppId}/meta`),
      OWNER,
    );
    await rOk.done;
    expect(rOk.getStatus()).toBe(200);

    const afterOk = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;
    expect(afterOk.kind).toBe('miniapp');
    expect(afterOk.name).toBe('改个名');
    expect(afterOk.summary).toBe('新简介');
  });
});
