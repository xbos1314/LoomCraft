import { Type } from '@sinclair/typebox';
import path from 'node:path';
import fs from 'node:fs';
import { logger } from '../util/logger.js';
import * as miniprogramDB from '../db/miniprograms.js';
import * as messageDB from '../db/message.js';
import * as storage from './storage.js';
import { initializeMinigameTemplate } from './releases.js';
import { initializeDashboardTemplate } from './dashboard-base.js';
import { initializeSlidesTemplate } from './slides-base.js';
import { initializeScene3DTemplate } from './scene3d-base.js';
import { initializePromoTemplate } from './promo-base.js';
import { getProjectKindMeta, normalizeProjectKind } from './kind-meta.js';
import { parseDatasetFromFile, parseDatasetFromText } from './dataset-parser.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import { buildMiniprogramProject, warmSharedBuildPool } from './build.js';
import { reloadMiniprogramCustomApi } from './custom-api.js';
import { formatValidationErrors, validateMiniprogramProject } from './validator.js';
import {
  batchWriteProjectFiles,
  deleteProjectFile,
  editProjectFile,
  importProjectFile,
  readProjectFile,
  writeProjectFile,
  type ProjectFileContext,
} from './file-ops.js';
import { getFilePath } from '../media/fileStorage.js';
import { PathSandboxError, assertPathWithin } from '../engine/tools/path-guard.js';
import { payloadToToolResult, type LoomToolDefinition, type ToolExecutionContext } from '../engine/tools/types.js';

interface MiniprogramToolParams {
  action:
    | 'create'
    | 'get'
    | 'update'
    | 'update_profile'
    | 'list'
    | 'list_files'
    | 'read_file'
    | 'write_file'
    | 'edit_file'
    | 'delete_file'
    | 'batch_write_files'
    | 'import_file'
    | 'build'
    | 'set_ready'
    | 'set_failed'
    | 'create_task'
    | 'update_task'
    | 'validate_project'
    | 'parse_dataset';
  accountId?: string;
  task_id?: string;
  agentId?: string;
  app_id?: string;
  kind?: miniprogramDB.ProjectKind;
  category?: string;
  name?: string;
  prompt?: string;
  notes?: string;
  task_type?: 'create' | 'update' | 'build' | 'manual_update';
  task_status?: 'pending' | 'running' | 'completed' | 'failed';
  templateName?: string;
  page?: number;
  page_size?: number;
  subdir?: string;
  summary?: string;
  description?: string;
  sqlite_path?: string;
  public_url?: string;
  error?: string;
  result_message_id?: string;
  request_message_id?: string;
  dataset_file_path?: string;
  dataset_text?: string;
  sheet_name?: string;
  auto_ready?: boolean;
  path?: string;
  content?: string;
  source?: 'workspace' | 'storage';
  source_path?: string;
  overwrite?: boolean;
  start_line?: number;
  end_line?: number;
  edits?: Array<{ target: string; replacement: string }>;
  files?: Array<{ path: string; content: string }>;
}

const ChatClawMiniprogramSchema = Type.Object({
  action: Type.Union([
    Type.Literal('create'),
    Type.Literal('get'),
    Type.Literal('update'),
    Type.Literal('update_profile'),
    Type.Literal('list'),
    Type.Literal('list_files'),
    Type.Literal('read_file'),
    Type.Literal('write_file'),
    Type.Literal('edit_file'),
    Type.Literal('delete_file'),
    Type.Literal('batch_write_files'),
    Type.Literal('import_file'),
    Type.Literal('build'),
    Type.Literal('set_ready'),
    Type.Literal('set_failed'),
    Type.Literal('create_task'),
    Type.Literal('update_task'),
    Type.Literal('validate_project'),
    Type.Literal('parse_dataset'),
  ]),
  accountId: Type.Optional(Type.String()),
  task_id: Type.Optional(Type.String()),
  agentId: Type.Optional(Type.String()),
  app_id: Type.Optional(Type.String()),
  kind: Type.Optional(
    Type.Union([
      Type.Literal('miniapp'),
      Type.Literal('minigame'),
      Type.Literal('dashboard'),
      Type.Literal('slides'),
      Type.Literal('scene3d'),
      Type.Literal('promo'),
    ]),
  ),
  category: Type.Optional(Type.String()),
  name: Type.Optional(Type.String()),
  prompt: Type.Optional(Type.String()),
  notes: Type.Optional(Type.String()),
  task_type: Type.Optional(Type.Union([
    Type.Literal('create'),
    Type.Literal('update'),
    Type.Literal('build'),
    Type.Literal('manual_update'),
  ])),
  task_status: Type.Optional(Type.Union([
    Type.Literal('pending'),
    Type.Literal('running'),
    Type.Literal('completed'),
    Type.Literal('failed'),
  ])),
  templateName: Type.Optional(Type.String()),
  page: Type.Optional(Type.Number()),
  page_size: Type.Optional(Type.Number()),
  subdir: Type.Optional(Type.String()),
  summary: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  sqlite_path: Type.Optional(Type.String()),
  public_url: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
  result_message_id: Type.Optional(Type.String()),
  request_message_id: Type.Optional(Type.String()),
  dataset_file_path: Type.Optional(Type.String()),
  dataset_text: Type.Optional(Type.String()),
  sheet_name: Type.Optional(Type.String()),
  auto_ready: Type.Optional(Type.Boolean()),
  path: Type.Optional(Type.String()),
  content: Type.Optional(Type.String()),
  source: Type.Optional(
    Type.Union([Type.Literal('workspace'), Type.Literal('storage')], {
      description:
        'action=import_file 的源：workspace=你的工作区（下载默认落这里），storage=账号文件存储（用户上传或 download_file target=storage 的文件）',
    }),
  ),
  source_path: Type.Optional(
    Type.String({
      description: 'action=import_file 的源路径：source=workspace 时为工作区相对路径（如 downloads/a.png），source=storage 时为 file_id',
    }),
  ),
  overwrite: Type.Optional(Type.Boolean({ description: 'action=import_file 时允许覆盖已存在的目标文件' })),
  start_line: Type.Optional(Type.Number()),
  end_line: Type.Optional(Type.Number()),
  edits: Type.Optional(
    Type.Array(
      Type.Object({
        target: Type.String(),
        replacement: Type.String(),
      }),
    ),
  ),
  files: Type.Optional(
    Type.Array(
      Type.Object({
        path: Type.String(),
        content: Type.String(),
      }),
    ),
  ),
});

