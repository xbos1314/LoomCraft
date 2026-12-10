import fs from 'node:fs';
import path from 'node:path';
import type { ProjectKind } from '../db/miniprograms.js';
import {
  getDefaultServerEntryTemplate,
  getMiniprogramProjectPaths,
  getServerConfigPath,
  isMiniprogramCustomApiEnabled,
  type MiniprogramProjectPaths,
} from './storage.js';

export interface MiniprogramValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  file?: string;
}

export interface MiniprogramValidationReport {
  ok: boolean;
  app_id: string;
  kind?: ProjectKind;
  errors: MiniprogramValidationIssue[];
  warnings: MiniprogramValidationIssue[];
  checks: {
    custom_api_enabled: boolean;
    server_entry_exists: boolean;
    server_entry_exports_handle: boolean;
    server_entry_is_default_template: boolean;
    frontend_uses_project_api_prefix: boolean;
    server_entry_uses_express_wrapper: boolean;
    server_entry_uses_gateway_prefixed_routes: boolean;
    vite_config_exists: boolean;
    vite_uses_relative_base: boolean;
    dist_uses_relative_assets: boolean;
  };
  dashboard_checks?: {
    vite_uses_relative_base: boolean;
    dist_uses_relative_assets: boolean;
    echarts_integrated: boolean;
    min_charts_present: boolean;
    responsive_viewport: boolean;
    no_external_cdn: boolean;
    dataset_ready: boolean;
    server_entry_valid: boolean;
    detected_chart_types: string[];
  };
  frontend_project_routes: string[];
  server_handled_routes: string[];
}

