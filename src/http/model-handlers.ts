import http from 'node:http';
import * as platformDB from '../db/platform.js';
import { hasPermission } from '../auth/rbac.js';
import { requireAuth, sendJson, parseBody } from './server.js';
import type { ParsedUrl, RequestContext } from './server.js';
import {
  getModelDefaults,
  listAgentsBoundToModel,
  listAgentsBoundToProvider,
  listEnabledModels,
  setModelDefaults,
  toResolvedProvider,
} from '../engine/llm/model-registry.js';
import { getAdapterRegistry } from '../engine/llm/adapters/adapter-registry.js';
import { getSecretBox, maskSecret } from '../engine/crypto/secret-box.js';
import { THINKING_LEVELS, normalizeThinkingLevel } from '../engine/llm/types.js';
import { logger } from '../util/logger.js';

export interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  api: string;
  authHeader: boolean;
  sampleModelId: string;
  sampleModelName: string;
  description: string;
}

export const SUPPORTED_MODEL_PROTOCOLS = [
  { value: 'openai-completions', label: 'OpenAI Completions (/chat/completions)' },
  { value: 'anthropic-messages', label: 'Anthropic Messages (/v1/messages)' },
  { value: 'openai-responses', label: 'OpenAI Responses (/responses)' },
  { value: 'google-generative-ai', label: 'Google Generative AI (Gemini)' },
  { value: 'ollama', label: 'Ollama 本地协议' },
] as const;

export const THINKING_LEVEL_OPTIONS = THINKING_LEVELS;

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/anthropic',
    api: 'anthropic-messages',
    authHeader: true,
    sampleModelId: 'deepseek-chat',
    sampleModelName: 'DeepSeek Chat',
    description: '深度求索官方接口，支持 Anthropic / OpenAI 双协议',
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    baseUrl: 'https://api.minimaxi.com/anthropic',
    api: 'anthropic-messages',
    authHeader: true,
    sampleModelId: 'MiniMax-M4',
    sampleModelName: 'MiniMax-M4',
    description: 'MiniMax 多模态与长上下文大模型接口',
  },
  {
    id: 'openai',
    label: 'OpenAI / 兼容网关',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    authHeader: true,
    sampleModelId: 'gpt-4o',
    sampleModelName: 'GPT-4o',
    description: '标准 OpenAI 协议，适用于 OpenAI / OneAPI / NewAPI 等网关',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    api: 'anthropic-messages',
    authHeader: false,
    sampleModelId: 'claude-sonnet-4-5',
    sampleModelName: 'Claude Sonnet 4.5',
    description: 'Anthropic Claude 官方 Messages 协议接口',
  },
  {
    id: 'dashscope',
    label: '通义千问 DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    api: 'openai-completions',
    authHeader: true,
    sampleModelId: 'qwen-max',
    sampleModelName: 'Qwen Max',
    description: '阿里云百炼通义千问 OpenAI 兼容接口',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    api: 'openai-completions',
    authHeader: true,
    sampleModelId: 'glm-4-plus',
    sampleModelName: 'GLM-4 Plus',
    description: '智谱开放平台 GLM 系列大模型接口',
  },
  {
    id: 'moonshot',
    label: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    api: 'openai-completions',
    authHeader: true,
    sampleModelId: 'kimi-k2-0905-preview',
    sampleModelName: 'Kimi K2',
    description: '月之暗面 Kimi 长上下文模型接口',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    api: 'openai-completions',
    authHeader: true,
    sampleModelId: 'Qwen/Qwen3-235B-A22B',
    sampleModelName: 'Qwen3-235B',
    description: '多模型托管聚合推理平台',
  },
  {
    id: 'ollama',
    label: '本地 Ollama / vLLM',
    baseUrl: 'http://127.0.0.1:11434/v1',
    api: 'ollama',
    authHeader: false,
    sampleModelId: 'qwen2.5-coder:32b',
    sampleModelName: 'Qwen2.5 Coder 32B',
    description: '局域网或本机私有化部署推理服务',
  },
];

function sendOk(res: http.ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { code: 0, data });
}

async function ensureModelManagePerm(
  res: http.ServerResponse,
  ctx: RequestContext | null,
): Promise<RequestContext | null> {
  const authCtx = requireAuth(ctx);
  if (!(await hasPermission(authCtx.accountId, 'model:manage'))) {
    sendJson(res, 403, { code: 4030, error: '权限不足：需要模型管理权限 (model:manage)' });
    return null;
  }
  return authCtx;
}