async function dispatchMiniprogramAction(
  params: MiniprogramToolParams,
  ctx?: ToolExecutionContext,
): Promise<any> {
  if (ctx) {
    // Server-side identity always wins over any model-supplied accountId/agentId.
    params = { ...params, accountId: ctx.accountId, agentId: ctx.agentId };
  }
  const fileCtx: ProjectFileContext = {
    accountId: params.accountId?.trim() || '',
    agentId: params.agentId,
    isSuperAdmin: Boolean(ctx?.isSuperAdmin),
  };
  switch (params.action) {
    case 'create':
      return await handleCreate(params);
    case 'get':
      return await handleGet(params);
    case 'update':
      return await handleUpdate(params);
    case 'update_profile':
      return await handleUpdateProfile(params);
    case 'list':
      return await handleList(params);
    case 'list_files':
      return await handleListFiles(params);
    case 'read_file':
      return await handleReadFile(params, fileCtx);
    case 'write_file':
      return await handleWriteFile(params, fileCtx);
    case 'edit_file':
      return await handleEditFile(params, fileCtx);
    case 'delete_file':
      return await handleDeleteFile(params, fileCtx);
    case 'batch_write_files':
      return await handleBatchWriteFiles(params, fileCtx);
    case 'import_file':
      return await handleImportFile(params, fileCtx, ctx);
    case 'build':
      return await handleBuild(params, ctx);
    case 'set_ready':
      return await handleSetReady(params);
    case 'set_failed':
      return await handleSetFailed(params);
    case 'create_task':
      return await handleCreateTask(params);
    case 'update_task':
      return await handleUpdateTask(params);
    case 'validate_project':
      return await handleValidateProject(params);
    case 'parse_dataset':
      return await handleParseDataset(params);
    default:
      return { ok: false, error: `Unknown action: ${params.action}` };
  }
}

const MINIPROGRAM_TOOL_DESCRIPTION =
  'LoomCraft 智造工具：创建、查询、更新、构建并交付六大品类作品（小程序/小游戏/数据大屏/演讲 PPT/3D 展厅/宣传视频）。' +
  '【源码读写】请使用 action=read_file / write_file / edit_file / delete_file / batch_write_files 托管读写项目源码，禁止依赖宿主机绝对路径工具。' +
  '【图片/音视频/字体等二进制资源】用 action=import_file：把工作区（source=workspace，下载默认落在 downloads/）或账号存储（source=storage + file_id）里的文件搬进 app/public/**，服务端直接复制字节，不要用 write_file 传 base64。' +
  '【极速交付】build 时传入 auto_ready=true、summary 与 task_id 可一次完成规范校验、增量构建、Worker 重载与 set_ready 发布。' +
  '【改名称/简介】请用 action=update_profile，不要用 action=create。' +
  '【数据保全】严禁删除/清空/重置 data/ 目录及数据库文件，改表必须增量 ALTER TABLE。';

