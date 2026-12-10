import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 项目文件路径策略（`project-path-policy.ts`）。
 *
 * 回归的是两个线上现象：智能体读 `docs/api.md` 被「仅允许读取 app/**、server/**」
 * 拦住（而面板能打开），以及读 `data/scene-config.json` 被判「保留目录」——可
 * 场景基座与构建校验都要求它和 `app/src/data/scene-config.json` 成对修改。
 */

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-path-policy-'));
const previousDataDir = process.env.LOOMCRAFT_DATA_DIR;
process.env.LOOMCRAFT_DATA_DIR = tmpDataDir;

const policy = await import('./project-path-policy.js');
const fileOps = await import('./file-ops.js');
const storage = await import('./storage.js');
const miniprogramDB = await import('../db/miniprograms.js');

const APP_ID = 'mp_path_policy';
const OWNER = 'acc_path_policy_owner';
const ctx = { accountId: OWNER, agentId: 'nova', isSuperAdmin: false };

const allow = (rel: string, mode: 'read' | 'write' | 'delete', isSuperAdmin = false) =>
  policy.projectDenyReason(rel, { isSuperAdmin }, mode) === null;

beforeAll(async () => {
  const paths = storage.getMiniprogramProjectPaths(APP_ID);
  for (const dir of [paths.appDir, paths.serverDir, paths.docsDir, paths.dataDir, paths.distDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.join(paths.appDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(paths.appDir, 'src', 'main.js'), 'console.log("hi");\n', 'utf8');
  fs.writeFileSync(path.join(paths.appDir, 'index.html'), '<div id="app"></div>\n', 'utf8');
  fs.writeFileSync(path.join(paths.serverDir, 'index.js'), 'export async function handle() {}\n', 'utf8');
  fs.writeFileSync(path.join(paths.docsDir, 'api.md'), '# API\n', 'utf8');
  fs.writeFileSync(path.join(paths.dataDir, 'scene-config.json'), '{"version":2}\n', 'utf8');
  fs.writeFileSync(path.join(paths.dataDir, 'app.db'), 'sqlite-bytes', 'utf8');
  fs.mkdirSync(path.join(paths.dataDir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(paths.dataDir, 'files', 'avatar.png'), 'png', 'utf8');
  fs.writeFileSync(path.join(paths.distDir, 'index.js'), 'built', 'utf8');

  await miniprogramDB.createMiniprogram({
    appId: APP_ID,
    accountId: OWNER,
    agentId: 'nova',
    name: '路径策略测试项目',
    rootDir: paths.rootDir,
    appDir: paths.appDir,
    dataDir: paths.dataDir,
    distDir: paths.distDir,
    publicPath: `/miniprogram/${APP_ID}/`,
    publicUrl: `http://127.0.0.1:9888/miniprogram/${APP_ID}/`,
  });
});

afterAll(() => {
  const dir = path.join(tmpDataDir, 'miniprogram', APP_ID);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
  else process.env.LOOMCRAFT_DATA_DIR = previousDataDir;
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

describe('路径策略：文档与设计数据不再被误拦', () => {
  it('平台生成的 docs/** 可读，写入限定 Markdown', () => {
    expect(allow('docs/api.md', 'read')).toBe(true);
    expect(allow('docs/architecture.md', 'read')).toBe(true);
    expect(allow('docs/note.md', 'write')).toBe(true);
    expect(allow('docs/note.txt', 'write')).toBe(false);
  });

  it('data/ 下四个基座设计配置可读可写，但不可删除', () => {
    for (const rel of policy.DESIGN_DATA_FILES) {
      expect(allow(rel, 'read')).toBe(true);
      expect(allow(rel, 'write')).toBe(true);
      expect(allow(rel, 'delete')).toBe(false);
    }
    expect(policy.DESIGN_DATA_FILES).toContain('data/scene-config.json');
  });

  it('data/ 下的运行时资产与未知文件仍然被拦', () => {
    expect(allow('data/app.db', 'read')).toBe(false);
    expect(allow('data/app.db', 'write')).toBe(false);
    expect(allow('data/app.db-wal', 'read')).toBe(false);
    expect(allow('data/files/avatar.png', 'read')).toBe(false);
    expect(allow('data/files/avatar.png', 'write')).toBe(false);
    expect(allow('data/textures/earth.png', 'read')).toBe(false);
    // 自定义数据文件可以读文本，但不允许写
    expect(allow('data/report.md', 'read')).toBe(true);
    expect(allow('data/report.md', 'write')).toBe(false);
  });

  it('构建产物、隐藏文件与白名单外路径依旧全禁', () => {
    for (const mode of ['read', 'write', 'delete'] as const) {
      expect(allow('dist/index.js', mode)).toBe(false);
      expect(allow('node_modules/vue/index.js', mode)).toBe(false);
      expect(allow('releases/v1.zip', mode)).toBe(false);
      expect(allow('.env', mode)).toBe(false);
    }
    expect(allow('random.txt', 'read')).toBe(false);
  });

  it('构建配置仅超管可写，源码区默认可写', () => {
    expect(allow('app/vite.config.js', 'write', false)).toBe(false);
    expect(allow('app/vite.config.js', 'write', true)).toBe(true);
    expect(allow('app/package.json', 'write', false)).toBe(false);
    expect(allow('app/src/main.js', 'write')).toBe(true);
    expect(allow('server/index.js', 'write')).toBe(true);
    expect(allow('README.md', 'read')).toBe(true);
  });

  it('拒绝原因带可行动指引，而不是只说“禁止”', () => {
    expect(String(policy.projectDenyReason('data/app.db', { isSuperAdmin: false }, 'read'))).toContain(
      'server/index.js',
    );
    expect(String(policy.projectDenyReason('data/other.json', { isSuperAdmin: false }, 'write'))).toContain(
      'scene-config.json',
    );
    expect(String(policy.projectDenyReason('dist/index.js', { isSuperAdmin: false }, 'read'))).toContain(
      'build',
    );
  });
});

describe('面板与智能体工具对同一路径给出同一结论', () => {
  const cases: Array<{ rel: string; readable: boolean; writable: boolean }> = [
    { rel: 'docs/api.md', readable: true, writable: true },
    { rel: 'data/scene-config.json', readable: true, writable: true },
    { rel: 'data/app.db', readable: false, writable: false },
    { rel: 'data/files/avatar.png', readable: false, writable: false },
    { rel: 'dist/index.js', readable: false, writable: false },
  ];

  it('读取判定一致，两端口径不再分裂', async () => {
    for (const item of cases) {
      const agentRead = await fileOps.readProjectFile(APP_ID, ctx, item.rel);
      let panelRead = true;
      try {
        storage.readProjectTextFile(APP_ID, item.rel, { isSuperAdmin: false });
      } catch {
        panelRead = false;
      }
      expect(agentRead.ok, `agent read ${item.rel}`).toBe(item.readable);
      expect(panelRead, `panel read ${item.rel}`).toBe(item.readable);
    }
  });

  it('写入判定一致', async () => {
    for (const item of cases.filter((entry) => !entry.rel.endsWith('.db'))) {
      const agentWrite = await fileOps.writeProjectFile(APP_ID, ctx, item.rel, '{"ok":1}\n');
      let panelWrite = true;
      try {
        storage.writeProjectTextFile(APP_ID, item.rel, '{"ok":1}\n', { isSuperAdmin: false });
      } catch {
        panelWrite = false;
      }
      expect(agentWrite.ok, `agent write ${item.rel}`).toBe(item.writable);
      expect(panelWrite, `panel write ${item.rel}`).toBe(item.writable);
    }
  });
});
