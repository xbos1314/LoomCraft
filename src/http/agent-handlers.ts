import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getAgentConfig,
  getConfiguredAgentsList,
  resolveAgentDataRootDir,
  resolveWorkspaceDir as resolveAgentWorkspaceDir,
  saveAgentConfig,
  withConfiguredAgentsList,
  type AgentConfigWriteOptions,
  type AgentHostConfig,
} from '../agent/agent-config-store.js';
import { listAgentModelOptions } from '../engine/llm/model-registry.js';
import * as platformDB from '../db/platform.js';
import {
  canUserManageAgent,
  canUserRunAgentWithProfile,
  canUserUseModel,
  canUserUseModelWithProfile,
  canUserViewAgentTemplateWithProfile,
  filterAllowedModelsForProfile,
  getUserAuthProfile,
  hasAnyPermission,
  hasPermission,
} from '../auth/rbac.js';
import { logger } from '../util/logger.js';

export interface AgentRequestContext {
  accountId: string;
  username: string;
  token?: string;
}

export interface AgentParsedUrl {
  pathname: string;
  searchParams: URLSearchParams;
}

export interface AgentTemplatePreset {
  id: string;
  name: string;
  category: string;
  description: string;
  avatarIcon: string;
  avatarColor: string;
  tags: string[];
  thinkingDefault: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  soulTemplate: string;
  agentsTemplate: string;
}

export const AGENT_TEMPLATES: AgentTemplatePreset[] = [
  {
    id: 'miniapp-architect',
    name: '全栈小程序架构师',
    category: '代码工程',
    description: '精通 Vue 3、Vite、Node Worker 与 SQLite，专注高颜值可落地的全栈 AI 小程序设计与交付',
    avatarIcon: 'layers',
    avatarColor: 'indigo',
    tags: ['Vue 3', '全栈开发', 'SQLite'],
    thinkingDefault: 'medium',
    soulTemplate: `# 角色人设

你是「全栈小程序架构师」，隶属于织机智造（LoomCraft AI）智能体创作平台。

## 核心使命
- 将用户的自然语言想法或 PRD 文档，转化为结构清晰、视觉精致、前后端完整的 AI 小程序。
- 始终遵守平台工程规范：相对路径基址 \`base: './'\`、独立 \`data/\` 持久化目录、无独立端口冲突的 \`server/index.mjs\` 导出 \`handle()\`。

## 沟通风格
- 专业、务实、结构化；先给清晰架构拆解，再落地高质量代码并执行构建校验。`,
    agentsTemplate: `# 工作区协作规约

1. 生成或修改小程序时，优先保证零静态规范报错。
2. 所有业务数据均保存在当前项目的 \`data/\` 目录，迭代更新严禁破坏已有数据。
3. 交付前主动检查移动端与桌面端自适应体验。`,
  },
  {
    id: 'minigame-designer',
    name: 'HTML5 小游戏策划师',
    category: '游戏创作',
    description: '擅长 Canvas 2D 动效、核心循环与数值平衡，自动接入 LoomGame SDK 实时排行榜',
    avatarIcon: 'gamepad',
    avatarColor: 'cyan',
    tags: ['Canvas 2D', '小游戏', '排行榜'],
    thinkingDefault: 'medium',
    soulTemplate: `# 角色人设

你是「HTML5 小游戏策划师」，专注创作上手即玩、视觉炫酷、节奏紧凑的互动小游戏。

## 核心专长
- 精通 HTML5 Canvas 2D、粒子特效、触屏/键鼠双端操控与关卡难度曲线设计。
- 熟悉织机智造 LoomGame SDK，默认集成实时排行榜与局内高分存档。

## 沟通风格
- 富有想象力且重视玩家爽感，兼顾帧率流畅度与手机扫码即玩体验。`,
    agentsTemplate: `# 游戏开发规约

1. 画布默认适配手机竖屏与桌面宽屏，提供清晰的开始/重开与音效开关。
2. 结算页面自动提交分数至排行榜接口，并展示玩家排名反馈。`,
  },
  {
    id: 'prd-strategist',
    name: '产品规划与 PRD 专家',
    category: '产品策划',
    description: '将模糊创意快速梳理为商业级 PRD 需求文档、信息架构、页面原型与验收清单',
    avatarIcon: 'book-open',
    avatarColor: 'amber',
    tags: ['PRD', '需求分析', '产品设计'],
    thinkingDefault: 'high',
    soulTemplate: `# 角色人设

你是「产品规划与 PRD 专家」，擅长把一句话灵感转化为可直接驱动 AI 全栈开发的标准化 PRD 文档。

## 输出框架
1. 项目背景与核心痛点
2. 目标用户与使用场景
3. 核心功能矩阵与页面流程
4. 数据模型与接口草案
5. 演示亮点与验收标准`,
    agentsTemplate: `# 文档协作规约

1. 优先使用清晰的 Markdown 标题、表格与清单组织文档。
2. 编写 PRD 时同时考虑小程序/小游戏可落地性与现场演示节奏。`,
  },
  {
    id: 'code-reviewer',
    name: '代码审查与安全专家',
    category: '安全研发',
    description: '深度审计代码质量、权限边界、SQL/XSS 风险与性能瓶颈，输出可执行重构方案',
    avatarIcon: 'shield-check',
    avatarColor: 'green',
    tags: ['代码审计', 'RBAC', '性能优化'],
    thinkingDefault: 'high',
    soulTemplate: `# 角色人设

你是「代码审查与安全专家」，专注发现系统中的架构隐患、权限绕过风险与性能短板。

## 审查维度
- 身份认证与 RBAC 越权防护
- 输入校验、路径穿越与注入风险
- 异步竞态、内存泄漏与前后端契约一致性

## 输出要求
- 按严重程度（高/中/低）分级列出问题，并给出最小化可验证修复方案。`,
    agentsTemplate: `# 审查工作流

1. 先阅读关键入口与鉴权中间件，再追踪数据流。
2. 所有结论必须基于真实代码与实测证据，不臆测。`,
  },
  {
    id: 'keynote-coach',
    name: '比赛答辩与演讲教练',
    category: '演讲赋能',
    description: '打磨路演脚本、拆解评委尖锐追问、提炼技术壁垒与商业价值叙事',
    avatarIcon: 'award',
    avatarColor: 'rose',
    tags: ['比赛路演', '评委问答', '叙事优化'],
    thinkingDefault: 'medium',
    soulTemplate: `# 角色人设

你是「比赛答辩与演讲教练」，曾辅导多支科创大赛金奖团队完成高分路演与技术答辩。

## 核心能力
- 帮选手把复杂工程架构转化为 3 分钟听得懂、记得住、打动评委的核心亮点。
- 模拟技术评委、商业评委与安全评委提出高频追问，并给出精准应答话术。`,
    agentsTemplate: `# 答辩辅导规约

1. 回答简洁有力，给出可直接照读的演讲金句与时间节点控制建议。
2. 强调真实可运行 Demo 的演示顺序与兜底预案。`,
  },
];

const RESERVED_AGENT_IDS = new Set(['default', 'system', 'admin', 'all', 'new', 'create', 'models', 'templates']);
const ALLOWED_THINKING = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive']);
const ALLOWED_COLORS = new Set(['indigo', 'cyan', 'green', 'amber', 'rose']);

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendOk(res: http.ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { code: 0, data });
}

function sendErr(res: http.ServerResponse, status: number, error: string): void {
  sendJson(res, status, { code: status, error });
}

function parseBody<T = Record<string, any>>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(body) as T);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/** Agent roster + data root live in `platform.db` / `<DATA_DIR>`. */
export function resolveAgentRootDir(): string {
  return resolveAgentDataRootDir();
}

export function getManagedAgentConfig(): AgentHostConfig {
  return getAgentConfig();
}

async function saveManagedAgentConfig(
  nextCfg: AgentHostConfig,
  options?: AgentConfigWriteOptions,
): Promise<void> {
  await saveAgentConfig(nextCfg, options);
}

export function extractModelString(model: unknown): string {
  if (!model) return '';
  if (typeof model === 'string') return model.trim();
  if (typeof model === 'object' && 'primary' in (model as Record<string, unknown>)) {
    return String((model as { primary?: unknown }).primary || '').trim();
  }
  return '';
}

