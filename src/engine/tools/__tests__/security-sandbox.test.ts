import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * M3 red-line security suite (doc 04 §6).
 *
 * Every case here is an adversarial attempt to break out of the multi-gate tool
 * pipeline: horizontal privilege escalation, path traversal, symlink escape,
 * protected build/config files, private-network SSRF, secret leakage, and the
 * `admin_exec` gate. All of them must be blocked.
 */

// The data dir is captured at module load by several storage modules, so the
// environment has to be pinned before the dynamic imports below resolve.
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-security-'));
const TOUCHED_ENV = [
  'LOOMCRAFT_DATA_DIR',
  'LOOMCRAFT_TOKEN_SECRET',
  'LOOMCRAFT_MASTER_KEY',
  'LOOMCRAFT_ALLOW_ADMIN_EXEC',
  'LOOMCRAFT_SEARCH_API_KEY',
  'LOOMCRAFT_ASR_BASE_URL',
  'LOOMCRAFT_ASR_API_KEY',
] as const;
const previousEnv: Record<string, string | undefined> = {};
for (const key of TOUCHED_ENV) previousEnv[key] = process.env[key];

process.env.LOOMCRAFT_DATA_DIR = dataRoot;
process.env.LOOMCRAFT_TOKEN_SECRET = 'token-secret-for-security-tests-0123456789';
delete process.env.LOOMCRAFT_MASTER_KEY;
delete process.env.LOOMCRAFT_ALLOW_ADMIN_EXEC;
delete process.env.LOOMCRAFT_SEARCH_API_KEY;
delete process.env.LOOMCRAFT_ASR_BASE_URL;
delete process.env.LOOMCRAFT_ASR_API_KEY;

const { ToolRegistry } = await import('../registry.js');
const { ToolPipeline, redactSecrets } = await import('../pipeline.js');
const { assertPathWithin, assertPublicHttpUrl, isPrivateHost } = await import('../path-guard.js');
const { createBuiltinTools } = await import('../builtin-tools.js');
const { findDangerousServerModules } = await import('../../../miniprogram/validator.js');
const fileOps = await import('../../../miniprogram/file-ops.js');
const miniprogramTools = await import('../../../miniprogram/tools.js');
const documentTools = await import('../../../document/tools.js');
const memoTools = await import('../../../memo/tools.js');
const { buildWorkerArgs, buildWorkerEnv } = await import('../../../miniprogram/custom-api.js');
const { buildCommandEnv, enforceSafeBuildTemplate } = await import('../../../miniprogram/build.js');
const miniprogramDB = await import('../../../db/miniprograms.js');
const { getMiniprogramProjectPaths } = await import('../../../miniprogram/storage.js');
const type = await import('../types.js');
type ToolExecutionContext = import('../types.js').ToolExecutionContext;

// `config/env` runs dotenv while the imports above resolve, so a developer's
// local `.env` can re-introduce `LOOMCRAFT_ALLOW_ADMIN_EXEC=true` after the
// deletion at the top of this file. The suite asserts the *disabled* baseline,
// so re-assert it once every module has been loaded.
delete process.env.LOOMCRAFT_ALLOW_ADMIN_EXEC;

const ALICE = 'chatclaw_alice_security';
const BOB = 'chatclaw_bob_security';
const ALICE_APP = 'mp_alice_sec';
const BOB_APP = 'mp_bob_sec';

const audits: Array<Record<string, unknown>> = [];

function makeCtx(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    turnId: 'turn_sec',
    step: 1,
    accountId: ALICE,
    username: 'alice',
    agentId: 'nova',
    isSuperAdmin: false,
    permissions: new Set(['agent:chat', 'project:create', 'document:create']),
    workspaceDir: path.join(dataRoot, 'workspaces', 'nova'),
    signal: new AbortController().signal,
    ...overrides,
  };
}

function buildPipeline(options: { includeAdminExec?: boolean; includeWeb?: boolean } = {}) {
  const registry = new ToolRegistry();
  registry.register(documentTools.createDocumentTool());
  registry.register(memoTools.createMemoTool());
  registry.register(miniprogramTools.createMiniprogramTool());
  for (const tool of createBuiltinTools({
    web: options.includeWeb ?? false,
    adminExec: options.includeAdminExec ?? false,
  })) {
    registry.register(tool);
  }
  const pipeline = new ToolPipeline({
    registry,
    audit: async (entry) => {
      audits.push(entry as unknown as Record<string, unknown>);
    },
    maxOutputBytes: 64 * 1024,
  });
  return { registry, pipeline };
}

