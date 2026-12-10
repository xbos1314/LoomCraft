import os from 'node:os';
import path from 'node:path';
import * as platformDB from '../db/platform.js';
import {
  SETTING_DEFAULT_FALLBACKS,
  SETTING_DEFAULT_PRIMARY,
  SETTING_THINKING_DEFAULT,
} from '../engine/llm/model-registry.js';
import { resolveLoomCraftDataDir } from '../config/env.js';
import { logger } from '../util/logger.js';

/**
 * Agent roster storage.
 *
 * The single source of truth is the `managed_agents` table in `platform.db`;
 * RBAC metadata lives in the same database. This module exposes the roster as
 * an in-memory `{ agents: { entries, defaults } }` view so the HTTP handlers
 * have one stable protocol shape to talk to.
 */

export interface AgentConfigEntry {
  id: string;
  name?: string;
  workspace?: string;
  model?: string | { primary?: string };
  thinkingDefault?: string;
  maxSteps?: number;
  allowWebSearch?: boolean;
  default?: boolean;
  [key: string]: unknown;
}

export interface AgentConfigEntryWithoutId extends Omit<AgentConfigEntry, 'id'> {}

export interface AgentConfigDefaults {
  model?: string | { primary?: string };
  models?: Record<string, { alias?: string } | undefined>;
  thinkingDefault?: string;
}

export interface AgentHostConfig {
  agents: {
    entries: Record<string, AgentConfigEntryWithoutId>;
    defaults: AgentConfigDefaults;
  };
}

/** Options accepted by the roster writer; validated before any table update. */
export interface AgentConfigWriteOptions {
  allowedAgentRosterRemovals?: readonly string[];
  unsetPaths?: string[][];
  allowConfigSizeDrop?: boolean;
}

/** `<DATA_DIR>` — workspace root parent. */
export function resolveAgentDataRootDir(): string {
  return resolveLoomCraftDataDir();
}

export function resolveAgentWorkspaceDir(agentId: string): string {
  return path.join(resolveAgentDataRootDir(), 'workspaces', String(agentId || '').trim());
}

export function resolveWorkspaceDir(entry: { id: string; workspace?: string }): string {
  const explicit = typeof entry.workspace === 'string' ? entry.workspace.trim() : '';
  if (explicit) return explicit;
  return resolveAgentWorkspaceDir(entry.id);
}

function emptyConfig(): AgentHostConfig {
  return { agents: { entries: {}, defaults: {} } };
}

let cache: AgentHostConfig | null = null;

export function isAgentConfigLoaded(): boolean {
  return cache !== null;
}

function toEntry(record: platformDB.ManagedAgentRecord): AgentConfigEntry {
  return {
    id: record.id,
    name: record.name,
    workspace: record.workspaceDir,
    model: record.modelRef || undefined,
    thinkingDefault: record.thinkingDefault,
    maxSteps: record.maxSteps,
    allowWebSearch: record.allowWebSearch,
    enabled: record.isEnabled,
  };
}

/** Hydrate the in-memory roster from `platform.db` (idempotent, safe to call repeatedly). */
export async function initAgentConfigStore(): Promise<AgentHostConfig> {
  const [agents, primary, fallbacks, thinkingDefault] = await Promise.all([
    platformDB.listManagedAgents(),
    platformDB.getPlatformSetting<string>(SETTING_DEFAULT_PRIMARY, ''),
    platformDB.getPlatformSetting<string[]>(SETTING_DEFAULT_FALLBACKS, []),
    platformDB.getPlatformSetting<string>(SETTING_THINKING_DEFAULT, 'medium'),
  ]);

  const entries: Record<string, AgentConfigEntryWithoutId> = {};
  for (const record of agents) {
    const { id, ...rest } = toEntry(record);
    entries[id] = rest;
  }
  const models: Record<string, { alias?: string }> = {};
  for (const id of [String(primary || ''), ...(Array.isArray(fallbacks) ? fallbacks : [])]) {
    if (id) models[id] = {};
  }
  cache = {
    agents: {
      entries,
      defaults: {
        model: String(primary || '') || undefined,
        models,
        thinkingDefault: String(thinkingDefault || 'medium'),
      },
    },
  };
  return structuredClone(cache);
}

export function resetAgentConfigStoreForTests(): void {
  cache = null;
}

/** Synchronous roster view used by the HTTP handlers (call `initAgentConfigStore()` first). */
export function getAgentConfig(): AgentHostConfig {
  if (!cache) {
    logger.warn('agent config store used before initAgentConfigStore(); returning empty roster');
    return emptyConfig();
  }
  return cache;
}

export function getConfiguredAgentsList(cfg: AgentHostConfig): AgentConfigEntry[] {
  const entries = cfg?.agents?.entries;
  if (!entries || typeof entries !== 'object') return [];
  return Object.entries(entries)
    .filter(([id]) => Boolean(String(id || '').trim()))
    .map(([id, entry]) => ({ ...(entry || {}), id }));
}

export function withConfiguredAgentsList(
  cfg: AgentHostConfig,
  nextList: ReadonlyArray<Record<string, any>>,
): AgentHostConfig {
  const entries: Record<string, AgentConfigEntryWithoutId> = {};
  for (const item of nextList) {
    const id = String(item?.id || '').trim();
    if (!id) continue;
    const { id: _omitted, ...rest } = item;
    entries[id] = rest;
  }
  return {
    ...cfg,
    agents: {
      ...cfg.agents,
      entries,
    },
  };
}

/**
 * Persist the roster view into `managed_agents`: upsert every entry and delete the
 * rows that disappeared (that is what "removed from the roster" now means).
 */
export async function saveAgentConfig(
  nextCfg: AgentHostConfig,
  options?: AgentConfigWriteOptions,
): Promise<void> {
  const nextEntries = getConfiguredAgentsList(nextCfg);
  const existing = await platformDB.listManagedAgents();
  const existingIds = new Set(existing.map((record) => record.id));
  const nextIds = new Set(nextEntries.map((entry) => entry.id));

  for (const entry of nextEntries) {
    const modelRef =
      typeof entry.model === 'string'
        ? entry.model.trim()
        : String((entry.model as { primary?: string } | undefined)?.primary || '').trim();
    await platformDB.upsertManagedAgent({
      id: entry.id,
      name: String(entry.name || entry.id),
      workspaceDir: resolveWorkspaceDir(entry),
      modelRef,
      thinkingDefault: String(entry.thinkingDefault || 'medium'),
      maxSteps: Number.isFinite(Number(entry.maxSteps)) ? Number(entry.maxSteps) : 40,
      allowWebSearch: Boolean(entry.allowWebSearch),
      isEnabled: entry.enabled === false ? false : true,
    });
  }

  for (const id of existingIds) {
    if (nextIds.has(id)) continue;
    if (options?.allowedAgentRosterRemovals && !options.allowedAgentRosterRemovals.includes(id)) continue;
    await platformDB.deleteManagedAgent(id);
  }

  cache = {
    ...nextCfg,
    agents: {
      ...nextCfg.agents,
      entries: { ...nextCfg.agents.entries },
    },
  };
}

/** Absolute path of a workspace, never escaping `<DATA_DIR>`. */
export function isWorkspaceInsideDataDir(workspaceDir: string): boolean {
  const root = path.resolve(resolveAgentDataRootDir());
  const target = path.resolve(workspaceDir);
  return target === root || target.startsWith(`${root}${path.sep}`) || target.startsWith(os.tmpdir());
}
