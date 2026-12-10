import { logger } from '../../util/logger.js';
import type { LlmToolDefinition } from '../llm/types.js';
import {
  hasToolPermission,
  type LoomToolDefinition,
  type ToolExecutionContext,
} from './types.js';

/**
 * Central tool registry. The agent loop only ever sees the tools this registry
 * exposes for the current identity — there is no "host toolbox" fallback.
 */
export class ToolRegistry {
  private tools = new Map<string, LoomToolDefinition<any>>();

  register(tool: LoomToolDefinition<any>): void {
    const name = String(tool.name || '').trim();
    if (!name) throw new Error('Tool name is required');
    if (this.tools.has(name)) {
      logger.warn(`Tool "${name}" registered twice, the later definition wins`);
    }
    this.tools.set(name, tool);
  }

  registerAll(tools: LoomToolDefinition<any>[]): void {
    for (const tool of tools) this.register(tool);
  }

  unregister(name: string): void {
    this.tools.delete(name);
  }

  get(name: string): LoomToolDefinition<any> | undefined {
    return this.tools.get(name);
  }

  list(): LoomToolDefinition<any>[] {
    return Array.from(this.tools.values());
  }

  /** Tools visible to this identity (permission + super-admin gates applied). */
  listForContext(ctx: ToolExecutionContext): LoomToolDefinition<any>[] {
    return this.list().filter((tool) => hasToolPermission(ctx, tool));
  }

  toLlmToolDefinitions(ctx: ToolExecutionContext): LlmToolDefinition[] {
    return this.listForContext(ctx).map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }
}

let singleton: ToolRegistry | null = null;

export function getToolRegistry(): ToolRegistry {
  if (!singleton) singleton = new ToolRegistry();
  return singleton;
}

export function setToolRegistry(registry: ToolRegistry | null): void {
  singleton = registry;
}

export function resetToolRegistryForTests(): void {
  singleton = null;
}