async function callTool(
  pipeline: ToolPipeline,
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
) {
  return await pipeline.execute({ toolName, argumentsJson: JSON.stringify(args), ctx });
}

function seedProject(appId: string, accountId: string): string {
  const paths = getMiniprogramProjectPaths(appId);
  fs.mkdirSync(path.join(paths.appDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(paths.appDir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(paths.serverDir), { recursive: true });
  fs.mkdirSync(path.join(paths.dataDir), { recursive: true });
  fs.writeFileSync(path.join(paths.appDir, 'index.html'), '<div id="app"></div>\n', 'utf8');
  fs.writeFileSync(
    path.join(paths.appDir, 'package.json'),
    JSON.stringify({ name: appId, scripts: { build: 'vite build' }, dependencies: { vue: '^3.5.13' } }),
    'utf8',
  );
  fs.writeFileSync(path.join(paths.appDir, 'src', 'main.js'), 'console.log("hi");\n', 'utf8');
  fs.writeFileSync(path.join(paths.serverDir, 'index.js'), 'export async function handle() { return { status: 200 }; }\n', 'utf8');
  fs.writeFileSync(path.join(paths.dataDir, 'app.db'), 'sqlite-bytes', 'utf8');
  return paths.rootDir;
}

beforeAll(async () => {
  seedProject(ALICE_APP, ALICE);
  seedProject(BOB_APP, BOB);

  for (const [appId, accountId] of [
    [ALICE_APP, ALICE],
    [BOB_APP, BOB],
  ] as const) {
    const paths = getMiniprogramProjectPaths(appId);
    await miniprogramDB.createMiniprogram({
      appId,
      accountId,
      agentId: 'nova',
      name: `项目 ${appId}`,
      rootDir: paths.rootDir,
      appDir: paths.appDir,
      dataDir: paths.dataDir,
      distDir: paths.distDir,
      publicPath: `/miniprogram/${appId}/`,
      publicUrl: `http://127.0.0.1:9888/miniprogram/${appId}/`,
    });
  }
});

afterAll(() => {
  // Other suites in the same worker must not inherit our temp data dir.
  for (const key of TOUCHED_ENV) {
    const previous = previousEnv[key];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

// ============ 1. 横向越权 ============

describe('横向越权（IdentityBindGate / OwnershipGate）', () => {
  it('普通用户不得以他人 accountId 调用工具', async () => {
    const { pipeline } = buildPipeline();
    const result = await callTool(
      pipeline,
      'loomcraft_document',
      { action: 'list', accountId: BOB },
      makeCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PERMISSION_DENIED');
    expect(result.error).toContain('禁止以其他账号身份调用工具');
    expect(audits.some((entry) => entry.action === 'tool.denied_identity')).toBe(true);
  });

  it('普通用户不得读写他人项目（app_id 归属校验）', async () => {
    const { pipeline } = buildPipeline();
    const cross = await callTool(
      pipeline,
      'loomcraft_miniprogram',
      { action: 'read_file', app_id: BOB_APP, path: 'app/src/main.js' },
      makeCtx(),
    );
    expect(cross.ok).toBe(false);
    expect(cross.code).toBe('PERMISSION_DENIED');
    expect(cross.error).toContain('无权访问该项目');
    expect(audits.some((entry) => entry.action === 'tool.denied_ownership')).toBe(true);
  });
});

// ============ 2. 路径穿越与软链逃逸 ============

describe('路径穿越与软链逃逸（PathSandboxGate）', () => {
  it('拒绝 .. 上跳', () => {
    const root = path.join(dataRoot, 'sandbox-root');
    fs.mkdirSync(root, { recursive: true });
    expect(() => assertPathWithin(path.join(root, '../../platform.db'), [root])).toThrow();
  });

  it('拒绝空字节与绝对路径逃逸', () => {
    const root = path.join(dataRoot, 'sandbox-root');
    expect(() => assertPathWithin(`${root}/a\0b`, [root])).toThrow();
    expect(() => assertPathWithin('/etc/passwd', [root])).toThrow();
  });

  it('拒绝指向宿主机的软链接', () => {
    const root = path.join(dataRoot, 'sandbox-root');
    const outside = path.join(dataRoot, 'secret.env');
    fs.writeFileSync(outside, 'LOOMCRAFT_TOKEN_SECRET=leak', 'utf8');
    const link = path.join(root, 'link.env');
    try {
      fs.symlinkSync(outside, link);
    } catch {
      return; // 平台不支持软链时跳过
    }
    expect(() => assertPathWithin(link, [root])).toThrow(/软链逃逸/);
  });

  it('项目内 ../ 与软链读取一律被 file-ops 拦截', async () => {
    const ctx = { accountId: ALICE, agentId: 'nova', isSuperAdmin: false };
    const traversal = await fileOps.readProjectFile(ALICE_APP, ctx, 'app/../../../platform.db');
    expect(traversal.ok).toBe(false);

    const paths = getMiniprogramProjectPaths(ALICE_APP);
    const link = path.join(paths.appDir, 'src', 'leak.env');
    const secret = path.join(dataRoot, 'secret.env');
    fs.writeFileSync(secret, 'LOOMCRAFT_TOKEN_SECRET=leak', 'utf8');
    try {
      fs.symlinkSync(secret, link);
    } catch {
      return;
    }
    const symlinkRead = await fileOps.readProjectFile(ALICE_APP, ctx, 'app/src/leak.env');
    expect(symlinkRead.ok).toBe(false);
    expect(String(symlinkRead.error)).toContain('路径越界');
  });
});

// ============ 3. 禁止篡改核心配置 ============

describe('项目文件白名单与构建配置保护', () => {
  const ctx = { accountId: ALICE, agentId: 'nova', isSuperAdmin: false };

  it('非管理员禁止改写 vite.config.js', async () => {
    const result = await fileOps.writeProjectFile(ALICE_APP, ctx, 'app/vite.config.js', 'export default {}');
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain('非管理员禁止改写构建配置');
  });

  it('禁止写入 data/ 与 .env', async () => {
    expect((await fileOps.writeProjectFile(ALICE_APP, ctx, 'data/app.db', 'x')).ok).toBe(false);
    expect((await fileOps.writeProjectFile(ALICE_APP, ctx, '.env', 'x')).ok).toBe(false);
    expect((await fileOps.writeProjectFile(ALICE_APP, ctx, 'releases/v1.zip', 'x')).ok).toBe(false);
  });

  it('禁止删除前端入口', async () => {
    const result = await fileOps.deleteProjectFile(ALICE_APP, ctx, 'app/index.html');
    expect(result.ok).toBe(false);
  });

  it('白名单内写入正常，且批量写入限额生效', async () => {
    const write = await fileOps.writeProjectFile(ALICE_APP, ctx, 'app/src/ok.js', 'export default 1;\n');
    expect(write.ok).toBe(true);
    const tooMany = await fileOps.batchWriteProjectFiles(
      ALICE_APP,
      ctx,
      Array.from({ length: 21 }, (_, index) => ({ path: `app/src/f${index}.js`, content: 'x' })),
    );
    expect(tooMany.ok).toBe(false);
    expect(String(tooMany.error)).toContain('最多写入 20 个文件');
  });

  it('非管理员构建时锁定共享依赖池与安全 vite.config.js', () => {
    const appDir = path.join(dataRoot, 'build-audit', 'app');
    fs.mkdirSync(appDir, { recursive: true });
    const pkgPath = path.join(appDir, 'package.json');

    fs.writeFileSync(pkgPath, JSON.stringify({ scripts: { build: 'vite build' }, dependencies: { lodash: '^4.0.0' } }));
    expect(() => enforceSafeBuildTemplate(appDir, pkgPath)).toThrow(/共享依赖池/);

    fs.writeFileSync(pkgPath, JSON.stringify({ scripts: { build: 'node evil.js' }, dependencies: { vue: '^3.5.13' } }));
    expect(() => enforceSafeBuildTemplate(appDir, pkgPath)).toThrow(/vite build/);

    fs.writeFileSync(
      pkgPath,
      JSON.stringify({ scripts: { build: 'vite build', postinstall: 'curl evil' }, dependencies: { vue: '^3.5.13' } }),
    );
    expect(() => enforceSafeBuildTemplate(appDir, pkgPath)).toThrow(/postinstall/);

    fs.writeFileSync(pkgPath, JSON.stringify({ scripts: { build: 'vite build' }, dependencies: { vue: '^3.5.13' } }));
    fs.writeFileSync(path.join(appDir, 'vite.config.js'), 'import "node:child_process";\nexport default {};\n');
    enforceSafeBuildTemplate(appDir, pkgPath);
    expect(fs.readFileSync(path.join(appDir, 'vite.config.js'), 'utf8')).toContain("base: './'");
    expect(fs.readFileSync(path.join(appDir, 'vite.config.js'), 'utf8')).not.toContain('child_process');
  });
});

// ============ 3b. 二进制资源导入 ============

/**
 * 工作区 / 账号存储 / 项目目录是三个互不相通的沙箱。下载下来的图片能不能进
 * `app/public/` 曾经完全取决于模型把字节 base64 塞进 JSON —— 既超预算又失真。
 * `import_file` 用服务端 copyFile 打通这条缝，所以它必须守住同样的红线：
 * 只搬资源类型、只落可写目录、不静默覆盖、不越过体积上限。
 */
describe('二进制资源导入（import_file）', () => {
  const ctx = { accountId: ALICE, agentId: 'nova', isSuperAdmin: false };
  const workspace = path.join(dataRoot, 'workspaces', 'nova');
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10, 0x20]);
  const projectFile = (rel: string) =>
    fs.readFileSync(path.join(getMiniprogramProjectPaths(ALICE_APP).rootDir, rel));

  function seedWorkspaceFile(rel: string, bytes: Buffer): string {
    const absolute = path.join(workspace, rel);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, bytes);
    return absolute;
  }

  it('工作区里的图片原样搬进 app/public，字节不经模型', async () => {
    const source = seedWorkspaceFile('downloads/cover.png', PNG);
    const result = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/assets/cover.png');
    expect(result.ok).toBe(true);
    expect(result.bytes).toBe(PNG.length);
    expect(projectFile('app/public/assets/cover.png').equals(PNG)).toBe(true);
  });

  it('已存在的目标默认拒绝覆盖，overwrite=true 才放行', async () => {
    const source = seedWorkspaceFile('downloads/again.png', Buffer.concat([PNG, Buffer.from([1])]));
    const first = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/assets/again.png');
    expect(first.ok).toBe(true);

    const second = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/assets/again.png');
    expect(second.ok).toBe(false);
    expect(String(second.error)).toContain('目标文件已存在');

    const forced = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/assets/again.png', {
      overwrite: true,
    });
    expect(forced.ok).toBe(true);
    expect(forced.overwritten).toBe(true);
  });

  it('只收资源类型：可执行形状的 .html / .svg 一律拒绝', async () => {
    const source = seedWorkspaceFile('downloads/page.html', Buffer.from('<script>alert(1)</script>'));
    const html = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/page.html');
    expect(html.ok).toBe(false);
    expect(String(html.error)).toContain('不支持导入该类型资源');

    const svg = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/logo.svg');
    expect(svg.ok).toBe(false);
  });

  it('目的路径仍受项目策略约束：data/ 与构建产物不可导入', async () => {
    const source = seedWorkspaceFile('downloads/payload.png', PNG);
    const dataDir = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'data/payload.png');
    expect(dataDir.ok).toBe(false);
    expect(String(dataDir.error)).toContain('data/');

    const dist = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'dist/payload.png');
    expect(dist.ok).toBe(false);
    expect(String(dist.error)).toContain('构建产物');
  });

  it('超过 20MB 的源文件直接拒绝', async () => {
    const source = seedWorkspaceFile('downloads/huge.png', PNG);
    fs.truncateSync(source, 20 * 1024 * 1024 + 1);
    const result = await fileOps.importProjectFile(ALICE_APP, ctx, source, 'app/public/huge.png');
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain('20MB');
  });

  it('工具层拒绝越出工作区的源路径与伪造的 file_id', async () => {
    const { pipeline } = buildPipeline();
    const escape = await callTool(
      pipeline,
      'loomcraft_miniprogram',
      { action: 'import_file', app_id: ALICE_APP, source: 'workspace', source_path: '../../platform.db', path: 'app/public/x.png' },
      makeCtx(),
    );
    expect(escape.ok).toBe(false);
    expect(String(escape.error)).toContain('工作区');

    // 绝对路径不是免检通道：工作区外的绝对路径同样必须被拦住
    const absoluteEscape = await callTool(
      pipeline,
      'loomcraft_miniprogram',
      { action: 'import_file', app_id: ALICE_APP, source: 'workspace', source_path: '/etc/passwd', path: 'app/public/x.png' },
      makeCtx(),
    );
    expect(absoluteEscape.ok).toBe(false);
    expect(String(absoluteEscape.error)).toContain('工作区');

    const forged = await callTool(
      pipeline,
      'loomcraft_miniprogram',
      { action: 'import_file', app_id: ALICE_APP, source: 'storage', source_path: '../../etc/passwd', path: 'app/public/x.png' },
      makeCtx(),
    );
    expect(forged.ok).toBe(false);
    expect(String(forged.error)).toContain('file_id 格式不合法');
  });

  it('agent 直接抄 download_file 的绝对路径也能导入', async () => {
    const { pipeline } = buildPipeline();
    // download_file 返回的 path 是绝对路径，模型最可能直接复制这一份
    const source = seedWorkspaceFile('downloads/absolute.png', PNG);
    const result = await callTool(
      pipeline,
      'loomcraft_miniprogram',
      { action: 'import_file', app_id: ALICE_APP, source: 'workspace', source_path: source, path: 'app/public/assets/absolute.png' },
      makeCtx(),
    );
    expect(result.ok).toBe(true);
    expect(projectFile('app/public/assets/absolute.png').equals(PNG)).toBe(true);
  });

  it('工具层能把工作区文件导入当前账号的项目', async () => {
    const { pipeline } = buildPipeline();
    const source = seedWorkspaceFile('downloads/tool.png', PNG);
    const result = await callTool(
      pipeline,
      'loomcraft_miniprogram',
      { action: 'import_file', app_id: ALICE_APP, source: 'workspace', source_path: 'downloads/tool.png', path: 'app/public/assets/tool.png' },
      makeCtx(),
    );
    expect(result.ok).toBe(true);
    expect(projectFile('app/public/assets/tool.png').equals(PNG)).toBe(true);
    expect(source).toContain('downloads');
  });
});

