import fs from 'node:fs';
import path from 'node:path';
import {
  ensureProjectSkeleton,
  getMiniprogramProjectPaths,
  type MiniprogramProjectPaths,
} from './storage.js';
import type { ParsedDatasetResult } from './dataset-parser.js';

export interface DashboardTemplateInput {
  appId: string;
  name?: string;
  prompt?: string;
  notes?: string;
  templateName?: string;
  dataset?: ParsedDatasetResult | null;
}

function writeFile(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildDefaultStarterDataset(displayName: string): Record<string, unknown> {
  return {
    title: displayName,
    sourceName: 'sample-business-data.json',
    sourceFormat: 'json',
    rowCount: 6,
    updatedAt: new Date().toISOString(),
    kpis: [
      { label: '核心业务总额', value: 1286.4, unit: '万元', delta: '+18.6%', trend: 'up', progress: 86 },
      { label: '活跃转化订单', value: 48290, unit: '笔', delta: '+12.4%', trend: 'up', progress: 78 },
      { label: '综合达标率', value: 94.2, unit: '%', delta: '+3.1%', trend: 'up', progress: 94 },
      { label: '异常预警项', value: 3, unit: '项', delta: '-40.0%', trend: 'down', progress: 18 },
    ],
    monthlyTrend: {
      categories: ['1月', '2月', '3月', '4月', '5月', '6月'],
      series: [
        { name: '实际达成', data: [165, 192, 218, 245, 229, 278] },
        { name: '目标计划', data: [160, 180, 210, 230, 240, 265] },
      ],
    },
    regionBar: {
      categories: ['华东', '华南', '华北', '西南', '华中', '西北'],
      values: [368, 294, 241, 168, 132, 83],
    },
    categoryPie: [
      { name: '智能硬件', value: 420 },
      { name: '云服务订阅', value: 335 },
      { name: '企业定制', value: 274 },
      { name: '生态增值', value: 162 },
      { name: '其他', value: 95 },
    ],
    capabilityRadar: {
      indicators: [
        { name: '交付时效', max: 100 },
        { name: '客户满意度', max: 100 },
        { name: '营收增速', max: 100 },
        { name: '复购留存', max: 100 },
        { name: '毛利健康度', max: 100 },
        { name: '自动化率', max: 100 },
      ],
      series: [
        { name: '本期表现', value: [92, 89, 86, 84, 91, 88] },
        { name: '行业基准', value: [78, 76, 72, 74, 80, 70] },
      ],
    },
    completionRate: 94.2,
    funnelData: [
      { name: '触达线索', value: 100 },
      { name: '意向沟通', value: 74 },
      { name: '方案评审', value: 52 },
      { name: '商务签约', value: 36 },
      { name: '复购增购', value: 24 },
    ],
    rankingRows: [
      { rank: 1, name: '华东智造中心', metric: '368.4 万', growth: '+22.4%', rate: 96 },
      { rank: 2, name: '华南创新基地', metric: '294.1 万', growth: '+18.9%', rate: 89 },
      { rank: 3, name: '华北政企事业部', metric: '241.8 万', growth: '+14.2%', rate: 82 },
      { rank: 4, name: '西南数字工坊', metric: '168.5 万', growth: '+11.7%', rate: 74 },
      { rank: 5, name: '华中协同中心', metric: '132.0 万', growth: '+9.5%', rate: 68 },
      { rank: 6, name: '西北能源专班', metric: '83.6 万', growth: '+6.3%', rate: 58 },
    ],
    rows: [],
    columns: [],
  };
}

export function initializeDashboardTemplate(input: DashboardTemplateInput): MiniprogramProjectPaths {
  const paths = ensureProjectSkeleton(input.appId);
  const displayName = (input.name || input.appId).trim();
  const prompt = (input.prompt || '数据可视化大屏').trim();
  const notes = (input.notes || '无').trim();
  const templateName = input.templateName || 'datav-pro';
  const apiPrefix = `/api/dashboard/${input.appId}`;

  const datasetJson = input.dataset
    ? {
        ...buildDefaultStarterDataset(displayName),
        ...input.dataset,
        title: displayName,
      }
    : buildDefaultStarterDataset(displayName);

  writeFile(
    paths.readmePath,
    `# ${displayName}（AI 可视化大屏）

由「织机智造 AI 智能体创作平台」DataV 大屏基座初始化的数据可视化大屏项目。

## 项目信息
- App ID: \`${input.appId}\`
- 类型: 可视化大屏（Dashboard / DataV）
- 模板基座: \`${templateName}\`（Vue 3 + Apache ECharts 5 + LoomDataV 组件库）
- 公开访问路径: \`/dashboard/${input.appId}/\`
- 开发预览路径: \`/preview/dashboard/${input.appId}/\`
- 自定义数据接口前缀: \`${apiPrefix}/*\`

## 数据与大屏需求
${prompt}

## 备注
${notes}
`,
  );

  writeFile(
    path.join(paths.docsDir, 'requirement.md'),
    `# 可视化大屏设计说明：${displayName}\n\n## 业务需求\n\n${prompt}\n\n## 工程基座规范\n- 基于 Vue 3 + Apache ECharts 5 + 内置 LoomDataV 组件库（ScreenShell / PanelBox / KpiTicker / EChartCard / ChartPresets / ScrollBoard / StatBarList）\n- 数据源位于 \`data/dataset.json\` 与 \`app/src/data/dataset.json\`\n- 禁止外部 CDN 脚本，确保离线/内网环境 100% 稳定加载\n- 严格通过 8 项 DataV 静态规范门禁与 Vite 构建\n`,
  );

  writeFile(
    path.join(paths.docsDir, 'architecture.md'),
    `# DataV Architecture\n\n- Frontend: Vue 3 + Vite (\`base: './'\`) + Apache ECharts 5\n- Built-in Chart Presets: Bar, StackedBar, HorizontalBar, Line/Area, Pie/Ring/Rose, Radar, Gauge, Scatter, Funnel, Heatmap, Combo, Treemap, Sankey\n- Data API: \`GET ${apiPrefix}/dataset\`, \`GET ${apiPrefix}/health\`\n- Build Output: \`dist/\`\n`,
  );

  // Sync dataset into both data/dataset.json (runtime) and app/src/data/dataset.json (static bundle)
  const serializedDataset = JSON.stringify(datasetJson, null, 2);
  writeFile(path.join(paths.dataDir, 'dataset.json'), serializedDataset);
  writeFile(path.join(paths.appDir, 'src', 'data', 'dataset.json'), serializedDataset);

  // Server worker entry for optional dynamic data API
  writeFile(
    path.join(paths.serverDir, 'package.json'),
    JSON.stringify(
      {
        name: `${input.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}-server`,
        private: true,
        version: '0.1.0',
        type: 'module',
        dependencies: {},
      },
      null,
      2,
    ),
  );
  writeFile(path.join(paths.serverDir, 'loomcraft.server.json'), JSON.stringify({ enabled: true }, null, 2));
  writeFile(
    path.join(paths.serverDir, 'index.js'),
    `import fs from 'node:fs';
import path from 'node:path';

export async function handle(req, ctx) {
  if (req.path === '/health' && req.method === 'GET') {
    return { status: 200, body: { ok: true, appId: ctx.appId, kind: 'dashboard' } };
  }
  if (req.path === '/dataset' && req.method === 'GET') {
    const filePath = path.join(ctx.dataDir, 'dataset.json');
    if (fs.existsSync(filePath)) {
      return { status: 200, body: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
    return { status: 404, body: { error: 'dataset.json not found' } };
  }
  return { status: 404, body: { error: 'Dashboard API route not found', path: req.path } };
}
`,
  );

  // Frontend Vite + Vue 3 + ECharts project files
  writeFile(
    path.join(paths.appDir, 'package.json'),
    JSON.stringify(
      {
        name: input.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
        private: true,
        version: '0.1.0',
        type: 'module',
        scripts: {
          dev: 'vite',
          build: 'vite build',
        },
        dependencies: {
          vue: '^3.5.13',
          echarts: '^5.6.0',
        },
        devDependencies: {
          '@vitejs/plugin-vue': '^5.2.1',
          vite: '^6.0.0',
        },
      },
      null,
      2,
    ),
  );

  writeFile(
    path.join(paths.appDir, 'vite.config.js'),
    `import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
`,
  );

  writeFile(
    path.join(paths.appDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(displayName)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'main.js'),
    `import { createApp } from 'vue';
import App from './App.vue';
import './styles/datav.css';

createApp(App).mount('#app');
`,
  );

  // Global DataV theme stylesheet
  writeFile(
    path.join(paths.appDir, 'src', 'styles', 'datav.css'),
    `:root {
  --dv-bg: #050a18;
  --dv-bg-panel: rgba(11, 21, 44, 0.78);
  --dv-bg-elevated: rgba(20, 36, 72, 0.56);
  --dv-border: rgba(56, 189, 248, 0.22);
  --dv-border-bright: rgba(56, 189, 248, 0.58);
  --dv-text: #f1f5f9;
  --dv-text-sub: #94a3b8;
  --dv-accent: #38bdf8;
  --dv-accent-2: #6366f1;
  --dv-accent-3: #10b981;
  --dv-warn: #f59e0b;
  --dv-danger: #f43f5e;
}

[data-dv-theme='light'] {
  --dv-bg: #f1f5f9;
  --dv-bg-panel: rgba(255, 255, 255, 0.94);
  --dv-bg-elevated: #f8fafc;
  --dv-border: rgba(15, 23, 42, 0.1);
  --dv-border-bright: rgba(79, 70, 229, 0.45);
  --dv-text: #0f172a;
  --dv-text-sub: #475569;
  --dv-accent: #2563eb;
  --dv-accent-2: #4f46e5;
  --dv-accent-3: #059669;
}

* { box-sizing: border-box; }
html, body, #app {
  margin: 0;
  padding: 0;
  width: 100%;
  min-height: 100vh;
  background: var(--dv-bg);
  color: var(--dv-text);
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Inter', sans-serif;
  -webkit-font-smoothing: antialiased;
}
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.28); border-radius: 999px; }
`,
  );

  // 1. ScreenShell.vue — Responsive DataV Screen Container with header, live clock & fullscreen toggle
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'ScreenShell.vue'),
    `<template>
  <div class="dv-shell" :data-dv-theme="theme">
    <div class="dv-bg-grid" aria-hidden="true"></div>
    <header class="dv-header">
      <div class="dv-header-left">
        <span class="dv-live-dot"></span>
        <span class="dv-badge">{{ badge }}</span>
      </div>
      <div class="dv-header-center">
        <h1 class="dv-title">{{ title }}</h1>
        <p v-if="subtitle" class="dv-subtitle">{{ subtitle }}</p>
      </div>
      <div class="dv-header-right">
        <span class="dv-clock">{{ nowText }}</span>
        <button class="dv-tool-btn" type="button" @click="toggleTheme">
          {{ theme === 'dark' ? '浅色' : '深色' }}
        </button>
        <button class="dv-tool-btn" type="button" @click="toggleFullscreen">
          {{ isFullscreen ? '退出全屏' : '全屏' }}
        </button>
      </div>
    </header>
    <main class="dv-stage">
      <slot />
    </main>
  </div>
</template>

<script setup>
import { onMounted, onUnmounted, ref } from 'vue';

const props = defineProps({
  title: { type: String, default: '智能数据可视化大屏' },
  subtitle: { type: String, default: '' },
  badge: { type: String, default: 'LIVE DATA' },
  defaultTheme: { type: String, default: 'dark' },
});

const theme = ref(props.defaultTheme);
const isFullscreen = ref(false);
const nowText = ref('');
let timer = null;

function tick() {
  const d = new Date();
  nowText.value = d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function onFsChange() {
  isFullscreen.value = Boolean(document.fullscreenElement);
}

onMounted(() => {
  tick();
  timer = window.setInterval(tick, 1000);
  document.addEventListener('fullscreenchange', onFsChange);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('fullscreenchange', onFsChange);
});
</script>

<style scoped>
.dv-shell {
  position: relative;
  width: 100%;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(900px 420px at 12% -6%, rgba(56, 189, 248, 0.16), transparent 62%),
    radial-gradient(760px 400px at 88% 0%, rgba(99, 102, 241, 0.18), transparent 60%),
    var(--dv-bg);
  color: var(--dv-text);
  overflow-x: hidden;
}
.dv-shell[data-dv-theme='light'] {
  background:
    radial-gradient(900px 420px at 12% -6%, rgba(37, 99, 235, 0.08), transparent 62%),
    var(--dv-bg);
}
.dv-bg-grid {
  position: fixed;
  inset: 0;
  pointer-events: none;
  background-image:
    linear-gradient(rgba(56, 189, 248, 0.04) 1px, transparent 1px),
    linear-gradient(90deg, rgba(56, 189, 248, 0.04) 1px, transparent 1px);
  background-size: 36px 36px;
}
.dv-header {
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  padding: 12px 22px;
  border-bottom: 1px solid var(--dv-border);
  background: linear-gradient(180deg, rgba(15, 23, 42, 0.72), rgba(15, 23, 42, 0.28));
  backdrop-filter: blur(12px);
}
.dv-shell[data-dv-theme='light'] .dv-header {
  background: rgba(255, 255, 255, 0.88);
}
.dv-header-left { display: flex; align-items: center; gap: 8px; }
.dv-live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 10px #10b981;
}
.dv-badge {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--dv-accent);
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--dv-border);
  background: var(--dv-bg-elevated);
}
.dv-header-center { text-align: center; }
.dv-title {
  margin: 0;
  font-size: clamp(18px, 1.8vw, 25px);
  font-weight: 800;
  letter-spacing: 0.06em;
  background: linear-gradient(90deg, #e0f2fe 0%, #38bdf8 50%, #a5b4fc 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.dv-shell[data-dv-theme='light'] .dv-title {
  background: linear-gradient(90deg, #1e3a8a 0%, #2563eb 55%, #4f46e5 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.dv-subtitle { margin: 2px 0 0; font-size: 11.5px; color: var(--dv-text-sub); }
.dv-header-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.dv-clock {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--dv-text-sub);
}
.dv-tool-btn {
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--dv-border);
  background: var(--dv-bg-elevated);
  color: var(--dv-text);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.dv-tool-btn:hover { border-color: var(--dv-border-bright); }
.dv-stage {
  position: relative;
  z-index: 2;
  flex: 1;
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
@media (max-width: 900px) {
  .dv-header { grid-template-columns: 1fr; text-align: center; }
  .dv-header-left, .dv-header-right { justify-content: center; }
}
</style>
`,
  );

  // 2. PanelBox.vue — Tech-bordered DataV card
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'PanelBox.vue'),
    `<template>
  <section class="dv-panel">
    <span class="corner tl"></span>
    <span class="corner tr"></span>
    <span class="corner bl"></span>
    <span class="corner br"></span>
    <header v-if="title || $slots.extra" class="dv-panel-head">
      <div class="dv-panel-title-wrap">
        <span class="dv-title-bar"></span>
        <div>
          <h3 class="dv-panel-title">{{ title }}</h3>
          <p v-if="subtitle" class="dv-panel-sub">{{ subtitle }}</p>
        </div>
      </div>
      <div class="dv-panel-extra">
        <slot name="extra" />
      </div>
    </header>
    <div class="dv-panel-body">
      <slot />
    </div>
  </section>
</template>

<script setup>
defineProps({
  title: { type: String, default: '' },
  subtitle: { type: String, default: '' },
});
</script>

<style scoped>
.dv-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--dv-bg-panel);
  border: 1px solid var(--dv-border);
  backdrop-filter: blur(14px);
  min-width: 0;
  min-height: 0;
}
.corner {
  position: absolute;
  width: 10px;
  height: 10px;
  border-color: var(--dv-accent);
  pointer-events: none;
  opacity: 0.72;
}
.corner.tl { top: -1px; left: -1px; border-top: 2px solid var(--dv-accent); border-left: 2px solid var(--dv-accent); border-top-left-radius: 4px; }
.corner.tr { top: -1px; right: -1px; border-top: 2px solid var(--dv-accent); border-right: 2px solid var(--dv-accent); border-top-right-radius: 4px; }
.corner.bl { bottom: -1px; left: -1px; border-bottom: 2px solid var(--dv-accent); border-left: 2px solid var(--dv-accent); border-bottom-left-radius: 4px; }
.corner.br { bottom: -1px; right: -1px; border-bottom: 2px solid var(--dv-accent); border-right: 2px solid var(--dv-accent); border-bottom-right-radius: 4px; }
.dv-panel-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  flex-shrink: 0;
}
.dv-panel-title-wrap { display: flex; align-items: center; gap: 9px; min-width: 0; }
.dv-title-bar {
  width: 3px;
  height: 16px;
  border-radius: 999px;
  background: linear-gradient(180deg, var(--dv-accent), var(--dv-accent-2));
  flex-shrink: 0;
}
.dv-panel-title { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: 0.02em; }
.dv-panel-sub { margin: 2px 0 0; font-size: 11px; color: var(--dv-text-sub); }
.dv-panel-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
</style>
`,
  );

  // 3. KpiTicker.vue
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'KpiTicker.vue'),
    `<template>
  <div class="dv-kpi">
    <div class="dv-kpi-top">
      <span class="dv-kpi-label">{{ label }}</span>
      <span v-if="delta" class="dv-kpi-delta" :class="trend">{{ delta }}</span>
    </div>
    <div class="dv-kpi-num-row">
      <span v-if="prefix" class="dv-kpi-unit">{{ prefix }}</span>
      <strong class="dv-kpi-val">{{ formattedValue }}</strong>
      <span v-if="unit" class="dv-kpi-unit">{{ unit }}</span>
    </div>
    <div v-if="progress !== null && progress !== undefined" class="dv-kpi-track">
      <div class="dv-kpi-fill" :style="{ width: Math.max(0, Math.min(100, Number(progress) || 0)) + '%' }"></div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  label: { type: String, required: true },
  value: { type: [Number, String], required: true },
  prefix: { type: String, default: '' },
  unit: { type: String, default: '' },
  delta: { type: String, default: '' },
  trend: { type: String, default: 'up' },
  progress: { type: Number, default: null },
});

const formattedValue = computed(() => {
  if (typeof props.value === 'number') {
    return props.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }
  return String(props.value);
});
</script>

<style scoped>
.dv-kpi {
  padding: 14px 16px;
  border-radius: 13px;
  background: var(--dv-bg-panel);
  border: 1px solid var(--dv-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dv-kpi-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.dv-kpi-label { font-size: 12px; color: var(--dv-text-sub); font-weight: 600; }
.dv-kpi-delta {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
}
.dv-kpi-delta.up { background: rgba(16, 185, 129, 0.16); color: #34d399; }
.dv-kpi-delta.down { background: rgba(244, 63, 94, 0.16); color: #fb7185; }
.dv-kpi-delta.flat { background: rgba(148, 163, 184, 0.16); color: var(--dv-text-sub); }
.dv-kpi-num-row { display: flex; align-items: baseline; gap: 5px; }
.dv-kpi-val {
  font-size: clamp(22px, 2vw, 30px);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}
.dv-kpi-unit { font-size: 12px; color: var(--dv-text-sub); font-weight: 600; }
.dv-kpi-track { height: 5px; border-radius: 999px; background: var(--dv-bg-elevated); overflow: hidden; }
.dv-kpi-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--dv-accent-2), var(--dv-accent), var(--dv-accent-3));
  transition: width 0.5s ease;
}
</style>
`,
  );

  // 4. EChartCard.vue — Responsive Apache ECharts Component
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'EChartCard.vue'),
    `<template>
  <div ref="chartEl" class="dv-echart" :style="{ height: height }"></div>
</template>

<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue';
import * as echarts from 'echarts';

const props = defineProps({
  option: { type: Object, required: true },
  height: { type: String, default: '260px' },
});

const emit = defineEmits(['chart-click']);
const chartEl = ref(null);
let instance = null;
let resizeObserver = null;

function renderChart() {
  if (!chartEl.value) return;
  if (!instance) {
    instance = echarts.init(chartEl.value);
    instance.on('click', (params) => emit('chart-click', params));
  }
  instance.setOption(props.option || {}, true);
}

onMounted(() => {
  renderChart();
  if (typeof ResizeObserver !== 'undefined' && chartEl.value) {
    resizeObserver = new ResizeObserver(() => {
      instance?.resize();
    });
    resizeObserver.observe(chartEl.value);
  }
  window.addEventListener('resize', handleResize);
});

function handleResize() {
  instance?.resize();
}

watch(
  () => props.option,
  () => renderChart(),
  { deep: true },
);

onUnmounted(() => {
  window.removeEventListener('resize', handleResize);
  resizeObserver?.disconnect();
  instance?.dispose();
  instance = null;
});
</script>

<style scoped>
.dv-echart {
  width: 100%;
  min-height: 180px;
}
</style>
`,
  );

  // 5. ChartPresets.js — 11 rich ECharts option factories
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'ChartPresets.js'),
    `import * as echarts from 'echarts';

export const DATAV_PALETTE = [
  '#38bdf8',
  '#818cf8',
  '#34d399',
  '#fbbf24',
  '#f472b6',
  '#22d3ee',
  '#a78bfa',
  '#fb7185',
];

const baseTooltip = {
  backgroundColor: 'rgba(15, 23, 42, 0.92)',
  borderColor: 'rgba(56, 189, 248, 0.35)',
  borderWidth: 1,
  textStyle: { color: '#f1f5f9', fontSize: 12 },
};

const baseAxisLabel = { color: '#94a3b8', fontSize: 11 };
const baseSplitLine = { lineStyle: { color: 'rgba(148, 163, 184, 0.14)', type: 'dashed' } };

/** 1. 柱状图 / 堆叠柱状图 / 横向条形图 */
export function createBarOption({ categories = [], series = [], values = [], horizontal = false, stacked = false, unit = '' }) {
  const normalizedSeries = series.length
    ? series
    : [{ name: '数值', data: values }];
  const catAxis = { type: 'category', data: categories, axisLabel: baseAxisLabel, axisLine: { lineStyle: { color: 'rgba(148,163,184,0.22)' } } };
  const valAxis = { type: 'value', name: unit, nameTextStyle: baseAxisLabel, axisLabel: baseAxisLabel, splitLine: baseSplitLine };
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: normalizedSeries.length > 1 ? { top: 0, textStyle: { color: '#94a3b8', fontSize: 11 } } : undefined,
    grid: { top: normalizedSeries.length > 1 ? 34 : 18, left: 12, right: 18, bottom: 8, containLabel: true },
    xAxis: horizontal ? valAxis : catAxis,
    yAxis: horizontal ? catAxis : valAxis,
    series: normalizedSeries.map((s, idx) => ({
      name: s.name,
      type: 'bar',
      stack: stacked ? 'total' : undefined,
      barMaxWidth: 26,
      data: s.data,
      itemStyle: {
        borderRadius: horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0],
        color: new echarts.graphic.LinearGradient(0, 0, horizontal ? 1 : 0, horizontal ? 0 : 1, [
          { offset: 0, color: DATAV_PALETTE[idx % DATAV_PALETTE.length] },
          { offset: 1, color: 'rgba(56, 189, 248, 0.28)' },
        ]),
      },
    })),
  };
}

/** 2. 折线图 / 渐变面积图 */
export function createLineOption({ categories = [], series = [], values = [], smooth = true, area = true, unit = '' }) {
  const normalizedSeries = series.length ? series : [{ name: '趋势', data: values }];
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'axis' },
    legend: normalizedSeries.length > 1 ? { top: 0, textStyle: { color: '#94a3b8', fontSize: 11 } } : undefined,
    grid: { top: normalizedSeries.length > 1 ? 34 : 18, left: 12, right: 18, bottom: 8, containLabel: true },
    xAxis: { type: 'category', boundaryGap: false, data: categories, axisLabel: baseAxisLabel, axisLine: { lineStyle: { color: 'rgba(148,163,184,0.22)' } } },
    yAxis: { type: 'value', name: unit, nameTextStyle: baseAxisLabel, axisLabel: baseAxisLabel, splitLine: baseSplitLine },
    series: normalizedSeries.map((s, idx) => {
      const color = DATAV_PALETTE[idx % DATAV_PALETTE.length];
      return {
        name: s.name,
        type: 'line',
        smooth,
        symbolSize: 6,
        lineStyle: { width: 2.5, color },
        areaStyle: area
          ? {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: color + '55' },
                { offset: 1, color: color + '04' },
              ]),
            }
          : undefined,
        data: s.data,
      };
    }),
  };
}

/** 3. 饼图 / 环形图 / 南丁格尔玫瑰图 */
export function createPieOption({ data = [], ring = true, rose = false, name = '占比分布' }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'item', formatter: '{b}: {c} ({d}%)' },
    legend: { bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { color: '#94a3b8', fontSize: 11 } },
    series: [
      {
        name,
        type: 'pie',
        radius: rose ? ['22%', '74%'] : ring ? ['46%', '72%'] : '70%',
        center: ['50%', '44%'],
        roseType: rose ? 'area' : undefined,
        itemStyle: { borderRadius: 6, borderColor: 'rgba(15, 23, 42, 0.7)', borderWidth: 2 },
        label: { color: '#cbd5e1', fontSize: 11, formatter: '{b} {d}%' },
        data,
      },
    ],
  };
}

/** 4. 雷达图 */
export function createRadarOption({ indicators = [], series = [] }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'item' },
    legend: { bottom: 0, textStyle: { color: '#94a3b8', fontSize: 11 } },
    radar: {
      center: ['50%', '45%'],
      radius: '64%',
      indicator: indicators,
      axisName: { color: '#94a3b8', fontSize: 11 },
      splitArea: { areaStyle: { color: ['rgba(56,189,248,0.03)', 'rgba(99,102,241,0.06)'] } },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.2)' } },
      axisLine: { lineStyle: { color: 'rgba(148,163,184,0.2)' } },
    },
    series: [
      {
        type: 'radar',
        data: series.map((s, idx) => ({
          name: s.name,
          value: s.value,
          areaStyle: { opacity: idx === 0 ? 0.28 : 0.12 },
          lineStyle: { width: 2 },
        })),
      },
    ],
  };
}

/** 5. 仪表盘 */
export function createGaugeOption({ value = 0, name = '综合达成率', min = 0, max = 100, unit = '%' }) {
  return {
    tooltip: { ...baseTooltip },
    series: [
      {
        type: 'gauge',
        min,
        max,
        startAngle: 210,
        endAngle: -30,
        progress: { show: true, width: 12, roundCap: true, itemStyle: { color: '#38bdf8' } },
        axisLine: { roundCap: true, lineStyle: { width: 12, color: [[1, 'rgba(148, 163, 184, 0.2)']] } },
        pointer: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        title: { offsetCenter: [0, '30%'], color: '#94a3b8', fontSize: 12 },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, '-4%'],
          fontSize: 28,
          fontWeight: 800,
          color: '#f8fafc',
          formatter: \`{value}\${unit}\`,
        },
        data: [{ value, name }],
      },
    ],
  };
}

/** 6. 漏斗图 */
export function createFunnelOption({ data = [], name = '转化漏斗' }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'item', formatter: '{b}: {c}' },
    series: [
      {
        name,
        type: 'funnel',
        left: '10%',
        top: 12,
        bottom: 12,
        width: '80%',
        sort: 'descending',
        gap: 4,
        label: { show: true, position: 'inside', color: '#fff', fontSize: 11 },
        itemStyle: { borderWidth: 0, borderRadius: 4 },
        data,
      },
    ],
  };
}

/** 7. 散点图 / 气泡图 */
export function createScatterOption({ series = [], xName = '', yName = '' }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'item' },
    legend: series.length > 1 ? { top: 0, textStyle: { color: '#94a3b8', fontSize: 11 } } : undefined,
    grid: { top: 30, left: 16, right: 24, bottom: 16, containLabel: true },
    xAxis: { type: 'value', name: xName, axisLabel: baseAxisLabel, splitLine: baseSplitLine },
    yAxis: { type: 'value', name: yName, axisLabel: baseAxisLabel, splitLine: baseSplitLine },
    series: series.map((s) => ({
      name: s.name,
      type: 'scatter',
      symbolSize: s.symbolSize || ((val) => (val[2] ? Math.max(8, Math.min(36, Math.sqrt(val[2]) * 2)) : 12)),
      data: s.data,
    })),
  };
}

/** 8. 热力图 */
export function createHeatmapOption({ xCategories = [], yCategories = [], data = [], min = 0, max = 100 }) {
  return {
    tooltip: { ...baseTooltip, position: 'top' },
    grid: { top: 14, left: 12, right: 16, bottom: 38, containLabel: true },
    xAxis: { type: 'category', data: xCategories, axisLabel: baseAxisLabel },
    yAxis: { type: 'category', data: yCategories, axisLabel: baseAxisLabel },
    visualMap: {
      min,
      max,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      textStyle: { color: '#94a3b8', fontSize: 10 },
      inRange: { color: ['#0f172a', '#1d4ed8', '#38bdf8', '#34d399', '#fbbf24'] },
    },
    series: [{ type: 'heatmap', data, label: { show: false } }],
  };
}

/** 9. 柱线双 Y 轴组合图 */
export function createComboOption({ categories = [], barSeries, lineSeries, leftUnit = '', rightUnit = '' }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'axis' },
    legend: { top: 0, textStyle: { color: '#94a3b8', fontSize: 11 } },
    grid: { top: 34, left: 12, right: 12, bottom: 8, containLabel: true },
    xAxis: { type: 'category', data: categories, axisLabel: baseAxisLabel },
    yAxis: [
      { type: 'value', name: leftUnit, axisLabel: baseAxisLabel, splitLine: baseSplitLine },
      { type: 'value', name: rightUnit, axisLabel: baseAxisLabel, splitLine: { show: false } },
    ],
    series: [
      { name: barSeries?.name || '数量', type: 'bar', barMaxWidth: 24, itemStyle: { borderRadius: [6, 6, 0, 0] }, data: barSeries?.data || [] },
      { name: lineSeries?.name || '比率', type: 'line', yAxisIndex: 1, smooth: true, lineStyle: { width: 2.5 }, data: lineSeries?.data || [] },
    ],
  };
}

/** 10. 矩形树图 */
export function createTreemapOption({ data = [], name = '结构分布' }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip },
    series: [
      {
        name,
        type: 'treemap',
        roam: false,
        breadcrumb: { show: false },
        label: { color: '#fff', fontSize: 12 },
        itemStyle: { borderColor: '#050a18', borderWidth: 2, borderRadius: 4 },
        data,
      },
    ],
  };
}

/** 11. 桑基图 */
export function createSankeyOption({ nodes = [], links = [] }) {
  return {
    color: DATAV_PALETTE,
    tooltip: { ...baseTooltip, trigger: 'item' },
    series: [
      {
        type: 'sankey',
        data: nodes,
        links,
        emphasis: { focus: 'adjacency' },
        label: { color: '#e2e8f0', fontSize: 11 },
        lineStyle: { color: 'gradient', curveness: 0.5, opacity: 0.45 },
      },
    ],
  };
}
`,
  );

  // 6. ScrollBoard.vue — Auto-scrolling DataV rank board
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'ScrollBoard.vue'),
    `<template>
  <div class="dv-board" @mouseenter="paused = true" @mouseleave="paused = false">
    <div class="dv-board-head">
      <span v-for="col in columns" :key="col.key" :style="{ flex: col.flex || 1 }">{{ col.label }}</span>
    </div>
    <div class="dv-board-body">
      <div v-for="(row, idx) in displayRows" :key="idx" class="dv-board-row">
        <span v-for="col in columns" :key="col.key" :style="{ flex: col.flex || 1 }" class="dv-board-cell">
          <span v-if="col.key === 'rank'" class="rank-pill" :class="'r-' + row[col.key]">{{ row[col.key] }}</span>
          <template v-else>{{ row[col.key] }}</template>
        </span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';

const props = defineProps({
  columns: {
    type: Array,
    default: () => [
      { key: 'rank', label: '排名', flex: 0.45 },
      { key: 'name', label: '名称', flex: 1.4 },
      { key: 'metric', label: '核心指标', flex: 1 },
      { key: 'growth', label: '环比', flex: 0.8 },
    ],
  },
  rows: { type: Array, default: () => [] },
  visibleCount: { type: Number, default: 6 },
  intervalMs: { type: Number, default: 2800 },
});

const offset = ref(0);
const paused = ref(false);
let timer = null;

const displayRows = computed(() => {
  const arr = props.rows || [];
  if (arr.length <= props.visibleCount) return arr;
  const out = [];
  for (let i = 0; i < props.visibleCount; i++) {
    out.push(arr[(offset.value + i) % arr.length]);
  }
  return out;
});

onMounted(() => {
  timer = window.setInterval(() => {
    if (!paused.value && (props.rows?.length || 0) > props.visibleCount) {
      offset.value = (offset.value + 1) % props.rows.length;
    }
  }, props.intervalMs);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.dv-board { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.dv-board-head {
  display: flex;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--dv-bg-elevated);
  color: var(--dv-text-sub);
  font-weight: 700;
}
.dv-board-body { display: flex; flex-direction: column; gap: 5px; }
.dv-board-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(148, 163, 184, 0.05);
  border: 1px solid transparent;
  transition: border-color 0.2s ease, background 0.2s ease;
}
.dv-board-row:hover { border-color: var(--dv-border); background: var(--dv-bg-elevated); }
.dv-board-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank-pill {
  display: inline-flex;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 11px;
  background: var(--dv-bg-elevated);
  color: var(--dv-text-sub);
}
.rank-pill.r-1 { background: rgba(251, 191, 36, 0.25); color: #fbbf24; }
.rank-pill.r-2 { background: rgba(56, 189, 248, 0.25); color: #38bdf8; }
.rank-pill.r-3 { background: rgba(52, 211, 153, 0.25); color: #34d399; }
</style>
`,
  );

  // 7. StatBarList.vue — Capsule ranking bars
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'StatBarList.vue'),
    `<template>
  <div class="dv-stat-list">
    <div v-for="(item, idx) in items" :key="idx" class="dv-stat-item">
      <div class="dv-stat-top">
        <span class="dv-stat-name">{{ item.name }}</span>
        <strong class="dv-stat-val">{{ item.displayValue ?? item.value }}</strong>
      </div>
      <div class="dv-stat-track">
        <div class="dv-stat-fill" :style="{ width: percentOf(item.value) + '%' }"></div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  items: { type: Array, default: () => [] },
});

const maxVal = computed(() => Math.max(1, ...props.items.map((i) => Number(i.value) || 0)));
function percentOf(v) {
  return Math.max(4, Math.min(100, Math.round(((Number(v) || 0) / maxVal.value) * 100)));
}
</script>

<style scoped>
.dv-stat-list { display: flex; flex-direction: column; gap: 11px; }
.dv-stat-top { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 5px; }
.dv-stat-name { color: var(--dv-text-sub); }
.dv-stat-track { height: 7px; border-radius: 999px; background: var(--dv-bg-elevated); overflow: hidden; }
.dv-stat-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6366f1, #38bdf8, #34d399);
}
</style>
`,
  );

  // 8. Barrel export index.js
  writeFile(
    path.join(paths.appDir, 'src', 'components', 'datav', 'index.js'),
    `export { default as ScreenShell } from './ScreenShell.vue';
export { default as PanelBox } from './PanelBox.vue';
export { default as KpiTicker } from './KpiTicker.vue';
export { default as EChartCard } from './EChartCard.vue';
export { default as ScrollBoard } from './ScrollBoard.vue';
export { default as StatBarList } from './StatBarList.vue';
export * from './ChartPresets.js';
`,
  );

  // 9. Rich Starter App.vue demonstrating Bar, Line, Pie/Rose, Radar, Gauge, KPI, ScrollBoard
  writeFile(
    path.join(paths.appDir, 'src', 'App.vue'),
    `<template>
  <ScreenShell
    :title="dataset.title || '${escapeHtml(displayName)}'"
    :subtitle="\`数据源：\${dataset.sourceName || 'dataset.json'} · 共 \${dataset.rowCount || 0} 条记录\`"
    badge="LOOM DATAV"
  >
    <!-- Top KPI Strip -->
    <div class="kpi-row">
      <KpiTicker
        v-for="(kpi, idx) in kpiList"
        :key="idx"
        :label="kpi.label"
        :value="kpi.value"
        :unit="kpi.unit"
        :delta="kpi.delta"
        :trend="kpi.trend"
        :progress="kpi.progress"
      />
    </div>

    <!-- Main 3-Column DataV Grid -->
    <div class="main-grid">
      <div class="col-stack">
        <PanelBox title="区域分布对比" subtitle="柱状图排行分析">
          <EChartCard :option="barOption" height="240px" />
        </PanelBox>
        <PanelBox title="多维能力雷达" subtitle="六维综合指标评估">
          <EChartCard :option="radarOption" height="250px" />
        </PanelBox>
      </div>

      <div class="col-stack">
        <PanelBox title="核心趋势走势" subtitle="折线面积对比分析">
          <EChartCard :option="lineOption" height="260px" />
        </PanelBox>
        <PanelBox title="核心明细排行" subtitle="实时轮播数据榜">
          <ScrollBoard :rows="dataset.rankingRows || []" :visible-count="6" />
        </PanelBox>
      </div>

      <div class="col-stack">
        <PanelBox title="结构占比玫瑰图" subtitle="品类贡献拆解">
          <EChartCard :option="pieOption" height="240px" />
        </PanelBox>
        <PanelBox title="目标达成仪表盘" subtitle="综合进度监控">
          <EChartCard :option="gaugeOption" height="250px" />
        </PanelBox>
      </div>
    </div>
  </ScreenShell>
</template>

<script setup>
import { computed } from 'vue';
import dataset from './data/dataset.json';
import {
  ScreenShell,
  PanelBox,
  KpiTicker,
  EChartCard,
  ScrollBoard,
  createBarOption,
  createLineOption,
  createPieOption,
  createRadarOption,
  createGaugeOption,
} from './components/datav';

const kpiList = computed(() => dataset.kpis || []);

const barOption = computed(() =>
  createBarOption({
    categories: dataset.regionBar?.categories || [],
    values: dataset.regionBar?.values || [],
    unit: '万',
  }),
);

const lineOption = computed(() =>
  createLineOption({
    categories: dataset.monthlyTrend?.categories || [],
    series: dataset.monthlyTrend?.series || [],
    area: true,
    unit: '万',
  }),
);

const pieOption = computed(() =>
  createPieOption({
    data: dataset.categoryPie || [],
    rose: true,
  }),
);

const radarOption = computed(() =>
  createRadarOption({
    indicators: dataset.capabilityRadar?.indicators || [],
    series: dataset.capabilityRadar?.series || [],
  }),
);

const gaugeOption = computed(() =>
  createGaugeOption({
    value: Number(dataset.completionRate ?? 92),
    name: '目标综合达成率',
    unit: '%',
  }),
);
</script>

<style scoped>
.kpi-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}
.main-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 14px;
  flex: 1;
}
.col-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
@media (max-width: 1120px) {
  .kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .main-grid { grid-template-columns: 1fr; }
}
</style>
`,
  );

  // 10. Immediate rich DataV preview dist/index.html before first Vite build
  const dsCols = Array.isArray(datasetJson.columns)
    ? (datasetJson.columns as Array<{ name?: string; type?: string }>)
    : [];
  const dsSourceName = String(datasetJson.sourceName || '默认示例数据');
  const dsSourceFormat = String(datasetJson.sourceFormat || 'json').toUpperCase();
  const dsRowCount = Number(datasetJson.rowCount || 0);
  const colTagsHtml = dsCols
    .slice(0, 12)
    .map((c) => `<span class="col-chip">${escapeHtml(String(c?.name || ''))} <em>${escapeHtml(String(c?.type || ''))}</em></span>`)
    .join('');

  writeFile(
    path.join(paths.distDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(displayName)} · 织机智造可视化大屏</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        background:
          radial-gradient(680px 360px at 14% 0%, rgba(56, 189, 248, 0.2), transparent 60%),
          radial-gradient(620px 360px at 88% 100%, rgba(99, 102, 241, 0.22), transparent 60%),
          #040814;
        color: #f1f5f9;
        font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
        padding: 20px;
      }
      .shell {
        max-width: 1120px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 12px;
        padding: 18px 22px;
        border-radius: 16px;
        background: linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(7, 13, 30, 0.96));
        border: 1px solid rgba(56, 189, 248, 0.34);
        box-shadow: 0 18px 46px rgba(2, 6, 23, 0.55);
      }
      .title-group h1 {
        margin: 6px 0 4px;
        font-size: 22px;
        color: #f8fafc;
      }
      .title-group p {
        margin: 0;
        font-size: 12.5px;
        color: #94a3b8;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
        background: rgba(56, 189, 248, 0.14);
        border: 1px solid rgba(56, 189, 248, 0.38);
        color: #7dd3fc;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #38bdf8;
        box-shadow: 0 0 10px #38bdf8;
        animation: pulse 1.4s ease-in-out infinite;
      }
      @keyframes pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.4; transform: scale(0.8); }
      }
      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
        gap: 12px;
      }
      .kpi {
        padding: 16px 18px;
        border-radius: 14px;
        background: rgba(15, 23, 42, 0.84);
        border: 1px solid rgba(56, 189, 248, 0.2);
      }
      .kpi-label { font-size: 11.5px; color: #94a3b8; margin-bottom: 6px; }
      .kpi-val { font-size: 18px; font-weight: 800; color: #38bdf8; word-break: break-all; }
      .kpi-sub { font-size: 11px; color: #64748b; margin-top: 4px; }
      .panel-grid {
        display: grid;
        grid-template-columns: 1.2fr 1fr;
        gap: 14px;
      }
      @media (max-width: 760px) { .panel-grid { grid-template-columns: 1fr; } }
      .panel {
        padding: 18px 20px;
        border-radius: 16px;
        background: rgba(15, 23, 42, 0.84);
        border: 1px solid rgba(148, 163, 184, 0.18);
      }
      .panel h2 { margin: 0 0 10px; font-size: 14px; color: #e2e8f0; }
      .desc { margin: 0; font-size: 13px; color: #cbd5e1; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
      .cols { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
      .col-chip {
        padding: 4px 9px;
        border-radius: 8px;
        font-size: 11.5px;
        background: rgba(30, 41, 59, 0.88);
        border: 1px solid rgba(148, 163, 184, 0.22);
        color: #e2e8f0;
      }
      .col-chip em { font-style: normal; color: #38bdf8; margin-left: 4px; font-size: 10.5px; }
      .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
      .step {
        padding: 10px 12px;
        border-radius: 12px;
        background: rgba(30, 41, 59, 0.62);
        border: 1px solid rgba(148, 163, 184, 0.16);
        font-size: 11.5px;
        color: #94a3b8;
      }
      .step strong { display: block; margin-bottom: 3px; font-size: 12.5px; color: #e2e8f0; }
      .step.done { border-color: rgba(16, 185, 129, 0.42); background: rgba(16, 185, 129, 0.12); }
      .step.done strong { color: #34d399; }
      .step.active { border-color: rgba(56, 189, 248, 0.48); background: rgba(56, 189, 248, 0.12); }
      .step.active strong { color: #38bdf8; }
    </style>
  </head>
  <body>
    <div class="shell">
      <header class="header">
        <div class="title-group">
          <span class="pill"><span class="dot"></span><span>可视化大屏基座已初始化 · AI 正在编排图表</span></span>
          <h1>${escapeHtml(displayName)}</h1>
          <p>LoomDataV Pro（Vue 3 + Apache ECharts 5）· 构建完成后此预览区将自动刷新为完整交互大屏</p>
        </div>
        <span class="pill">App ID: ${escapeHtml(input.appId)}</span>
      </header>

      <section class="kpi-grid">
        <div class="kpi">
          <div class="kpi-label">数据源</div>
          <div class="kpi-val" style="font-size: 15px;">${escapeHtml(dsSourceName)}</div>
          <div class="kpi-sub">格式：${escapeHtml(dsSourceFormat)}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">已接入数据行数</div>
          <div class="kpi-val">${dsRowCount}</div>
          <div class="kpi-sub">已同步至 data/dataset.json</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">识别字段数</div>
          <div class="kpi-val">${dsCols.length}</div>
          <div class="kpi-sub">维度与指标已自动分型</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">模板引擎</div>
          <div class="kpi-val" style="font-size: 15px;">${escapeHtml(templateName)}</div>
          <div class="kpi-sub">离线本地 ECharts 5 渲染</div>
        </div>
      </section>

      <section class="panel-grid">
        <div class="panel">
          <h2>大屏分析需求</h2>
          <p class="desc">${escapeHtml(prompt)}</p>
        </div>
        <div class="panel">
          <h2>已解析数据字段结构</h2>
          <div class="cols">${colTagsHtml || '<span class="col-chip">等待智能体写入数据集</span>'}</div>
        </div>
      </section>

      <section class="panel">
        <h2>大屏智造流水线</h2>
        <div class="steps">
          <div class="step done"><strong>1. 数据与基座就绪</strong>dataset.json 与组件库就位</div>
          <div class="step active"><strong>2. 图表编排开发中</strong>ECharts 多维视图编写</div>
          <div class="step"><strong>3. DataV 静态门禁</strong>8 项大屏工程规范校验</div>
          <div class="step"><strong>4. 自动构建刷新</strong>Vite 打包并热更新预览</div>
        </div>
      </section>
    </div>
  </body>
</html>
`,
  );

  return paths;
}