export function createMiniprogramTool(): LoomToolDefinition<MiniprogramToolParams> {
  return {
    name: 'loomcraft_miniprogram',
    description: MINIPROGRAM_TOOL_DESCRIPTION,
    parameters: ChatClawMiniprogramSchema as unknown as Record<string, unknown>,
    requiredPermissions: ['agent:chat'],
    ownership: [{ paramName: 'app_id', kind: 'project' }],
    concurrency: 'serial',
    audit: true,
    async execute(params, ctx: ToolExecutionContext) {
      const bound: MiniprogramToolParams = {
        ...params,
        accountId: ctx.accountId,
        agentId: ctx.agentId,
      };
      try {
        const result = await dispatchMiniprogramAction(bound, ctx);
        return payloadToToolResult(result);
      } catch (err: any) {
        logger.error(`loomcraft_miniprogram[${params.action}] failed: ${err}`);
        return payloadToToolResult({ ok: false, error: err.message });
      }
    },
  };
}

export function registerMiniprogramTools(registry: { register(tool: LoomToolDefinition<any>): void }): void {
  registry.register(createMiniprogramTool());
}

/** Session behind the chat message that opened this task (if any). */
async function resolveTaskSessionId(taskId: string, accountId: string): Promise<string> {
  try {
    const task = await miniprogramDB.getMiniprogramTaskById(String(taskId));
    if (!task?.requestMessageId) return '';
    const message = await messageDB.getMessageById(task.requestMessageId);
    if (!message || message.accountId !== accountId) return '';
    return String(message.sessionId || '');
  } catch {
    return '';
  }
}