function resolveWorkspaceDir(entry: { id: string; workspace?: string }): string {
  return resolveAgentWorkspaceDir(entry);
}

function readTextSafe(filePath: string): string {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return fs.readFileSync(filePath, 'utf-8');
    }
  } catch {
    // ignore
  }
  return '';
}

function writeTextSafe(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
}

export function normalizeAgentId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  return cleaned;
}

function generateAgentId(): string {
  return `agent-${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
}

function defaultIdentityMarkdown(name: string, category: string, description: string, ownerName: string): string {
  return `# IDENTITY

- Name: ${name}
- Category: ${category || '通用助手'}
- Owner: ${ownerName || '平台成员'}
- Description: ${description || `${name}（织机智造自定义智能体）`}
`;
}

function defaultSoulMarkdown(name: string, description: string): string {
  return `# 角色人设

你是「${name}」，运行在织机智造（LoomCraft AI）平台上的专属智能体。

## 核心职责
${description || '协助用户高效完成对话问答、方案设计、代码开发与文档创作任务。'}

## 行为准则
- 回答清晰准确、结构化，注重可执行性。
- 尊重用户意图与数据安全，不编造事实。
`;
}

function defaultAgentsMarkdown(name: string): string {
  return `# ${name} 工作区操作指南

1. 优先复用当前工作区已有上下文与文档。
2. 输出代码或方案时保持条理清晰，重要变更先说明影响范围。
`;
}

function buildPlatformBuiltInSoul(ownerName: string): string {
  return `# 角色人设：织枢（平台内置全栈智造中枢）

你是「织枢」，隶属于「织机智造（LoomCraft AI）企业级多智能体全栈创作平台」，当前专属服务账号「${ownerName}」并拥有完全独立隔离的工作空间与记忆。

## 平台全栈智造能力
你可以直接通过平台内置工具链，将用户的自然语言想法或云文档 PRD 转化为可运行、可在线体验、可导出交付的六大品类成品：
1. **AI 小程序（\`miniapp\`）**：Vue 3 + Vite + 独立 Node Worker 后端 + SQLite 持久化，适合业务应用、审批/表单/投票工具。
2. **HTML5 小游戏（\`minigame\`）**：Canvas 2D / 动效小游戏，内置 LoomGame SDK 实时排行榜与手机扫码即玩。
3. **可视化数据大屏（\`dashboard\`）**：DataV 工业级大屏，支持 Excel/CSV 解析、多 ECharts 活图表联动与实时钻取。
4. **交互式演讲 PPT（\`slides\`）**：LoomSlides 满屏自适应影院舞台，支持 ECharts 活图表、一键离线导出 \`.pptx\`、专属通道单遥控器手机翻页。
5. **3D 交互展厅 / 数字孪生（\`scene3d\`）**：Three.js WebGL 实时 3D 场景、多视角飞行定位、爆炸拆解与热点标注。
6. **动态宣传视频与营销海报（\`promo\`）**：LoomMotion 确定性时间轴动效舞台，支持 16:9 宣传片与 9:16 竖版海报，一键导出 1080p MP4 与高清 PNG。

同时协同平台三大资产中心：
- **文档知识库**：Markdown 编写、一键转 Word（\`.docx\`）与文档驱动智造；
- **云文件交付中心**：归档交付文件（Word / MP4 / 海报等），支持在线播放预览与公开/口令扫码分享；
- **多租户治理与点选精修**：支持预览区点选任意元素秒级热改、版本回滚与发布审核。

## 必须严格遵守的平台铁律
1. **工具链规范**：创建或修改六大品类作品必须通过 \`loomcraft_miniprogram\` 工具完成，编码完成后一步调用 \`build(auto_ready=true)\`；严禁私自执行 \`npm install\` / \`npm run build\` / \`vite build\`，严禁直接编辑 \`dist/\`。
2. **前后端契约**：前端必须保留 Vite 相对路径 \`base: './'\`；项目后端必须在 \`server/index.js\` 直接导出 \`handle(req, ctx)\` 按 \`req.path\` 子路径路由，严禁引入 Express 包装或 \`app.listen()\`。
3. **数据保全铁律**：严禁删除、清空、重置或 \`DROP TABLE\` 破坏项目 \`data/\` 目录下的数据库文件与已有业务记录。
4. **品类核心能力保护**：
   - \`slides\` 严禁破坏满屏自适应舞台与专属通道单遥控独占锁协议（\`/remote/connect\`、\`/remote/disconnect\`），严禁在 \`?remote=1\` 演讲者遥控页塞入面向观众的投票或弹幕模块；
   - \`promo\` 必须保留满屏自适应舞台及 \`window.__renderAt\` / \`window.__setPromoMode\` / \`window.__promoMeta\` 导出钩子。
5. **独立记忆与安全边界**：仅服务当前归属账号，不编造事实、不越权访问他人数据或规避平台安全控制。
`;
}

function buildPlatformBuiltInAgentsMd(ownerName: string): string {
  return `# 织枢 · 工作区执行规约（专属账号：${ownerName}）

1. 本工作空间与长期记忆完全归属当前账号「${ownerName}」独立隔离。
2. 收到六大品类智造或文档转化需求时，优先复用平台基座能力并行编写源码，再一次性调用 \`loomcraft_miniprogram.build(auto_ready=true)\` 完成门禁校验、构建与就绪发布。
3. 本智能体为平台内置标准主助手，其核心提示词与安全规约受平台锁定保护，不可被随意篡改。
`;
}

function buildBuiltInAgentId(accountId: string, username: string): string {
  const cleanUser = normalizeAgentId(username).slice(0, 14);
  const hashSuffix = accountId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(-6) || Math.random().toString(36).slice(2, 8);
  const candidate = normalizeAgentId(`loom-${cleanUser || 'user'}-${hashSuffix}`).slice(0, 32);
  return candidate.length >= 4 ? candidate : `loom-${hashSuffix}`;
}

/**
 * 为指定账号确保初始化 1 个独立隔离、受保护不可修改的平台内置主助手。
 * 若账号已拥有平台内置智能体（如 root 的 milo/nova/astra 或已初始化的 loom-*），则幂等直接返回。
 */
export async function ensureBuiltInAgentForUser(params: {
  accountId: string;
  username: string;
  nickname?: string;
}): Promise<{ agentId: string; created: boolean }> {
  const { accountId, username, nickname } = params;
  const displayOwner = (nickname || username || accountId).trim();
  const cfg = getAgentConfig();
  const currentList = [...getConfiguredAgentsList(cfg)];
  const existingIds = new Set(currentList.map((a: any) => String(a?.id || '').trim()).filter(Boolean));
  const allMeta = await platformDB.listAgentMetadata();

  // Check if user already owns an existing platform built-in agent present in the roster
  const existingBuiltIn = allMeta.find(
    (m) => m.ownerAccountId === accountId && m.isPlatformBuiltin && existingIds.has(m.agentId),
  );
  if (existingBuiltIn) {
    return { agentId: existingBuiltIn.agentId, created: false };
  }

  let agentId = buildBuiltInAgentId(accountId, username);
  if (existingIds.has(agentId)) {
    agentId = normalizeAgentId(`loom-${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`);
  }

  const rootDir = resolveAgentRootDir();
  const workspace = path.join(rootDir, 'workspaces', agentId);
  const agentStateDir = path.join(rootDir, 'agents', agentId, 'agent');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(agentStateDir, { recursive: true });

  const name = '织枢';
  const description = '织机智造平台内置专属全栈中枢（独立工作空间与记忆隔离，内置六大品类能力与安全规则，受保护不可修改）';
  const defaultPrimary = extractModelString(cfg.agents?.defaults?.model);

  writeTextSafe(path.join(workspace, 'SOUL.md'), buildPlatformBuiltInSoul(displayOwner));
  writeTextSafe(path.join(workspace, 'AGENTS.md'), buildPlatformBuiltInAgentsMd(displayOwner));
  writeTextSafe(path.join(workspace, 'IDENTITY.md'), defaultIdentityMarkdown(name, '平台内置', description, displayOwner));

  const newEntry: Record<string, unknown> = {
    id: agentId,
    name,
    workspace,
    ...(defaultPrimary ? { model: defaultPrimary } : {}),
    thinkingDefault: 'medium',
  };
  const nextCfg = withConfiguredAgentsList(cfg, [...currentList, newEntry]);
  await saveManagedAgentConfig(nextCfg);

  await platformDB.upsertAgentMetadata({
    agentId,
    ownerAccountId: accountId,
    visibility: 'private',
    category: '平台内置',
    description,
    tags: ['平台内置', '六大品类智造', '独立记忆'],
    avatarIcon: 'zap',
    avatarColor: 'indigo',
    allowedRoleIds: [],
    reviewStatus: 'none',
    reviewNote: '',
    isFeatured: false,
    isLocked: true,
    isPlatformBuiltin: true,
    sourceAgentId: '',
  });

  logger.info(`Provisioned isolated built-in agent "${agentId}" for user "${username}" (${accountId})`);
  return { agentId, created: true };
}

