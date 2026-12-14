import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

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
  getHeaders: () => Record<string, string>;
  getBodyText: () => string;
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
  res.writeHead = (code: number, hdrs?: Record<string, string>) => {
    statusCode = code;
    if (hdrs) {
      for (const [k, v] of Object.entries(hdrs)) {
        headers[k.toLowerCase()] = String(v);
      }
    }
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
    getHeaders: () => headers,
    getBodyText: () => Buffer.concat(chunks).toString('utf8'),
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
    done,
  };
}

function makeParsedUrl(raw: string) {
  const u = new URL(raw, 'http://127.0.0.1:9788');
  return { pathname: u.pathname, searchParams: u.searchParams };
}

describe('Public Custom API Auth, Author-Only Promo Renders & Project Remix', () => {
  let miniprogramDB: typeof import('../db/miniprograms.js');
  let platformDB: typeof import('../db/platform.js');
  let storage: typeof import('../miniprogram/storage.js');
  let promoRenderer: typeof import('../miniprogram/promo-renderer.js');
  let projectHandlers: typeof import('./project-handlers.js');
  let messageDB: typeof import('../db/message.js');
  let sessionsDB: typeof import('../db/sessions.js');
  let initAgentConfigStore: typeof import('../agent/agent-config-store.js')['initAgentConfigStore'];
  let resetAgentConfigStoreForTests: typeof import('../agent/agent-config-store.js')['resetAgentConfigStoreForTests'];

  let publicVoteAppId = 'mp_testvote01';
  let privateAppId = 'mp_testpriv01';
  let promoAppId = 'pm_testpromo01';

  beforeAll(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-test-home-'));
    process.env.HOME = tmpHome;
    process.env.LOOMCRAFT_DATA_DIR = path.join(tmpHome, '.loomcraft');
    fs.mkdirSync(process.env.LOOMCRAFT_DATA_DIR, { recursive: true });

    miniprogramDB = await import('../db/miniprograms.js');
    platformDB = await import('../db/platform.js');
    storage = await import('../miniprogram/storage.js');
    promoRenderer = await import('../miniprogram/promo-renderer.js');
    projectHandlers = await import('./project-handlers.js');
    messageDB = await import('../db/message.js');
    sessionsDB = await import('../db/sessions.js');
    ({ initAgentConfigStore, resetAgentConfigStoreForTests } = await import('../agent/agent-config-store.js'));

    platformDB.resetPlatformDbCacheForTests();
    resetAgentConfigStoreForTests();
    await initAgentConfigStore();
    await platformDB.upsertUserProfile({
      accountId: 'acc_author',
      username: 'author1',
      nickname: 'Author One',
    });
    await platformDB.setUserRoles('acc_author', ['role_creator']);
    await platformDB.upsertUserProfile({
      accountId: 'acc_visitor',
      username: 'visitor1',
      nickname: 'Visitor One',
    });
    await platformDB.setUserRoles('acc_visitor', ['role_creator']);

    // Seed public miniapp with server, app, data (both json seed and private sqlite), dist, and releases
    const pubPaths = storage.ensureProjectSkeleton(publicVoteAppId);
    fs.mkdirSync(path.join(pubPaths.appDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(pubPaths.appDir, 'package.json'),
      JSON.stringify({ name: 'mp-testvote01', version: '0.1.0' }),
    );
    fs.writeFileSync(
      path.join(pubPaths.appDir, 'src', 'App.vue'),
      `<script>const API = '/api/miniprogram/${publicVoteAppId}/votes';</script>`,
    );
    fs.writeFileSync(
      path.join(pubPaths.serverDir, 'index.js'),
      `export async function handle() { return { status: 200, body: { app: '${publicVoteAppId}' } }; }`,
    );
    fs.writeFileSync(path.join(pubPaths.dataDir, 'options.json'), JSON.stringify({ items: ['A', 'B'] }));
    fs.writeFileSync(path.join(pubPaths.dataDir, 'votes.db'), 'PRIVATE_SQLITE_BYTES');
    fs.writeFileSync(
      path.join(pubPaths.distDir, 'index.html'),
      `<html><script>window.API='/api/miniprogram/${publicVoteAppId}';</script></html>`,
    );
    await miniprogramDB.createMiniprogram({
      appId: publicVoteAppId,
      accountId: 'acc_author',
      agentId: 'nova',
      kind: 'miniapp',
      name: '赛场实时互动投票',
      summary: '实时互动投票小程序',
      status: 'ready',
      publishStatus: 'published',
      visibility: 'public',
      rootDir: pubPaths.rootDir,
      appDir: pubPaths.appDir,
      dataDir: pubPaths.dataDir,
      distDir: pubPaths.distDir,
      publicPath: `/miniprogram/${publicVoteAppId}/`,
      publicUrl: `/miniprogram/${publicVoteAppId}/`,
    });

    // Seed private miniapp
    const privPaths = storage.ensureProjectSkeleton(privateAppId);
    await miniprogramDB.createMiniprogram({
      appId: privateAppId,
      accountId: 'acc_author',
      agentId: 'nova',
      kind: 'miniapp',
      name: '私有内部工具',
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

    // Seed public promo project
    const promoPaths = storage.ensureProjectSkeleton(promoAppId);
    fs.writeFileSync(path.join(promoPaths.distDir, 'index.html'), '<html>promo</html>');
    await miniprogramDB.createMiniprogram({
      appId: promoAppId,
      accountId: 'acc_author',
      agentId: 'nova',
      kind: 'promo',
      name: '织机智造新品宣传片',
      status: 'ready',
      publishStatus: 'published',
      visibility: 'public',
      rootDir: promoPaths.rootDir,
      appDir: promoPaths.appDir,
      dataDir: promoPaths.dataDir,
      distDir: promoPaths.distDir,
      publicPath: `/promo/${promoAppId}/`,
      publicUrl: `/promo/${promoAppId}/`,
    });
  });

  afterAll(() => {
    platformDB?.resetPlatformDbCacheForTests();
    resetAgentConfigStoreForTests?.();
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    if (tmpHome && fs.existsSync(tmpHome)) {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('allows other logged-in users and guests to access published public project custom APIs, while blocking private ones', async () => {
    const pubProj = (await miniprogramDB.getMiniprogramByAppId(publicVoteAppId))!;
    const privProj = (await miniprogramDB.getMiniprogramByAppId(privateAppId))!;

    const visitorOnPub = await projectHandlers.checkProjectRuntimeAccess(
      pubProj,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${publicVoteAppId}/votes`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    expect(visitorOnPub.allowed).toBe(true);
    expect(visitorOnPub.isOwner).toBe(false);

    const guestOnPub = await projectHandlers.checkProjectRuntimeAccess(
      pubProj,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${publicVoteAppId}/votes`),
      null,
    );
    expect(guestOnPub.allowed).toBe(true);
    expect(guestOnPub.isOwner).toBe(false);

    const visitorOnPriv = await projectHandlers.checkProjectRuntimeAccess(
      privProj,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/secret`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    expect(visitorOnPriv.allowed).toBe(false);
    expect(visitorOnPriv.status).toBe(403);

    const authorOnPriv = await projectHandlers.checkProjectRuntimeAccess(
      privProj,
      createMockReq(),
      makeParsedUrl(`/api/miniprogram/${privateAppId}/secret`),
      { accountId: 'acc_author', username: 'author1' },
    );
    expect(authorOnPriv.allowed).toBe(true);
    expect(authorOnPriv.isOwner).toBe(true);
  });

  it('enforces author-only promo rendering, stores canonical project-local renders without bloat, and allows visitors to download pre-rendered assets', async () => {
    const promoProj = (await miniprogramDB.getMiniprogramByAppId(promoAppId))!;

    // 1. Visitor cannot trigger render (403)
    const rVisitorRender = createMockRes();
    await projectHandlers.handlePromoRender(
      rVisitorRender.res,
      createMockReq({ method: 'POST', body: { mode: 'poster' } }),
      makeParsedUrl(`/api/promo/${promoAppId}/render-poster`),
      { accountId: 'acc_visitor', username: 'visitor1' },
      'poster',
    );
    await rVisitorRender.done;
    expect(rVisitorRender.getStatus()).toBe(403);

    // 2. Guest cannot trigger render (401)
    const rGuestRender = createMockRes();
    await projectHandlers.handlePromoRender(
      rGuestRender.res,
      createMockReq({ method: 'POST', body: { mode: 'video' } }),
      makeParsedUrl(`/api/promo/${promoAppId}/render-video`),
      null,
      'video',
    );
    await rGuestRender.done;
    expect(rGuestRender.getStatus()).toBe(401);

    // 3. Author saves rendered poster twice -> overwrites single file, no proliferation
    promoRenderer.savePromoRenderAsset(
      promoProj,
      'poster',
      {
        buffer: Buffer.from('PNG_V1'),
        fileName: '织机智造新品宣传片-poster.png',
        contentType: 'image/png',
        width: 1080,
        height: 1920,
      },
      'acc_author',
    );
    promoRenderer.savePromoRenderAsset(
      promoProj,
      'poster',
      {
        buffer: Buffer.from('PNG_V2_UPDATED'),
        fileName: '织机智造新品宣传片-poster.png',
        contentType: 'image/png',
        width: 1080,
        height: 1920,
      },
      'acc_author',
    );

    const rendersDir = promoRenderer.getPromoRendersDir(promoProj);
    const filesInRenders = fs.readdirSync(rendersDir).sort();
    expect(filesInRenders).toEqual(['manifest.json', 'poster.png']);

    // 4. Visitor lists renders -> can_manage is false, poster download_url is available
    const rListVisitor = createMockRes();
    await projectHandlers.handlePromoRendersList(
      rListVisitor.res,
      createMockReq(),
      makeParsedUrl(`/api/promo/${promoAppId}/renders`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    await rListVisitor.done;
    expect(rListVisitor.getStatus()).toBe(200);
    const listData = rListVisitor.getJson().data;
    expect(listData.can_manage).toBe(false);
    expect(listData.poster.file_size).toBe(Buffer.from('PNG_V2_UPDATED').length);
    expect(listData.video).toBeNull();

    // 5. Visitor downloads pre-rendered poster cleanly
    const rDlVisitor = createMockRes();
    await projectHandlers.handlePromoRenderAssetDownload(
      rDlVisitor.res,
      createMockReq(),
      makeParsedUrl(`/api/promo/${promoAppId}/renders/poster?download=1`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    await rDlVisitor.done;
    expect(rDlVisitor.getStatus()).toBe(200);
    expect(rDlVisitor.getBodyText()).toBe('PNG_V2_UPDATED');
    expect(rDlVisitor.getHeaders()['content-disposition']).toContain('attachment');

    // 6. Visitor cannot delete rendered asset (403); author can delete (200)
    const rDelVisitor = createMockRes();
    await projectHandlers.handlePromoRenderAssetDelete(
      rDelVisitor.res,
      createMockReq({ method: 'DELETE' }),
      makeParsedUrl(`/api/promo/${promoAppId}/renders/poster`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    await rDelVisitor.done;
    expect(rDelVisitor.getStatus()).toBe(403);

    const rDelAuthor = createMockRes();
    await projectHandlers.handlePromoRenderAssetDelete(
      rDelAuthor.res,
      createMockReq({ method: 'DELETE' }),
      makeParsedUrl(`/api/promo/${promoAppId}/renders/poster`),
      { accountId: 'acc_author', username: 'author1' },
    );
    await rDelAuthor.done;
    expect(rDelAuthor.getStatus()).toBe(200);
    expect(fs.existsSync(path.join(rendersDir, 'poster.png'))).toBe(false);
  });

  it('deep-clones a public project for remix with rewritten appId, excluded private sqlite db, independent ownership, and agent message handoff', async () => {
    const rRemix = createMockRes();
    await projectHandlers.handleProjectRemix(
      rRemix.res,
      createMockReq({
        method: 'POST',
        body: {
          name: '我的定制投票小程序',
          prompt: '把配色改成深空蓝',
        },
      }),
      makeParsedUrl(`/api/projects/${publicVoteAppId}/remix`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    await rRemix.done;
    expect(rRemix.getStatus()).toBe(200);
    const data = rRemix.getJson().data;
    const newAppId = data.app_id as string;
    expect(newAppId).toMatch(/^mp_/);
    expect(newAppId).not.toBe(publicVoteAppId);
    expect(data.dispatched_mode).toBe('edit');
    // 前端靠这个 session_id 精准跳转工坊，必须与真正写入的会话一致。
    expect(String(data.session_id || '')).toMatch(/^sess_/);
    // 会话标题取新项目名，而不是留一条「未命名」。
    const remixSession = await sessionsDB.getSessionById(String(data.session_id));
    expect(remixSession?.title).toBe('我的定制投票小程序');

    // Verify DB record is owned by visitor, unpublished, private, with remix provenance
    const cloned = (await miniprogramDB.getMiniprogramByAppId(newAppId))!;
    expect(cloned).toBeTruthy();
    expect(cloned.accountId).toBe('acc_visitor');
    expect(cloned.publishStatus).toBe('unpublished');
    expect(cloned.visibility).toBe('private');
    expect(cloned.name).toBe('我的定制投票小程序');
    expect(cloned.runtimeConfig.remixedFromAppId).toBe(publicVoteAppId);

    // Verify appId references were rewritten in app/, server/, dist/, and package.json
    const clonedAppVue = fs.readFileSync(path.join(cloned.appDir, 'src', 'App.vue'), 'utf8');
    expect(clonedAppVue).toContain(`/api/miniprogram/${newAppId}/votes`);
    expect(clonedAppVue).not.toContain(publicVoteAppId);

    const clonedServerJs = fs.readFileSync(path.join(cloned.rootDir, 'server', 'index.js'), 'utf8');
    expect(clonedServerJs).toContain(newAppId);
    expect(clonedServerJs).not.toContain(publicVoteAppId);

    const clonedDistHtml = fs.readFileSync(path.join(cloned.distDir, 'index.html'), 'utf8');
    expect(clonedDistHtml).toContain(newAppId);
    expect(clonedDistHtml).not.toContain(publicVoteAppId);

    // Verify seed json was copied, private sqlite db was NOT copied
    expect(fs.existsSync(path.join(cloned.dataDir, 'options.json'))).toBe(true);
    expect(fs.existsSync(path.join(cloned.dataDir, 'votes.db'))).toBe(false);

    // Verify inbound message for Studio agent handoff was written with newAppId
    const msgs = await messageDB.queryMessages({
      accountId: 'acc_visitor',
      agentId: data.agent_id,
      page: 1,
      pageSize: 10,
    });
    expect(msgs.data.some((m) => m.content.includes(newAppId))).toBe(true);
    const handoff = msgs.data.find((m) => m.content.includes(newAppId));
    expect(handoff?.sessionId).toBe(data.session_id);

    // Verify private project cannot be remixed by visitor
    const rPrivRemix = createMockRes();
    await projectHandlers.handleProjectRemix(
      rPrivRemix.res,
      createMockReq({ method: 'POST', body: {} }),
      makeParsedUrl(`/api/projects/${privateAppId}/remix`),
      { accountId: 'acc_visitor', username: 'visitor1' },
    );
    await rPrivRemix.done;
    expect(rPrivRemix.getStatus()).toBe(403);
  });

  it('names the context-only remix conversation and keeps its handoff message in it', async () => {
    // 用作者账号而不是 visitor：上一用例的 edit 派发仍在跑，同账号会被
    // 「智能体忙碌」的 409 拦住，这里要的是 context 分支本身。
    const rCtx = createMockRes();
    await projectHandlers.handleProjectRemix(
      rCtx.res,
      createMockReq({ method: 'POST', body: {} }),
      makeParsedUrl(`/api/projects/${publicVoteAppId}/remix`),
      { accountId: 'acc_author', username: 'author1' },
    );
    await rCtx.done;
    expect(rCtx.getStatus()).toBe(200);

    const ctxData = rCtx.getJson().data;
    expect(ctxData.dispatched_mode).toBe('context');
    const ctxSessionId = String(ctxData.session_id);
    expect(ctxSessionId).toMatch(/^sess_/);

    // 没传 name 时项目名是「源项目名（同款）」，会话标题必须跟着项目名走，
    // 否则会话列表里只会剩一条「未命名」。
    const clonedCtx = (await miniprogramDB.getMiniprogramByAppId(String(ctxData.app_id)))!;
    expect(clonedCtx.name).toContain('同款');
    const record = await sessionsDB.getSessionById(ctxSessionId);
    expect(record?.title).toBe(clonedCtx.name);
    expect(record?.projectId).toBe(String(ctxData.app_id));

    // 上下文消息必须落在同一条会话上；此前它被派发到智能体的「当前活跃会话」，
    // 回复以 session_id=NULL 落库，刷新后就像被删掉一样。
    const ctxMsgs = await messageDB.queryMessages({
      accountId: 'acc_author',
      agentId: ctxData.agent_id,
      page: 1,
      pageSize: 20,
    });
    const inbound = ctxMsgs.data.find(
      (m) => m.contentType === 'miniprogram_context_request' && m.content.includes(String(ctxData.app_id)),
    );
    expect(inbound?.sessionId).toBe(ctxSessionId);
  });

  it('keeps the entry HTML revalidating so a rebuild reaches the browser', async () => {
    const promoProject = (await miniprogramDB.getMiniprogramByAppId(promoAppId))!;
    const assetsDir = path.join(promoProject.distDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'index-BVK6ocEs.js'), 'console.log("promo")');
    const ctx = { accountId: 'acc_author', username: 'author1' };

    // 入口 HTML 一旦带 max-age，浏览器在有效期内根本不会回服务器：重新构建后
    // 页面还是旧 bundle，前端行为跟着旧代码走（点渲染秒成功就是这么来的）。
    const entry = createMockRes();
    await projectHandlers.handleProjectRuntimePublic(
      entry.res,
      createMockReq({ method: 'GET' }),
      makeParsedUrl(`/preview/promo/${promoAppId}/`),
      ctx,
      { routeKind: 'promo', isPreview: true },
    );
    await entry.done;
    expect(entry.getStatus()).toBe(200);
    expect(entry.getHeaders()['cache-control']).toBe('no-cache');
    expect(entry.getHeaders()['etag']).toBeTruthy();

    // 带内容 hash 的产物 URL 与内容一一对应，可以长期缓存；预览页 URL 带凭证，
    // 缓存范围必须 private，不能让共享缓存留一份带 token 的响应。
    const asset = createMockRes();
    await projectHandlers.handleProjectRuntimePublic(
      asset.res,
      createMockReq({ method: 'GET' }),
      makeParsedUrl(`/preview/promo/${promoAppId}/assets/index-BVK6ocEs.js`),
      ctx,
      { routeKind: 'promo', isPreview: true },
    );
    await asset.done;
    expect(asset.getHeaders()['cache-control']).toBe('private, max-age=31536000, immutable');
  });
});
