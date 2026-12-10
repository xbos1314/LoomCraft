import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Scene3D 基座回归测试。
 *
 * 覆盖 2026-12 线上事故：地球展厅只更新了 app/src/data/scene-config.json，
 * 服务端 data/scene-config.json 仍是模板的世界坐标热点，运行时服务端配置覆盖前端后
 * 坐标全变 NaN，Canvas createRadialGradient 抛 non-finite 导致整场景装配失败。
 */
describe('Loom3D 场景配置一致性与文件浏览门禁', () => {
  let tmpDataDir = '';
  let prevDataDir: string | undefined;
  let storage: typeof import('./storage.js');
  let validator: typeof import('./validator.js');
  let scene3dBase: typeof import('./scene3d-base.js');
  const createdAppIds: string[] = [];

  const newAppId = () => {
    const appId = `s3_test_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4).toString(36)}`;
    createdAppIds.push(appId);
    return appId;
  };

  beforeAll(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-scene3d-'));
    prevDataDir = process.env.LOOMCRAFT_DATA_DIR;
    process.env.LOOMCRAFT_DATA_DIR = tmpDataDir;
    storage = await import('./storage.js');
    validator = await import('./validator.js');
    scene3dBase = await import('./scene3d-base.js');
  });

  afterAll(() => {
    for (const appId of createdAppIds) {
      const dir = path.join(tmpDataDir, 'miniprogram', appId);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    }
    if (prevDataDir === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
    else process.env.LOOMCRAFT_DATA_DIR = prevDataDir;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  function createProject(): { appId: string; paths: ReturnType<typeof storage.getMiniprogramProjectPaths> } {
    const appId = newAppId();
    const paths = scene3dBase.initializeScene3DTemplate({ appId, name: '测试展厅', prompt: '地球 3D 演示展厅' });
    return { appId, paths };
  }

  function codes(report: { errors: Array<{ code: string }>; warnings: Array<{ code: string }> }): string[] {
    return [...report.errors, ...report.warnings].map((issue) => issue.code);
  }

  it('初始化时把同一份场景配置写入服务端与前端两个位置，且默认热点坐标合法', () => {
    const { paths } = createProject();
    const serverConfig = JSON.parse(fs.readFileSync(path.join(paths.dataDir, 'scene-config.json'), 'utf8'));
    const clientConfig = JSON.parse(fs.readFileSync(path.join(paths.appDir, 'src', 'data', 'scene-config.json'), 'utf8'));

    expect(serverConfig).toEqual(clientConfig);
    expect(serverConfig.hotspots.length).toBeGreaterThan(0);
    for (const hotspot of serverConfig.hotspots) {
      const hasPosition =
        Array.isArray(hotspot.position) &&
        hotspot.position.length === 3 &&
        hotspot.position.every((n: unknown) => typeof n === 'number' && Number.isFinite(n));
      const hasLatLon = Number.isFinite(hotspot.lat) && Number.isFinite(hotspot.lon);
      expect(hasPosition || hasLatLon).toBe(true);
    }

    // 文档必须同时点名两份配置，避免智能体只改一份
    const requirement = fs.readFileSync(path.join(paths.docsDir, 'requirement.md'), 'utf8');
    const readme = fs.readFileSync(paths.readmePath, 'utf8');
    for (const doc of [requirement, readme]) {
      expect(doc).toContain('app/src/data/scene-config.json');
      expect(doc).toContain('data/scene-config.json');
    }
  });

  it('新建的 3D 展厅基座可通过构建校验', () => {
    const { appId } = createProject();
    const report = validator.validateMiniprogramProject(appId, 'scene3d');
    expect(report.errors.map((issue) => issue.code)).toEqual([]);
  });

  it('只改一份配置且坐标系漂移时，构建校验必须拦截（线上事故复现）', () => {
    const { appId, paths } = createProject();
    const clientPath = path.join(paths.appDir, 'src', 'data', 'scene-config.json');
    const clientConfig = JSON.parse(fs.readFileSync(clientPath, 'utf8'));
    // 模拟地球展厅：前端改成经纬度热点，服务端保持模板世界坐标
    clientConfig.hotspots = [
      { id: 'beijing', title: '北京', lat: 39.9, lon: 116.4 },
      { id: 'london', title: '伦敦', lat: 51.51, lon: -0.13 },
    ];
    fs.writeFileSync(clientPath, JSON.stringify(clientConfig, null, 2), 'utf8');

    const report = validator.validateMiniprogramProject(appId, 'scene3d');
    expect(report.ok).toBe(false);
    expect(codes(report)).toContain('scene_config_coord_kind_mismatch');
  });

  it('热点缺少可用坐标时校验报错（NaN 崩溃前置拦截）', () => {
    const { appId, paths } = createProject();
    const config = { title: '缺坐标', hotspots: [{ id: 'core-engine', title: '核心舱' }] };
    fs.writeFileSync(path.join(paths.dataDir, 'scene-config.json'), JSON.stringify(config, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(paths.appDir, 'src', 'data', 'scene-config.json'),
      JSON.stringify(config, null, 2),
      'utf8',
    );

    const report = validator.validateMiniprogramProject(appId, 'scene3d');
    expect(report.ok).toBe(false);
    expect(codes(report)).toContain('scene_config_invalid_hotspot_coords');
  });

  it('配置文件不是合法 JSON 时给出可读错误而不是崩溃', () => {
    const { appId, paths } = createProject();
    fs.writeFileSync(path.join(paths.dataDir, 'scene-config.json'), '{ "hotspots": [', 'utf8');
    const report = validator.validateMiniprogramProject(appId, 'scene3d');
    expect(report.ok).toBe(false);
    expect(codes(report)).toContain('scene_config_parse_error');
  });

  it('list_files 支持嵌套子目录，并阻断越界与黑名单目录', () => {
    const { appId } = createProject();

    const appFiles = storage.listProjectFiles(appId, 'app');
    expect(appFiles.some((entry) => entry.path === 'app/src' && entry.type === 'dir')).toBe(true);

    const srcFiles = storage.listProjectFiles(appId, 'app/src');
    expect(srcFiles.map((entry) => entry.path)).toEqual(
      expect.arrayContaining(['app/src/App.vue', 'app/src/scene', 'app/src/data']),
    );

    const sceneFiles = storage.listProjectFiles(appId, 'app/src/scene');
    expect(sceneFiles.map((entry) => entry.path)).toEqual(
      expect.arrayContaining(['app/src/scene/buildScene.js']),
    );

    // 尾斜杠 / 反斜杠 / 冗余分隔符都应归一化
    expect(storage.listProjectFiles(appId, '/app/src/').map((entry) => entry.path)).toEqual(
      expect.arrayContaining(['app/src/App.vue']),
    );

    expect(() => storage.listProjectFiles(appId, '../etc')).toThrow();
    expect(() => storage.listProjectFiles(appId, 'app/../../etc')).toThrow();
    expect(() => storage.listProjectFiles(appId, 'app/node_modules')).toThrow();
    expect(() => storage.listProjectFiles(appId, 'app/.git')).toThrow();

    // 前导 `/` 一直是"项目内相对路径"的写法；越界由项目根校验兜底
    expect(storage.listProjectFiles(appId, '/etc')).toEqual([]);
    // 不存在的目录不再当成"非法子目录"报错，只返回空列表
    expect(storage.listProjectFiles(appId, 'unknown')).toEqual([]);
  });

  it('list_files 允许根目录下的其它工程目录（src / renders）', () => {
    const { appId, paths } = createProject();
    fs.mkdirSync(path.join(paths.rootDir, 'renders'), { recursive: true });
    fs.writeFileSync(path.join(paths.rootDir, 'renders', 'earth.png'), Buffer.from('png'));

    // 3D 展厅模板在根目录另有 src/ 与 renders/，旧的白名单让 list_files 直接失败
    expect(storage.listProjectFiles(appId, 'docs').length).toBeGreaterThan(0);
    expect(storage.listProjectFiles(appId, 'renders').map((entry) => entry.path)).toEqual([
      'renders/earth.png',
    ]);
    expect(storage.listProjectFiles(appId, 'renders').map((entry) => entry.type)).toEqual(['file']);
  });
});
