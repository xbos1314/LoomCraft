/**
 * Studio 推荐位的选品逻辑（不依赖模型的版本）。
 *
 * 三条约束决定实现方式：
 *
 * 1. **刷新不能变**：同一个账号在看同一个时段内反复刷新，必须拿到同一组推荐，
 *    否则 chip 会跳，用户以为界面在乱猜。这里用 `hash(accountId + slot)` 固定种子，
 *    结果完全由入参决定，不需要建表缓存。
 * 2. **每人不能一样**：种子掺了 accountId，跨账号自然不同；再叠加该账号历史作品的
 *    品类亲和度，常用 3D 的账号会更容易看到 3D 类建议。
 * 3. **没有模型也要有内容**：模板池是唯一的兜底，永远不返回空数组。接上 LLM 之后，
 *    这里产出的仍然是「立即可用」的那一份，模型结果只做后台异步覆盖。
 *
 * 选品过程是纯函数：同样的入参永远得到同样的输出，便于单测与复现工单。
 */
import type { ProjectKind } from '../db/miniprograms.js';
import { ALL_PROJECT_KINDS, PROJECT_KIND_META } from '../miniprogram/kind-meta.js';

export interface StudioSuggestion {
  kind: ProjectKind;
  /** 前端 SvgIcon 的名称，必须是组件里已实现的图标。 */
  icon: string;
  /** chip 上的短标签，控制在 10 个字以内。 */
  label: string;
  /** 点击后填进输入框的完整指令。 */
  prompt: string;
  /** 推荐理由的短标记，前端可选用；不参与点击逻辑。 */
  tag: string;
}

/** 账号在各品类上的历史作品数量。缺省视为 0。 */
export type KindAffinity = Partial<Record<ProjectKind, number>>;

/** 品类 → 图标：与 StudioView 现有 5 个 chip 的图标体系保持一致。 */
const KIND_ICON: Record<ProjectKind, string> = {
  miniapp: 'layers',
  minigame: 'gamepad',
  dashboard: 'dashboard',
  slides: 'presentation',
  scene3d: 'box',
  promo: 'film',
};

interface SuggestionTemplate {
  kind: ProjectKind;
  label: string;
  prompt: string;
  tag: string;
  /** 适合的月份（1–12）。命中时优先于通用模板，用来体现「当季」。 */
  months?: number[];
}

/**
 * 模板池。每个品类至少 3 条，覆盖「轻量起步 / 完整交付 / 当季热点」三种口吻，
 * 保证同一个用户在不同时段也能换到不同的题。
 */
const TEMPLATE_POOL: SuggestionTemplate[] = [
  // ---- 小程序 ----
  {
    kind: 'miniapp',
    label: '团队打卡小程序',
    prompt: '请帮我创建一个团队会议纪要与待办打卡小程序，支持 SQLite 持久化',
    tag: '轻量起步',
  },
  {
    kind: 'miniapp',
    label: '活动报名小程序',
    prompt:
      '请帮我做一个部门团建报名小程序：填报姓名/部门/饮食禁忌，管理员可导出名单，数据用 SQLite 持久化',
    tag: '完整交付',
  },
  {
    kind: 'miniapp',
    label: '资产借用台账',
    prompt: '请帮我做一个办公资产借用登记小程序：扫码借用、到期提醒、管理员审批与台账导出',
    tag: '实用工具',
  },
  {
    kind: 'miniapp',
    label: '年终满意度调研',
    prompt:
      '请帮我做一个年终满意度调研小程序：匿名问卷、提交后实时统计图表、管理员可导出 Excel',
    tag: '当季热点',
    months: [11, 12, 1],
  },

  // ---- 小游戏 ----
  {
    kind: 'minigame',
    label: '星际避障小游戏',
    prompt: '请帮我设计并创建一个带有实时排行榜的星际避障 HTML5 小游戏',
    tag: '轻量起步',
  },
  {
    kind: 'minigame',
    label: '年会知识竞答',
    prompt:
      '请帮我做一个年会知识竞答 HTML5 小游戏：题目抢答、实时排行榜、手机扫码即可同屏对战',
    tag: '当季热点',
    months: [12, 1],
  },
  {
    kind: 'minigame',
    label: '60 秒三消挑战',
    prompt: '请帮我做一个 60 秒限时三消小游戏：连击特效、音效开关、本地最高分排行榜',
    tag: '完整交付',
  },

  // ---- 数据大屏 ----
  {
    kind: 'dashboard',
    label: '季度经营复盘大屏',
    prompt:
      '请帮我做一个经营复盘数据大屏：营收/成本/毛利三条趋势线、区域分布地图与品类占比，支持点击钻取',
    tag: '完整交付',
    months: [1, 4, 7, 10, 12],
  },
  {
    kind: 'dashboard',
    label: '机房运维监控大屏',
    prompt: '请帮我做一个机房运维监控大屏：CPU/内存/带宽实时曲线、告警列表，数据每 5 秒刷新',
    tag: '实用工具',
  },
  {
    kind: 'dashboard',
    label: '年度数据盘点大屏',
    prompt:
      '请帮我做一个年度数据盘点大屏：12 个月同比增长柱状图、品类占比环形图与关键指标卡片',
    tag: '当季热点',
    months: [12, 1],
  },

  // ---- 演讲 PPT ----
  {
    kind: 'slides',
    label: '交互式演讲 PPT',
    prompt:
      '请帮我做一份 8 页「织机智造 2026 新品发布会」交互式演讲 PPT，带实时 ECharts 趋势图表与手机遥控翻页',
    tag: '轻量起步',
  },
  {
    kind: 'slides',
    label: '年终述职 PPT',
    prompt:
      '请帮我做一份 10 页年终述职交互式 PPT：业绩达成、项目复盘、明年规划，每页带可交互图表',
    tag: '当季热点',
    months: [11, 12, 1],
  },
  {
    kind: 'slides',
    label: '产品方案 PPT',
    prompt:
      '请帮我做一份产品方案交互式 PPT：痛点、方案、竞品对比、里程碑与资源需求，支持手机遥控翻页',
    tag: '完整交付',
  },

  // ---- 3D 展厅 ----
  {
    kind: 'scene3d',
    label: '智能算力 3D 展厅',
    prompt:
      '请帮我创建一个智能算力数据中心 3D 数字孪生展厅，支持热点点击聚焦与爆炸拆解视图',
    tag: '轻量起步',
  },
  {
    kind: 'scene3d',
    label: '产品 3D 展示',
    prompt:
      '请帮我做一个 3D 产品展示场景：360° 环绕观察、多视角飞行定位、热点标注与爆炸拆解',
    tag: '完整交付',
  },
  {
    kind: 'scene3d',
    label: '产线 3D 巡览',
    prompt: '请帮我做一个产线 3D 巡览场景：工位定位、设备状态着色、点击查看工位详情',
    tag: '实用工具',
  },

  // ---- 宣传视频 / 海报 ----
  {
    kind: 'promo',
    label: '动态宣传视频 / 海报',
    prompt: '请帮我制作一段 15 秒高端科技产品动态宣传视频与 9:16 竖屏营销海报',
    tag: '轻量起步',
  },
  {
    kind: 'promo',
    label: '新年祝福短片',
    prompt: '请帮我制作一段 15 秒新年祝福动态视频与 9:16 竖屏海报，可导出 1080p',
    tag: '当季热点',
    months: [12, 1, 2],
  },
  {
    kind: 'promo',
    label: '招聘宣传短片',
    prompt: '请帮我制作一段 20 秒校招宣传视频与配套海报，突出团队氛围与技术栈',
    tag: '完整交付',
  },
];

