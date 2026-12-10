import { logger } from '../util/logger.js';
import { runSurfaceTurn } from '../agent/surface-runner.js';

import { getProjectKindMeta } from './kind-meta.js';

const CHATCLAW_AGENT_ID = 'nova';

interface CreatePayload {
  name: string;
  prompt: string;
  notes: string;
  taskId: string;
  model?: string;
  /** Conversation the creation runs in; new projects default to a fresh one. */
  sessionId?: string;
}

interface EditPayload {
  prompt: string;
  notes: string;
  taskId: string;
  model?: string;
  sessionId?: string;
}

interface ContextPayload {
  title: string;
  summary: string;
  kind?: string;
  model?: string;
  sessionId?: string;
  remixedFromAppId?: string;
  remixedFromName?: string;
}

export async function dispatchMiniprogramCreateToAgent(
  accountId: string,
  agentId: string,
  payload: CreatePayload,
): Promise<void> {
  const text = [
    '[小程序创建请求]',
    `task_id: ${payload.taskId}`,
    `accountId: ${accountId}`,
    `agent_id: ${agentId || CHATCLAW_AGENT_ID}`,
    `name: ${payload.name || '(auto-generate)'}`,
    `prompt: ${payload.prompt}`,
    `notes: ${payload.notes || '(none)'}`,
    '',
    '请先调用 loomcraft_miniprogram.create 创建项目并获取 project_dir 与 quick_start 目录清单。',
    `create 时必须原样传入 task_id=${payload.taskId}，并务必填写清晰可读的项目名称 name、简洁摘要 summary 与正确的 kind（miniapp / minigame / dashboard / slides / scene3d / promo）；项目创建后系统会立即推送初始基座到右侧预览区并在后台预热共享依赖池。`,
    '【极速开发指引】',
    '1. create 已生成标准基座、内置工具库与 docs/ 文档，无需逐个遍历读取空模板或重写 docs/；拿到 project_dir 后直接并行编写核心业务代码（app/ 前端源码与 server/index.js 后端接口）。',
    '2. 充分利用基座预置能力减少样板代码：小程序直接复用 app/src/utils/api.js 与 app/src/styles/base.css；小游戏复用 app/src/loom-game-sdk.js；大屏复用内置 ScreenShell / PanelBox / KpiTicker / EChartCard / ChartPresets 组件；交互式演讲 PPT（slides）重点只更新 app/src/data/slides.json 与 data/slides.json（严禁破坏内置满屏缩放舞台、严禁修改 server/index.js 的专属通道与单遥控独占锁协议、严禁在 ?remote=1 演讲者遥控器页面混入面向观众的投票/问卷/弹幕等模块）；3D 交互展厅（scene3d）重点定制 app/src/scene/buildScene.js 与 app/src/data/scene-config.json（已内置 Three.js OrbitControls、热点飞行定位与拆解动效）；动态宣传视频/海报（promo）重点定制 app/src/data/storyboard.json 与 App.vue 舞台动效（务必保留全屏自适应舞台以及 window.__renderAt(t)、window.__setPromoMode 和 window.__promoMeta 供后端导出 1080p MP4 与 PNG 海报）。',
    '3. 项目后端必须直接在 server/index.js 导出 handle(req, ctx) 按 req.path 子路径处理，禁止创建 express/router 或 app.listen()；前端调用项目后端统一走对应前缀（/api/miniprogram/{appId}/...、/api/minigame/{appId}/...、/api/dashboard/{appId}/...、/api/slides/{appId}/...、/api/scene3d/{appId}/... 或 /api/promo/{appId}/...）。',
    '4. 禁止自行运行 npm install / npm run build / vite build，也禁止直接编辑 dist/。',
    `5. 编码完成后，直接调用一次 loomcraft_miniprogram.build 并传入 auto_ready=true、summary 与 task_id=${payload.taskId}，即可一步完成规范门禁校验、极速增量构建、Worker 重载与就绪发布（无需再串行单独调用 validate_project / update / set_ready）。`,
    `6. 若构建或校验失败再按报错精准修复后重试；若最终无法完成必须调用 loomcraft_miniprogram.set_failed 并传入 task_id=${payload.taskId}。`,
    '',
    '【数据保全 · 强制】',
    'data/ 目录存放业务数据（数据库文件及其 -wal/-shm），属于不可再生资产：',
    '1. 禁止删除、清空、重置、移动或重建 data/ 目录及其中的任何文件。',
    '2. 禁止调用任何会清除已有记录的接口或语句来“清理测试数据”。测试收尾时不允许删除任何业务记录。',
    '3. 禁止修改数据库文件路径，禁止 DROP TABLE / 删表重建；改表结构必须用 ALTER TABLE 增量迁移。',
    '4. 禁止把默认值强行写回已有配置（如把用户设置的上限改回初始值）。',
    '5. 如需造测试数据，只能写入独立的测试库文件（如 data/test.db）并使用独立接口路径；测试结束后只删除该测试文件。',
    '6. data/ 下四个基座设计配置（scene-config.json / dataset.json / slides.json / storyboard.json）可以用 write_file 修改内容，用于与 app/src/data/ 内的副本保持一致；数据库文件、-wal/-shm 与 data/files/ 上传附件禁止任何读写。',
  ].join('\n');
  await dispatchToAgent(
    accountId,
    agentId,
    text,
    { task_id: payload.taskId },
    { model: payload.model, sessionId: payload.sessionId },
  );
}