async function handleCreate(params: MiniprogramToolParams): Promise<any> {
  const { accountId, agentId } = requireAccountContext(params, { requireAgentId: true });

  // 防呆护栏：create 绝不应该带 app_id。
  // 若调用方传了 app_id，说明它想「改」一个已有项目，而不是「新建」——
  // 直接报错并指向正确方法，避免凭空生成一堆用不上的空项目。
  if (params.app_id) {
    const existing = await miniprogramDB.getMiniprogramByAppId(params.app_id);
    if (existing) {
      return {
        ok: false,
        error: `action=create 不能用于修改已有项目（app_id=${params.app_id} 已存在）。请改用 action=update_profile 修改名称/简介，或 action=update 修改其他字段。`,
      };
    }
    return {
      ok: false,
      error: `action=create 不接受 app_id（收到 ${params.app_id}）。请去掉 app_id 以新建项目，或改用 action=update_profile 修改已有项目。`,
    };
  }

  const kind: miniprogramDB.ProjectKind = normalizeProjectKind(params.kind);
  const meta = getProjectKindMeta(kind);
  const idPrefix = meta.idPrefix;
  const routePrefix = meta.routePrefix;
  const appId = `${idPrefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  let initialDataset = null;
  if (kind === 'dashboard') {
    if (params.dataset_file_path) {
      initialDataset = parseDatasetFromFile(params.dataset_file_path, params.sheet_name);
    } else if (params.dataset_text) {
      initialDataset = parseDatasetFromText(params.dataset_text);
    }
  }

  const projectPaths =
    kind === 'minigame'
      ? initializeMinigameTemplate({
          appId,
          name: params.name,
          prompt: params.prompt,
          notes: params.notes,
          templateName: params.templateName || meta.defaultTemplate,
        })
      : kind === 'dashboard'
        ? initializeDashboardTemplate({
            appId,
            name: params.name,
            prompt: params.prompt,
            notes: params.notes,
            templateName: params.templateName || meta.defaultTemplate,
            dataset: initialDataset,
          })
        : kind === 'slides'
          ? initializeSlidesTemplate({
              appId,
              name: params.name,
              prompt: params.prompt,
              notes: params.notes,
              templateName: params.templateName || meta.defaultTemplate,
            })
          : kind === 'scene3d'
            ? initializeScene3DTemplate({
                appId,
                name: params.name,
                prompt: params.prompt,
                notes: params.notes,
                templateName: params.templateName || meta.defaultTemplate,
              })
            : kind === 'promo'
              ? initializePromoTemplate({
                  appId,
                  name: params.name,
                  prompt: params.prompt,
                  notes: params.notes,
                  templateName: params.templateName || meta.defaultTemplate,
                })
              : storage.initializeProjectTemplate({
                  appId,
                  name: params.name,
                  prompt: params.prompt,
                  notes: params.notes,
                });
  const publicUrl = params.public_url || `${routePrefix}/${appId}/`;
  const initialSummary =
    params.summary?.trim() || (params.prompt?.trim() ? params.prompt.trim().slice(0, 120) : '');
  const project = await miniprogramDB.createMiniprogram({
    appId,
    accountId,
    agentId,
    kind,
    category: params.category,
    name: params.name?.trim() || appId,
    summary: initialSummary,
    rootDir: projectPaths.rootDir,
    appDir: projectPaths.appDir,
    dataDir: projectPaths.dataDir,
    distDir: projectPaths.distDir,
    publicPath: `${routePrefix}/${appId}`,
    publicUrl,
    templateName: params.templateName || meta.defaultTemplate,
  });
  // Conversation that asked for this project. The chat feedback below belongs to
  // it; without the id the message lands in no session at all and the user sees
  // their request answered in a conversation that no longer shows the answer.
  let taskSessionId = '';
  if (params.task_id != null && params.task_id != '') {
    await miniprogramDB.updateMiniprogramTask(params.task_id, {
      appId,
      status: 'running',
    });
    // Permanent project ↔ conversation binding: the project remembers the
    // conversation that asked for it, so later revisions land in the same thread.
    taskSessionId = await resolveTaskSessionId(params.task_id, accountId);
    if (taskSessionId) await miniprogramDB.setProjectAgentSession(appId, taskSessionId);
  }

  // Immediately push chat feedback + WS event so the right-side preview loads right away
  try {
    const previewUrl = `/preview/${kind}/${project.appId}/`;
    const createdPayload = {
      type: 'miniprogram_created',
      app_id: project.appId,
      kind,
      name: project.name,
      summary: project.summary || initialSummary,
      status: project.status,
      preview_url: previewUrl,
      public_url: project.publicUrl,
      agent_id: project.agentId,
    };
    const savedMsg = await messageDB.createMessage({
      accountId: project.accountId,
      agentId: project.agentId,
      sessionId: taskSessionId || undefined,
      direction: 'outbound',
      contentType: 'miniprogram_created',
      content: JSON.stringify(createdPayload),
    });
    sendToClientByAccountId(project.accountId, {
      type: 'message',
      id: savedMsg.id,
      agent_id: project.agentId,
      direction: 'outbound',
      contentType: 'miniprogram_created',
      content: savedMsg.content,
      session_id: taskSessionId || undefined,
      app_id: project.appId,
      kind,
      title: project.name,
      summary: project.summary || initialSummary,
      timestamp: savedMsg.createdAt,
      read: savedMsg.read,
    });
    sendToClientByAccountId(project.accountId, {
      type: 'miniprogram_created',
      app_id: project.appId,
      kind,
      name: project.name,
      summary: project.summary || initialSummary,
      status: project.status,
      preview_url: previewUrl,
      public_url: project.publicUrl,
      agent_id: project.agentId,
    });
  } catch (err) {
    logger.warn(`Failed to broadcast miniprogram_created event for ${project.appId}: ${err}`);
  }

  // Fire-and-forget warm-up of shared build dependency pool while the agent writes code
  void warmSharedBuildPool().catch((err) => {
    logger.warn(`Background warmSharedBuildPool failed: ${err}`);
  });

  const apiPrefix = `${meta.apiPrefixBase}/${project.appId}`;
  const keyFiles =
    kind === 'minigame'
      ? ['app/index.html', 'app/src/loom-game-sdk.js', 'server/index.js']
      : kind === 'dashboard'
        ? ['app/src/App.vue', 'app/src/data/dataset.json', 'app/src/components/EChartCard.vue', 'app/src/utils/chartPresets.js', 'server/index.js']
        : kind === 'slides'
          ? ['app/src/data/slides.json', 'app/src/App.vue', 'app/src/utils/pptxExport.js', 'server/index.js']
          : kind === 'scene3d'
            ? ['app/src/scene/buildScene.js', 'app/src/data/scene-config.json', 'app/src/App.vue', 'server/index.js']
            : kind === 'promo'
              ? ['app/src/data/storyboard.json', 'app/src/App.vue', 'server/index.js']
              : ['app/src/App.vue', 'app/src/utils/api.js', 'app/src/styles/base.css', 'server/index.js'];

  return {
    ok: true,
    project: formatProject(project, projectPaths),
    quick_start: {
      kind,
      api_prefix: apiPrefix,
      key_files: keyFiles,
      files: storage.listProjectFiles(project.appId),
      tip: '基座与标准 docs/ 已就绪，无需逐个遍历读取模板或重写 docs/；请直接编写业务源码，完成后调用 build(auto_ready=true, summary, task_id) 一步交付。',
    },
  };
}

async function handleGet(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  return {
    ok: true,
    project: formatProject(project),
    files: storage.listProjectFiles(project.appId),
  };
}

async function handleUpdate(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  if (params.sqlite_path) {
    storage.assertPathInsideProject(project.appId, params.sqlite_path);
  }
  const updated = await miniprogramDB.updateMiniprogram(params.app_id, {
    name: params.name,
    summary: params.summary,
    description: params.description,
    sqlitePath: params.sqlite_path,
    publicUrl: params.public_url,
  });
  if (updated) {
    sendToClientByAccountId(project.accountId, {
      type: 'miniprogram_updated',
      app_id: updated.appId,
      kind: updated.kind,
      name: updated.name,
      summary: updated.summary,
      status: updated.status,
      agent_id: updated.agentId,
    });
  }
  return { ok: true, project: formatProject(updated!) };
}

/**
 * 专门用于修改小程序的「名称 / 简介 / 描述」。
 *
 * 与 handleUpdate 分离的原因：
 *   handleUpdate 会同时接受 sqlite_path / public_url 等易混参数，而
 *   `action=create` 与 `action=update` 仅一字之差，智能体极易误用。
 *   本方法只认 app_id + name/summary/description，语义单一，不会误建新项目。
 *
 * 写入路径走服务进程内的 miniprogramDB（SQLite，WAL 模式），写入即刻落盘，
 * 因此不会出现「改了文件却被内存副本覆盖回滚」的问题。
 */
async function handleUpdateProfile(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }

  const name = params.name?.trim();
  const summary = params.summary?.trim();
  const description = params.description?.trim();

  if (!name && !summary && !description) {
    return {
      ok: false,
      error: '至少需要提供 name / summary / description 之一',
    };
  }
  if (name !== undefined && name.length === 0) {
    return { ok: false, error: 'name 不能为空字符串' };
  }
  if (name !== undefined && name.length > 64) {
    return { ok: false, error: 'name 长度不能超过 64' };
  }

  const updated = await miniprogramDB.updateMiniprogram(params.app_id, {
    name,
    summary,
    description,
  });
  if (updated) {
    sendToClientByAccountId(project.accountId, {
      type: 'miniprogram_updated',
      app_id: updated.appId,
      kind: updated.kind,
      name: updated.name,
      summary: updated.summary,
      status: updated.status,
      agent_id: updated.agentId,
    });
  }

  return {
    ok: true,
    project: formatProject(updated!),
    changed: {
      name: updated!.name,
      summary: updated!.summary,
      description: updated!.description,
    },
    message: `小程序名称/简介已更新：${updated!.name}`,
  };
}

async function handleList(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  const result = await miniprogramDB.queryMiniprograms({
    accountId,
    page: params.page || 1,
    pageSize: params.page_size || 20,
  });
  return {
    ok: true,
    page: result.page,
    page_size: result.pageSize,
    total: result.total,
    items: result.data.map((project) => formatProject(project)),
  };
}

async function handleListFiles(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const files = storage.listProjectFiles(project.appId, params.subdir || '');
  return {
    ok: true,
    app_id: project.appId,
    base_dir: params.subdir ? path.join(project.rootDir, params.subdir) : project.rootDir,
    files,
  };
}

async function handleBuild(
  params: MiniprogramToolParams,
  ctx?: ToolExecutionContext,
): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const result = await buildMiniprogramProject(project.appId, {
    isSuperAdmin: Boolean(ctx?.isSuperAdmin),
  });
  const reloadResult = await reloadMiniprogramCustomApi(project);
  const validation = validateMiniprogramProject(project.appId, project.kind);
  if (!validation.ok) {
    const message = formatValidationErrors(validation);
    await miniprogramDB.updateMiniprogram(project.appId, {
      status: 'failed',
      lastError: message,
    });
    return {
      ok: false,
      error: message,
      validation,
    };
  }
  if (params.auto_ready) {
    const finalized = await finalizeProjectReady(project, {
      summary: params.summary,
      taskId: params.task_id,
    });
    return {
      ok: true,
      ready_finalized: true,
      app_id: project.appId,
      project: formatProject(finalized),
      dist_index_path: result.dist_index_path,
      install_output: result.install_output,
      build_output: result.build_output,
      install_skipped: result.install_skipped,
      pool_used: result.pool_used,
      duration_ms: result.duration_ms,
      custom_api_reloaded: reloadResult.reloaded,
      custom_api_pid: reloadResult.pid,
    };
  }

  await miniprogramDB.updateMiniprogram(project.appId, {
    status: 'ready',
    lastError: '',
  });
  sendToClientByAccountId(project.accountId, {
    type: 'miniprogram_updated',
    app_id: project.appId,
    kind: project.kind,
    name: project.name,
    summary: project.summary,
    status: 'ready',
    preview_url: `/preview/${project.kind}/${project.appId}/`,
    agent_id: project.agentId,
  });
  return {
    ok: true,
    app_id: project.appId,
    dist_index_path: result.dist_index_path,
    install_output: result.install_output,
    build_output: result.build_output,
    install_skipped: result.install_skipped,
    pool_used: result.pool_used,
    duration_ms: result.duration_ms,
    custom_api_reloaded: reloadResult.reloaded,
    custom_api_pid: reloadResult.pid,
  };
}

async function finalizeProjectReady(
  project: miniprogramDB.Miniprogram,
  opts: { summary?: string; taskId?: string } = {},
): Promise<miniprogramDB.Miniprogram> {
  const updated = await miniprogramDB.updateMiniprogram(project.appId, {
    status: 'ready',
    summary: opts.summary ?? project.summary,
    lastError: '',
  });
  const finalProject = updated ?? project;
  const targetTask = opts.taskId != null && opts.taskId !== ''
    ? await miniprogramDB.getMiniprogramTaskById(opts.taskId)
    : await miniprogramDB.getLatestTaskByAppId(project.accountId, project.appId);
  const nextVersion = await miniprogramDB.getNextMiniprogramRevisionVersion(project.appId);
  await miniprogramDB.createMiniprogramRevision({
    appId: project.appId,
    accountId: project.accountId,
    agentId: project.agentId,
    version: nextVersion,
    changeSummary: opts.summary ?? project.summary,
    promptSnapshot: targetTask?.prompt ?? '',
    createdAt: Date.now(),
  });
  // 未发布时公开路由必然 403（`/scene3d/<id>/` 要求 publishStatus=published），
  // 因此对外只给预览地址，避免用户点开就撞上「暂未发布上线」的拦截页。
  const isPublished = finalProject.publishStatus === 'published';
  const previewUrl = `/preview/${finalProject.kind}/${finalProject.appId}/`;
  const payload = {
    type: 'miniprogram_result',
    app_id: finalProject.appId,
    name: finalProject.name,
    summary: finalProject.summary,
    status: finalProject.status,
    public_url: isPublished ? finalProject.publicUrl : previewUrl,
    preview_url: previewUrl,
    publish_status: finalProject.publishStatus,
    agent_id: finalProject.agentId,
  };
  const savedMsg = await messageDB.createMessage({
    accountId: project.accountId,
    agentId: project.agentId,
    sessionId: project.agentSessionId || undefined,
    direction: 'outbound',
    contentType: 'miniprogram_result',
    content: JSON.stringify(payload),
  });
  sendToClientByAccountId(project.accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: project.agentId,
    direction: 'outbound',
    contentType: 'miniprogram_result',
    content: savedMsg.content,
    session_id: project.agentSessionId || undefined,
    app_id: project.appId,
    title: finalProject.name,
    summary: finalProject.summary,
    timestamp: savedMsg.createdAt,
    read: savedMsg.read,
  });
  sendToClientByAccountId(project.accountId, {
    type: 'miniprogram_ready',
    app_id: finalProject.appId,
    kind: finalProject.kind,
    name: finalProject.name,
    summary: finalProject.summary,
    status: finalProject.status,
    preview_url: `/preview/${finalProject.kind}/${finalProject.appId}/`,
    public_url: finalProject.publicUrl,
    agent_id: finalProject.agentId,
  });
  if (targetTask != null) {
    await miniprogramDB.updateMiniprogramTask(targetTask.id, {
      status: 'completed',
      resultMessageId: savedMsg.id,
      errorMessage: '',
    });
  }
  return finalProject;
}

async function handleSetReady(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const validation = validateMiniprogramProject(project.appId, project.kind);
  if (!validation.ok) {
    const message = formatValidationErrors(validation);
    await miniprogramDB.updateMiniprogram(project.appId, {
      status: 'failed',
      lastError: message,
    });
    return {
      ok: false,
      error: message,
      validation,
    };
  }
  const finalized = await finalizeProjectReady(project, {
    summary: params.summary,
    taskId: params.task_id,
  });
  return { ok: true, project: formatProject(finalized) };
}

async function handleSetFailed(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const updated = await miniprogramDB.updateMiniprogram(project.appId, {
    status: 'failed',
    lastError: params.error || 'Unknown error',
  });
  const targetTask = params.task_id != null && params.task_id != ''
    ? await miniprogramDB.getMiniprogramTaskById(params.task_id)
    : await miniprogramDB.getLatestTaskByAppId(project.accountId, project.appId);
  if (targetTask != null) {
    await miniprogramDB.updateMiniprogramTask(targetTask.id, {
      status: 'failed',
      errorMessage: params.error || 'Unknown error',
    });
  }
  return { ok: true, project: formatProject(updated!) };
}

async function handleCreateTask(params: MiniprogramToolParams): Promise<any> {
  const { accountId, agentId } = requireAccountContext(params, { requireAgentId: true });
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const task = await miniprogramDB.createMiniprogramTask({
    appId: project.appId,
    accountId: project.accountId,
    agentId,
    taskType: params.task_type || 'manual_update',
    status: params.task_status || 'running',
    prompt: params.prompt || '智能体开始执行项目修改',
    notes: params.notes || '',
    requestMessageId: params.request_message_id || '',
  });
  return {
    ok: true,
    task: formatTask(task),
  };
}

async function handleUpdateTask(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.task_id) {
    return { ok: false, error: 'task_id is required' };
  }
  const task = await miniprogramDB.getMiniprogramTaskById(params.task_id);
  if (!task) {
    return { ok: false, error: `Task not found: ${params.task_id}` };
  }
  if (task.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const updated = await miniprogramDB.updateMiniprogramTask(params.task_id, {
    appId: params.app_id,
    taskType: params.task_type,
    prompt: params.prompt,
    notes: params.notes,
    status: params.task_status,
    requestMessageId: params.request_message_id,
    resultMessageId: params.result_message_id,
    errorMessage: params.error,
  });
  return {
    ok: true,
    task: updated ? formatTask(updated) : null,
  };
}

async function handleValidateProject(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.app_id) {
    return { ok: false, error: 'app_id is required' };
  }
  const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
  if (!project) {
    return { ok: false, error: `Project not found: ${params.app_id}` };
  }
  if (project.accountId !== accountId) {
    return { ok: false, error: 'Not authorized' };
  }
  const validation = validateMiniprogramProject(project.appId, project.kind);
  if (!validation.ok) {
    return {
      ok: false,
      error: formatValidationErrors(validation),
      validation,
    };
  }
  return {
    ok: true,
    validation,
  };
}

async function handleParseDataset(params: MiniprogramToolParams): Promise<any> {
  const { accountId } = requireAccountContext(params);
  if (!params.dataset_file_path && !params.dataset_text) {
    return { ok: false, error: 'dataset_file_path 或 dataset_text 至少提供一项' };
  }
  const parsed = params.dataset_file_path
    ? parseDatasetFromFile(params.dataset_file_path, params.sheet_name)
    : parseDatasetFromText(params.dataset_text || '');

  let writtenPaths: string[] = [];
  if (params.app_id) {
    const project = await miniprogramDB.getMiniprogramByAppId(params.app_id);
    if (!project) {
      return { ok: false, error: `Project not found: ${params.app_id}` };
    }
    if (project.accountId !== accountId) {
      return { ok: false, error: 'Not authorized' };
    }
    const paths = storage.getMiniprogramProjectPaths(project.appId);
    const serialized = JSON.stringify(parsed, null, 2);
    const dataTarget = path.join(paths.dataDir, 'dataset.json');
    const srcTarget = path.join(paths.appDir, 'src', 'data', 'dataset.json');
    fs.mkdirSync(path.dirname(dataTarget), { recursive: true });
    fs.mkdirSync(path.dirname(srcTarget), { recursive: true });
    fs.writeFileSync(dataTarget, serialized, 'utf8');
    fs.writeFileSync(srcTarget, serialized, 'utf8');
    writtenPaths = [dataTarget, srcTarget];
  }

  return {
    ok: true,
    dataset_summary: {
      sourceName: parsed.sourceName,
      sourceFormat: parsed.sourceFormat,
      sheetName: parsed.sheetName,
      availableSheets: parsed.availableSheets,
      rowCount: parsed.rowCount,
      columns: parsed.columns,
      previewRows: parsed.previewRows,
    },
    written_paths: writtenPaths,
  };
}


// ============ Managed project file operations (replace host read/write/edit) ============

function requireFileContext(params: MiniprogramToolParams, ctx: ProjectFileContext): ProjectFileContext {
  const accountId = (params.accountId || ctx.accountId || '').trim();
  if (!accountId) throw new Error('accountId is required');
  if (!params.app_id) throw new Error('app_id is required');
  return { ...ctx, accountId, agentId: params.agentId || ctx.agentId };
}

async function handleReadFile(params: MiniprogramToolParams, ctx: ProjectFileContext): Promise<any> {
  const scoped = requireFileContext(params, ctx);
  if (!params.path) return { ok: false, error: 'path is required' };
  return readProjectFile(params.app_id!, scoped, params.path, params.start_line, params.end_line);
}

async function handleWriteFile(params: MiniprogramToolParams, ctx: ProjectFileContext): Promise<any> {
  const scoped = requireFileContext(params, ctx);
  if (!params.path) return { ok: false, error: 'path is required' };
  if (typeof params.content !== 'string') return { ok: false, error: 'content is required' };
  return writeProjectFile(params.app_id!, scoped, params.path, params.content);
}

async function handleEditFile(params: MiniprogramToolParams, ctx: ProjectFileContext): Promise<any> {
  const scoped = requireFileContext(params, ctx);
  if (!params.path) return { ok: false, error: 'path is required' };
  if (!Array.isArray(params.edits) || params.edits.length === 0) {
    return { ok: false, error: 'edits 不能为空' };
  }
  return editProjectFile(params.app_id!, scoped, params.path, params.edits);
}

async function handleDeleteFile(params: MiniprogramToolParams, ctx: ProjectFileContext): Promise<any> {
  const scoped = requireFileContext(params, ctx);
  if (!params.path) return { ok: false, error: 'path is required' };
  return deleteProjectFile(params.app_id!, scoped, params.path);
}

async function handleBatchWriteFiles(params: MiniprogramToolParams, ctx: ProjectFileContext): Promise<any> {
  const scoped = requireFileContext(params, ctx);
  if (!Array.isArray(params.files) || params.files.length === 0) {
    return { ok: false, error: 'files 不能为空' };
  }
  return batchWriteProjectFiles(params.app_id!, scoped, params.files);
}

/** `fileId` is `<uuid>` plus the original extension; anything else is a path escape attempt. */
const STORAGE_FILE_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:\.[A-Za-z0-9]{1,10})?$/;

/**
 * 把沙箱里的一个已存在文件搬进项目。
 *
 * 源解析必须由本层完成：工作区与项目目录同机但不同根，两者各自有独立校验，
 * 中间没有任何一条通道能让二进制"走过去"——这条就是那条通道，且全程服务端
 * `copyFile`，字节不经过模型上下文。
 */
async function handleImportFile(
  params: MiniprogramToolParams,
  ctx: ProjectFileContext,
  toolCtx?: ToolExecutionContext,
): Promise<any> {
  const scoped = requireFileContext(params, ctx);
  if (!params.path) return { ok: false, error: 'path 是目标文件路径（项目内相对路径，如 app/public/assets/cover.png）' };
  const sourceKind = params.source ?? 'workspace';
  const sourcePath = String(params.source_path || '').trim();
  if (!sourcePath) {
    return {
      ok: false,
      error:
        sourceKind === 'storage'
          ? 'source_path 是账号存储里的 file_id（download_file target=storage 返回值里的 file_id）'
          : 'source_path 是工作区相对路径（download_file 默认落在 downloads/<文件名>，可先用 workspace_file list 确认）',
    };
  }

  let absolute: string;
  let label: string;
  if (sourceKind === 'storage') {
    if (!STORAGE_FILE_ID.test(sourcePath)) {
      return { ok: false, error: `file_id 格式不合法：${sourcePath}` };
    }
    absolute = getFilePath(sourcePath, scoped.accountId);
    label = `storage:${sourcePath}`;
  } else {
    const root = toolCtx?.workspaceDir;
    if (!root) return { ok: false, error: '当前会话没有工作区，无法按 workspace 导入' };
    try {
      // 两种写法都要收：`download_file` 同时返回绝对 path 与 relative_path，
      // 模型很可能直接抄前者；绝对路径也必须落在工作区沙箱内。
      const candidate = path.isAbsolute(sourcePath) ? sourcePath : path.join(root, sourcePath);
      absolute = assertPathWithin(candidate, [root]);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof PathSandboxError ? `源路径必须位于工作区内：${sourcePath}` : String(err),
      };
    }
    label = `workspace:${sourcePath}`;
  }

  return importProjectFile(params.app_id!, scoped, absolute, params.path, {
    overwrite: params.overwrite === true,
    sourceLabel: label,
  });
}

function requireAccountContext(
  params: MiniprogramToolParams,
  options: { requireAgentId?: boolean } = {},
): { accountId: string; agentId: string } {
  if (!params.accountId) {
    throw new Error('accountId is required');
  }
  const accountId = params.accountId.trim();
  if (!accountId.startsWith('chatclaw_')) {
    throw new Error(`Invalid accountId: ${params.accountId}`);
  }
  const agentId = params.agentId?.trim() || 'nova';
  if (options.requireAgentId && !params.agentId?.trim()) {
    throw new Error('agentId is required');
  }
  return { accountId, agentId };
}

function formatProject(project: miniprogramDB.Miniprogram, projectPaths?: storage.MiniprogramProjectPaths) {
  const paths = projectPaths ?? storage.getMiniprogramProjectPaths(project.appId);
  return {
    app_id: project.appId,
    name: project.name,
    summary: project.summary,
    status: project.status,
    agent_id: project.agentId,
    public_url: project.publicUrl,
    project_dir: project.rootDir,
    app_dir: paths.appDir,
    docs_dir: paths.docsDir,
    data_dir: paths.dataDir,
    dist_dir: paths.distDir,
    server_dir: paths.serverDir,
    readme_path: paths.readmePath,
    sqlite_path: project.sqlitePath,
    last_error: project.lastError,
  };
}

function formatTask(task: miniprogramDB.MiniprogramTask) {
  return {
    id: task.id,
    app_id: task.appId,
    account_id: task.accountId,
    agent_id: task.agentId,
    task_type: task.taskType,
    status: task.status,
    prompt: task.prompt,
    notes: task.notes,
    request_message_id: task.requestMessageId,
    result_message_id: task.resultMessageId,
    error_message: task.errorMessage,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
  };
}