export function maskApiKey(apiKey: unknown): string {
  return maskSecret(String(apiKey || ''));
}

export function normalizeProviderId(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
}

function normalizeInputModalities(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const set = new Set<string>(['text']);
  for (const item of arr) {
    if (['text', 'image', 'audio', 'video', 'file'].includes(item)) set.add(item);
  }
  return Array.from(set);
}

interface ModelEntryBody {
  id?: string;
  name?: string;
  alias?: string;
  reasoning?: boolean;
  /** Model-level default thinking level; '' / 'auto' / null clears it (inherit). */
  thinkingDefault?: string | null;
  thinking_default?: string | null;
  input?: string[];
  contextWindow?: number;
  context_window?: number;
  maxTokens?: number;
  max_tokens?: number;
  enabled?: boolean;
  cost?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
  } | null;
}

interface NormalizedEntryInput {
  modelId: string;
  name: string;
  alias: string;
  reasoning: boolean;
  thinkingDefault: string;
  inputModalities: string[];
  contextWindow: number;
  maxTokens: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  enabled: boolean;
}

function normalizeModelThinkingDefault(raw: unknown, current: string): string {
  if (raw === undefined) return current;
  if (raw === null) return '';
  const value = String(raw).trim().toLowerCase();
  // Empty / auto / inherit all mean "no model-level preference".
  if (!value || value === 'auto' || value === 'inherit' || value === 'default') return '';
  if ((THINKING_LEVELS as string[]).includes(value)) return value;
  // Unknown values are dropped rather than 400'd: the console only ever sends
  // values from the dropdown, and a stale client should not block a save.
  return '';
}

function normalizeEntryInput(
  body: ModelEntryBody,
  existing?: platformDB.ModelEntryRecord | null,
): NormalizedEntryInput {
  const modelId = String(body.id ?? existing?.modelId ?? '').trim();
  const name = String(body.name ?? existing?.name ?? modelId).trim() || modelId;
  const reasoning = body.reasoning !== undefined ? Boolean(body.reasoning) : (existing?.reasoning ?? true);
  const thinkingDefault = normalizeModelThinkingDefault(
    body.thinkingDefault !== undefined ? body.thinkingDefault : body.thinking_default,
    existing?.thinkingDefault ?? '',
  );
  const inputModalities =
    body.input !== undefined
      ? normalizeInputModalities(body.input)
      : normalizeInputModalities(existing?.inputModalities);
  const contextWindow = Math.max(
    1024,
    Math.floor(Number(body.contextWindow ?? body.context_window ?? existing?.contextWindow ?? 128000) || 128000),
  );
  const maxTokens = Math.max(
    256,
    Math.floor(Number(body.maxTokens ?? body.max_tokens ?? existing?.maxTokens ?? 16384) || 16384),
  );
  const cost = body.cost === null ? {} : (body.cost ?? undefined);
  const pickCost = (key: 'input' | 'output' | 'cacheRead' | 'cacheWrite', current: number): number => {
    if (cost && cost[key] !== undefined && cost[key] !== null) {
      const value = Number(cost[key]);
      if (Number.isFinite(value) && value >= 0) return value;
    }
    return current;
  };
  return {
    modelId,
    name,
    alias: String(body.alias ?? existing?.alias ?? '').trim(),
    reasoning,
    // Non-reasoning models can only run at `off`, so a stored level would be a lie.
    thinkingDefault: reasoning ? thinkingDefault : '',
    inputModalities,
    contextWindow,
    maxTokens,
    costInput: pickCost('input', existing?.costInput ?? 0),
    costOutput: pickCost('output', existing?.costOutput ?? 0),
    costCacheRead: pickCost('cacheRead', existing?.costCacheRead ?? 0),
    costCacheWrite: pickCost('cacheWrite', existing?.costCacheWrite ?? 0),
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : (existing?.enabled ?? true),
  };
}

export interface ModelsOverviewPayload {
  mode: string;
  defaults: {
    primary: string;
    fallbacks: string[];
    thinkingDefault: string;
  };
  providers: Array<Record<string, unknown>>;
  presets: ProviderPreset[];
  protocols: ReadonlyArray<{ value: string; label: string }>;
  thinkingLevels: readonly string[];
  stats: Record<string, number>;
}