export async function dispatchMiniprogramEditToAgent(
  accountId: string,
  appId: string,
  agentId: string,
  payload: EditPayload,
): Promise<void> {
  const text = [
    '[小程序继续完善请求]',
    `task_id: ${payload.taskId}`,
    `app_id: ${appId}`,
    `accountId: ${accountId}`,
    `agent_id: ${agentId || CHATCLAW_AGENT_ID}`,
    `prompt: ${payload.prompt}`,
    `notes: ${payload.notes || '(none)'}`,
    '',
    '请先调用 loomcraft_miniprogram.get 获取项目目录和文件清单（files）。',
    '【极速增量迭代指引】',
    '1. 根据 files 清单仅读取与本次需求直接相关的源码文件（通常只需 app/src/ 与 server/index.js），不要浪费轮次遍历无关目录或重写 docs/。',
    '2. 优先使用局部精准修改（Edit/Patch）变更目标代码，避免为了局部改动而整文件重写数百行未变代码。',
    '3. 项目后端必须直接在 server/index.js 导出 handle(req, ctx) 按 req.path 子路径处理，禁止创建 express/router 或 app.listen()；前端调用后端统一使用项目专属 API 前缀，禁止直接编辑 dist/。',
    '4. 禁止自行运行 npm install / npm run build / vite build。',
    `5. 修改完成后，直接调用一次 loomcraft_miniprogram.build 并传入 auto_ready=true、summary 与 task_id=${payload.taskId}，即可一步完成规范校验、极速构建（依赖未变自动秒跳 npm install）、Worker 重载与发布就绪。`,
    `6. 若最终失败必须调用 loomcraft_miniprogram.set_failed 并传入 task_id=${payload.taskId}。`,
    '',
    '【数据保全 · 强制】',
    'data/ 目录存放用户已产生的真实业务数据（数据库文件及其 -wal/-shm），属于不可再生资产：',
    '1. 禁止删除、清空、重置、移动或重建 data/ 目录及其中的任何文件。',
    '2. 禁止调用任何会清除已有记录的接口或语句（例如 DELETE 全表、逐条撤销接口如 /undo）来“清理测试数据”。测试收尾时不允许删除任何业务记录。',
    '3. 禁止修改数据库文件路径，禁止 DROP TABLE / 删表重建；需要改表结构时必须用 ALTER TABLE 增量迁移，并保证既有数据不丢失。',
    '4. 禁止把默认值强行写回已有配置（如把用户设置的上限改回初始值）。',
    '5. 如需造测试数据，只能写入独立的测试库文件（如 data/test.db）并使用独立接口路径；测试结束后只删除该测试文件，绝不触碰正式数据库。',
    '6. build / validate 不会清空 data/，也不需要为了“干净”而删除它。',
    '7. data/ 下四个基座设计配置（scene-config.json / dataset.json / slides.json / storyboard.json）可以用 write_file 修改内容，用于与 app/src/data/ 内的副本保持一致；数据库文件、-wal/-shm 与 data/files/ 上传附件禁止任何读写。',
  ].join('\n');
  await dispatchToAgent(
    accountId,
    agentId,
    text,
    { app_id: appId, task_id: payload.taskId },
    { model: payload.model, sessionId: payload.sessionId },
  );
}