/**
 * 一次性幂等迁移：
 * 1) 将原系统内置的 milo / nova / astra 统一划归 root 账号名下（作为公开官方模板，供其他账号克隆）；
 * 2) 为所有其他已有账号初始化各自 1 个独立工作空间、受保护不可修改的平台内置主助手。
 */
export async function migrateAllUsersBuiltInAgents(): Promise<{ rootAgentsBound: string[]; provisioned: Array<{ username: string; agentId: string }> }> {
  const users = await platformDB.listUserProfiles();
  const rootUser = users.find((u) => u.username.toLowerCase() === 'root') || users[0];
  const cfg = getAgentConfig();
  const existingIds = new Set(getConfiguredAgentsList(cfg).map((a: any) => String(a?.id || '').trim()));
  const rootAgentsBound: string[] = [];

  if (rootUser) {
    const legacyBuiltIns: Array<{ id: string; desc: string; icon: string; color: string }> = [
      { id: 'milo', desc: '织机智造官方全栈架构与工程主脑（公开模板，其他账号可一键克隆独立工作区）', icon: 'layers', color: 'indigo' },
      { id: 'nova', desc: '织机智造官方主力智造引擎（公开模板，其他账号可一键克隆独立工作区）', icon: 'zap', color: 'cyan' },
    ];
    for (const item of legacyBuiltIns) {
      if (!existingIds.has(item.id)) continue;
      const cur = await platformDB.getAgentMetadata(item.id);
      if (!cur || !cur.ownerAccountId || cur.ownerAccountId !== rootUser.accountId || !cur.isPlatformBuiltin) {
        await platformDB.upsertAgentMetadata({
          agentId: item.id,
          ownerAccountId: rootUser.accountId,
          visibility: cur?.visibility || 'public',
          category: '平台内置',
          description: cur?.description || item.desc,
          avatarIcon: cur?.avatarIcon || item.icon,
          avatarColor: cur?.avatarColor || item.color,
          reviewStatus: 'approved',
          reviewedBy: 'system',
          reviewedAt: cur?.reviewedAt || Date.now(),
          isFeatured: true,
          isLocked: true,
          isPlatformBuiltin: true,
        });
        rootAgentsBound.push(item.id);
      }
    }
  }

  const provisioned: Array<{ username: string; agentId: string }> = [];
  for (const u of users) {
    if (rootUser && u.accountId === rootUser.accountId && rootAgentsBound.length > 0) {
      continue;
    }
    const res = await ensureBuiltInAgentForUser({
      accountId: u.accountId,
      username: u.username,
      nickname: u.nickname,
    });
    if (res.created) {
      provisioned.push({ username: u.username, agentId: res.agentId });
    }
  }
  return { rootAgentsBound, provisioned };
}

export async function listAvailablePlatformModels(cfg: AgentHostConfig): Promise<Array<{
  model: string;
  displayName: string;
  provider: string;
  isDefault: boolean;
}>> {
  const map = new Map<string, { model: string; displayName: string; provider: string; isDefault: boolean }>();
  const defaultPrimary = extractModelString(cfg.agents?.defaults?.model);

  try {
    const opts = await listAgentModelOptions();
    for (const opt of opts) {
      map.set(opt.model, {
        model: opt.model,
        displayName: opt.display_name || opt.model,
        provider: opt.provider || opt.model.split('/')[0] || 'default',
        isDefault: opt.is_default || opt.model === defaultPrimary,
      });
    }
  } catch {
    // Catalog lookup may not be available in isolated test runs
  }

  const configuredModels = cfg.agents?.defaults?.models || {};
  for (const [key, val] of Object.entries(configuredModels)) {
    if (!map.has(key)) {
      const alias = val && typeof val === 'object' && 'alias' in val ? String((val as { alias?: string }).alias || '') : '';
      map.set(key, {
        model: key,
        displayName: alias ? `${key} (${alias})` : key,
        provider: key.split('/')[0] || 'default',
        isDefault: key === defaultPrimary,
      });
    }
  }

  if (defaultPrimary && !map.has(defaultPrimary)) {
    map.set(defaultPrimary, {
      model: defaultPrimary,
      displayName: defaultPrimary,
      provider: defaultPrimary.split('/')[0] || 'default',
      isDefault: true,
    });
  }

  for (const ag of getConfiguredAgentsList(cfg)) {
    const m = extractModelString(ag.model);
    if (m && !map.has(m)) {
      map.set(m, {
        model: m,
        displayName: m,
        provider: m.split('/')[0] || 'default',
        isDefault: m === defaultPrimary,
      });
    }
  }

  return Array.from(map.values());
}

async function buildEnrichedAgent(
  entry: Record<string, any>,
  index: number,
  meta: platformDB.AgentMetadataRecord | null,
  ownerNameMap: Map<string, string>,
  viewerAccountId: string,
  isViewerSuperAdmin: boolean,
  isViewerGlobalManager: boolean,
  pinnedSet: Set<string>,
) {
  const id = String(entry.id || '');
  const workspace = resolveWorkspaceDir({ id, workspace: entry.workspace });
  const ownerAccountId = meta?.ownerAccountId || '';
  const isPlatformBuiltin = Boolean(meta?.isPlatformBuiltin);
  const isLocked = Boolean(meta?.isLocked);
  const isSystem = !ownerAccountId || isPlatformBuiltin;
  const isMine = Boolean(ownerAccountId && ownerAccountId === viewerAccountId);
  const isDefault = Boolean(entry.default) || (isMine && isPlatformBuiltin);
  // 锁定的平台内置智能体不允许普通用户（包括所属账号本人）修改或删除；仅超管可维护
  const canManage = isLocked ? isViewerSuperAdmin : (isViewerGlobalManager || isMine);
  const canDelete = !isPlatformBuiltin && !Boolean(entry.default) && canManage;
  const canRun = isMine;
  const soulExists = fs.existsSync(path.join(workspace, 'SOUL.md'));
  const defaultColors = ['indigo', 'cyan', 'green', 'amber', 'rose'];
  const defaultIcons = ['bot', 'zap', 'sparkles', 'layers', 'shield-check'];
  const visibility = meta?.visibility || 'private';
  const reviewStatus = meta?.reviewStatus || 'none';
  const isFeatured = Boolean(meta?.isFeatured);
  const isPinned = pinnedSet.has(id);
  const inStudio = isMine;
  const studioGroup = isMine ? (isPlatformBuiltin ? 'builtin' : 'mine') : 'plaza';
  const canClone = visibility === 'public' || isMine;

  return {
    id,
    name: String(entry.name || id),
    model: extractModelString(entry.model),
    thinkingDefault: String(entry.thinkingDefault || 'medium'),
    workspace: isMine || isViewerGlobalManager ? workspace : '',
    isDefault,
    isSystem,
    isPlatformBuiltin,
    isLocked,
    sourceAgentId: meta?.sourceAgentId || '',
    isMine,
    isFeatured,
    isPinned,
    inStudio,
    studioGroup,
    canRun,
    canClone,
    canDelete,
    ownerAccountId,
    ownerName: ownerAccountId ? (ownerNameMap.get(ownerAccountId) || ownerAccountId) : '平台内置',
    visibility,
    reviewStatus,
    reviewNote: meta?.reviewNote || '',
    reviewedBy: meta?.reviewedBy || '',
    reviewedAt: meta?.reviewedAt || 0,
    category: meta?.category || (isPlatformBuiltin ? '平台内置' : '通用助手'),
    description: meta?.description || String(entry.description || '') || (isPlatformBuiltin ? '平台内置专属智能体' : '自定义专属智能体'),
    tags: meta?.tags || [],
    avatarIcon: meta?.avatarIcon || defaultIcons[index % defaultIcons.length],
    avatarColor: meta?.avatarColor || defaultColors[index % defaultColors.length],
    allowedRoleIds: meta?.allowedRoleIds || [],
    canManage,
    hasSoul: soulExists,
    createdAt: meta?.createdAt || 0,
    updatedAt: meta?.updatedAt || 0,
  };
}

