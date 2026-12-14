import fs from 'node:fs';
import path from 'node:path';
import { ensureProjectSkeleton, type MiniprogramProjectPaths } from './storage.js';

export interface PromoTemplateInput {
  appId: string;
  name?: string;
  prompt?: string;
  notes?: string;
  templateName?: string;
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

function buildStarterStoryboard(displayName: string, prompt: string): Record<string, unknown> {
  return {
    title: displayName,
    brand: '织机智造 · LOOMCRAFT AI',
    tagline: prompt.slice(0, 88) || '一句话智造全栈产品，所见即交付',
    duration: 18,
    fps: 30,
    scenes: [
      {
        id: 'hero',
        type: 'hero',
        start: 0,
        end: 4.5,
        kicker: 'NEW LAUNCH · 织机智造',
        title: displayName,
        subtitle: prompt.slice(0, 100) || '全新一代 AI 智能体全栈创作与直链交付体验',
        pills: ['零部署直链', '实时可视化精修', '多端无缝体验'],
        caption: `${displayName} 正式亮相，以智能动效重塑产品表达`,
      },
      {
        id: 'highlights',
        type: 'highlights',
        start: 4.5,
        end: 9.5,
        kicker: '01 · 核心产品亮点',
        title: '三大硬核能力，一气呵成',
        cards: [
          { tag: '极速构建', title: '秒级沙箱打包', desc: '全局预热依赖池与增量校验门禁，创意几秒成真' },
          { tag: '直链发布', title: '扫码即开即用', desc: '无需配置服务器与域名，一键发布立得公网访问直链' },
          { tag: '持续演进', title: '点选可视化精修', desc: '在预览区点选任意组件原地微调，数据零丢失' },
        ],
        caption: '秒级构建、零部署直链与点选精修三大核心能力全面赋能',
      },
      {
        id: 'metrics',
        type: 'metrics',
        start: 9.5,
        end: 14.0,
        kicker: '02 · 实测效能跃升',
        title: '用数据见证智造加速度',
        metrics: [
          { label: '交付提速', value: '4.5x', note: '从周级压缩至分钟级' },
          { label: '构建响应', value: '< 1s', note: '共享依赖池毫秒级构建' },
          { label: '可用性保障', value: '99.9%', note: '8 项静态工程门禁护航' },
        ],
        caption: '4.5 倍交付提速、秒级增量构建与 8 项门禁护航',
      },
      {
        id: 'cta',
        type: 'cta',
        start: 14.0,
        end: 18.0,
        kicker: 'LOOMCRAFT AI · READY NOW',
        title: '经纬交织，智造万物',
        subtitle: `${displayName} · 立即开启你的 AI 智造之旅`,
        ctaLabel: '扫码体验 · 发布即直达',
        caption: '织机智造，从一句话到可运行、可迭代、可传播的完整作品',
      },
    ],
    poster: {
      badge: 'LOOMCRAFT AI · 新品发布',
      title: displayName,
      subtitle: prompt.slice(0, 96) || '对话即开发，发布即直达的全栈 AI 创作新体验',
      highlights: [
        { num: '01', title: '多模态智造引擎', desc: '小程序、小游戏、大屏、PPT、3D 展厅与宣传大片一站成型' },
        { num: '02', title: '零部署独立直链', desc: '一键发布自动生成专属链接与离线二维码，扫码即用' },
        { num: '03', title: '可视化点选精修', desc: '预览区所见即所得，点击任意元素即可精准热改' },
      ],
      stats: [
        { value: '4.5x', label: '交付效率' },
        { value: '<1s', label: '增量构建' },
        { value: '100%', label: '直链直达' },
      ],
      footerNote: '由 织机智造 LoomMotion 动效引擎自动生成',
    },
  };
}

export function initializePromoTemplate(input: PromoTemplateInput): MiniprogramProjectPaths {
  const paths = ensureProjectSkeleton(input.appId);
  const displayName = (input.name || input.appId).trim();
  const prompt = (input.prompt || '动态宣传视频与营销海报').trim();
  const notes = (input.notes || '无').trim();
  const templateName = input.templateName || 'loom-motion';
  const apiPrefix = `/api/promo/${input.appId}`;

  const starterStoryboard = buildStarterStoryboard(displayName, prompt);
  const serializedStoryboard = JSON.stringify(starterStoryboard, null, 2);

  writeFile(
    paths.readmePath,
    `# ${displayName}（AI 动态宣传视频 / 营销海报）

由「织机智造 AI 智能体创作平台」LoomMotion 引擎初始化的程序化动效宣传项目。

## 项目信息
- App ID: \`${input.appId}\`
- 类型: 动态宣传视频 / 海报（Promo）
- 模板基座: \`${templateName}\`（确定性时间轴 \`window.__renderAt(t)\` + 16:9 视频 + 9:16 海报 + 服务端 1080p MP4/PNG 导出）
- 公开访问路径: \`/promo/${input.appId}/\`
- 渲染导出接口: \`POST ${apiPrefix}/render-video\`（异步任务：立刻返回 202 + \`job_id\`，用 \`GET ${apiPrefix}/render-jobs/<job_id>\` 轮询，\`jobId=current\` 查在跑的任务）、\`POST ${apiPrefix}/render-poster\`（单帧，同步返回）

## 宣传需求
${prompt}

## 备注
${notes}
`,
  );

  writeFile(
    path.join(paths.docsDir, 'requirement.md'),
    `# 动态宣传视频与营销海报设计说明：${displayName}\n\n## 核心需求\n${prompt}\n\n## 基座规范\n- 分镜脚本与海报文案位于 \`app/src/data/storyboard.json\` 与 \`data/storyboard.json\`\n- 暴露确定性渲染时钟 \`window.__renderAt(t)\`、\`window.__setPromoMode('video'|'poster')\` 与 \`window.__promoMeta\`\n- 支持网页端实时播放/进度拖拽，并支持调用平台渲染接口一键导出 1080p MP4 视频与 1080×1920 高清 PNG 海报\n`,
  );

  writeFile(path.join(paths.dataDir, 'storyboard.json'), serializedStoryboard);
  writeFile(path.join(paths.appDir, 'src', 'data', 'storyboard.json'), serializedStoryboard);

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
  const reqPath = req.path || '/';
  if (reqPath === '/health') {
    return { status: 200, body: { ok: true, kind: 'promo', appId: ctx.appId } };
  }
  if (reqPath === '/storyboard' && req.method === 'GET') {
    const filePath = path.join(ctx.dataDir, 'storyboard.json');
    if (fs.existsSync(filePath)) {
      return { status: 200, body: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
    return { status: 404, body: { error: 'storyboard.json not found' } };
  }
  return { status: 404, body: { error: 'Not found', path: reqPath } };
}
`,
  );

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
    <title>${escapeHtml(displayName)} · 织机智造宣传视频与海报</title>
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

createApp(App).mount('#app');
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'App.vue'),
    `<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import storyboardData from './data/storyboard.json';

const API_PREFIX = '${apiPrefix}';
const params = new URLSearchParams(window.location.search);
const isExportMode = params.get('export') === '1';

const board = ref(storyboardData);
const mode = ref(params.get('mode') === 'poster' ? 'poster' : 'video');
const currentTime = ref(0);
const playing = ref(!isExportMode);
const exportingVideo = ref(false);
const exportingPoster = ref(false);
const exportStatus = ref('');
const exportDownloadUrl = ref('');
const exportDownloadName = ref('');
const canManageRenders = ref(false);
const renderedAssets = ref({ video: null, poster: null });
const rendersLoaded = ref(false);
const bgCanvasRef = ref(null);
const stageCenterRef = ref(null);
const stageScale = ref(1);
const isFullscreen = ref(false);
const hudVisible = ref(true);

let rafId = 0;
let lastFrameTs = 0;
let stageObserver = null;
let hudHideTimer = null;

function updateStageScale() {
  if (isExportMode) {
    stageScale.value = 1;
    return;
  }
  const el = stageCenterRef.value;
  if (!el) return;
  const padX = isFullscreen.value ? 0 : 24;
  const padY = isFullscreen.value ? 0 : 18;
  const availW = Math.max(320, el.clientWidth - padX);
  const availH = Math.max(180, el.clientHeight - padY);
  const baseW = mode.value === 'poster' ? 540 : 1280;
  const baseH = mode.value === 'poster' ? 960 : 720;
  stageScale.value = Number(Math.max(0.25, Math.min(availW / baseW, availH / baseH)).toFixed(4));
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function handleFullscreenChange() {
  isFullscreen.value = Boolean(document.fullscreenElement);
  hudVisible.value = !isFullscreen.value;
  if (hudHideTimer) clearTimeout(hudHideTimer);
  requestAnimationFrame(() => updateStageScale());
}

function onStageMouseMove() {
  if (!isFullscreen.value) return;
  hudVisible.value = true;
  if (hudHideTimer) clearTimeout(hudHideTimer);
  hudHideTimer = window.setTimeout(() => {
    if (isFullscreen.value) hudVisible.value = false;
  }, 2200);
}

function onKeyDown(e) {
  if (isExportMode) return;
  if (e.key === 'f' || e.key === 'F') {
    toggleFullscreen();
  } else if (e.key === ' ' && mode.value === 'video') {
    e.preventDefault();
    togglePlay();
  }
}

const duration = computed(() => Number(board.value?.duration || 18));
const scenes = computed(() => Array.isArray(board.value?.scenes) ? board.value.scenes : []);
const poster = computed(() => board.value?.poster || {});

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const easeOutCubic = (x) => 1 - Math.pow(1 - clamp(x), 3);
const seg = (t, t0, t1) => clamp((t - t0) / Math.max(0.001, t1 - t0));

const activeScene = computed(() => {
  const t = currentTime.value;
  return scenes.value.find((s) => t >= s.start && t < s.end) || scenes.value[scenes.value.length - 1] || {};
});

const sceneLocalTime = computed(() => Math.max(0, currentTime.value - Number(activeScene.value?.start || 0)));
const sceneEnvelope = computed(() => {
  const s = activeScene.value;
  if (!s) return 1;
  const fin = easeOutCubic(seg(currentTime.value, s.start, s.start + 0.45));
  const fout = easeOutCubic(seg(s.end - currentTime.value, 0, 0.4));
  return Math.min(fin, fout);
});

function drawBackground(t) {
  const canvas = bgCanvasRef.value;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Moving aurora orbs
  const x1 = w * 0.25 + Math.sin(t * 0.4) * w * 0.1;
  const y1 = h * 0.28 + Math.cos(t * 0.32) * h * 0.08;
  const g1 = ctx.createRadialGradient(x1, y1, 20, x1, y1, w * 0.42);
  g1.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
  g1.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, w, h);

  const x2 = w * 0.78 + Math.cos(t * 0.36) * w * 0.1;
  const y2 = h * 0.72 + Math.sin(t * 0.28) * h * 0.08;
  const g2 = ctx.createRadialGradient(x2, y2, 20, x2, y2, w * 0.45);
  g2.addColorStop(0, 'rgba(99, 102, 241, 0.24)');
  g2.addColorStop(1, 'rgba(99, 102, 241, 0)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, w, h);

  // Woven silk curves
  for (let l = 0; l < 4; l++) {
    ctx.beginPath();
    const baseY = h * (0.22 + l * 0.2);
    for (let x = 0; x <= w; x += 28) {
      const y = baseY + Math.sin(x * 0.003 + t * (0.8 + l * 0.15) + l) * (22 + l * 6);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = l % 2 === 0 ? 'rgba(56,189,248,0.12)' : 'rgba(129,140,248,0.10)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

function renderAt(t) {
  currentTime.value = clamp(Number(t) || 0, 0, duration.value);
  drawBackground(currentTime.value);
}

function togglePlay() {
  if (currentTime.value >= duration.value - 0.05) {
    currentTime.value = 0;
  }
  playing.value = !playing.value;
  lastFrameTs = performance.now();
}

function jumpToScene(s) {
  renderAt(s.start + 0.05);
}

function formatSize(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

async function fetchRenderedAssets() {
  if (isExportMode) return;
  try {
    const res = await fetch(API_PREFIX + '/renders', { credentials: 'include' });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.code === 0 && json.data) {
      canManageRenders.value = Boolean(json.data.can_manage);
      renderedAssets.value = {
        video: json.data.video || null,
        poster: json.data.poster || null,
      };
    }
  } catch {
    // ignore
  } finally {
    rendersLoaded.value = true;
  }
}

async function triggerRender(kind) {
  if (!canManageRenders.value) return;
  const isVideo = kind === 'video';
  if (isVideo) exportingVideo.value = true;
  else exportingPoster.value = true;
  exportStatus.value = isVideo ? '正在服务端渲染 1080p MP4 视频...' : '正在渲染高清海报 PNG...';
  exportDownloadUrl.value = '';
  try {
    const endpoint = isVideo ? '/render-video' : '/render-poster';
    const res = await fetch(API_PREFIX + endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: isVideo ? 'video' : 'poster',
        timestamp: currentTime.value,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.code !== 0) {
      throw new Error(json.error || '渲染失败');
    }
    const data = json.data || {};
    if (isVideo) {
      // 视频渲染是后台任务：POST 立刻返回 job_id，此时还没有任何成品可下载。
      // 跟着轮询到真正结束，再重新拉一次成品清单拿 download_url。
      exportStatus.value = renderProgressText(data);
      await waitForRenderJob(data.job_id);
      await fetchRenderedAssets();
      const saved = renderedAssets.value.video;
      exportDownloadUrl.value = (saved && (saved.download_url || saved.url)) || '';
      exportDownloadName.value = (saved && saved.file_name) || 'promo.mp4';
      exportStatus.value = '1080p MP4 已渲染并保存至项目成品库（覆盖旧版本）！';
    } else {
      renderedAssets.value = {
        ...renderedAssets.value,
        poster: data,
      };
      exportDownloadUrl.value = data.download_url || data.url || '';
      exportDownloadName.value = data.file_name || 'poster.png';
      exportStatus.value = '高清海报 PNG 已渲染并保存至项目成品库（覆盖旧版本）！';
    }
  } catch (err) {
    exportStatus.value = '渲染失败：' + (err?.message || String(err));
  } finally {
    exportingVideo.value = false;
    exportingPoster.value = false;
  }
}

function authDownloadUrl(url) {
  // 下载走的是浏览器原生 <a>，带不上 fetch 的凭据链；收不到 Cookie 时会拿到 401 的
  // JSON 而不是视频。这里把 web 控制台存在同源 localStorage 里的 token 附到 URL 上，
  // 服务端日志已对 _token 做了脱敏。
  if (!url) return url;
  try {
    const token = localStorage.getItem('loomcraft_web_token') || '';
    if (!token) return url;
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + '_token=' + encodeURIComponent(token);
  } catch (e) {
    return url;
  }
}

function renderProgressText(job) {
  if (!job) return '正在渲染...';
  if (job.status === 'queued') {
    return job.queue_position > 0
      ? '排队中（前面还有 ' + job.queue_position + ' 个渲染任务）...'
      : '排队中，马上开始...';
  }
  if (job.stage === 'encode') return '逐帧渲染已完成（' + job.total_frames + ' 帧），正在编码 MP4...';
  if (job.stage === 'prepare') return '正在启动无头 Chrome 并载入分镜（共 ' + job.total_frames + ' 帧）...';
  const pct = Math.round(Number(job.percent || 0) * 100);
  const eta = typeof job.eta_sec === 'number' ? '，预计还需 ' + job.eta_sec + ' 秒' : '';
  return '正在逐帧渲染 ' + job.done_frames + '/' + job.total_frames + ' 帧（' + pct + '%）' + eta + '...';
}

async function waitForRenderJob(jobId) {
  if (!jobId) throw new Error('服务端未返回渲染任务编号');
  const startedAt = Date.now();
  const timeoutMs = 15 * 60 * 1000;
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await fetch(API_PREFIX + '/render-jobs/' + encodeURIComponent(jobId), {
      credentials: 'include',
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.code !== 0) {
      throw new Error(json.error || '读取渲染进度失败');
    }
    const job = json.data || {};
    if (job.status === 'succeeded') return job;
    if (job.status === 'failed') throw new Error(job.error || '服务端渲染失败');
    exportStatus.value = renderProgressText(job);
  }
  throw new Error('渲染耗时超过 15 分钟，请稍后在成品库里确认结果');
}

onMounted(() => {
  // Expose deterministic frame clock for Headless Chrome CDP exporter
  window.__promoMeta = {
    duration: duration.value,
    fps: Number(board.value?.fps || 30),
    title: board.value?.title || 'LoomMotion',
  };
  window.__setPromoMode = (m) => {
    mode.value = m === 'poster' ? 'poster' : 'video';
    requestAnimationFrame(() => {
      updateStageScale();
      drawBackground(currentTime.value);
    });
  };
  window.__renderAt = (t) => {
    playing.value = false;
    renderAt(t);
  };
  window.__stageReady = true;

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', updateStageScale);
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  if (typeof ResizeObserver !== 'undefined' && stageCenterRef.value) {
    stageObserver = new ResizeObserver(() => updateStageScale());
    stageObserver.observe(stageCenterRef.value);
  }
  updateStageScale();
  drawBackground(0);
  if (!isExportMode) {
    void fetchRenderedAssets();
    lastFrameTs = performance.now();
    const loop = (now) => {
      rafId = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
      lastFrameTs = now;
      if (playing.value && mode.value === 'video') {
        const next = currentTime.value + dt;
        renderAt(next >= duration.value ? 0 : next);
      } else {
        drawBackground(currentTime.value);
      }
    };
    rafId = requestAnimationFrame(loop);
  }
});

onUnmounted(() => {
  cancelAnimationFrame(rafId);
  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('resize', updateStageScale);
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
  stageObserver?.disconnect();
  if (hudHideTimer) clearTimeout(hudHideTimer);
});
</script>

<template>
  <div
    class="promo-root"
    :class="{ 'export-clean': isExportMode, 'is-fullscreen': isFullscreen, 'hud-hidden': isFullscreen && !hudVisible }"
    @mousemove="onStageMouseMove"
  >
    <!-- Interactive Studio Toolbar (hidden automatically during ?export=1 rendering) -->
    <header v-if="!isExportMode" class="promo-bar">
      <div class="bar-left">
        <span class="bar-pill">LOOMMOTION</span>
        <strong>{{ board.title }}</strong>
        <div class="mode-switch">
          <button :class="{ active: mode === 'video' }" @click="mode = 'video'; updateStageScale()">16:9 动态视频</button>
          <button :class="{ active: mode === 'poster' }" @click="mode = 'poster'; updateStageScale()">9:16 营销海报</button>
        </div>
      </div>
      <div class="bar-right">
        <template v-if="canManageRenders">
          <a
            v-if="renderedAssets.poster"
            :href="authDownloadUrl(renderedAssets.poster.download_url)"
            :download="renderedAssets.poster.file_name"
            class="act-btn ready-dl"
            :title="'下载已保存的高清海报（' + formatSize(renderedAssets.poster.file_size) + '）'"
          >
            下载海报 PNG
          </a>
          <button class="act-btn" :disabled="exportingPoster || exportingVideo" @click="triggerRender('poster')">
            {{ exportingPoster ? '渲染海报中...' : (renderedAssets.poster ? '重新渲染海报' : '渲染高清海报') }}
          </button>
          <a
            v-if="renderedAssets.video"
            :href="authDownloadUrl(renderedAssets.video.download_url)"
            :download="renderedAssets.video.file_name"
            class="act-btn ready-dl"
            :title="'下载已保存的 1080p 视频（' + formatSize(renderedAssets.video.file_size) + '）'"
          >
            下载 1080p MP4
          </a>
          <button class="act-btn primary" :disabled="exportingVideo || exportingPoster" @click="triggerRender('video')">
            {{ exportingVideo ? '渲染 MP4 中...' : (renderedAssets.video ? '重新渲染 MP4' : '渲染 1080p MP4') }}
          </button>
        </template>
        <template v-else-if="rendersLoaded">
          <a
            v-if="renderedAssets.poster"
            :href="authDownloadUrl(renderedAssets.poster.download_url)"
            :download="renderedAssets.poster.file_name"
            class="act-btn ready-dl"
            :title="'下载作者已渲染好的高清海报（' + formatSize(renderedAssets.poster.file_size) + '）'"
          >
            下载高清海报 PNG
          </a>
          <a
            v-if="renderedAssets.video"
            :href="authDownloadUrl(renderedAssets.video.download_url)"
            :download="renderedAssets.video.file_name"
            class="act-btn primary"
            :title="'下载作者已渲染好的 1080p MP4（' + formatSize(renderedAssets.video.file_size) + '）'"
          >
            下载 1080p MP4
          </a>
          <span v-if="!renderedAssets.poster && !renderedAssets.video" class="visitor-hint">
            作者暂未导出下载成品
          </span>
        </template>
        <button class="act-btn" @click="toggleFullscreen" title="全屏预览 (F)">
          {{ isFullscreen ? '退出全屏' : '全屏' }}
        </button>
      </div>
    </header>

    <div v-if="!isExportMode && exportStatus" class="export-banner">
      <span>{{ exportStatus }}</span>
      <a v-if="exportDownloadUrl" :href="authDownloadUrl(exportDownloadUrl)" :download="exportDownloadName" target="_blank" rel="noopener" class="dl-link">
        立即下载 {{ exportDownloadName }}
      </a>
    </div>

    <!-- Main Stage -->
    <main ref="stageCenterRef" class="stage-center">
      <div
        class="stage-scaler"
        :class="mode === 'poster' ? 'is-poster' : 'is-video'"
        :style="isExportMode ? undefined : { transform: 'scale(' + stageScale + ')' }"
      >
      <!-- 16:9 Video Canvas -->
      <div v-if="mode === 'video'" class="video-stage">
        <canvas ref="bgCanvasRef" class="stage-bg-canvas" width="1280" height="720"></canvas>

        <div class="stage-hud-top">
          <span class="hud-kicker">{{ activeScene.kicker }}</span>
          <span class="hud-brand">{{ board.brand }}</span>
        </div>

        <div class="scene-body" :style="{ opacity: sceneEnvelope, transform: 'translateY(' + ((1 - sceneEnvelope) * 18) + 'px)' }">
          <!-- Hero / CTA Scene -->
          <div v-if="activeScene.type === 'hero' || activeScene.type === 'cta'" class="hero-box">
            <h1 class="stage-h1">{{ activeScene.title }}</h1>
            <p class="stage-sub">{{ activeScene.subtitle }}</p>
            <div v-if="activeScene.pills?.length" class="pill-row">
              <span v-for="(p, i) in activeScene.pills" :key="p" class="glow-pill" :style="{ opacity: easeOutCubic(seg(sceneLocalTime, 0.5 + i * 0.2, 1.0 + i * 0.2)) }">
                {{ p }}
              </span>
            </div>
            <div v-if="activeScene.ctaLabel" class="cta-pill">{{ activeScene.ctaLabel }}</div>
          </div>

          <!-- Highlights 3-Card Scene -->
          <div v-else-if="activeScene.type === 'highlights'" class="cards-scene">
            <h2 class="stage-h2">{{ activeScene.title }}</h2>
            <div class="card-grid-3">
              <div
                v-for="(c, i) in activeScene.cards || []"
                :key="i"
                class="motion-card"
                :style="{
                  opacity: easeOutCubic(seg(sceneLocalTime, 0.2 + i * 0.25, 0.75 + i * 0.25)),
                  transform: 'translateY(' + ((1 - easeOutCubic(seg(sceneLocalTime, 0.2 + i * 0.25, 0.75 + i * 0.25))) * 28) + 'px)',
                }"
              >
                <span class="mc-tag">{{ c.tag }}</span>
                <h3>{{ c.title }}</h3>
                <p>{{ c.desc }}</p>
              </div>
            </div>
          </div>

          <!-- Metrics Scene -->
          <div v-else-if="activeScene.type === 'metrics'" class="cards-scene">
            <h2 class="stage-h2">{{ activeScene.title }}</h2>
            <div class="card-grid-3">
              <div
                v-for="(m, i) in activeScene.metrics || []"
                :key="i"
                class="motion-card metric-card"
                :style="{
                  opacity: easeOutCubic(seg(sceneLocalTime, 0.2 + i * 0.25, 0.75 + i * 0.25)),
                  transform: 'scale(' + (0.9 + 0.1 * easeOutCubic(seg(sceneLocalTime, 0.2 + i * 0.25, 0.75 + i * 0.25))) + ')',
                }"
              >
                <div class="metric-label">{{ m.label }}</div>
                <div class="metric-value">{{ m.value }}</div>
                <div class="metric-note">{{ m.note }}</div>
              </div>
            </div>
          </div>
        </div>

        <!-- Lower-Third Caption -->
        <div v-if="activeScene.caption" class="stage-caption" :style="{ opacity: sceneEnvelope }">
          <span class="cap-bar"></span>
          <span>{{ activeScene.caption }}</span>
        </div>

        <div class="stage-progress" :style="{ width: ((currentTime / Math.max(1, duration)) * 100) + '%' }"></div>
      </div>

      <!-- 9:16 Marketing Poster Stage -->
      <div v-else class="poster-stage">
        <canvas ref="bgCanvasRef" class="stage-bg-canvas" width="720" height="1280"></canvas>
        <div class="poster-inner">
          <div class="poster-badge">{{ poster.badge || board.brand }}</div>
          <h1 class="poster-title">{{ poster.title || board.title }}</h1>
          <p class="poster-sub">{{ poster.subtitle || board.tagline }}</p>

          <div class="poster-stats">
            <div v-for="(st, i) in poster.stats || []" :key="i" class="p-stat">
              <div class="p-stat-val">{{ st.value }}</div>
              <div class="p-stat-lbl">{{ st.label }}</div>
            </div>
          </div>

          <div class="poster-list">
            <div v-for="(h, i) in poster.highlights || []" :key="i" class="p-item">
              <span class="p-num">{{ h.num }}</span>
              <div>
                <div class="p-item-title">{{ h.title }}</div>
                <div class="p-item-desc">{{ h.desc }}</div>
              </div>
            </div>
          </div>

          <div class="poster-foot">{{ poster.footerNote || board.brand }}</div>
        </div>
      </div>
      </div>
    </main>

    <!-- Interactive Timeline Scrubber -->
    <footer v-if="!isExportMode && mode === 'video'" class="promo-controls">
      <button class="act-btn primary" @click="togglePlay">{{ playing ? '暂停' : '播放' }}</button>
      <input
        type="range"
        min="0"
        :max="duration"
        step="0.05"
        :value="currentTime"
        class="scrubber"
        @input="renderAt(Number($event.target.value))"
      />
      <span class="time-code">{{ currentTime.toFixed(1) }}s / {{ duration.toFixed(1) }}s</span>
      <div class="scene-pills">
        <button
          v-for="s in scenes"
          :key="s.id"
          class="scene-jump"
          :class="{ active: activeScene.id === s.id }"
          @click="jumpToScene(s)"
        >
          {{ s.kicker?.split('·')[0]?.trim() || s.id }}
        </button>
      </div>
    </footer>
  </div>
</template>

<style>
* { box-sizing: border-box; }
html, body, #app { margin: 0; padding: 0; width: 100%; height: 100%; background: #040814; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
.promo-root { position: relative; display: flex; flex-direction: column; width: 100%; height: 100%; overflow: hidden; }
.promo-root.export-clean .stage-center { padding: 0; }
.promo-root.export-clean .stage-scaler { width: 100vw; height: 100vh; transform: none !important; }
.promo-root.export-clean .video-stage, .promo-root.export-clean .poster-stage { width: 100vw; height: 100vh; max-width: none; max-height: none; border-radius: 0; border: none; box-shadow: none; }
.promo-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 16px; background: rgba(7,14,32,0.88); backdrop-filter: blur(12px); border-bottom: 1px solid rgba(148,163,184,0.2); flex-wrap: wrap; z-index: 30; transition: opacity 0.25s ease, transform 0.25s ease; }
.promo-root.is-fullscreen .stage-center { position: fixed; inset: 0; padding: 0; }
.promo-root.is-fullscreen .video-stage, .promo-root.is-fullscreen .poster-stage { border-radius: 0; border: none; box-shadow: none; }
.promo-root.is-fullscreen .promo-bar { position: fixed; top: 0; left: 0; right: 0; }
.promo-root.is-fullscreen .promo-controls { position: fixed; bottom: 0; left: 0; right: 0; z-index: 30; }
.promo-root.hud-hidden .promo-bar { opacity: 0; transform: translateY(-100%); pointer-events: none; }
.promo-root.hud-hidden .promo-controls { opacity: 0; transform: translateY(100%); pointer-events: none; }
.bar-left, .bar-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.bar-left strong { font-size: 13px; }
.bar-pill { padding: 2px 9px; border-radius: 999px; background: rgba(56,189,248,0.18); color: #38bdf8; font-size: 11px; font-weight: 800; }
.mode-switch { display: inline-flex; padding: 3px; border-radius: 9px; background: rgba(15,23,42,0.9); border: 1px solid rgba(148,163,184,0.22); }
.mode-switch button { border: none; background: transparent; color: #94a3b8; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; }
.mode-switch button.active { background: linear-gradient(135deg, #4f46e5, #0284c7); color: #fff; }
.act-btn { display: inline-flex; align-items: center; padding: 6px 13px; border-radius: 8px; border: 1px solid rgba(148,163,184,0.3); background: rgba(15,23,42,0.78); color: #f8fafc; font-size: 12px; font-weight: 700; cursor: pointer; text-decoration: none; }
.act-btn.primary { border-color: transparent; background: linear-gradient(135deg, #4f46e5, #0284c7); }
.act-btn.ready-dl { border-color: rgba(16,185,129,0.5); background: rgba(16,185,129,0.18); color: #6ee7b7; }
.act-btn:disabled { opacity: 0.5; cursor: wait; }
.visitor-hint { font-size: 11.5px; color: #94a3b8; padding: 4px 10px; border-radius: 999px; background: rgba(15,23,42,0.7); border: 1px solid rgba(148,163,184,0.2); }
.export-banner { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 8px 16px; background: rgba(14,165,233,0.14); border-bottom: 1px solid rgba(56,189,248,0.35); font-size: 12.5px; color: #e0f2fe; z-index: 28; }
.dl-link { padding: 4px 12px; border-radius: 999px; background: #10b981; color: #fff; text-decoration: none; font-weight: 700; font-size: 12px; }
.stage-center { flex: 1; position: relative; display: flex; align-items: center; justify-content: center; padding: 10px 14px; min-height: 0; overflow: hidden; }
.stage-scaler { flex-shrink: 0; transform-origin: center center; will-change: transform; }
.stage-scaler.is-video { width: 1280px; height: 720px; }
.stage-scaler.is-poster { width: 540px; height: 960px; }
.video-stage { position: relative; width: 100%; height: 100%; border-radius: 20px; overflow: hidden; background: #050a18; border: 1px solid rgba(56,189,248,0.34); box-shadow: 0 28px 70px rgba(0,0,0,0.65); display: flex; flex-direction: column; justify-content: center; padding: 52px 64px; }
.poster-stage { position: relative; width: 100%; height: 100%; border-radius: 22px; overflow: hidden; background: #050a18; border: 1px solid rgba(56,189,248,0.38); box-shadow: 0 28px 70px rgba(0,0,0,0.65); }
.stage-bg-canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.stage-hud-top { position: absolute; left: 32px; right: 32px; top: 22px; display: flex; justify-content: space-between; align-items: center; z-index: 5; }
.hud-kicker { padding: 4px 12px; border-radius: 999px; background: rgba(7,14,32,0.82); border: 1px solid rgba(56,189,248,0.42); color: #38bdf8; font-size: 12px; font-weight: 800; letter-spacing: 1.2px; }
.hud-brand { font-size: 12px; font-weight: 800; color: #94a3b8; letter-spacing: 1.5px; }
.scene-body { position: relative; z-index: 5; width: 100%; }
.hero-box { text-align: center; max-width: 820px; margin: 0 auto; }
.stage-h1 { margin: 0 0 16px; font-size: clamp(32px, 4.8vw, 64px); font-weight: 900; background: linear-gradient(135deg, #fff 10%, #bae6fd 55%, #c4b5fd 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
.stage-h2 { margin: 0 0 24px; font-size: clamp(24px, 3vw, 40px); font-weight: 800; text-align: center; }
.stage-sub { margin: 0 0 26px; font-size: clamp(15px, 1.6vw, 22px); color: #cbd5e1; line-height: 1.6; }
.pill-row { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
.glow-pill { padding: 8px 18px; border-radius: 999px; background: rgba(15,23,42,0.82); border: 1px solid rgba(129,140,248,0.5); font-size: 14px; font-weight: 700; color: #e0f2fe; }
.cta-pill { display: inline-block; margin-top: 8px; padding: 12px 30px; border-radius: 999px; background: linear-gradient(135deg, #4f46e5, #06b6d4); font-size: 17px; font-weight: 800; box-shadow: 0 12px 36px rgba(56,189,248,0.38); }
.card-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
.motion-card { padding: 24px 20px; border-radius: 18px; background: rgba(12,21,44,0.86); border: 1px solid rgba(56,189,248,0.32); backdrop-filter: blur(12px); }
.mc-tag { display: inline-block; padding: 3px 10px; border-radius: 999px; background: rgba(56,189,248,0.18); color: #38bdf8; font-size: 11px; font-weight: 800; margin-bottom: 10px; }
.motion-card h3 { margin: 0 0 8px; font-size: 19px; }
.motion-card p { margin: 0; font-size: 13.5px; color: #94a3b8; line-height: 1.6; }
.metric-card { text-align: center; }
.metric-label { font-size: 13px; color: #94a3b8; }
.metric-value { font-size: clamp(32px, 4vw, 52px); font-weight: 900; color: #38bdf8; margin: 10px 0; }
.metric-note { font-size: 12.5px; color: #6ee7b7; }
.stage-caption { position: absolute; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 6; display: inline-flex; align-items: center; gap: 10px; padding: 8px 20px; border-radius: 12px; background: rgba(4,9,22,0.88); border: 1px solid rgba(129,140,248,0.4); font-size: 14px; font-weight: 600; white-space: nowrap; max-width: 90%; overflow: hidden; text-overflow: ellipsis; }
.cap-bar { width: 4px; height: 16px; border-radius: 4px; background: linear-gradient(180deg, #38bdf8, #818cf8); flex-shrink: 0; }
.stage-progress { position: absolute; left: 0; bottom: 0; height: 4px; background: linear-gradient(90deg, #38bdf8, #6366f1, #a855f7); z-index: 10; }
.poster-inner { position: relative; z-index: 5; height: 100%; padding: 36px 28px 26px; display: flex; flex-direction: column; gap: 18px; }
.poster-badge { align-self: flex-start; padding: 5px 14px; border-radius: 999px; background: rgba(56,189,248,0.18); border: 1px solid rgba(56,189,248,0.45); color: #7dd3fc; font-size: 12px; font-weight: 800; letter-spacing: 1px; }
.poster-title { margin: 0; font-size: 32px; font-weight: 900; line-height: 1.2; background: linear-gradient(135deg, #fff, #7dd3fc); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
.poster-sub { margin: 0; font-size: 14px; color: #cbd5e1; line-height: 1.6; }
.poster-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.p-stat { padding: 12px 8px; border-radius: 14px; background: rgba(15,23,42,0.8); border: 1px solid rgba(56,189,248,0.28); text-align: center; }
.p-stat-val { font-size: 22px; font-weight: 900; color: #38bdf8; }
.p-stat-lbl { font-size: 11px; color: #94a3b8; margin-top: 2px; }
.poster-list { display: flex; flex-direction: column; gap: 12px; flex: 1; }
.p-item { display: flex; gap: 12px; padding: 14px; border-radius: 14px; background: rgba(15,23,42,0.78); border: 1px solid rgba(148,163,184,0.2); }
.p-num { font-size: 14px; font-weight: 900; color: #38bdf8; }
.p-item-title { font-size: 15px; font-weight: 700; margin-bottom: 4px; }
.p-item-desc { font-size: 12.5px; color: #94a3b8; line-height: 1.5; }
.poster-foot { margin-top: auto; text-align: center; font-size: 12px; color: #64748b; padding-top: 10px; border-top: 1px dashed rgba(148,163,184,0.22); }
.promo-controls { display: flex; align-items: center; gap: 12px; padding: 10px 16px; background: rgba(7,14,32,0.9); backdrop-filter: blur(12px); border-top: 1px solid rgba(148,163,184,0.2); flex-wrap: wrap; transition: opacity 0.25s ease, transform 0.25s ease; }
.scrubber { flex: 1; min-width: 140px; accent-color: #38bdf8; }
.time-code { font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: #7dd3fc; }
.scene-pills { display: flex; gap: 6px; }
.scene-jump { padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(148,163,184,0.25); background: transparent; color: #94a3b8; font-size: 11.5px; cursor: pointer; }
.scene-jump.active { border-color: #38bdf8; background: rgba(56,189,248,0.18); color: #fff; }
</style>
`,
  );

  writeFile(
    path.join(paths.distDir, 'index.html'),
    `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${escapeHtml(displayName)}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#050a18;color:#f8fafc;font-family:-apple-system,sans-serif}.box{max-width:520px;padding:32px;border-radius:20px;background:rgba(15,23,42,.88);border:1px solid rgba(56,189,248,.35);text-align:center}h1{margin:0 0 10px;font-size:26px}p{color:#94a3b8;line-height:1.6}</style></head><body><div class="box"><div style="color:#38bdf8;font-weight:800;font-size:12px;margin-bottom:8px">LOOMMOTION · 动态宣传视频与海报基座已就绪</div><h1>${escapeHtml(displayName)}</h1><p>智能体正在为您编排动态分镜脚本、字幕与营销海报，构建完成后即可在线播放并一键导出 1080p MP4 与高清海报。</p></div></body></html>`,
  );

  return paths;
}