/** 推荐条数上限。3 条是 chip 单行放得下、又不显得寒酸的量。 */
const DEFAULT_COUNT = 3;

/** 亲和度对权重的最大加成。防止历史只做过 3D 的账号被锁死在单一品类。 */
const MAX_AFFINITY_BOOST = 3;

/** 命中当季模板的概率。留一部分随机，避免同一个月份所有人都是同一条。 */
const SEASONAL_PICK_RATIO = 0.75;

/** FNV-1a 32 位：短、无依赖、跨进程稳定（不依赖 Math.random 或运行时状态）。 */
export function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32：给定种子即可复现的 PRNG，用于加权抽样。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * 推荐时段：按天 + 上下午切槽。
 *
 * 一天两槽是刻意的——整天一把会让「同一人隔一天看到完全相同」显得死板，
 * 按分钟切又会让刷新时 chip 乱跳。上午/下午既稳定，又能一天换一次。
 */
export function resolveSuggestionSlot(now: Date = new Date()): string {
  const half = now.getHours() < 12 ? 'am' : 'pm';
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}-${half}`;
}

/** 把账号历史作品数换算成品类权重：基线 1，历史每件 +1，最多加到 4。 */
export function computeKindWeights(affinity: KindAffinity = {}): Array<{ kind: ProjectKind; weight: number }> {
  return ALL_PROJECT_KINDS.map((kind) => {
    const used = Math.max(0, Math.trunc(affinity[kind] ?? 0));
    return { kind, weight: 1 + Math.min(used, MAX_AFFINITY_BOOST) };
  });
}

function pickTemplate(kind: ProjectKind, month: number, random: () => number): SuggestionTemplate {
  const candidates = TEMPLATE_POOL.filter((item) => item.kind === kind);
  const seasonal = candidates.filter((item) => item.months?.includes(month));
  const pool = seasonal.length > 0 && random() < SEASONAL_PICK_RATIO ? seasonal : candidates;
  return pool[Math.floor(random() * pool.length) % pool.length];
}

export interface PickSuggestionsParams {
  accountId: string;
  /** 见 `resolveSuggestionSlot`；显式传入便于测试与复现。 */
  slot: string;
  affinity?: KindAffinity;
  count?: number;
  /** 用于挑选当季模板，默认取当前月份。 */
  month?: number;
}

/**
 * 确定性选品：加权抽样选出 N 个互不相同的品类，再各挑一条模板。
 *
 * 品类先去重，是为了让 3 条推荐不出现「两个都是小程序」的观感；
 * 加权抽样（而不是排序取 Top N）则保证低频品类也有机会露脸。
 */
export function pickStudioSuggestions(params: PickSuggestionsParams): StudioSuggestion[] {
  const count = Math.max(1, Math.min(params.count ?? DEFAULT_COUNT, ALL_PROJECT_KINDS.length));
  const month = params.month ?? new Date().getMonth() + 1;
  const random = createRandom(hashSeed(`${params.accountId}|${params.slot}`));

  const pool = computeKindWeights(params.affinity);
  const chosenKinds: ProjectKind[] = [];
  while (chosenKinds.length < count && pool.length > 0) {
    const total = pool.reduce((sum, item) => sum + item.weight, 0);
    let cursor = random() * total;
    let index = 0;
    for (; index < pool.length - 1; index += 1) {
      cursor -= pool[index].weight;
      if (cursor <= 0) break;
    }
    const [picked] = pool.splice(index, 1);
    chosenKinds.push(picked.kind);
  }

  return chosenKinds.map((kind) => {
    const template = pickTemplate(kind, month, random);
    return {
      kind,
      icon: KIND_ICON[kind],
      label: template.label,
      prompt: template.prompt,
      tag: template.tag || PROJECT_KIND_META[kind].shortLabel,
    };
  });
}