/**
 * Build the model-management payload straight from `platform.db`.
 * The JSON shape is the contract the web console consumes, so it stays stable
 * across storage refactors.
 */
export async function buildModelsOverviewPayload(): Promise<ModelsOverviewPayload> {
  const [providers, entries, defaults, agents] = await Promise.all([
    platformDB.listModelProviders(),
    platformDB.listModelEntries(),
    getModelDefaults(),
    platformDB.listManagedAgents(),
  ]);

  const boundMap = new Map<string, Array<{ id: string; name: string }>>();
  for (const agent of agents) {
    if (!agent.modelRef) continue;
    const list = boundMap.get(agent.modelRef) || [];
    list.push({ id: agent.id, name: agent.name || agent.id });
    boundMap.set(agent.modelRef, list);
  }

  const enabledEntries = await listEnabledModels();
  const enabledIds = new Set(enabledEntries.map((e) => e.fullId));

  let modelCount = 0;
  let enabledModelCount = 0;
  let reasoningModelCount = 0;
  let visionModelCount = 0;

  const providerPayload = providers.map((provider) => {
    const models = entries
      .filter((entry) => entry.providerId === provider.id)
      .map((entry) => {
        modelCount += 1;
        if (entry.enabled) enabledModelCount += 1;
        if (entry.reasoning) reasoningModelCount += 1;
        if (entry.inputModalities.includes('image')) visionModelCount += 1;
        return {
          id: entry.modelId,
          fullId: entry.fullId,
          providerId: entry.providerId,
          name: entry.name,
          alias: entry.alias,
          reasoning: entry.reasoning,
          thinkingDefault: entry.thinkingDefault,
          input: entry.inputModalities,
          contextWindow: entry.contextWindow,
          maxTokens: entry.maxTokens,
          cost:
            entry.costInput || entry.costOutput || entry.costCacheRead || entry.costCacheWrite
              ? {
                  input: entry.costInput,
                  output: entry.costOutput,
                  cacheRead: entry.costCacheRead,
                  cacheWrite: entry.costCacheWrite,
                }
              : null,
          enabled: entry.enabled && provider.enabled,
          isPrimary: entry.fullId === defaults.primary,
          isFallback: defaults.fallbacks.includes(entry.fullId),
          boundAgents: boundMap.get(entry.fullId) || [],
        };
      });

    return {
      id: provider.id,
      label: provider.label,
      baseUrl: provider.baseUrl,
      api: provider.protocol,
      authHeader: provider.authHeader,
      hasApiKey: Boolean(provider.apiKeyEncrypted),
      apiKeyMasked: provider.apiKeyMask,
      enabled: provider.enabled,
      modelCount: models.length,
      models,
    };
  });

  const primary =
    defaults.primary && enabledIds.has(defaults.primary)
      ? defaults.primary
      : enabledEntries[0]?.fullId || defaults.primary;

  return {
    mode: 'merge',
    defaults: {
      primary,
      fallbacks: defaults.fallbacks.filter((id) => enabledIds.has(id)),
      thinkingDefault: defaults.thinkingDefault,
    },
    providers: providerPayload,
    presets: PROVIDER_PRESETS,
    protocols: SUPPORTED_MODEL_PROTOCOLS,
    thinkingLevels: THINKING_LEVEL_OPTIONS,
    stats: {
      providerCount: providers.length,
      modelCount,
      enabledModelCount,
      reasoningModelCount,
      visionModelCount,
    },
  };
}

// ============ HTTP Route Handlers ============

export async function handleModelsOverview(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;
  sendOk(res, await buildModelsOverviewPayload());
}

export async function handleModelsUpdateDefaults(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const body = await parseBody<{
    primary?: string;
    fallbacks?: string[];
    thinkingDefault?: string;
    thinking_default?: string;
    mode?: string;
  }>(req);

  const current = await getModelDefaults();
  const primary = String(body.primary ?? current.primary ?? '').trim();
  const rawFallbacks = Array.isArray(body.fallbacks)
    ? body.fallbacks.map((v) => String(v || '').trim()).filter((v) => Boolean(v) && v !== primary)
    : current.fallbacks;
  const fallbacks = Array.from(new Set<string>(rawFallbacks));

  const thinkingRaw = String(body.thinkingDefault ?? body.thinking_default ?? current.thinkingDefault ?? 'low')
    .trim()
    .toLowerCase();
  const known = THINKING_LEVEL_OPTIONS as readonly string[];
  if (!known.includes(thinkingRaw)) {
    sendJson(res, 400, { code: 4001, error: `不支持的思考强度级别: ${thinkingRaw}` });
    return;
  }

  await setModelDefaults({
    primary,
    fallbacks,
    thinkingDefault: normalizeThinkingLevel(thinkingRaw),
  });
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.update_defaults',
    targetType: 'model_defaults',
    targetId: primary || 'default',
    detail: { primary, fallbacks, thinkingDefault: thinkingRaw },
  });

  sendOk(res, await buildModelsOverviewPayload());
}

