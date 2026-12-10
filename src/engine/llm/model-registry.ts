import * as platformDB from '../../db/platform.js';
import { getSecretBox } from '../crypto/secret-box.js';
import { canUserUseModel } from '../../auth/rbac.js';
import { logger } from '../../util/logger.js';
import type {
  ResolvedModelConfig,
  ResolvedProviderConfig,
  ThinkingLevel,
} from './types.js';
import { isThinkingLevel, normalizeThinkingLevel } from './types.js';

/**
 * Self-hosted model registry: providers, entries and defaults, all backed by
 * `platform.db` and encrypted at rest (D3).
 */

export const SETTING_DEFAULT_PRIMARY = 'model.default_primary';
export const SETTING_DEFAULT_FALLBACKS = 'model.default_fallbacks';
export const SETTING_THINKING_DEFAULT = 'model.thinking_default';

/**
 * Last-resort thinking level.
 *
 * `low` rather than `medium`: several providers accept `low` but not `medium`,
 * so the fallback has to be the value with the widest support. It is only ever
 * used when neither the model nor the platform setting names a level.
 */
export const FALLBACK_THINKING_LEVEL: ThinkingLevel = 'low';

export interface ModelDefaults {
  primary: string;
  fallbacks: string[];
  thinkingDefault: ThinkingLevel;
}

/** Front-end compatible model option shape (kept identical to the old API). */
export interface AgentModelOption {
  model: string;
  display_name: string;
  provider: string;
  model_id: string;
  is_default: boolean;
  reasoning: boolean;
  supported_thinking_levels: ThinkingLevel[];
  default_thinking_level: ThinkingLevel;
}

export function resolveApiKey(record: platformDB.ModelProviderRecord): string {
  if (!record.apiKeyEncrypted) return '';
  try {
    return getSecretBox().decrypt(record.apiKeyEncrypted);
  } catch (err) {
    logger.warn(`Failed to decrypt API key for provider "${record.id}": ${String(err)}`);
    return '';
  }
}

export function toResolvedProvider(record: platformDB.ModelProviderRecord): ResolvedProviderConfig {
  return {
    id: record.id,
    label: record.label || record.id,
    protocol: record.protocol,
    baseUrl: record.baseUrl,
    apiKey: resolveApiKey(record),
    authHeader: record.authHeader,
    extraHeaders: record.extraHeaders || {},
    timeoutMs: record.timeoutMs || 120000,
  };
}

export function toResolvedModel(record: platformDB.ModelEntryRecord): ResolvedModelConfig {
  return {
    fullId: record.fullId,
    providerId: record.providerId,
    modelId: record.modelId,
    name: record.name || record.modelId,
    reasoning: record.reasoning,
    thinkingDefault: isThinkingLevel(record.thinkingDefault) ? record.thinkingDefault : undefined,
    inputModalities: record.inputModalities,
    contextWindow: record.contextWindow || 128000,
    maxTokens: record.maxTokens || 8192,
    costInput: record.costInput,
    costOutput: record.costOutput,
    costCacheRead: record.costCacheRead,
    costCacheWrite: record.costCacheWrite,
  };
}

export async function listProviders(): Promise<platformDB.ModelProviderRecord[]> {
  return platformDB.listModelProviders();
}

export async function getProvider(providerId: string): Promise<platformDB.ModelProviderRecord | null> {
  return platformDB.getModelProvider(providerId);
}

/** Enabled models only — disabled models must never reach any dropdown or router. */
export async function listEnabledModels(): Promise<platformDB.ModelEntryRecord[]> {
  const [providers, entries] = await Promise.all([
    platformDB.listModelProviders(),
    platformDB.listModelEntries(),
  ]);
  const enabledProviders = new Set(providers.filter((p) => p.enabled).map((p) => p.id));
  return entries.filter((entry) => entry.enabled && enabledProviders.has(entry.providerId));
}

export async function getModelDefaults(): Promise<ModelDefaults> {
  const [primary, fallbacks, thinking] = await Promise.all([
    platformDB.getPlatformSetting<string>(SETTING_DEFAULT_PRIMARY, ''),
    platformDB.getPlatformSetting<string[]>(SETTING_DEFAULT_FALLBACKS, []),
    platformDB.getPlatformSetting<string>(SETTING_THINKING_DEFAULT, FALLBACK_THINKING_LEVEL),
  ]);
  return {
    primary: String(primary || ''),
    fallbacks: Array.isArray(fallbacks) ? fallbacks.filter(Boolean) : [],
    thinkingDefault: normalizeThinkingLevel(thinking),
  };
}

