import type { ProjectKind } from '../db/miniprograms.js';

export const ALL_PROJECT_KINDS: readonly ProjectKind[] = [
  'miniapp',
  'minigame',
  'dashboard',
  'slides',
  'scene3d',
  'promo',
] as const;

export interface ProjectKindMeta {
  kind: ProjectKind;
  label: string;
  shortLabel: string;
  idPrefix: string;
  routePrefix: string;
  apiPrefixBase: string;
  defaultTemplate: string;
  defaultCategory: string;
  defaultSummary: string;
  techStack: string;
  defaultRuntimeConfig: Record<string, unknown>;
}

export const PROJECT_KIND_META: Record<ProjectKind, ProjectKindMeta> = {
  miniapp: {
    kind: 'miniapp',
    label: 'AI 小程序',
    shortLabel: '小程序',
    idPrefix: 'mp',
    routePrefix: '/miniprogram',
    apiPrefixBase: '/api/miniprogram',
    defaultTemplate: 'base',
    defaultCategory: '效率工具',
    defaultSummary: 'AI 全栈小程序',
    techStack: 'node+vue+sqlite',
    defaultRuntimeConfig: {},
  },
  minigame: {
    kind: 'minigame',
    label: 'AI 小游戏',
    shortLabel: '小游戏',
    idPrefix: 'mg',
    routePrefix: '/minigame',
    apiPrefixBase: '/api/minigame',
    defaultTemplate: 'canvas-2d',
    defaultCategory: '休闲益智',
    defaultSummary: 'HTML5 互动小游戏',
    techStack: 'html5+canvas+loomgame-sdk',
    defaultRuntimeConfig: {
      orientation: 'auto',
      controls: 'touch+keyboard',
      enableLeaderboard: true,
      enableCloudSave: true,
    },
  },
  dashboard: {
    kind: 'dashboard',
    label: 'AI 可视化大屏',
    shortLabel: '数据大屏',
    idPrefix: 'db',
    routePrefix: '/dashboard',
    apiPrefixBase: '/api/dashboard',
    defaultTemplate: 'datav-pro',
    defaultCategory: '数据大屏',
    defaultSummary: 'Apache ECharts 可视化数据大屏',
    techStack: 'vue3+echarts+loom-datav',
    defaultRuntimeConfig: {
      theme: 'dark',
      chartEngine: 'echarts',
      adaptiveScreen: true,
    },
  },
  slides: {
    kind: 'slides',
    label: 'AI 交互式演讲 PPT',
    shortLabel: '演讲 PPT',
    idPrefix: 'sl',
    routePrefix: '/slides',
    apiPrefixBase: '/api/slides',
    defaultTemplate: 'loom-slides',
    defaultCategory: '演讲汇报',
    defaultSummary: '交互式 Web 演讲 PPT（活图表 + 手机遥控 + 导出 PPTX）',
    techStack: 'vue3+echarts+pptxgenjs+loom-slides',
    defaultRuntimeConfig: {
      aspectRatio: '16:9',
      remoteControl: true,
      pptxExport: true,
      theme: 'dark',
    },
  },
  scene3d: {
    kind: 'scene3d',
    label: 'AI 3D 交互展厅 / 数字孪生',
    shortLabel: '3D 展厅',
    idPrefix: 's3',
    routePrefix: '/scene3d',
    apiPrefixBase: '/api/scene3d',
    defaultTemplate: 'loom-3d',
    defaultCategory: '数字孪生',
    defaultSummary: 'Three.js WebGL 3D 交互展厅与数字孪生场景',
    techStack: 'vue3+threejs+webgl+loom-3d',
    defaultRuntimeConfig: {
      renderer: 'webgl',
      orbitControls: true,
      hotspots: true,
      explodeMode: true,
    },
  },
  promo: {
    kind: 'promo',
    label: 'AI 动态宣传视频 / 海报',
    shortLabel: '宣传视频',
    idPrefix: 'pm',
    routePrefix: '/promo',
    apiPrefixBase: '/api/promo',
    defaultTemplate: 'loom-motion',
    defaultCategory: '宣传营销',
    defaultSummary: '程序化动效舞台（在线播放 + 一键导出 1080p MP4 与高清海报）',
    techStack: 'html5+canvas+ffmpeg+minimax-tts',
    defaultRuntimeConfig: {
      aspectRatio: '16:9',
      posterMode: '9:16',
      fps: 30,
      videoExport: true,
      posterExport: true,
    },
  },
};

export function isProjectKind(raw: unknown): raw is ProjectKind {
  return typeof raw === 'string' && (ALL_PROJECT_KINDS as readonly string[]).includes(raw);
}

export function normalizeProjectKind(raw: unknown): ProjectKind {
  return isProjectKind(raw) ? raw : 'miniapp';
}

export function getProjectKindMeta(raw: unknown): ProjectKindMeta {
  return PROJECT_KIND_META[normalizeProjectKind(raw)];
}