export async function handleModelProviderCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const body = await parseBody<{
    id?: string;
    label?: string;
    baseUrl?: string;
    base_url?: string;
    apiKey?: string;
    api_key?: string;
    api?: string;
    authHeader?: boolean;
    auth_header?: boolean;
    models?: ModelEntryBody[];
  }>(req);

  const providerId = normalizeProviderId(body.id);
  if (!providerId || providerId.length < 2 || providerId.length > 40) {
    sendJson(res, 400, { code: 4001, error: '服务商标识需为 2-40 位小写字母、数字、连字符或下划线' });
    return;
  }

  const baseUrl = String(body.baseUrl ?? body.base_url ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl || !/^https?:\/\/.+/i.test(baseUrl)) {
    sendJson(res, 400, { code: 4001, error: '请填写有效的 HTTP/HTTPS Base URL' });
    return;
  }

  const existing = await platformDB.getModelProvider(providerId);
  if (existing) {
    sendJson(res, 409, { code: 4009, error: `服务商标识已存在: ${providerId}` });
    return;
  }

  const protocol = String(body.api || 'openai-completions').trim() || 'openai-completions';
  const apiKey = String(body.apiKey ?? body.api_key ?? '').trim();
  const authHeader = body.authHeader ?? body.auth_header ?? true;
  const box = getSecretBox();

  await platformDB.upsertModelProvider({
    id: providerId,
    label: String(body.label || providerId),
    protocol,
    baseUrl,
    apiKeyEncrypted: apiKey ? box.encrypt(apiKey) : '',
    apiKeyMask: apiKey ? box.mask(apiKey) : '',
    authHeader: Boolean(authHeader),
  });

  const createdModels: string[] = [];
  if (Array.isArray(body.models)) {
    const seen = new Set<string>();
    for (const rawModel of body.models) {
      const normalized = normalizeEntryInput(rawModel);
      if (!normalized.modelId || seen.has(normalized.modelId)) continue;
      seen.add(normalized.modelId);
      await platformDB.upsertModelEntry({ providerId, ...normalized });
      createdModels.push(`${providerId}/${normalized.modelId}`);
    }
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.provider_create',
    targetType: 'model_provider',
    targetId: providerId,
    detail: { baseUrl, api: protocol, hasApiKey: Boolean(apiKey), initialModelCount: createdModels.length },
  });

  sendOk(res, await buildModelsOverviewPayload(), 201);
}

export async function handleModelProviderUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const providerId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '').trim();
  const existing = await platformDB.getModelProvider(providerId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: `未找到服务商: ${providerId}` });
    return;
  }

  const body = await parseBody<{
    label?: string;
    baseUrl?: string;
    base_url?: string;
    apiKey?: string;
    api_key?: string;
    clearApiKey?: boolean;
    clear_api_key?: boolean;
    api?: string;
    authHeader?: boolean;
    auth_header?: boolean;
    enabled?: boolean;
  }>(req);

  const nextBaseUrl =
    body.baseUrl !== undefined || body.base_url !== undefined
      ? String(body.baseUrl ?? body.base_url ?? '').trim().replace(/\/+$/, '')
      : existing.baseUrl;
  if (!nextBaseUrl || !/^https?:\/\/.+/i.test(nextBaseUrl)) {
    sendJson(res, 400, { code: 4001, error: '请填写有效的 HTTP/HTTPS Base URL' });
    return;
  }

  const box = getSecretBox();
  const clearKey = Boolean(body.clearApiKey ?? body.clear_api_key);
  const nextKey = String(body.apiKey ?? body.api_key ?? '').trim();

  let apiKeyEncrypted = existing.apiKeyEncrypted;
  let apiKeyMask = existing.apiKeyMask;
  if (clearKey) {
    apiKeyEncrypted = '';
    apiKeyMask = '';
  } else if (nextKey) {
    apiKeyEncrypted = box.encrypt(nextKey);
    apiKeyMask = box.mask(nextKey);
  }

  await platformDB.upsertModelProvider({
    id: providerId,
    label: body.label !== undefined ? String(body.label) : existing.label,
    protocol: body.api !== undefined ? String(body.api || existing.protocol) : existing.protocol,
    baseUrl: nextBaseUrl,
    apiKeyEncrypted,
    apiKeyMask,
    authHeader: body.authHeader !== undefined || body.auth_header !== undefined
      ? Boolean(body.authHeader ?? body.auth_header)
      : existing.authHeader,
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
  });

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.provider_update',
    targetType: 'model_provider',
    targetId: providerId,
    detail: { baseUrl: nextBaseUrl, apiKeyUpdated: Boolean(nextKey) || clearKey },
  });

  sendOk(res, await buildModelsOverviewPayload());
}