export async function setModelDefaults(patch: Partial<ModelDefaults>): Promise<ModelDefaults> {
  if (patch.primary !== undefined) {
    await platformDB.setPlatformSetting(SETTING_DEFAULT_PRIMARY, patch.primary);
  }
  if (patch.fallbacks !== undefined) {
    await platformDB.setPlatformSetting(SETTING_DEFAULT_FALLBACKS, patch.fallbacks);
  }
  if (patch.thinkingDefault !== undefined) {
    await platformDB.setPlatformSetting(SETTING_THINKING_DEFAULT, patch.thinkingDefault);
  }
  return getModelDefaults();
}

export interface ResolvedModelTarget {
  provider: ResolvedProviderConfig;
  model: ResolvedModelConfig;
}

/**
 * Resolve a `provider/model` reference into a ready-to-call target.
 * Returns null when the reference is malformed, the provider/model is disabled,
 * or the provider no longer exists.
 */
export async function resolveModelTarget(fullId: string): Promise<ResolvedModelTarget | null> {
  const ref = String(fullId || '').trim();
  if (!ref || !ref.includes('/')) return null;
  const providerId = ref.slice(0, ref.indexOf('/'));
  const modelId = ref.slice(ref.indexOf('/') + 1);
  const [providerRecord, modelRecord] = await Promise.all([
    platformDB.getModelProvider(providerId),
    platformDB.getModelEntry(`${providerId}/${modelId}`),
  ]);
  if (!providerRecord || !providerRecord.enabled) return null;
  if (!modelRecord || !modelRecord.enabled) return null;
  return {
    provider: toResolvedProvider(providerRecord),
    model: toResolvedModel(modelRecord),
  };
}

/** `canUserUseModel` guard, tolerant of the "no allowlist configured" case. */
async function accountCanUse(accountId: string | undefined, fullId: string): Promise<boolean> {
  if (!accountId) return true;
  try {
    return await canUserUseModel(accountId, fullId);
  } catch {
    return true;
  }
}

/**
 * Resolution precedence (doc 02 §5.1):
 *   1. explicit request/session override (validated + RBAC filtered),
 *   2. agent's own `managed_agents.model_ref`,
 *   3. platform default primary.
 */
export async function resolvePrimaryModelId(params: {
  accountId?: string;
  agentId?: string;
  override?: string;
}): Promise<string> {
  const override = String(params.override || '').trim();
  const defaults = await getModelDefaults();
  const agentRecord = params.agentId ? await platformDB.getManagedAgent(params.agentId) : null;

  const candidates: string[] = [];
  if (override && override !== '__default__') candidates.push(override);
  if (agentRecord?.modelRef) candidates.push(agentRecord.modelRef);
  if (defaults.primary) candidates.push(defaults.primary);

  for (const candidate of candidates) {
    if (!(await resolveModelTarget(candidate))) continue;
    if (!(await accountCanUse(params.accountId, candidate))) continue;
    return candidate;
  }
  // Last resort: first enabled model the account is allowed to use.
  const enabled = await listEnabledModels();
  for (const entry of enabled) {
    if (await accountCanUse(params.accountId, entry.fullId)) return entry.fullId;
  }
  throw new Error('尚未配置任何可用模型，请先在「模型管理」中添加服务商与模型');
}

/** Used only when the effective model cannot be resolved (unknown provider, empty registry). */
export const FALLBACK_CONTEXT_WINDOW = 128000;

/** Primary + ordered fallback chain, already filtered by enabled flag and RBAC. */
export async function resolveModelChain(params: {
  accountId?: string;
  agentId?: string;
  override?: string;
}): Promise<string[]> {
  const primary = await resolvePrimaryModelId(params);
  const defaults = await getModelDefaults();
  const chain = [primary];
  for (const fallback of defaults.fallbacks) {
    if (chain.includes(fallback)) continue;
    if (!(await resolveModelTarget(fallback))) continue;
    if (!(await accountCanUse(params.accountId, fallback))) continue;
    chain.push(fallback);
  }
  return chain;
}

