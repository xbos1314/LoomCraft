export type ProjectKind = 'miniapp' | 'minigame' | 'dashboard' | 'slides' | 'scene3d' | 'promo';

export interface ProjectKindUiMeta {
  kind: ProjectKind;
  label: string;
  shortLabel: string;
  aiLabel: string;
  icon: string;
  badgeClass: string;
  iconBoxClass: string;
  routePrefix: string;
  apiPrefix: string;
  defaultPromptPlaceholder: string;
  defaultViewport: 'mobile' | 'desktop';
  studioActionLabel: string;
}

export const ALL_PROJECT_KINDS: ProjectKind[] = [
  'miniapp',
  'minigame',
  'dashboard',
  'slides',
  'scene3d',
  'promo',
];

export const PROJECT_KIND_UI: Record<ProjectKind, ProjectKindUiMeta> = {
  miniapp: {
    kind: 'miniapp',
    label: '小程序',
    shortLabel: '小程序',
    aiLabel: 'AI 小程序',
    icon: 'smartphone',
    badgeClass: 'badge-brand',
    iconBoxClass: '',
    routePrefix: '/miniprogram',
    apiPrefix: '/api/miniprogram',
    defaultPromptPlaceholder: '例如：帮我做一个带扫码打卡、排行榜和积分兑换的社区运动小程序',
    defaultViewport: 'mobile',
    studioActionLabel: '创建小程序',
  },
  minigame: {
    kind: 'minigame',
    label: '小游戏',
    shortLabel: '小游戏',
    aiLabel: 'AI 小游戏',
    icon: 'gamepad',
    badgeClass: 'badge-amber',
    iconBoxClass: 'amber',
    routePrefix: '/minigame',
    apiPrefix: '/api/minigame',
    defaultPromptPlaceholder: '例如：帮我做一个赛博霓虹风格的太空躲避与射击小游戏，带排行榜和连击特效',
    defaultViewport: 'mobile',
    studioActionLabel: '创建小游戏',
  },
  dashboard: {
    kind: 'dashboard',
    label: '数据大屏',
    shortLabel: '数据大屏',
    aiLabel: 'AI 数据大屏',
    icon: 'monitor',
    badgeClass: 'badge-cyan',
    iconBoxClass: 'cyan',
    routePrefix: '/dashboard',
    apiPrefix: '/api/dashboard',
    defaultPromptPlaceholder: '例如：帮我做一个智慧能源调度指挥大屏，含实时功率趋势、区域热力分布和告警滚动列表',
    defaultViewport: 'desktop',
    studioActionLabel: '创建数据大屏',
  },
  slides: {
    kind: 'slides',
    label: '交互式演讲 PPT',
    shortLabel: '演讲 PPT',
    aiLabel: 'AI 演讲 PPT',
    icon: 'presentation',
    badgeClass: 'badge-green',
    iconBoxClass: 'green',
    routePrefix: '/slides',
    apiPrefix: '/api/slides',
    defaultPromptPlaceholder: '例如：帮我做一份 8 页「织机智造 2026 产品发布会」交互式演讲 PPT，含实时 ECharts 趋势图表、演讲者备注和手机遥控翻页',
    defaultViewport: 'desktop',
    studioActionLabel: '创建演讲 PPT',
  },
  scene3d: {
    kind: 'scene3d',
    label: '3D 交互展厅',
    shortLabel: '3D 展厅',
    aiLabel: 'AI 3D 展厅',
    icon: 'box',
    badgeClass: 'badge-brand',
    iconBoxClass: 'cyan',
    routePrefix: '/scene3d',
    apiPrefix: '/api/scene3d',
    defaultPromptPlaceholder: '例如：帮我做一个智能数据中心 3D 数字孪生展厅，支持机柜热点点击定位、爆炸拆解视图与实时温湿度遥测',
    defaultViewport: 'desktop',
    studioActionLabel: '创建 3D 展厅',
  },
  promo: {
    kind: 'promo',
    label: '动态宣传视频 / 海报',
    shortLabel: '宣传视频',
    aiLabel: 'AI 宣传视频',
    icon: 'film',
    badgeClass: 'badge-rose',
    iconBoxClass: 'amber',
    routePrefix: '/promo',
    apiPrefix: '/api/promo',
    defaultPromptPlaceholder: '例如：帮我做一个 15 秒高端科技新品发布会动态宣传片 + 9:16 竖屏海报，支持一键导出 1080p MP4 视频和高清 PNG 海报',
    defaultViewport: 'desktop',
    studioActionLabel: '创建宣传视频',
  },
};

export function normalizeProjectKind(kind: unknown): ProjectKind {
  if (typeof kind === 'string' && kind in PROJECT_KIND_UI) {
    return kind as ProjectKind;
  }
  return 'miniapp';
}

export function getProjectKindMeta(kind: unknown): ProjectKindUiMeta {
  return PROJECT_KIND_UI[normalizeProjectKind(kind)];
}

export function isWideViewportKind(kind: unknown): boolean {
  return getProjectKindMeta(kind).defaultViewport === 'desktop';
}