export async function handleModelProviderDelete(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const providerId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '').trim();
  const existing = await platformDB.getModelProvider(providerId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: `未找到服务商: ${providerId}` });
    return;
  }

  const prefix = `${providerId}/`;
  const defaults = await getModelDefaults();
  if (defaults.primary.startsWith(prefix)) {
    sendJson(res, 409, {
      code: 4009,
      error: `无法删除：全局默认主模型「${defaults.primary}」属于该服务商，请先切换默认主模型`,
    });
    return;
  }

  const boundAgents = await listAgentsBoundToProvider(providerId);
  if (boundAgents.length > 0) {
    const names = boundAgents.map((agent) => agent.name).join('、');
    sendJson(res, 409, {
      code: 4009,
      error: `无法删除：智能体（${names}）正在使用该服务商下的模型，请先更换它们的模型`,
    });
    return;
  }

  await platformDB.deleteModelProvider(providerId);
  await setModelDefaults({
    fallbacks: defaults.fallbacks.filter((ref) => !ref.startsWith(prefix)),
  });
  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.provider_delete',
    targetType: 'model_provider',
    targetId: providerId,
    detail: {},
  });

  sendOk(res, await buildModelsOverviewPayload());
}

export async function handleModelItemCreate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const providerId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '').trim();
  const provider = await platformDB.getModelProvider(providerId);
  if (!provider) {
    sendJson(res, 404, { code: 4004, error: `未找到服务商: ${providerId}` });
    return;
  }

  const body = await parseBody<ModelEntryBody>(req);
  const modelId = String(body.id || '').trim();
  if (!modelId || modelId.length > 120) {
    sendJson(res, 400, { code: 4001, error: '请填写有效的模型 ID（1-120 个字符）' });
    return;
  }
  if (await platformDB.getModelEntry(`${providerId}/${modelId}`)) {
    sendJson(res, 409, { code: 4009, error: `该服务商下已存在模型: ${modelId}` });
    return;
  }

  const normalized = normalizeEntryInput({ ...body, id: modelId });
  const entry = await platformDB.upsertModelEntry({ providerId, ...normalized });
  if (!entry.enabled) {
    // Keep default primary sane when the very first model is added disabled.
  }

  const defaults = await getModelDefaults();
  if (!defaults.primary) {
    await setModelDefaults({ primary: entry.fullId });
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.create',
    targetType: 'model',
    targetId: entry.fullId,
    detail: {
      name: entry.name,
      reasoning: entry.reasoning,
      contextWindow: entry.contextWindow,
      enabled: entry.enabled,
    },
  });

  sendOk(res, await buildModelsOverviewPayload(), 201);
}

export async function handleModelItemUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const parts = parsedUrl.pathname.split('/');
  const providerId = decodeURIComponent(parts[4] || '').trim();
  const modelId = decodeURIComponent(parts.slice(6).join('/') || '').trim();
  const fullId = `${providerId}/${modelId}`;

  const existing = await platformDB.getModelEntry(fullId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: `未找到模型: ${fullId}` });
    return;
  }

  const body = await parseBody<ModelEntryBody>(req);
  const defaults = await getModelDefaults();
  if (body.enabled === false && fullId === defaults.primary) {
    sendJson(res, 400, { code: 4001, error: '无法停用当前全局默认主模型，请先切换其他模型为主模型' });
    return;
  }

  const normalized = normalizeEntryInput({ ...body, id: modelId }, existing);
  const updated = await platformDB.upsertModelEntry({ providerId, ...normalized });

  if (body.enabled === false) {
    await setModelDefaults({
      fallbacks: defaults.fallbacks.filter((ref) => ref !== fullId),
    });
  }

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.update',
    targetType: 'model',
    targetId: fullId,
    detail: { name: updated.name, reasoning: updated.reasoning, enabled: updated.enabled },
  });

  sendOk(res, await buildModelsOverviewPayload());
}