/**
 * Context window of the model a turn would actually use.
 *
 * This is the single source of truth for both the compaction trigger and the
 * compaction cut: hardcoding a window makes 32K models blow their limit before
 * compaction ever runs, and wastes 75% of a 200K model's budget.
 */
export async function resolveContextWindow(params: {
  accountId?: string;
  agentId?: string;
  override?: string;
}): Promise<number> {
  try {
    const primary = await resolvePrimaryModelId(params);
    const target = await resolveModelTarget(primary);
    const window = target?.model.contextWindow;
    return typeof window === 'number' && window > 0 ? window : FALLBACK_CONTEXT_WINDOW;
  } catch {
    return FALLBACK_CONTEXT_WINDOW;
  }
}

/**
 * Thinking level a turn should run at.
 *
 * Precedence is deliberately two levels deep: the model's own default (set in
 * 「模型管理」 per model) and, when the model carries none, the platform default.
 * There is no session or agent override — thinking depth is a property of the
 * model's capability, not of a chat or a role, and a third layer only makes the
 * outcome impossible to explain. Never throws: a registry miss must not turn a
 * chat message into an error.
 */
export async function resolveThinkingLevel(params: {
  accountId?: string;
  agentId?: string;
  override?: string;
}): Promise<ThinkingLevel> {
  try {
    const primary = await resolvePrimaryModelId(params);
    const target = await resolveModelTarget(primary);
    const modelDefault = target?.model.thinkingDefault;
    // Non-reasoning models carry no default; they fall through to the platform
    // setting, which the adapter ignores because `model.reasoning` is false.
    if (modelDefault && isThinkingLevel(modelDefault)) return modelDefault;
    const defaults = await getModelDefaults();
    return defaults.thinkingDefault;
  } catch {
    return FALLBACK_THINKING_LEVEL;
  }
}

export async function listAgentModelOptions(agentId?: string): Promise<AgentModelOption[]> {
  const [entries, defaults, agentRecord] = await Promise.all([
    listEnabledModels(),
    getModelDefaults(),
    agentId ? platformDB.getManagedAgent(agentId) : Promise.resolve(null),
  ]);
  const defaultId = agentRecord?.modelRef && entries.some((e) => e.fullId === agentRecord.modelRef)
    ? agentRecord.modelRef
    : defaults.primary;
  const thinkingLevels: ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive'];
  return entries.map((entry) => ({
    model: entry.fullId,
    display_name: entry.alias ? `${entry.name} (${entry.alias})` : entry.name,
    provider: entry.providerId,
    model_id: entry.modelId,
    is_default: entry.fullId === defaultId,
    reasoning: entry.reasoning,
    supported_thinking_levels: entry.reasoning ? thinkingLevels : ['off'],
    // Mirrors `resolveThinkingLevel`: the model's own default, otherwise the
    // platform default. Non-reasoning models can only ever run at `off`.
    default_thinking_level: entry.reasoning
      ? (isThinkingLevel(entry.thinkingDefault) ? entry.thinkingDefault : defaults.thinkingDefault)
      : 'off',
  }));
}

/** Shape consumed by the agent-creation dialog (model + display name + default). */
export async function listAvailablePlatformModels(): Promise<
  Array<{ model: string; displayName: string; provider: string; isDefault: boolean }>
> {
  const [entries, defaults] = await Promise.all([listEnabledModels(), getModelDefaults()]);
  return entries.map((entry) => ({
    model: entry.fullId,
    displayName: entry.alias ? `${entry.name} (${entry.alias})` : entry.name,
    provider: entry.providerId,
    isDefault: entry.fullId === defaults.primary,
  }));
}

/** List agents currently bound to a given model (used to block unsafe deletes). */
export async function listAgentsBoundToModel(fullId: string): Promise<Array<{ id: string; name: string }>> {
  const agents = await platformDB.listManagedAgents();
  return agents
    .filter((agent) => agent.modelRef && agent.modelRef === fullId)
    .map((agent) => ({ id: agent.id, name: agent.name || agent.id }));
}

export async function listAgentsBoundToProvider(providerId: string): Promise<Array<{ id: string; name: string }>> {
  const prefix = `${providerId}/`;
  const agents = await platformDB.listManagedAgents();
  return agents
    .filter((agent) => agent.modelRef && agent.modelRef.startsWith(prefix))
    .map((agent) => ({ id: agent.id, name: agent.name || agent.id }));
}