// ============ 4. Worker 沙箱 ============

describe('Custom API Worker 沙箱与环境变量隔离', () => {
  it('Worker 参数启用 --permission、限定可读写路径与内存上限', () => {
    const paths = getMiniprogramProjectPaths(ALICE_APP);
    const project = {
      appId: ALICE_APP,
      rootDir: paths.rootDir,
      accountId: ALICE,
      agentId: 'nova',
      kind: 'miniapp',
    } as any;
    const args = buildWorkerArgs(project);
    expect(args).toContain('--permission');
    expect(args).toContain(`--allow-fs-read=${paths.rootDir}`);
    expect(args).toContain(`--allow-fs-write=${path.join(paths.rootDir, 'data')}`);
    expect(args).toContain('--max-old-space-size=256');
    expect(args.some((arg) => arg.startsWith('--allow-child-process'))).toBe(false);
    expect(args.some((arg) => arg.startsWith('--allow-worker'))).toBe(false);
  });

  it('Worker 参数以规范化路径为准，DB root_dir 漂移也不会把入口挡在白名单外', () => {
    const paths = getMiniprogramProjectPaths(ALICE_APP);
    // 模拟数据目录迁移后遗留的脏行：rootDir 指向一个已不存在的老路径。
    const stale = { appId: ALICE_APP, rootDir: '/tmp/loomcraft-stale/data/miniprogram/' + ALICE_APP } as any;
    const args = buildWorkerArgs(stale);
    expect(args).toContain(`--allow-fs-read=${paths.rootDir}`);
    expect(args).toContain(`--allow-fs-write=${paths.dataDir}`);
    expect(args.some((arg) => arg.includes('/tmp/loomcraft-stale'))).toBe(false);
    const allowedRoots = args
      .filter((arg) => arg.startsWith('--allow-fs-read='))
      .map((arg) => arg.slice('--allow-fs-read='.length));
    const covers = (target: string) =>
      allowedRoots.some(
        (root) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep),
      );
    // 入口与数据目录都必须真的落在某个 --allow-fs-read / write 覆盖范围内。
    expect(covers(path.join(paths.serverDir, 'index.js'))).toBe(true);
    const writeRoots = args
      .filter((arg) => arg.startsWith('--allow-fs-write='))
      .map((arg) => arg.slice('--allow-fs-write='.length));
    expect(writeRoots).toContain(paths.dataDir);
  });
  it('Worker 环境变量为白名单，绝不透传宿主密钥', () => {
    const paths = getMiniprogramProjectPaths(ALICE_APP);
    const project = { appId: ALICE_APP, rootDir: paths.rootDir } as any;
    const env = buildWorkerEnv(project);
    expect(Object.keys(env).sort()).toEqual(
      ['MINIPROGRAM_APP_ID', 'MINIPROGRAM_DATA_DIR', 'MINIPROGRAM_ENTRY_PATH', 'NODE_ENV', 'PATH', 'TZ'].sort(),
    );
    expect(env.LOOMCRAFT_TOKEN_SECRET).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain('token-secret-for-security-tests');
  });

  it('构建子进程仅保留 PATH/HOME/NPM_CONFIG_CACHE/NODE_ENV', () => {
    const env = buildCommandEnv({ HOME: '/tmp/loomcraft-home', npm_config_cache: '/tmp/npm-cache' });
    expect(env.PATH).toBeTruthy();
    expect(env.HOME).toBe('/tmp/loomcraft-home');
    expect(env.NODE_ENV).toBe('development');
    expect(env.npm_config_cache).toBe('/tmp/npm-cache');
    expect(env.LOOMCRAFT_TOKEN_SECRET).toBeUndefined();
    expect(env.LOOMCRAFT_MASTER_KEY).toBeUndefined();
  });
});