export async function handleModelItemDelete(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const parts = parsedUrl.pathname.split('/');
  const providerId = decodeURIComponent(parts[4] || '').trim();
  const modelId = decodeURIComponent(parts.slice(6).join('/') || '').trim();
  const fullId = `${providerId}/${modelId}`;

  const existing = await platformDB.getModelEntry(fullId);
  if (!existing) {
    sendJson(res, 404, { code: 4004, error: `未找到模型: ${fullId}` });
    return;
  }

  const defaults = await getModelDefaults();
  if (fullId === defaults.primary) {
    sendJson(res, 409, { code: 4009, error: '无法删除当前全局默认主模型，请先切换其他主模型' });
    return;
  }

  const boundAgents = await listAgentsBoundToModel(fullId);
  if (boundAgents.length > 0) {
    const names = boundAgents.map((agent) => agent.name).join('、');
    sendJson(res, 409, {
      code: 4009,
      error: `无法删除：智能体（${names}）正在使用该模型，请先更换它们的模型`,
    });
    return;
  }

  await platformDB.deleteModelEntry(fullId);
  await setModelDefaults({
    fallbacks: defaults.fallbacks.filter((ref) => ref !== fullId),
  });

  await platformDB.appendAuditLog({
    accountId: authCtx.accountId,
    username: authCtx.username,
    action: 'model.delete',
    targetType: 'model',
    targetId: fullId,
    detail: {},
  });

  sendOk(res, await buildModelsOverviewPayload());
}

async function discoverModels(
  provider: platformDB.ModelProviderRecord,
  apiKey: string,
): Promise<string[]> {
  if (provider.protocol === 'anthropic-messages') return [];
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) return [];
    const json: any = await response.json();
    if (!Array.isArray(json?.data)) return [];
    return json.data
      .map((item: any) => String(item?.id || '').trim())
      .filter(Boolean)
      .slice(0, 50);
  } catch {
    return [];
  }
}

export async function handleModelProviderTest(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = await ensureModelManagePerm(res, ctx);
  if (!authCtx) return;

  const providerId = decodeURIComponent(parsedUrl.pathname.split('/')[4] || '').trim();
  const providerRecord = await platformDB.getModelProvider(providerId);
  if (!providerRecord) {
    sendJson(res, 404, { code: 4004, error: `未找到服务商: ${providerId}` });
    return;
  }

  const body = await parseBody<{ model_id?: string; modelId?: string }>(req).catch(() => ({} as any));
  const entries = await platformDB.listModelEntries(providerId);
  const modelId = String(
    (body as any).model_id ?? (body as any).modelId ?? entries[0]?.modelId ?? '',
  ).trim();

  if (!modelId) {
    sendJson(res, 400, { code: 4001, error: '该服务商下暂无模型，请先添加模型后再测试' });
    return;
  }

  const provider = toResolvedProvider(providerRecord);
  const adapter = getAdapterRegistry().resolve(provider.protocol, provider.id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const result = await adapter.probe(provider, modelId, controller.signal);
    const discoveredModels = result.ok ? await discoverModels(providerRecord, provider.apiKey) : [];
    sendOk(res, {
      ok: result.ok,
      providerId,
      modelId,
      endpoint: provider.baseUrl,
      statusCode: result.statusCode ?? 0,
      latencyMs: result.latencyMs,
      message: result.message,
      discoveredModels,
    });
  } catch (err: any) {
    logger.warn(`Model provider connectivity test failed [${providerId}]: ${String(err)}`);
    sendOk(res, {
      ok: false,
      providerId,
      modelId,
      endpoint: provider.baseUrl,
      statusCode: 0,
      latencyMs: 0,
      message: `网络请求失败：${err?.message || String(err)}`,
      discoveredModels: [],
    });
  } finally {
    clearTimeout(timer);
  }
}