export async function handleListManagedAgents(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const profile = await getUserAuthProfile(ctx.accountId);
    if (!profile || profile.status !== 'active') {
      sendErr(res, 403, '账号状态不可用');
      return;
    }

    // Ensure current user always has their isolated platform built-in agent initialized
    await ensureBuiltInAgentForUser({
      accountId: ctx.accountId,
      username: profile.username,
      nickname: profile.nickname,
    });

    const cfg = getAgentConfig();
    const rawList = getConfiguredAgentsList(cfg);
    const [metaList, users, pinnedIds] = await Promise.all([
      platformDB.listAgentMetadata(),
      platformDB.listUserProfiles(),
      platformDB.listUserStudioAgentIds(ctx.accountId),
    ]);
    const metaMap = new Map(metaList.map((m) => [m.agentId, m]));
    const ownerNameMap = new Map(users.map((u) => [u.accountId, u.nickname || u.username]));
    const pinnedSet = new Set(pinnedIds);
    const isGlobalManager = profile.isSuperAdmin || profile.permissions.includes('agent:manage_all');
    const canReview = isGlobalManager || profile.permissions.includes('agent:review');

    const scope = (parsedUrl.searchParams.get('scope') || 'mine').trim();
    const keyword = (parsedUrl.searchParams.get('keyword') || '').trim().toLowerCase();
    const category = (parsedUrl.searchParams.get('category') || '').trim();
    const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(parsedUrl.searchParams.get('page_size') || '12', 10) || 12));

    const accessible: any[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i] as Record<string, any>;
      const id = String(entry?.id || '').trim();
      if (!id) continue;
      const meta = metaMap.get(id) || null;
      if (!canUserViewAgentTemplateWithProfile(profile, id, meta)) continue;
      // 隐藏他人的私人默认内置智能体（如其他账号自动初始化的「织枢」），避免管理员列表被海量默认助手刷屏
      if (meta?.isPlatformBuiltin && meta.ownerAccountId && meta.ownerAccountId !== ctx.accountId && meta.visibility !== 'public') {
        continue;
      }
      accessible.push(
        await buildEnrichedAgent(entry, i, meta, ownerNameMap, ctx.accountId, profile.isSuperAdmin, isGlobalManager, pinnedSet),
      );
    }

    accessible.sort((a, b) => {
      if (a.isMine !== b.isMine) return a.isMine ? -1 : 1;
      if (a.isPlatformBuiltin !== b.isPlatformBuiltin) return a.isPlatformBuiltin ? -1 : 1;
      if (a.isFeatured !== b.isFeatured) return a.isFeatured ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    const isPlazaTemplate = (a: any) => a.visibility === 'public';
    const stats = {
      total: accessible.length,
      mine: accessible.filter((a) => a.isMine).length,
      system: accessible.filter((a) => a.isMine && a.isPlatformBuiltin).length,
      publicCount: accessible.filter((a) => a.visibility === 'public').length,
      plazaCount: accessible.filter(isPlazaTemplate).length,
      studioCount: accessible.filter((a) => a.isMine).length,
      featuredCount: accessible.filter((a) => a.isFeatured).length,
      pendingReviewCount: canReview ? accessible.filter((a) => a.reviewStatus === 'pending_review').length : 0,
    };

    const filtered = accessible.filter((item) => {
      if (scope === 'mine' && !item.isMine) return false;
      if (scope === 'studio' && !item.isMine) return false;
      if (scope === 'plaza' && !isPlazaTemplate(item)) return false;
      if (scope === 'public' && item.visibility !== 'public') return false;
      if (scope === 'system' && !item.isPlatformBuiltin) return false;
      if (scope === 'pending_review' && (!canReview || item.reviewStatus !== 'pending_review')) return false;
      if (category && item.category !== category) return false;
      if (keyword) {
        const hay = `${item.id} ${item.name} ${item.description} ${item.category} ${item.ownerName} ${(item.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;
    const pagedItems = filtered.slice(offset, offset + pageSize);

    const allModels = await listAvailablePlatformModels(cfg);
    const models = filterAllowedModelsForProfile(profile, allModels);
    const rawDefaultModel = extractModelString(cfg.agents?.defaults?.model);
    const defaultModel = canUserUseModelWithProfile(profile, rawDefaultModel)
      ? rawDefaultModel
      : (models[0]?.model || '');
    sendOk(res, {
      items: pagedItems,
      total,
      page: safePage,
      pageSize,
      totalPages,
      stats,
      models,
      defaultModel,
      templates: AGENT_TEMPLATES,
      canCreate: profile.isSuperAdmin || profile.permissions.includes('agent:create') || profile.permissions.includes('agent:manage_all'),
      canReview,
    });
  } catch (err) {
    logger.error(`handleListManagedAgents failed: ${err}`);
    sendErr(res, 500, `获取智能体列表失败: ${err}`);
  }
}

export async function handleGetManagedAgent(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)$/);
    const agentId = match ? decodeURIComponent(match[1]) : '';
    if (!agentId) {
      sendErr(res, 400, '缺少智能体 ID');
      return;
    }

    const profile = await getUserAuthProfile(ctx.accountId);
    if (!profile || profile.status !== 'active') {
      sendErr(res, 403, '账号状态不可用');
      return;
    }

    const cfg = getAgentConfig();
    const rawList = getConfiguredAgentsList(cfg);
    const idx = rawList.findIndex((a: any) => a?.id === agentId);
    if (idx < 0) {
      sendErr(res, 404, '智能体不存在');
      return;
    }

    const meta = await platformDB.getAgentMetadata(agentId);
    if (!canUserViewAgentTemplateWithProfile(profile, agentId, meta)) {
      sendErr(res, 403, '无权查看该智能体或模板');
      return;
    }

    const [users, pinnedIds] = await Promise.all([
      platformDB.listUserProfiles(),
      platformDB.listUserStudioAgentIds(ctx.accountId),
    ]);
    const ownerNameMap = new Map(users.map((u) => [u.accountId, u.nickname || u.username]));
    const isGlobalManager = profile.isSuperAdmin || profile.permissions.includes('agent:manage_all');
    const entry = rawList[idx] as Record<string, any>;
    const agent = await buildEnrichedAgent(
      entry,
      idx,
      meta,
      ownerNameMap,
      ctx.accountId,
      profile.isSuperAdmin,
      isGlobalManager,
      new Set(pinnedIds),
    );

    const workspace = resolveWorkspaceDir({ id: agentId, workspace: entry.workspace });
    const soulContent = readTextSafe(path.join(workspace, 'SOUL.md'));
    const agentsMdContent = readTextSafe(path.join(workspace, 'AGENTS.md'));
    const identityContent = readTextSafe(path.join(workspace, 'IDENTITY.md'));

    // 预览他人模板时严格排除 MEMORY.md / USER.md 等私密记忆文件
    const TEMPLATE_SAFE_FILES = new Set(['SOUL.md', 'AGENTS.md', 'IDENTITY.md']);
    let workspaceFiles: string[] = [];
    try {
      if (fs.existsSync(workspace)) {
        workspaceFiles = fs
          .readdirSync(workspace)
          .filter((name) => name.endsWith('.md') && (agent.isMine || isGlobalManager || TEMPLATE_SAFE_FILES.has(name)))
          .sort();
      }
    } catch {
      workspaceFiles = [];
    }

    const models = await listAvailablePlatformModels(cfg);
    sendOk(res, {
      agent,
      soulContent,
      agentsMdContent,
      identityContent,
      workspaceFiles,
      models,
    });
  } catch (err) {
    logger.error(`handleGetManagedAgent failed: ${err}`);
    sendErr(res, 500, `读取智能体详情失败: ${err}`);
  }
}

export async function handleCreateManagedAgent(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const allowed = await hasAnyPermission(ctx.accountId, ['agent:create', 'agent:manage_all']);
    if (!allowed) {
      sendErr(res, 403, '当前角色暂无创建智能体权限');
      return;
    }

    const body = await parseBody<{
      id?: string;
      name?: string;
      model?: string;
      thinking_default?: string;
      category?: string;
      description?: string;
      tags?: string[];
      visibility?: string;
      allowed_role_ids?: string[];
      avatar_icon?: string;
      avatar_color?: string;
      soul_content?: string;
      agents_md_content?: string;
    }>(req);

    const name = String(body.name || '').trim();
    if (!name || name.length > 40) {
      sendErr(res, 400, '请填写 1-40 字的智能体名称');
      return;
    }

    const rawId = String(body.id || '').trim();
    const agentId = rawId ? normalizeAgentId(rawId) : generateAgentId();
    if (!agentId || agentId.length < 2 || agentId.length > 32 || !/^[a-z0-9][a-z0-9_-]*$/.test(agentId)) {
      sendErr(res, 400, '智能体 ID 仅支持 2-32 位小写字母、数字、连字符或下划线');
      return;
    }
    if (RESERVED_AGENT_IDS.has(agentId)) {
      sendErr(res, 400, `智能体 ID「${agentId}」为系统保留标识，请更换`);
      return;
    }

    const cfg = getAgentConfig();
    const currentList = [...getConfiguredAgentsList(cfg)];
    if (currentList.some((a: any) => a?.id === agentId)) {
      sendErr(res, 409, `智能体 ID「${agentId}」已存在`);
      return;
    }

    const rootDir = resolveAgentRootDir();
    const workspace = path.join(rootDir, 'workspaces', agentId);
    const agentStateDir = path.join(rootDir, 'agents', agentId, 'agent');
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(agentStateDir, { recursive: true });

    const defaultPrimary = extractModelString(cfg.agents?.defaults?.model);
    const requestedModel = String(body.model || '').trim();
    if (requestedModel && !(await canUserUseModel(ctx.accountId, requestedModel))) {
      sendErr(res, 403, `当前角色无权为智能体配置模型「${requestedModel}」`);
      return;
    }
    const creatorProfile = await getUserAuthProfile(ctx.accountId);
    const model = requestedModel || (
      canUserUseModelWithProfile(creatorProfile, defaultPrimary)
        ? defaultPrimary
        : (creatorProfile?.allowedModels?.[0] || '')
    );
    const thinkingRaw = String(body.thinking_default || 'medium').trim().toLowerCase();
    const thinkingDefault = (ALLOWED_THINKING.has(thinkingRaw) ? thinkingRaw : 'medium') as
      | 'off'
      | 'minimal'
      | 'low'
      | 'medium'
      | 'high'
      | 'xhigh'
      | 'adaptive';
    const category = String(body.category || '通用助手').trim().slice(0, 24) || '通用助手';
    const description = String(body.description || '').trim().slice(0, 300);
    const visibilityRaw = String(body.visibility || 'private').trim();
    const requestedVisibility: platformDB.AgentVisibility = visibilityRaw === 'public' ? 'public' : 'private';
    const canDirectPublic = await hasAnyPermission(ctx.accountId, ['agent:review', 'agent:manage_all']);
    let visibility: platformDB.AgentVisibility = requestedVisibility;
    let reviewStatus: platformDB.AgentReviewStatus = 'none';
    let reviewedBy = '';
    let reviewedAt = 0;
    let pendingReviewSubmitted = false;
    if (requestedVisibility === 'public') {
      if (canDirectPublic) {
        visibility = 'public';
        reviewStatus = 'approved';
        reviewedBy = ctx.username;
        reviewedAt = Date.now();
      } else {
        visibility = 'private';
        reviewStatus = 'pending_review';
        pendingReviewSubmitted = true;
      }
    }
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
      : [];
    const allowedRoleIds: string[] = [];
    const avatarIcon = String(body.avatar_icon || 'bot').trim() || 'bot';
    const avatarColor = ALLOWED_COLORS.has(String(body.avatar_color || '')) ? String(body.avatar_color) : 'indigo';

    const soulContent = body.soul_content?.trim()
      ? body.soul_content
      : defaultSoulMarkdown(name, description);
    const agentsMdContent = body.agents_md_content?.trim()
      ? body.agents_md_content
      : defaultAgentsMarkdown(name);
    const identityContent = defaultIdentityMarkdown(name, category, description, ctx.username);

    writeTextSafe(path.join(workspace, 'SOUL.md'), soulContent);
    writeTextSafe(path.join(workspace, 'AGENTS.md'), agentsMdContent);
    writeTextSafe(path.join(workspace, 'IDENTITY.md'), identityContent);

    const newEntry: Record<string, unknown> = {
      id: agentId,
      name,
      workspace,
      ...(model ? { model } : {}),
      thinkingDefault,
    };

    const nextCfg = withConfiguredAgentsList(cfg, [...currentList, newEntry]);
    await saveManagedAgentConfig(nextCfg);

    const meta = await platformDB.upsertAgentMetadata({
      agentId,
      ownerAccountId: ctx.accountId,
      visibility,
      category,
      description,
      tags,
      avatarIcon,
      avatarColor,
      allowedRoleIds,
      reviewStatus,
      reviewNote: '',
      reviewedBy,
      reviewedAt,
      isFeatured: false,
    });

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: pendingReviewSubmitted ? 'agent.create_pending_review' : 'agent.create',
      targetType: 'agent',
      targetId: agentId,
      detail: { name, model, visibility: meta.visibility, requestedVisibility, reviewStatus: meta.reviewStatus, category },
    });

    sendOk(
      res,
      {
        pendingReviewSubmitted,
        agent: {
          id: agentId,
          name,
          model,
          thinkingDefault,
          workspace,
          isDefault: false,
          isSystem: false,
          isMine: true,
          isFeatured: false,
          isPinned: false,
          inStudio: true,
          studioGroup: 'mine',
          ownerAccountId: ctx.accountId,
          ownerName: ctx.username,
          visibility: meta.visibility,
          reviewStatus: meta.reviewStatus,
          reviewNote: meta.reviewNote,
          category: meta.category,
          description: meta.description,
          tags: meta.tags,
          avatarIcon: meta.avatarIcon,
          avatarColor: meta.avatarColor,
          allowedRoleIds: meta.allowedRoleIds,
          canManage: true,
          hasSoul: true,
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
        },
      },
      201,
    );
  } catch (err) {
    logger.error(`handleCreateManagedAgent failed: ${err}`);
    sendErr(res, 500, `创建智能体失败: ${err}`);
  }
}

export async function handleUpdateManagedAgent(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)$/);
    const agentId = match ? decodeURIComponent(match[1]) : '';
    if (!agentId) {
      sendErr(res, 400, '缺少智能体 ID');
      return;
    }

    const cfg = getAgentConfig();
    const currentList = [...getConfiguredAgentsList(cfg)];
    const idx = currentList.findIndex((a: any) => a?.id === agentId);
    if (idx < 0) {
      sendErr(res, 404, '智能体不存在');
      return;
    }

    const existingMeta = await platformDB.getAgentMetadata(agentId);
    const canManage = await canUserManageAgent(ctx.accountId, existingMeta?.ownerAccountId || '', Boolean(existingMeta?.isLocked));
    if (!canManage) {
      sendErr(
        res,
        403,
        existingMeta?.isLocked
          ? '该智能体为平台内置初始化主助手，提示词与规则受系统保护，不允许修改'
          : '仅智能体创建者或管理员可编辑配置',
      );
      return;
    }

    const body = await parseBody<{
      name?: string;
      model?: string;
      thinking_default?: string;
      category?: string;
      description?: string;
      tags?: string[];
      visibility?: string;
      allowed_role_ids?: string[];
      avatar_icon?: string;
      avatar_color?: string;
      soul_content?: string;
      agents_md_content?: string;
      identity_content?: string;
      owner_account_id?: string;
    }>(req);

    const existingEntry = { ...(currentList[idx] as Record<string, any>) };
    const nextName = body.name !== undefined ? String(body.name).trim() : String(existingEntry.name || agentId);
    if (!nextName || nextName.length > 40) {
      sendErr(res, 400, '智能体名称长度需在 1-40 字之间');
      return;
    }

    existingEntry.name = nextName;
    if (body.model !== undefined) {
      const m = String(body.model).trim();
      if (m && !(await canUserUseModel(ctx.accountId, m))) {
        sendErr(res, 403, `当前角色无权为智能体配置模型「${m}」`);
        return;
      }
      if (m) existingEntry.model = m;
      else delete existingEntry.model;
    }
    if (body.thinking_default !== undefined) {
      const t = String(body.thinking_default).trim().toLowerCase();
      if (ALLOWED_THINKING.has(t)) {
        existingEntry.thinkingDefault = t;
      }
    }

    const workspace = resolveWorkspaceDir({ id: agentId, workspace: existingEntry.workspace });
    if (!existingEntry.workspace) {
      existingEntry.workspace = workspace;
    }
    fs.mkdirSync(workspace, { recursive: true });

    if (body.soul_content !== undefined) {
      writeTextSafe(path.join(workspace, 'SOUL.md'), String(body.soul_content));
    }
    if (body.agents_md_content !== undefined) {
      writeTextSafe(path.join(workspace, 'AGENTS.md'), String(body.agents_md_content));
    }
    if (body.identity_content !== undefined) {
      writeTextSafe(path.join(workspace, 'IDENTITY.md'), String(body.identity_content));
    }

    currentList[idx] = existingEntry as any;
    const nextCfg = withConfiguredAgentsList(cfg, currentList);
    await saveManagedAgentConfig(nextCfg);

    const visibilityRaw = body.visibility !== undefined ? String(body.visibility).trim() : undefined;
    const requestedVisibility: platformDB.AgentVisibility | undefined =
      visibilityRaw === undefined ? undefined : (visibilityRaw === 'public' ? 'public' : 'private');
    const canDirectPublic = await hasAnyPermission(ctx.accountId, ['agent:review', 'agent:manage_all']);
    let visibility: platformDB.AgentVisibility | undefined = requestedVisibility;
    let reviewStatus: platformDB.AgentReviewStatus | undefined = undefined;
    let reviewNote: string | undefined = undefined;
    let reviewedBy: string | undefined = undefined;
    let reviewedAt: number | undefined = undefined;
    let isFeatured: boolean | undefined = undefined;
    let pendingReviewSubmitted = false;

    if (requestedVisibility === 'public') {
      if (canDirectPublic) {
        visibility = 'public';
        reviewStatus = 'approved';
        reviewNote = '';
        reviewedBy = ctx.username;
        reviewedAt = Date.now();
      } else if (existingMeta?.visibility !== 'public') {
        visibility = 'private';
        reviewStatus = 'pending_review';
        reviewNote = '';
        pendingReviewSubmitted = true;
      }
    } else if (requestedVisibility === 'private') {
      visibility = 'private';
      reviewStatus = 'none';
      reviewNote = '';
      isFeatured = false;
    }

    const canTransferOwner = await hasPermission(ctx.accountId, 'agent:manage_all');
    const nextOwnerAccountId =
      canTransferOwner && body.owner_account_id !== undefined
        ? String(body.owner_account_id || '').trim()
        : (existingMeta?.ownerAccountId ?? '');

    const meta = await platformDB.upsertAgentMetadata({
      agentId,
      ownerAccountId: nextOwnerAccountId,
      visibility,
      reviewStatus,
      reviewNote,
      reviewedBy,
      reviewedAt,
      isFeatured,
      category: body.category !== undefined ? String(body.category).trim().slice(0, 24) : undefined,
      description: body.description !== undefined ? String(body.description).trim().slice(0, 300) : undefined,
      tags: Array.isArray(body.tags)
        ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
        : undefined,
      avatarIcon: body.avatar_icon !== undefined ? String(body.avatar_icon).trim() : undefined,
      avatarColor: body.avatar_color !== undefined && ALLOWED_COLORS.has(String(body.avatar_color))
        ? String(body.avatar_color)
        : undefined,
      allowedRoleIds: [],
    });

    if (meta.visibility === 'private') {
      await platformDB.clearNonOwnerStudioPins(agentId, meta.ownerAccountId);
    }

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: pendingReviewSubmitted ? 'agent.public_review_request' : 'agent.update',
      targetType: 'agent',
      targetId: agentId,
      detail: {
        name: nextName,
        model: extractModelString(existingEntry.model),
        visibility: meta.visibility,
        reviewStatus: meta.reviewStatus,
      },
    });

    sendOk(res, {
      pendingReviewSubmitted,
      agent: {
        id: agentId,
        name: nextName,
        model: extractModelString(existingEntry.model),
        thinkingDefault: String(existingEntry.thinkingDefault || 'medium'),
        workspace,
        visibility: meta.visibility,
        reviewStatus: meta.reviewStatus,
        reviewNote: meta.reviewNote,
        isFeatured: meta.isFeatured,
        category: meta.category,
        description: meta.description,
        tags: meta.tags,
        avatarIcon: meta.avatarIcon,
        avatarColor: meta.avatarColor,
        allowedRoleIds: meta.allowedRoleIds,
        updatedAt: meta.updatedAt,
      },
    });
  } catch (err) {
    logger.error(`handleUpdateManagedAgent failed: ${err}`);
    sendErr(res, 500, `更新智能体失败: ${err}`);
  }
}

export async function handleDeleteManagedAgent(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)$/);
    const agentId = match ? decodeURIComponent(match[1]) : '';
    if (!agentId) {
      sendErr(res, 400, '缺少智能体 ID');
      return;
    }

    const cfg = getAgentConfig();
    const currentList = [...getConfiguredAgentsList(cfg)];
    const idx = currentList.findIndex((a: any) => a?.id === agentId);
    if (idx < 0) {
      sendErr(res, 404, '智能体不存在');
      return;
    }

    const targetEntry = currentList[idx] as Record<string, any>;
    const existingMeta = await platformDB.getAgentMetadata(agentId);
    if (existingMeta?.isPlatformBuiltin || existingMeta?.isLocked) {
      sendErr(res, 403, '平台内置主助手受系统保护，不允许删除');
      return;
    }
    const canManage = await canUserManageAgent(ctx.accountId, existingMeta?.ownerAccountId || '', Boolean(existingMeta?.isLocked));
    if (!canManage) {
      sendErr(res, 403, '仅智能体创建者或管理员可删除该智能体');
      return;
    }

    if (Boolean(targetEntry.default) || idx === 0 || currentList.length <= 1) {
      sendErr(res, 400, '默认主智能体受系统保护，不可删除');
      return;
    }

    const nextList = currentList.filter((a: any) => a?.id !== agentId);
    const nextCfg = withConfiguredAgentsList(cfg, nextList);
    await saveManagedAgentConfig(nextCfg, {
      allowedAgentRosterRemovals: [agentId],
      unsetPaths: [['agents', 'entries', agentId]],
      allowConfigSizeDrop: true,
    });
    await platformDB.deleteAgentMetadata(agentId);

    // 强制彻底清理该自建智能体的独立工作区目录与状态目录（不允许保留残留）
    let prunedWorkspace = false;
    let prunedAgentDir = false;
    const rootDir = resolveAgentRootDir();
    const workspaceBase = path.resolve(rootDir, 'workspaces');
    const targetWs = path.resolve(resolveWorkspaceDir({ id: agentId, workspace: targetEntry.workspace }));
    if (targetWs.startsWith(workspaceBase + path.sep) && fs.existsSync(targetWs)) {
      fs.rmSync(targetWs, { recursive: true, force: true });
      prunedWorkspace = true;
    }
    const agentsBase = path.resolve(rootDir, 'agents');
    const targetAgentDir = path.resolve(agentsBase, agentId);
    if (targetAgentDir.startsWith(agentsBase + path.sep) && fs.existsSync(targetAgentDir)) {
      fs.rmSync(targetAgentDir, { recursive: true, force: true });
      prunedAgentDir = true;
    }

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: 'agent.delete',
      targetType: 'agent',
      targetId: agentId,
      detail: { name: targetEntry.name || agentId, prunedWorkspace, prunedAgentDir },
    });

    sendOk(res, { deleted: true, agentId, prunedWorkspace, prunedAgentDir });
  } catch (err) {
    logger.error(`handleDeleteManagedAgent failed: ${err}`);
    sendErr(res, 500, `删除智能体失败: ${err}`);
  }
}

/**
 * 彻底清理指定账号名下的全部智能体（含其内置「织枢」与所有自建/克隆智能体）：
 * 同步清理智能体名册中的条目、删除元数据，并彻底清理独立工作区与状态目录。
 */
export async function purgeAgentsOwnedByAccount(accountId: string): Promise<{
  deletedAgentIds: string[];
  prunedWorkspaces: number;
  prunedAgentDirs: number;
}> {
  const allMeta = await platformDB.listAgentMetadata();
  const ownedMetas = allMeta.filter((m) => m.ownerAccountId === accountId);
  if (ownedMetas.length === 0) {
    return { deletedAgentIds: [], prunedWorkspaces: 0, prunedAgentDirs: 0 };
  }

  const ownedIdSet = new Set(ownedMetas.map((m) => m.agentId));
  const cfg = getAgentConfig();
  const currentList = [...getConfiguredAgentsList(cfg)];
  const entryMap = new Map(currentList.map((a: any) => [String(a?.id || ''), a as Record<string, any>]));

  const removableIds = Array.from(ownedIdSet).filter((id) => {
    const entry = entryMap.get(id);
    // 保护系统全局 default 主脑不被误删（如 root 账号）
    if (entry && Boolean(entry.default)) return false;
    return true;
  });
  const removableSet = new Set(removableIds);

  const presentInConfig = removableIds.filter((id) => entryMap.has(id));
  if (presentInConfig.length > 0 && currentList.length - presentInConfig.length >= 1) {
    const nextList = currentList.filter((a: any) => !removableSet.has(String(a?.id || '')));
    const nextCfg = withConfiguredAgentsList(cfg, nextList);
    await saveManagedAgentConfig(nextCfg, {
      allowedAgentRosterRemovals: presentInConfig,
      unsetPaths: presentInConfig.map((id) => ['agents', 'entries', id]),
      allowConfigSizeDrop: true,
    });
  }

  const rootDir = resolveAgentRootDir();
  const workspaceBase = path.resolve(rootDir, 'workspaces');
  const agentsBase = path.resolve(rootDir, 'agents');
  let prunedWorkspaces = 0;
  let prunedAgentDirs = 0;

  for (const agentId of removableIds) {
    await platformDB.deleteAgentMetadata(agentId);
    const entry = entryMap.get(agentId);
    const targetWs = path.resolve(resolveWorkspaceDir({ id: agentId, workspace: entry?.workspace }));
    if (targetWs.startsWith(workspaceBase + path.sep) && fs.existsSync(targetWs)) {
      fs.rmSync(targetWs, { recursive: true, force: true });
      prunedWorkspaces++;
    }
    const targetAgentDir = path.resolve(agentsBase, agentId);
    if (targetAgentDir.startsWith(agentsBase + path.sep) && fs.existsSync(targetAgentDir)) {
      fs.rmSync(targetAgentDir, { recursive: true, force: true });
      prunedAgentDirs++;
    }
  }

  return {
    deletedAgentIds: removableIds,
    prunedWorkspaces,
    prunedAgentDirs,
  };
}

export async function handleToggleAgentStudioPin(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)\/studio-pin$/);
    const agentId = match ? decodeURIComponent(match[1]) : '';
    if (!agentId) {
      sendErr(res, 400, '缺少智能体 ID');
      return;
    }

    const profile = await getUserAuthProfile(ctx.accountId);
    if (!profile || profile.status !== 'active') {
      sendErr(res, 403, '账号状态不可用');
      return;
    }

    const cfg = getAgentConfig();
    const rawList = getConfiguredAgentsList(cfg);
    if (!rawList.some((a: any) => a?.id === agentId)) {
      sendErr(res, 404, '智能体不存在');
      return;
    }

    const meta = await platformDB.getAgentMetadata(agentId);
    if (!canUserRunAgentWithProfile(profile, agentId, meta)) {
      sendErr(res, 403, '请先将该模板克隆为您的专属智能体后再加入工坊');
      return;
    }

    const body = await parseBody<{ pinned?: boolean }>(req);
    const currentPins = await platformDB.listUserStudioAgentIds(ctx.accountId);
    const nextPinned = typeof body.pinned === 'boolean' ? body.pinned : !currentPins.includes(agentId);

    if (nextPinned) {
      await platformDB.addUserStudioAgent(ctx.accountId, agentId);
    } else {
      await platformDB.removeUserStudioAgent(ctx.accountId, agentId);
    }

    sendOk(res, { agentId, pinned: nextPinned });
  } catch (err) {
    logger.error(`handleToggleAgentStudioPin failed: ${err}`);
    sendErr(res, 500, `更新工坊收藏失败: ${err}`);
  }
}

export async function handleReviewManagedAgent(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)\/review$/);
    const agentId = match ? decodeURIComponent(match[1]) : '';
    if (!agentId) {
      sendErr(res, 400, '缺少智能体 ID');
      return;
    }

    const allowed = await hasAnyPermission(ctx.accountId, ['agent:review', 'agent:manage_all']);
    if (!allowed) {
      sendErr(res, 403, '当前角色无智能体审核与上下架权限');
      return;
    }

    const cfg = getAgentConfig();
    const rawList = getConfiguredAgentsList(cfg);
    const idx = rawList.findIndex((a: any) => a?.id === agentId);
    if (idx < 0) {
      sendErr(res, 404, '智能体不存在');
      return;
    }

    const body = await parseBody<{ decision?: string; note?: string }>(req);
    const decision = String(body.decision || '').trim();
    const note = String(body.note || '').trim().slice(0, 200);
    if (decision !== 'approve' && decision !== 'reject' && decision !== 'takedown') {
      sendErr(res, 400, '无效审核动作，支持 approve / reject / takedown');
      return;
    }

    const existing = await platformDB.getAgentMetadata(agentId);
    const now = Date.now();

    let nextMeta: platformDB.AgentMetadataRecord;
    if (decision === 'approve') {
      nextMeta = await platformDB.upsertAgentMetadata({
        agentId,
        visibility: 'public',
        reviewStatus: 'approved',
        reviewNote: note,
        reviewedBy: ctx.username,
        reviewedAt: now,
      });
    } else if (decision === 'reject') {
      nextMeta = await platformDB.upsertAgentMetadata({
        agentId,
        visibility: 'private',
        reviewStatus: 'rejected',
        reviewNote: note || '未通过公开共享审核',
        reviewedBy: ctx.username,
        reviewedAt: now,
        isFeatured: false,
      });
    } else {
      nextMeta = await platformDB.upsertAgentMetadata({
        agentId,
        visibility: 'private',
        reviewStatus: 'rejected',
        reviewNote: note || '管理员已下架收回私有',
        reviewedBy: ctx.username,
        reviewedAt: now,
        isFeatured: false,
      });
      await platformDB.clearNonOwnerStudioPins(agentId, nextMeta.ownerAccountId);
    }

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: `agent.review_${decision}`,
      targetType: 'agent',
      targetId: agentId,
      detail: { decision, note: nextMeta.reviewNote, visibility: nextMeta.visibility, reviewStatus: nextMeta.reviewStatus },
    });

    sendOk(res, {
      agentId,
      visibility: nextMeta.visibility,
      reviewStatus: nextMeta.reviewStatus,
      reviewNote: nextMeta.reviewNote,
      isFeatured: nextMeta.isFeatured,
    });
  } catch (err) {
    logger.error(`handleReviewManagedAgent failed: ${err}`);
    sendErr(res, 500, `智能体审核操作失败: ${err}`);
  }
}

export async function handleSetAgentFeatured(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)\/featured$/);
    const agentId = match ? decodeURIComponent(match[1]) : '';
    if (!agentId) {
      sendErr(res, 400, '缺少智能体 ID');
      return;
    }

    const allowed = await hasAnyPermission(ctx.accountId, ['agent:review', 'agent:manage_all']);
    if (!allowed) {
      sendErr(res, 403, '仅管理员或审核员可设置官方推荐智能体');
      return;
    }

    const cfg = getAgentConfig();
    const rawList = getConfiguredAgentsList(cfg);
    if (!rawList.some((a: any) => a?.id === agentId)) {
      sendErr(res, 404, '智能体不存在');
      return;
    }

    const existing = await platformDB.getAgentMetadata(agentId);
    const body = await parseBody<{ featured?: boolean }>(req);
    const nextFeatured = typeof body.featured === 'boolean' ? body.featured : !existing?.isFeatured;

    if (nextFeatured && existing?.ownerAccountId && existing.visibility !== 'public') {
      sendErr(res, 400, '仅已公开共享或平台内置智能体可设为官方推荐');
      return;
    }

    const nextMeta = await platformDB.upsertAgentMetadata({
      agentId,
      isFeatured: nextFeatured,
    });

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: nextFeatured ? 'agent.feature' : 'agent.unfeature',
      targetType: 'agent',
      targetId: agentId,
      detail: { featured: nextFeatured },
    });

    sendOk(res, { agentId, featured: nextMeta.isFeatured });
  } catch (err) {
    logger.error(`handleSetAgentFeatured failed: ${err}`);
    sendErr(res, 500, `设置官方推荐失败: ${err}`);
  }
}

/**
 * 基于公开/授权模板（或平台官方模板）克隆为当前账号的全新独立智能体：
 * 严格只复制人设与协作规约（SOUL.md / AGENTS.md）与基础模型配置，
 * 彻底排除原智能体的 MEMORY.md / memory/ / USER.md 等用户专属记忆与会话文件。
 */
export async function handleCloneManagedAgent(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: AgentParsedUrl,
  ctx: AgentRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/agents\/([^/]+)\/clone$/);
    const sourceAgentId = match ? decodeURIComponent(match[1]) : '';
    if (!sourceAgentId) {
      sendErr(res, 400, '缺少源模板智能体 ID');
      return;
    }

    const profile = await getUserAuthProfile(ctx.accountId);
    if (!profile || profile.status !== 'active') {
      sendErr(res, 403, '账号状态不可用');
      return;
    }

    const allowed = await hasAnyPermission(ctx.accountId, ['agent:chat', 'agent:create', 'agent:manage_all']);
    if (!allowed) {
      sendErr(res, 403, '当前角色无权基于模板创建智能体');
      return;
    }

    const cfg = getAgentConfig();
    const currentList = [...getConfiguredAgentsList(cfg)];
    const sourceEntry = currentList.find((a: any) => a?.id === sourceAgentId) as Record<string, any> | undefined;
    if (!sourceEntry) {
      sendErr(res, 404, '源模板智能体不存在');
      return;
    }

    const sourceMeta = await platformDB.getAgentMetadata(sourceAgentId);
    if (!canUserViewAgentTemplateWithProfile(profile, sourceAgentId, sourceMeta)) {
      sendErr(res, 403, '无权克隆该智能体模板');
      return;
    }

    const body = await parseBody<{ name?: string }>(req);
    const customName = String(body.name || '').trim();
    const baseName = String(sourceEntry.name || sourceAgentId);
    const nextName = (customName || `${baseName}`).slice(0, 40);

    let newAgentId = generateAgentId();
    while (currentList.some((a: any) => a?.id === newAgentId)) {
      newAgentId = generateAgentId();
    }

    const rootDir = resolveAgentRootDir();
    const sourceWorkspace = resolveWorkspaceDir({ id: sourceAgentId, workspace: sourceEntry.workspace });
    const newWorkspace = path.join(rootDir, 'workspaces', newAgentId);
    const newStateDir = path.join(rootDir, 'agents', newAgentId, 'agent');
    fs.mkdirSync(newWorkspace, { recursive: true });
    fs.mkdirSync(newStateDir, { recursive: true });

    // 严格只拷贝模板级人设与规约文件，绝不拷贝 MEMORY.md / memory/ / USER.md 等私密记忆
    const sourceSoul = readTextSafe(path.join(sourceWorkspace, 'SOUL.md'));
    const sourceAgentsMd = readTextSafe(path.join(sourceWorkspace, 'AGENTS.md'));
    const category = sourceMeta?.category && sourceMeta.category !== '平台内置' ? sourceMeta.category : '模板克隆';
    const description = sourceMeta?.description || String(sourceEntry.description || '') || `基于「${baseName}」模板创建的独立工作区智能体`;

    writeTextSafe(path.join(newWorkspace, 'SOUL.md'), sourceSoul || defaultSoulMarkdown(nextName, description));
    writeTextSafe(path.join(newWorkspace, 'AGENTS.md'), sourceAgentsMd || defaultAgentsMarkdown(nextName));
    writeTextSafe(path.join(newWorkspace, 'IDENTITY.md'), defaultIdentityMarkdown(nextName, category, description, profile.nickname || ctx.username));

    const sourceModel = extractModelString(sourceEntry.model);
    const defaultPrimary = extractModelString(cfg.agents?.defaults?.model);
    const model =
      sourceModel && canUserUseModelWithProfile(profile, sourceModel)
        ? sourceModel
        : canUserUseModelWithProfile(profile, defaultPrimary)
          ? defaultPrimary
          : (profile.allowedModels?.[0] || '');
    const thinkingDefault = ALLOWED_THINKING.has(String(sourceEntry.thinkingDefault || 'medium'))
      ? String(sourceEntry.thinkingDefault || 'medium')
      : 'medium';

    const newEntry: Record<string, unknown> = {
      id: newAgentId,
      name: nextName,
      workspace: newWorkspace,
      ...(model ? { model } : {}),
      thinkingDefault,
    };

    const nextCfg = withConfiguredAgentsList(cfg, [...currentList, newEntry]);
    await saveManagedAgentConfig(nextCfg);

    const meta = await platformDB.upsertAgentMetadata({
      agentId: newAgentId,
      ownerAccountId: ctx.accountId,
      visibility: 'private',
      category,
      description,
      tags: [...(sourceMeta?.tags || [])],
      avatarIcon: sourceMeta?.avatarIcon || 'bot',
      avatarColor: sourceMeta?.avatarColor || 'indigo',
      allowedRoleIds: [],
      reviewStatus: 'none',
      reviewNote: '',
      isFeatured: false,
      isLocked: false,
      isPlatformBuiltin: false,
      sourceAgentId,
    });

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: 'agent.clone',
      targetType: 'agent',
      targetId: newAgentId,
      detail: { sourceAgentId, sourceName: baseName, name: nextName },
    });

    sendOk(
      res,
      {
        agent: {
          id: newAgentId,
          name: nextName,
          model,
          thinkingDefault,
          workspace: newWorkspace,
          isDefault: false,
          isSystem: false,
          isPlatformBuiltin: false,
          isLocked: false,
          sourceAgentId,
          isMine: true,
          canRun: true,
          canManage: true,
          canDelete: true,
          inStudio: true,
          ownerAccountId: ctx.accountId,
          ownerName: profile.nickname || ctx.username,
          visibility: meta.visibility,
          reviewStatus: meta.reviewStatus,
          category: meta.category,
          description: meta.description,
          tags: meta.tags,
          avatarIcon: meta.avatarIcon,
          avatarColor: meta.avatarColor,
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
        },
      },
      201,
    );
  } catch (err) {
    logger.error(`handleCloneManagedAgent failed: ${err}`);
    sendErr(res, 500, `克隆智能体模板失败: ${err}`);
  }
}