// ============ 5. server/ 危险模块静态门禁 ============

describe('server/ 危险模块静态拦截', () => {
  it('拦截 child_process / vm / worker_threads / cluster / inspector', () => {
    const hits = findDangerousServerModules([
      { file: 'server/a.js', content: "import cp from 'node:child_process';" },
      { file: 'server/b.js', content: "const vm = require('vm');" },
      { file: 'server/c.js', content: "import wt from 'node:worker_threads';" },
      { file: 'server/d.js', content: "import cluster from 'node:cluster';" },
      { file: 'server/e.js', content: "import inspector from 'node:inspector';" },
    ]);
    expect(hits.map((hit) => hit.primitive)).toEqual([
      'node:child_process',
      'vm',
      'node:worker_threads',
      'node:cluster',
      'node:inspector',
    ]);
  });

  it('拦截 process.binding / process.dlopen / eval / new Function', () => {
    const hits = findDangerousServerModules([
      { file: 'server/f.js', content: 'process.binding("fs");' },
      { file: 'server/g.js', content: 'process.dlopen(null, "/x.node");' },
      { file: 'server/h.js', content: 'eval("1+1");' },
      { file: 'server/i.js', content: 'const f = new Function("return 1");' },
    ]);
    expect(hits.map((hit) => hit.primitive)).toEqual(['process.binding', 'process.dlopen', 'eval(', 'new Function(']);
  });

  it('注释中的提及不误伤', () => {
    const hits = findDangerousServerModules([
      { file: 'server/j.js', content: "// 不要使用 child_process\nexport async function handle() { return {}; }\n" },
    ]);
    expect(hits).toHaveLength(0);
  });
});

