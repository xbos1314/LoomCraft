import * as platformDB from '../db/platform.js';
import { getToolRegistry } from './tools/registry.js';
import { setToolPipeline, ToolPipeline } from './tools/pipeline.js';
import { registerBuiltinTools } from './tools/builtin-tools.js';
import { registerMiniprogramTools } from '../miniprogram/tools.js';
import { registerDocumentTools } from '../document/tools.js';
import { registerMemoTools } from '../memo/tools.js';
import { initAgentConfigStore } from '../agent/agent-config-store.js';
import { getLoomAgentEngine, setLoomAgentEngine } from './loom-agent-engine.js';
import { getInboxManager } from './loop/inbox-manager.js';
import { logger } from '../util/logger.js';

/**
 * Standalone runtime bootstrap — see docs/architecture/05-dispatchers-and-standalone-server.md.
 *
 * Wires the single engine: platform DB → managed-agent roster → managed tool
 * registry → multi-gate pipeline → engine.
 */

let initialized = false;

export interface InitRuntimeOptions {
  /** Skip the built-in template agent provisioning (used by tests). */
  skipAgentProvisioning?: boolean;
}

export async function initStandaloneRuntime(options: InitRuntimeOptions = {}): Promise<void> {
  if (initialized) return;

  // 1) Force platform.db creation/migration.
  await platformDB.listRoles();

  // 2) Agent roster (`managed_agents`) → in-memory config view.
  await initAgentConfigStore();

  // 2.5) Session-aware storage upgrade: adopt existing journals into the
  // catalog and attach pre-session transcript rows. Idempotent, cheap when clean.
  try {
    const { migrateSessions } = await import('../session/migrate.js');
    await migrateSessions();
  } catch (err) {
    logger.warn(`Session migration skipped: ${String(err)}`);
  }

  // 3) Managed tools only — there is deliberately no host read/write/exec tool.
  const registry = getToolRegistry();
  registerMiniprogramTools(registry);
  registerDocumentTools(registry);
  registerMemoTools(registry);
  registerBuiltinTools(registry);

  // 4) Multi-gate pipeline bound to that registry.
  setToolPipeline(new ToolPipeline({ registry }));

  // 5) Engine singleton (rebuilt so it picks up the registry above).
  setLoomAgentEngine(null);
  const engine = getLoomAgentEngine();
  logger.info(`LoomCraft engine ready (${registry.list().length} managed tools)`);

  // 6) Provision the per-account built-in assistant / official template agents.
  if (!options.skipAgentProvisioning) {
    try {
      const { migrateAllUsersBuiltInAgents } = await import('../http/agent-handlers.js');
      const result = await migrateAllUsersBuiltInAgents();
      if (result.provisioned.length > 0) {
        logger.info(`Provisioned ${result.provisioned.length} built-in agent(s)`);
      }
      await initAgentConfigStore();
    } catch (err) {
      logger.warn(`Built-in agent provisioning skipped: ${String(err)}`);
    }
  }

  void engine;
  initialized = true;
}

export function isRuntimeInitialized(): boolean {
  return initialized;
}

export async function shutdownStandaloneRuntime(): Promise<void> {
  try {
    // Aborts every in-flight turn (LLM stream + running tools) and clears activity.
    getInboxManager().reset();
  } catch (err) {
    logger.warn(`Failed to abort active turns: ${String(err)}`);
  }
  initialized = false;
  logger.info('LoomCraft runtime stopped');
}

export function resetStandaloneRuntimeForTests(): void {
  initialized = false;
}