export async function dispatchMiniprogramContextToAgent(
  accountId: string,
  appId: string,
  agentId: string,
  payload: ContextPayload,
): Promise<void> {
  const kindMeta = getProjectKindMeta(payload.kind);
  const apiPrefix = `${kindMeta.apiPrefixBase}/${appId}`;
  const isRemix = Boolean(payload.remixedFromAppId);
  const text = [
    isRemix ? '[复刻做同款项目上下文请求]' : '[小程序上下文请求]',
    `app_id: ${appId}`,
    `kind: ${kindMeta.kind}（${kindMeta.label}）`,
    `accountId: ${accountId}`,
    `agent_id: ${agentId || CHATCLAW_AGENT_ID}`,
    `title: ${payload.title || '(untitled)'}`,
    `summary: ${payload.summary || '(none)'}`,
    ...(isRemix
      ? [`remixed_from: ${payload.remixedFromName || payload.remixedFromAppId}（原项目已完整复制到当前独立项目 ${appId}，前后端与数据目录完全独立）`]
      : []),
    '',
    isRemix
      ? `用户刚刚从发现广场「做同款」复刻了这个${kindMeta.label}，系统已将其完整复制为当前用户的独立项目（新 app_id: ${appId}）。`
      : '这是一条用户主动发送给你的项目上下文消息。',
    `请先调用 loomcraft_miniprogram.get（传入 app_id="${appId}"）获取该独立项目的当前信息、README、文件结构与访问方式。`,
    '注意：前端源码目录是 app/，后端源码目录是 server/，dist/ 仅为构建产物目录。',
    `注意：前端访问项目后端时，应统一走 ${apiPrefix}/... 前缀，严禁引用原项目 ID。`,
    '注意：项目后端只应在 server/index.js 中实现 handle(req, ctx)，并匹配 req.path 子路径，不应创建独立 Express 服务。',
    isRemix
      ? '读取完成后，请向用户简洁介绍该复刻项目当前已具备的功能模块，并列出 3~4 个可直接动手定制修改的方向，等待用户告诉你要怎么改。'
      : '读取完成后先向用户总结当前项目状态、已有能力和可继续完善的方向。',
    '在用户继续提出明确修改要求前，不要直接调用 update、set_ready 或 set_failed，也不要创建新的任务记录。',
    '当用户后续给出明确修改要求后，再按需调用相关工具针对此独立项目执行修改与构建。',
  ].join('\n');
  await dispatchToAgent(
    accountId,
    agentId,
    text,
    { app_id: appId },
    { model: payload.model, sessionId: payload.sessionId },
  );
}

async function dispatchToAgent(
  accountId: string,
  agentId: string,
  content: string,
  extra: Record<string, unknown> = {},
  overrides: { model?: string; thinkingLevel?: string; sessionId?: string } = {},
): Promise<void> {
  await runSurfaceTurn({
    accountId,
    agentId: agentId || CHATCLAW_AGENT_ID,
    sessionId: overrides.sessionId,
    // Project work is serialised per project: two conversations must never edit
    // the same source tree at the same time.
    projectId: typeof extra.app_id === 'string' ? extra.app_id : undefined,
    text: content,
    source: 'project',
    model: overrides.model,
    thinkingLevel: overrides.thinkingLevel,
  });
}