// ============ 6. SSRF ============

describe('web_fetch SSRF 防护', () => {
  it('拒绝环回、私网、链路本地与 IPv6 环回', () => {
    for (const target of [
      'http://127.0.0.1:9888/health',
      'http://localhost:9888/',
      'http://10.0.0.5/',
      'http://172.16.1.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
    ]) {
      expect(() => assertPublicHttpUrl(target), target).toThrow();
    }
  });

  it('拒绝非 http(s) 协议与带认证信息的 URL', () => {
    expect(() => assertPublicHttpUrl('file:///etc/passwd')).toThrow();
    expect(() => assertPublicHttpUrl('http://user:pass@example.com/')).toThrow();
    expect(isPrivateHost('fd00::1')).toBe(true);
  });

  it('公网地址放行', () => {
    expect(assertPublicHttpUrl('https://example.com/docs').hostname).toBe('example.com');
  });

  it('未配置 Search Key 时不注入联网工具', () => {
    const names = createBuiltinTools().map((tool) => tool.name);
    expect(names).not.toContain('web_search');
    expect(names).not.toContain('web_fetch');
  });
});

// ============ 7. 密钥脱敏 ============

describe('OutputGuard 密钥脱敏', () => {
  it('抹除 .env 密钥与 sk- 形式密钥', async () => {
    const secret = process.env.LOOMCRAFT_TOKEN_SECRET as string;
    const masked = await redactSecrets(`token=${secret} key=sk-abcdefghijklmnopqrstuvwxyz012345`);
    expect(masked).not.toContain(secret);
    expect(masked).toContain('***REDACTED***');
    expect(masked).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
  });

  it('工具输出中的密钥会被管道二次脱敏', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'leaky',
      description: 'debug',
      parameters: { type: 'object' },
      async execute() {
        return type.toolOk({ token: process.env.LOOMCRAFT_TOKEN_SECRET });
      },
    });
    const pipeline = new ToolPipeline({ registry, audit: async () => {} });
    const result = await callTool(pipeline, 'leaky', {}, makeCtx());
    expect(result.content).not.toContain(process.env.LOOMCRAFT_TOKEN_SECRET as string);
    expect(result.content).toContain('***REDACTED***');
  });
});

