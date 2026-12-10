import type { AgentEngine } from './types.js';
import { getLoomAgentEngine } from './loom-agent-engine.js';

/**
 * Single engine accessor (decision D1: no dual-engine layer).
 *
 * Every surface — HTTP, WebSocket, project/document/memo dispatchers — resolves
 * the runtime through here, so tests can inject a mock `AgentEngine`.
 */

let override: AgentEngine | null = null;

export function setAgentEngine(engine: AgentEngine | null): void {
  override = engine;
}

export function getAgentEngine(): AgentEngine {
  return override ?? getLoomAgentEngine();
}

export function hasAgentEngine(): boolean {
  return override !== null;
}