export function validateMiniprogramProject(
  appId: string,
  kind?: 'miniapp' | 'minigame' | 'dashboard' | 'slides' | 'scene3d' | 'promo',
): MiniprogramValidationReport {
  if (kind === 'dashboard' || (!kind && appId.startsWith('db_'))) {
    return validateDashboardProject(appId);
  }
  const paths = getMiniprogramProjectPaths(appId);
  const issues: MiniprogramValidationIssue[] = [];
  const enabled = isMiniprogramCustomApiEnabled(appId);
  const serverEntryPath = path.join(paths.serverDir, 'index.js');
  const serverConfigPath = getServerConfigPath(appId);
  const viteConfigPath = path.join(paths.appDir, 'vite.config.js');
  const distIndexPath = path.join(paths.distDir, 'index.html');
  const serverEntryExists = fs.existsSync(serverEntryPath);
  const viteConfigExists = fs.existsSync(viteConfigPath);
  const serverEntry = serverEntryExists ? fs.readFileSync(serverEntryPath, 'utf8') : '';
  const serverEntryWithoutComments = stripComments(serverEntry);
  const viteConfig = viteConfigExists ? fs.readFileSync(viteConfigPath, 'utf8') : '';
  const distIndex = fs.existsSync(distIndexPath) ? fs.readFileSync(distIndexPath, 'utf8') : '';
  const serverEntryExportsHandle = /\bexport\s+async\s+function\s+handle\b|\bexport\s+function\s+handle\b|\bexport\s*\{\s*handle\s*\}/.test(serverEntryWithoutComments);
  const serverEntryIsDefaultTemplate = serverEntryExists && serverEntry.trim() === getDefaultServerEntryTemplate().trim();
  const serverEntryUsesExpressWrapper = containsExpressWrapper(serverEntryWithoutComments);
  const serverEntryUsesGatewayPrefixedRoutes = containsGatewayPrefixedRoutes(serverEntryWithoutComments);
  const viteUsesRelativeBase = containsRelativeViteBase(viteConfig);
  const distUsesRelativeAssets = !containsRootAssetPaths(distIndex);
  const appSources = collectSourceFiles(paths.appDir);
  const serverSources = collectSourceFiles(paths.serverDir);
  const frontendProjectRoutes = extractFrontendProjectRoutes(appSources, appId);
  const serverHandledRoutes = extractServerHandledRoutes(serverEntryWithoutComments);
  const frontendUsesProjectApiPrefix = frontendProjectRoutes.length > 0 || !containsNakedApiCall(appSources);

  if (!serverEntryExists) {
    issues.push({
      severity: 'error',
      code: 'missing_server_entry',
      message: '缺少 server/index.js，项目后端入口不存在。',
      file: serverEntryPath,
    });
  }

  if (enabled && !serverEntryExportsHandle) {
    issues.push({
      severity: 'error',
      code: 'missing_handle_export',
      message: 'server/index.js 未按规范导出 handle(req, ctx)。',
      file: serverEntryPath,
    });
  }

  if (enabled && serverEntryUsesExpressWrapper) {
    issues.push({
      severity: 'error',
      code: 'express_wrapper_forbidden',
      message: 'server/index.js 不得创建 Express/Router 包装层。项目后端必须直接导出 handle(req, ctx)，并返回 { status, headers, body }。',
      file: serverEntryPath,
    });
  }

  if (enabled && serverEntryUsesGatewayPrefixedRoutes) {
    issues.push({
      severity: 'error',
      code: 'gateway_prefixed_server_route',
      message: 'server/index.js 中不得写 /api/miniprogram/{appId}/... 或 /miniprogram/... 全路径。项目后端只应匹配 req.path 子路径，例如 /qrcode/generate。',
      file: serverEntryPath,
    });
  }

  if (!viteConfigExists) {
    issues.push({
      severity: 'error',
      code: 'missing_vite_config',
      message: '缺少 app/vite.config.js，无法保证前端构建输出适配 /miniprogram/{appId}/ 页面挂载路径。',
      file: viteConfigPath,
    });
  } else if (!viteUsesRelativeBase) {
    issues.push({
      severity: 'error',
      code: 'vite_missing_relative_base',
      message: 'app/vite.config.js 未配置相对 base。请显式设置 Vite `base: \'./\'`，否则构建后静态资源可能被输出为 /assets/... 根路径。',
      file: viteConfigPath,
    });
  }

  for (const badApiCall of findNakedApiCalls(appSources)) {
    issues.push({
      severity: 'error',
      code: 'naked_api_path',
      message: `前端不得直接调用裸 /api 路径：${badApiCall.snippet}`,
      file: badApiCall.file,
    });
  }

  if (enabled && serverEntryIsDefaultTemplate && frontendProjectRoutes.some((route) => route !== '/hello')) {
    issues.push({
      severity: 'error',
      code: 'default_server_template',
      message: '前端已调用项目自定义接口，但 server/index.js 仍是默认模板，未接入真实后端实现。',
      file: serverEntryPath,
    });
  }

  for (const route of frontendProjectRoutes) {
    if (!serverHandledRoutes.includes(route)) {
      issues.push({
        severity: 'error',
        code: 'frontend_backend_route_mismatch',
        message: `前端使用了项目接口 ${route}，但 server/index.js 未实现对应 req.path 处理。`,
        file: serverEntryPath,
      });
    }
  }

  for (const standaloneEntry of findStandaloneServerEntries(serverSources)) {
    issues.push({
      severity: 'error',
      code: 'standalone_server_entry',
      message: '检测到独立 Node/Express 服务入口。当前规范要求后端逻辑通过 server/index.js 导出的 handle(req, ctx) 接入平台，不能自行 app.listen(...)。',
      file: standaloneEntry,
    });
  }

  // Sandbox gate (doc 04 §4.1): AI-generated server code must not be able to
  // escape the worker sandbox through native process/VM primitives.
  for (const hit of findDangerousServerModules(serverSources)) {
    issues.push({
      severity: 'error',
      code: 'forbidden_server_module',
      message: `server/ 代码禁止使用 ${hit.primitive}：后端运行在受限沙箱中，不允许子进程、Worker、VM 或动态代码执行。`,
      file: hit.file,
    });
  }

  if (fs.existsSync(serverConfigPath) && !enabled && frontendProjectRoutes.length > 0) {
    issues.push({
      severity: 'error',
      code: 'custom_api_disabled',
      message: '前端已调用项目自定义接口，但 server/loomcraft.server.json 当前为 disabled。',
      file: serverConfigPath,
    });
  }

  if (fs.existsSync(distIndexPath) && !distUsesRelativeAssets) {
    issues.push({
      severity: 'error',
      code: 'dist_root_asset_path',
      message: 'dist/index.html 仍在使用 /assets/... 根路径，页面挂载到 /miniprogram/{appId}/ 时会空白。请将前端构建配置改为相对资源路径，例如 Vite `base: \'./\'`，并重新 build。',
      file: distIndexPath,
    });
  }

  if (serverSources.some((source) => source.file !== serverEntryPath && /app\.listen\(|createServer\(/.test(source.content))) {
    issues.push({
      severity: 'warning',
      code: 'extra_server_runtime',
      message: 'server/ 下存在额外运行时入口文件，建议将后端逻辑统一收敛到 server/index.js 的 handle(req, ctx)。',
    });
  }

  const isScene3DProject = kind === 'scene3d' || (!kind && appId.startsWith('s3_'));
  if (isScene3DProject) {
    issues.push(...validateScene3DSceneConfig(paths));
  }

  const isSlidesProject = kind === 'slides' || (!kind && appId.startsWith('sl_'));
  if (isSlidesProject) {    const appVuePath = path.join(paths.appDir, 'src', 'App.vue');
    const appVueCode = fs.existsSync(appVuePath) ? fs.readFileSync(appVuePath, 'utf8') : '';
    const mergedAppCode = appSources.map((s) => s.content).join('\n');

    if (/params\.get\s*\(\s*['"]room['"]\s*\)\s*\|\|\s*['"](?:main|default)['"]/.test(mergedAppCode)) {
      issues.push({
        severity: 'error',
        code: 'slides_shared_remote_room',
        message: 'PPT 预览页不得共用固定默认遥控房间（main/default），必须为每个打开的预览页独立生成专属 roomId，避免多窗口互相串联。',
        file: appVuePath,
      });
    }

    const hasRemoteEndpoints = serverHandledRoutes.includes('/remote/state') || serverHandledRoutes.includes('/remote/cmd');
    if (
      enabled &&
      serverEntryExists &&
      hasRemoteEndpoints &&
      (!serverHandledRoutes.includes('/remote/connect') || !serverHandledRoutes.includes('/remote/disconnect'))
    ) {
      issues.push({
        severity: 'error',
        code: 'slides_missing_remote_lock',
        message: 'PPT 后端 server/index.js 缺少单遥控器独占锁接口（/remote/connect 与 /remote/disconnect）。请保留基座内置独占通道协议，防止多人重复扫码抢控。',
        file: serverEntryPath,
      });
    }

    const remoteBlockMatch = appVueCode.match(
      /<div\b[^>]*\bv-if=["']isRemoteMode["'][\s\S]*?(?=<div\b[^>]*\bv-else(?![-\w])|<\/template>)/,
    );
    if (remoteBlockMatch && /(?:vote-panel|castVote|现场互动投票|观众投票|danmaku|弹幕)/.test(remoteBlockMatch[0])) {
      issues.push({
        severity: 'error',
        code: 'slides_remote_mixed_audience_widget',
        message: '?remote=1 为演讲者单人独占遥控页面，禁止在遥控器界面内混入面向观众的投票、问卷或弹幕模块。请移除该模块，仅保留演讲备注、翻页与页码快选控制。',
        file: appVuePath,
      });
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== 'error'),
    app_id: appId,
    kind: kind || 'miniapp',
    errors: issues.filter((issue) => issue.severity === 'error'),
    warnings: issues.filter((issue) => issue.severity === 'warning'),
    checks: {
      custom_api_enabled: enabled,
      server_entry_exists: serverEntryExists,
      server_entry_exports_handle: serverEntryExportsHandle,
      server_entry_is_default_template: serverEntryIsDefaultTemplate,
      frontend_uses_project_api_prefix: frontendUsesProjectApiPrefix,
      server_entry_uses_express_wrapper: serverEntryUsesExpressWrapper,
      server_entry_uses_gateway_prefixed_routes: serverEntryUsesGatewayPrefixedRoutes,
      vite_config_exists: viteConfigExists,
      vite_uses_relative_base: viteUsesRelativeBase,
      dist_uses_relative_assets: distUsesRelativeAssets,
    },
    frontend_project_routes: dedupe(frontendProjectRoutes),
    server_handled_routes: dedupe(serverHandledRoutes),
  };
}

type SceneHotspotCoordKind = 'latlon' | 'position' | 'invalid';

function isFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

function hotspotCoordKind(hotspot: Record<string, unknown>): SceneHotspotCoordKind {
  if (isFiniteNumber(hotspot.lat) && isFiniteNumber(hotspot.lon)) return 'latlon';
  const position = hotspot.position;
  if (Array.isArray(position) && position.length === 3 && position.every(isFiniteNumber)) return 'position';
  return 'invalid';
}

function readSceneConfigFile(filePath: string):
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: '顶层必须是一个 JSON 对象' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Scene3D stability gate.
 *
 * The runtime reads `data/scene-config.json` through `server/index.js#/config` and (in
 * every delivered scene) the App shell prefers that response over the bundled
 * `app/src/data/scene-config.json`. If the two files disagree — most commonly because a
 * globe scene rewrote only the frontend copy while the server copy still holds the
 * template's world-position hotspots — the scene silently receives hotspots with no
 * `lat`/`lon`, every coordinate becomes `NaN`, and Canvas `createRadialGradient` throws
 * `The provided double value is non-finite`, killing the whole 3D assembly.
 *
 * Catching the drift at build time keeps a broken scene from ever reaching the preview.
 */
export function validateScene3DSceneConfig(
  paths: Pick<MiniprogramProjectPaths, 'dataDir' | 'appDir'>,
): MiniprogramValidationIssue[] {
  const issues: MiniprogramValidationIssue[] = [];
  const serverConfigPath = path.join(paths.dataDir, 'scene-config.json');
  const clientConfigPath = path.join(paths.appDir, 'src', 'data', 'scene-config.json');

  if (!fs.existsSync(serverConfigPath)) {
    issues.push({
      severity: 'warning',
      code: 'missing_scene_server_config',
      message: '缺少 data/scene-config.json（服务端运行时配置）。前端将回退到打包内的 app/src/data/scene-config.json，建议补齐以保证服务端可控。',
      file: serverConfigPath,
    });
  }

  const summaries: Array<{ file: string; label: string; kinds: SceneHotspotCoordKind[]; ids: string[] }> = [];
  for (const [file, label] of [
    [serverConfigPath, '服务端配置'],
    [clientConfigPath, '前端配置'],
  ] as const) {
    if (!fs.existsSync(file)) {
      if (label === '前端配置') {
        issues.push({
          severity: 'error',
          code: 'missing_scene_client_config',
          message: '缺少 app/src/data/scene-config.json（前端打包配置），3D 场景没有可用的初始热点与相机预设。',
          file,
        });
      }
      continue;
    }
    const parsed = readSceneConfigFile(file);
    if (!parsed.ok) {
      issues.push({
        severity: 'error',
        code: 'scene_config_parse_error',
        message: `${label} scene-config.json 解析失败：${parsed.error}`,
        file,
      });
      continue;
    }
    const hotspots = parsed.data.hotspots;
    if (!Array.isArray(hotspots)) {
      issues.push({
        severity: 'error',
        code: 'scene_config_invalid_hotspots',
        message: `${label} scene-config.json 的 hotspots 必须是数组。`,
        file,
      });
      continue;
    }
    const kinds = hotspots.map((item) =>
      item && typeof item === 'object' ? hotspotCoordKind(item as Record<string, unknown>) : 'invalid',
    );
    const ids = hotspots
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => (typeof item.id === 'string' ? item.id : ''))
      .filter(Boolean);
    const invalidIndex = kinds.findIndex((kind) => kind === 'invalid');
    if (invalidIndex !== -1) {
      const hotspotId = ids[invalidIndex] || `#${invalidIndex}`;
      issues.push({
        severity: 'error',
        code: 'scene_config_invalid_hotspot_coords',
        message: `${label} 的热点 ${hotspotId} 缺少可用坐标：必须提供有限数值的 lat/lon，或长度为 3 的有限数值 position 数组。坐标缺失会让 3D 场景装配抛出 createRadialGradient non-finite 并整场景失败。`,
        file,
      });
    }
    summaries.push({ file, label, kinds, ids });
  }

  if (summaries.length === 2) {
    const [server, client] = summaries;
    const serverKinds = dedupe(server.kinds.filter((kind) => kind !== 'invalid'));
    const clientKinds = dedupe(client.kinds.filter((kind) => kind !== 'invalid'));
    if (
      serverKinds.length > 0 &&
      clientKinds.length > 0 &&
      (serverKinds.length !== clientKinds.length || serverKinds.some((kind) => !clientKinds.includes(kind)))
    ) {
      issues.push({
        severity: 'error',
        code: 'scene_config_coord_kind_mismatch',
        message: `两份 scene-config.json 的热点坐标系不一致：服务端为 ${serverKinds.join('/')}，前端为 ${clientKinds.join('/')}。运行时服务端配置会覆盖前端配置，必须同步更新 data/scene-config.json 与 app/src/data/scene-config.json。`,
        file: server.file,
      });
    } else if (server.ids.length !== client.ids.length) {
      issues.push({
        severity: 'warning',
        code: 'scene_config_hotspot_drift',
        message: `两份 scene-config.json 的热点数量不一致（服务端 ${server.ids.length} 个 / 前端 ${client.ids.length} 个），线上效果将与源码不一致。`,
        file: server.file,
      });
    }
  }

  return issues;
}

export function validateDashboardProject(appId: string): MiniprogramValidationReport {
  const paths = getMiniprogramProjectPaths(appId);
  const issues: MiniprogramValidationIssue[] = [];
  const enabled = isMiniprogramCustomApiEnabled(appId);
  const serverEntryPath = path.join(paths.serverDir, 'index.js');
  const viteConfigPath = path.join(paths.appDir, 'vite.config.js');
  const packageJsonPath = path.join(paths.appDir, 'package.json');
  const appIndexPath = path.join(paths.appDir, 'index.html');
  const distIndexPath = path.join(paths.distDir, 'index.html');
  const dataJsonPath = path.join(paths.dataDir, 'dataset.json');
  const srcDataJsonPath = path.join(paths.appDir, 'src', 'data', 'dataset.json');

  const serverEntryExists = fs.existsSync(serverEntryPath);
  const viteConfigExists = fs.existsSync(viteConfigPath);
  const serverEntry = serverEntryExists ? fs.readFileSync(serverEntryPath, 'utf8') : '';
  const serverEntryWithoutComments = stripComments(serverEntry);
  const viteConfig = viteConfigExists ? fs.readFileSync(viteConfigPath, 'utf8') : '';
  const appIndex = fs.existsSync(appIndexPath) ? fs.readFileSync(appIndexPath, 'utf8') : '';
  const distIndex = fs.existsSync(distIndexPath) ? fs.readFileSync(distIndexPath, 'utf8') : '';
  const packageJsonText = fs.existsSync(packageJsonPath) ? fs.readFileSync(packageJsonPath, 'utf8') : '';

  const viteUsesRelativeBase = viteConfigExists && containsRelativeViteBase(viteConfig);
  const distUsesRelativeAssets = !fs.existsSync(distIndexPath) || !containsRootAssetPaths(distIndex);
  const appSources = collectSourceFiles(paths.appDir);
  const serverSources = collectSourceFiles(paths.serverDir);
  const mergedAppCode = appSources.map((s) => s.content).join('\n');

  // Check 1 & 2: Vite base & dist relative assets
  if (!viteConfigExists || !viteUsesRelativeBase) {
    issues.push({
      severity: 'error',
      code: 'dashboard_vite_relative_base',
      message: '可视化大屏 app/vite.config.js 必须显式配置 base: \'./\' 以适配 /dashboard/{appId}/ 挂载路径。',
      file: viteConfigPath,
    });
  }
  if (fs.existsSync(distIndexPath) && !distUsesRelativeAssets) {
    issues.push({
      severity: 'error',
      code: 'dashboard_dist_root_assets',
      message: 'dist/index.html 存在 /assets/... 绝对根路径，请确认 vite.config.js 使用 base: \'./\' 并重新构建。',
      file: distIndexPath,
    });
  }

  // Check 3: ECharts / DataV chart integration
  const hasEchartsDep = /"echarts"\s*:/.test(packageJsonText);
  const usesEchartsCode = /\becharts\b|EChartCard|createBarOption|createLineOption|createPieOption|createRadarOption|createGaugeOption/.test(mergedAppCode);
  const echartsIntegrated = hasEchartsDep && usesEchartsCode;
  if (!echartsIntegrated) {
    issues.push({
      severity: 'error',
      code: 'dashboard_echarts_missing',
      message: '可视化大屏必须在 app/package.json 引入 echarts 并在源码中使用 EChartCard / ECharts 图表组件。',
      file: packageJsonPath,
    });
  }

  // Check 4: Minimum visualization richness (>= 2 distinct charts/widgets)
  const chartDetectors: Array<[string, RegExp]> = [
    ['bar', /createBarOption|type\s*:\s*['"]bar['"]/],
    ['line', /createLineOption|type\s*:\s*['"]line['"]/],
    ['pie', /createPieOption|type\s*:\s*['"]pie['"]/],
    ['radar', /createRadarOption|type\s*:\s*['"]radar['"]/],
    ['gauge', /createGaugeOption|type\s*:\s*['"]gauge['"]/],
    ['funnel', /createFunnelOption|type\s*:\s*['"]funnel['"]/],
    ['scatter', /createScatterOption|type\s*:\s*['"]scatter['"]/],
    ['heatmap', /createHeatmapOption|type\s*:\s*['"]heatmap['"]/],
    ['combo', /createComboOption/],
    ['treemap', /createTreemapOption|type\s*:\s*['"]treemap['"]/],
    ['sankey', /createSankeyOption|type\s*:\s*['"]sankey['"]/],
    ['scroll-board', /ScrollBoard/],
    ['stat-bars', /StatBarList/],
    ['kpi-ticker', /KpiTicker/],
  ];
  const appMainFiles = appSources.filter((s) => !s.file.includes(`${path.sep}components${path.sep}datav${path.sep}`));
  const mainAppCode = appMainFiles.map((s) => s.content).join('\n');
  const detectedChartTypes = chartDetectors
    .filter(([, re]) => re.test(mainAppCode))
    .map(([name]) => name);
  const minChartsPresent = detectedChartTypes.length >= 2;
  if (!minChartsPresent) {
    issues.push({
      severity: 'error',
      code: 'dashboard_min_charts',
      message: '可视化大屏至少需包含 2 种以上数据可视化图表或大屏组件（如柱状图、折线图、雷达图、饼图、仪表盘、轮播榜等）。',
      file: path.join(paths.appDir, 'src', 'App.vue'),
    });
  }

  // Check 5: Responsive screen viewport adaptation
  const responsiveViewport =
    /ScreenShell|ResizeObserver|window\.addEventListener\s*\(\s*['"]resize['"]|grid-template-columns|100vh/.test(mergedAppCode);
  if (!responsiveViewport) {
    issues.push({
      severity: 'error',
      code: 'dashboard_viewport_fit',
      message: '可视化大屏需使用 ScreenShell 或响应式布局 / ResizeObserver 以适配不同尺寸显示屏幕。',
      file: path.join(paths.appDir, 'src', 'App.vue'),
    });
  }

  // Check 6: Zero external CDN scripts/stylesheets (offline-safe)
  const externalCdnRe = /<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i;
  const noExternalCdn = !externalCdnRe.test(appIndex) && !externalCdnRe.test(distIndex);
  if (!noExternalCdn) {
    issues.push({
      severity: 'error',
      code: 'dashboard_external_cdn_forbidden',
      message: '大屏页面禁止引用外部 http/https CDN 脚本或样式，请将依赖全部本地打包以保证内网与离线环境可用。',
      file: appIndexPath,
    });
  }

  // Check 7: Dataset JSON validity & no placeholder text
  let datasetJsonValid = false;
  for (const candidatePath of [srcDataJsonPath, dataJsonPath]) {
    if (fs.existsSync(candidatePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          datasetJsonValid = true;
          break;
        }
      } catch {
        issues.push({
          severity: 'error',
          code: 'dashboard_invalid_dataset_json',
          message: `数据文件 JSON 格式无效: ${path.basename(candidatePath)}`,
          file: candidatePath,
        });
      }
    }
  }
  const hasPlaceholder = /Lorem ipsum|\bTODO\s*:/i.test(mainAppCode);
  const datasetReady = datasetJsonValid && !hasPlaceholder;
  if (!datasetJsonValid) {
    issues.push({
      severity: 'warning',
      code: 'dashboard_dataset_missing',
      message: '建议将结构化数据持久化至 data/dataset.json 与 app/src/data/dataset.json 以便后续迭代与复用。',
      file: srcDataJsonPath,
    });
  }
  if (hasPlaceholder) {
    issues.push({
      severity: 'error',
      code: 'dashboard_placeholder_content',
      message: '检测到未完成的占位文本（Lorem ipsum / TODO:），请使用真实业务数据填充大屏。',
    });
  }

  // Check 8: Server entry & API path hygiene
  const serverEntryExportsHandle =
    !serverEntryExists ||
    /\bexport\s+async\s+function\s+handle\b|\bexport\s+function\s+handle\b|\bexport\s*\{\s*handle\s*\}/.test(serverEntryWithoutComments);
  const serverEntryUsesExpressWrapper = containsExpressWrapper(serverEntryWithoutComments);
  const serverEntryUsesGatewayPrefixedRoutes = /\/api\/(?:miniprogram|minigame|dashboard)\/|\/(?:miniprogram|minigame|dashboard)\//.test(serverEntryWithoutComments);
  const badDashboardApiCalls = findNakedApiCallsForDashboard(appSources);
  const standaloneEntries = findStandaloneServerEntries(serverSources);
  const serverEntryValid =
    (!enabled || (serverEntryExists && serverEntryExportsHandle && !serverEntryUsesExpressWrapper && !serverEntryUsesGatewayPrefixedRoutes)) &&
    badDashboardApiCalls.length === 0 &&
    standaloneEntries.length === 0;

  if (enabled && (!serverEntryExists || !serverEntryExportsHandle)) {
    issues.push({
      severity: 'error',
      code: 'missing_handle_export',
      message: 'server/index.js 必须导出 handle(req, ctx)。',
      file: serverEntryPath,
    });
  }
  if (enabled && serverEntryUsesExpressWrapper) {
    issues.push({
      severity: 'error',
      code: 'express_wrapper_forbidden',
      message: 'server/index.js 禁止使用 Express/Router 包装层，请直接导出 handle(req, ctx)。',
      file: serverEntryPath,
    });
  }
  for (const badCall of badDashboardApiCalls) {
    issues.push({
      severity: 'error',
      code: 'naked_api_path',
      message: `大屏前端不得直接调用裸 /api 路径：${badCall.snippet}`,
      file: badCall.file,
    });
  }
  for (const standaloneEntry of standaloneEntries) {
    issues.push({
      severity: 'error',
      code: 'standalone_server_entry',
      message: '禁止在大屏项目中启动独立 app.listen(...) 服务。',
      file: standaloneEntry,
    });
  }

  const serverHandledRoutes = extractServerHandledRoutes(serverEntryWithoutComments);

  return {
    ok: issues.every((issue) => issue.severity !== 'error'),
    app_id: appId,
    kind: 'dashboard',
    errors: issues.filter((issue) => issue.severity === 'error'),
    warnings: issues.filter((issue) => issue.severity === 'warning'),
    checks: {
      custom_api_enabled: enabled,
      server_entry_exists: serverEntryExists,
      server_entry_exports_handle: serverEntryExportsHandle,
      server_entry_is_default_template: false,
      frontend_uses_project_api_prefix: badDashboardApiCalls.length === 0,
      server_entry_uses_express_wrapper: serverEntryUsesExpressWrapper,
      server_entry_uses_gateway_prefixed_routes: serverEntryUsesGatewayPrefixedRoutes,
      vite_config_exists: viteConfigExists,
      vite_uses_relative_base: viteUsesRelativeBase,
      dist_uses_relative_assets: distUsesRelativeAssets,
    },
    dashboard_checks: {
      vite_uses_relative_base: viteUsesRelativeBase,
      dist_uses_relative_assets: distUsesRelativeAssets,
      echarts_integrated: echartsIntegrated,
      min_charts_present: minChartsPresent,
      responsive_viewport: responsiveViewport,
      no_external_cdn: noExternalCdn,
      dataset_ready: datasetReady,
      server_entry_valid: serverEntryValid,
      detected_chart_types: detectedChartTypes,
    },
    frontend_project_routes: [],
    server_handled_routes: dedupe(serverHandledRoutes),
  };
}

export function formatValidationErrors(report: MiniprogramValidationReport): string {
  const lines = report.errors.map((issue) => {
    const fileSuffix = issue.file ? ` [${issue.file}]` : '';
    return `${issue.code}: ${issue.message}${fileSuffix}`;
  });
  return lines.join('\n');
}

function collectSourceFiles(rootDir: string): Array<{ file: string; content: string }> {
  if (!fs.existsSync(rootDir)) return [];
  const result: Array<{ file: string; content: string }> = [];
  walk(rootDir, result);
  return result;
}

function walk(current: string, result: Array<{ file: string; content: string }>): void {
  const entries = fs.readdirSync(current, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, result);
      continue;
    }
    if (!/\.(js|ts|vue|json|mjs|cjs)$/.test(entry.name)) {
      continue;
    }
    result.push({
      file: fullPath,
      content: fs.readFileSync(fullPath, 'utf8'),
    });
  }
}

function findNakedApiCalls(files: Array<{ file: string; content: string }>): Array<{ file: string; snippet: string }> {
  const results: Array<{ file: string; snippet: string }> = [];
  const regex = /(?:fetch|axios(?:\.\w+)?)\s*\(\s*['"`](\/api\/(?!miniprogram\/|minigame\/|dashboard\/|slides\/|scene3d\/|promo\/)[^'"`]*)['"`]/g;
  for (const file of files) {
    for (const match of file.content.matchAll(regex)) {
      results.push({
        file: file.file,
        snippet: match[1],
      });
    }
  }
  return results;
}

function findNakedApiCallsForDashboard(files: Array<{ file: string; content: string }>): Array<{ file: string; snippet: string }> {
  return findNakedApiCalls(files);
}

function containsNakedApiCall(files: Array<{ file: string; content: string }>): boolean {
  return findNakedApiCalls(files).length > 0;
}

function extractFrontendProjectRoutes(files: Array<{ file: string; content: string }>, appId: string): string[] {
  const routes: string[] = [];
  const directRegex = new RegExp(`/api/(?:miniprogram|minigame|dashboard|slides|scene3d|promo)/${appId}(/[^'"\\s\\x60)}]+)`, 'g');
  const baseApiConcatRegex = /baseApi\s*\+\s*['"`](\/[^'"`\s]+)['"`]/g;
  const baseApiTemplateRegex = /\$\{baseApi\}(\/[^'"`\s]+)[`'"]/g;
  for (const file of files) {
    for (const match of file.content.matchAll(directRegex)) {
      routes.push(normalizeRoute(match[1]));
    }
    for (const match of file.content.matchAll(baseApiConcatRegex)) {
      routes.push(normalizeRoute(match[1]));
    }
    for (const match of file.content.matchAll(baseApiTemplateRegex)) {
      routes.push(normalizeRoute(match[1]));
    }
  }
  return dedupe(routes).filter((route) => !isReservedGatewayRoute(route));
}

export function extractServerHandledRoutes(serverEntry: string): string[] {
  const routes: string[] = [];
  const pathAliases = collectReqPathAliases(serverEntry);
  for (const alias of pathAliases) {
    const escapedAlias = escapeRegExp(alias);
    const aliasEqualsRegex = new RegExp(`${escapedAlias}\\s*(?:===|==)\\s*['"\`](\\/[^'"\`]+)['"\`]`, 'g');
    const equalsAliasRegex = new RegExp(`['"\`](\\/[^'"\`]+)['"\`]\\s*(?:===|==)\\s*${escapedAlias}`, 'g');
    for (const match of serverEntry.matchAll(aliasEqualsRegex)) {
      routes.push(normalizeRoute(match[1]));
    }
    for (const match of serverEntry.matchAll(equalsAliasRegex)) {
      routes.push(normalizeRoute(match[1]));
    }
  }
  for (const switchBody of extractPathSwitchBodies(serverEntry, pathAliases)) {
    for (const match of switchBody.matchAll(/case\s+['"`](\/[^'"`]+)['"`]/g)) {
      routes.push(normalizeRoute(match[1]));
    }
  }
  return dedupe(routes);
}

function collectReqPathAliases(serverEntry: string): string[] {
  const aliases = new Set<string>(['req.path']);
  const directAssignments = [...serverEntry.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*[;\n]/g)];
  let changed = true;

  while (changed) {
    changed = false;
    for (const match of directAssignments) {
      const lhs = match[1];
      const rhs = match[2];
      if (aliases.has(rhs) && !aliases.has(lhs)) {
        aliases.add(lhs);
        changed = true;
      }
    }
  }

  for (const alias of collectReqPathDestructuredAliases(serverEntry)) {
    aliases.add(alias);
  }

  return [...aliases];
}

function collectReqPathDestructuredAliases(serverEntry: string): string[] {
  const aliases: string[] = [];
  const declarationRegex = /\b(?:const|let|var)\s*\{([\s\S]*?)\}\s*=\s*req\b/g;

  for (const match of serverEntry.matchAll(declarationRegex)) {
    const bindings = match[1];
    for (const binding of bindings.split(',')) {
      const normalized = binding.trim().replace(/\s*=\s*[\s\S]+$/, '');
      const aliasMatch = normalized.match(/^path(?:\s*:\s*([A-Za-z_$][\w$]*))?$/);
      if (aliasMatch) {
        aliases.push(aliasMatch[1] || 'path');
      }
    }
  }

  return aliases;
}

function extractPathSwitchBodies(serverEntry: string, pathAliases: string[]): string[] {
  const bodies: string[] = [];
  for (const alias of pathAliases.filter((item) => item !== 'req.path')) {
    const switchRegex = new RegExp(`switch\\s*\\(\\s*${escapeRegExp(alias)}\\s*\\)\\s*\\{`, 'g');
    for (const match of serverEntry.matchAll(switchRegex)) {
      const blockStart = match.index != null ? match.index + match[0].length - 1 : -1;
      const blockEnd = findMatchingBrace(serverEntry, blockStart);
      if (blockStart >= 0 && blockEnd > blockStart) {
        bodies.push(serverEntry.slice(blockStart + 1, blockEnd));
      }
    }
  }
  return bodies;
}

function findMatchingBrace(source: string, openBraceIndex: number): number {
  let depth = 0;
  for (let index = openBraceIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const FORBIDDEN_MODULE_SPECIFIERS = [
  'child_process',
  'vm',
  'worker_threads',
  'cluster',
  'inspector',
  'inspector/promises',
];

const FORBIDDEN_GLOBAL_PRIMITIVES: Array<{ label: string; test: RegExp }> = [
  { label: 'process.binding', test: /\bprocess\s*\.\s*binding\s*\(/ },
  { label: 'process.dlopen', test: /\bprocess\s*\.\s*dlopen\s*\(/ },
  { label: 'eval(', test: /(^|[^.\w$])eval\s*\(/ },
  { label: 'new Function(', test: /\bnew\s+Function\s*\(/ },
];

/**
 * Static sandbox gate for generated backend code: the worker runs with
 * `--permission`, and these primitives would let it try to break out.
 */
export function findDangerousServerModules(
  files: Array<{ file: string; content: string }>,
): Array<{ file: string; primitive: string }> {
  const hits: Array<{ file: string; primitive: string }> = [];
  const specifierPattern = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const source of files) {
    const code = stripComments(source.content || '');
    specifierPattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = specifierPattern.exec(code)) !== null) {
      const specifier = match[1].replace(/^node:/, '');
      if (FORBIDDEN_MODULE_SPECIFIERS.includes(specifier)) {
        hits.push({ file: source.file, primitive: match[1] });
      }
    }
    for (const primitive of FORBIDDEN_GLOBAL_PRIMITIVES) {
      if (primitive.test.test(code)) {
        hits.push({ file: source.file, primitive: primitive.label });
      }
    }
  }
  return hits;
}

function findStandaloneServerEntries(files: Array<{ file: string; content: string }>): string[] {  return files
    .filter((file) => file.file.includes(`${path.sep}src${path.sep}`))
    .filter((file) => /app\.listen\(|express\(|createServer\(/.test(file.content))
    .map((file) => file.file);
}

function containsExpressWrapper(serverEntry: string): boolean {
  return /\bfrom\s+['"]express['"]|\brequire\(\s*['"]express['"]\s*\)|\bexpress\s*\(|\bRouter\s*\(/.test(serverEntry);
}

function containsGatewayPrefixedRoutes(serverEntry: string): boolean {
  return /\/api\/miniprogram\/|\/miniprogram\//.test(serverEntry);
}

function containsRootAssetPaths(distIndex: string): boolean {
  return /(?:src|href)=["']\/assets\//.test(distIndex);
}

function containsRelativeViteBase(viteConfig: string): boolean {
  return /\bbase\s*:\s*['"]\.\/['"]/.test(viteConfig);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function normalizeRoute(route: string): string {
  const sanitized = route.split(/[?#]/, 1)[0] || '/';
  return sanitized.startsWith('/') ? sanitized : `/${sanitized}`;
}

function isReservedGatewayRoute(route: string): boolean {
  return ['/build', '/reload', '/tasks', '/send', '/file', '/render-video', '/render-poster'].some((prefix) => route === prefix || route.startsWith(`${prefix}/`));
}

function dedupe<T>(items: T[]): T[] {
  return [...new Set(items)];
}