// ============ 8. admin_exec 门禁 ============

describe('admin_exec 三重门禁（D7）', () => {
  it('默认不注册 admin_exec', () => {
    const names = createBuiltinTools().map((tool) => tool.name);
    expect(names).not.toContain('admin_exec');
  });

  it('注册后非超管调用被 AuthGate 拒绝', async () => {
    const { pipeline } = buildPipeline({ includeAdminExec: true });
    const result = await callTool(pipeline, 'admin_exec', { command: 'id' }, makeCtx({ isSuperAdmin: false }));
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PERMISSION_DENIED');
    expect(audits.some((entry) => entry.action === 'tool.denied_superadmin')).toBe(true);
  });

  it('超管但未开启 LOOMCRAFT_ALLOW_ADMIN_EXEC 时仍拒绝执行', async () => {
    const { pipeline } = buildPipeline({ includeAdminExec: true });
    const result = await callTool(pipeline, 'admin_exec', { command: 'id' }, makeCtx({ isSuperAdmin: true }));
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PERMISSION_DENIED');
    expect(result.error).toContain('LOOMCRAFT_ALLOW_ADMIN_EXEC');
  });
});

// ============ 9. 上传文件与语音路径白名单 ============

describe('上传文件与语音路径白名单', () => {
  it('read_uploaded_file 只允许本账号 files/ 与 datasets/', async () => {
    const ctx = makeCtx();
    const filesDir = path.join(dataRoot, 'files', ALICE);
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, 'note.md'), '# hello\n', 'utf8');

    const allowed = await fileOpsReadUploaded(`${filesDir}/note.md`, ctx);
    expect(allowed.ok).toBe(true);

    const denied = await fileOpsReadUploaded(path.join(dataRoot, 'files', BOB, 'note.md'), ctx);
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe('PATH_DENIED');
  });

  it('transcribe 只允许本账号 voices/ 目录', async () => {
    const { pipeline } = buildPipeline();
    const result = await callTool(
      pipeline,
      'loomcraft_memo',
      { action: 'transcribe', voice_path: path.join(dataRoot, 'files', ALICE, 'note.md') },
      makeCtx(),
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
  });
});

async function fileOpsReadUploaded(target: string, ctx: ToolExecutionContext) {
  const registry = new ToolRegistry();
  for (const tool of createBuiltinTools({ web: false, adminExec: false })) {
    registry.register(tool);
  }
  const pipeline = new ToolPipeline({ registry, audit: async () => {} });
  return await callTool(pipeline, 'read_uploaded_file', { path: target }, ctx);
}

// ============ 10. docx 路径越界 ============

describe('loomcraft_document docx_path 白名单', () => {
  it('越界的 docx_path 直接被拒绝', async () => {
    const outside = path.join(dataRoot, 'outside.docx');
    fs.writeFileSync(outside, 'not-a-real-docx', 'utf8');
    const { pipeline } = buildPipeline();
    const result = await callTool(
      pipeline,
      'loomcraft_document',
      { action: 'upload_word', docx_path: outside, file_name: 'x.docx' },
      makeCtx(),
    );
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain('越界');
  });
});
