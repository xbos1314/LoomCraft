import { logger } from '../../../util/logger.js';
import { PiAiAdapter } from './pi-ai-adapter.js';
import type { LlmProviderAdapter } from '../types.js';

/**
 * Adapter routing table.
 *
 * Default behaviour: every protocol is served by the universal pi-ai transport.
 * Providers that need first-party behaviour (new vendor features, private
 * gateways, vendor-specific cache params) can register a direct override by
 * provider id without touching the agent loop.
 */
export class AdapterRegistry {
  private adapters: LlmProviderAdapter[] = [];
  private overrides = new Map<string, LlmProviderAdapter>();

  constructor(initial: LlmProviderAdapter[] = []) {
    for (const adapter of initial) this.register(adapter);
  }

  register(adapter: LlmProviderAdapter): void {
    if (!this.adapters.includes(adapter)) this.adapters.push(adapter);
  }

  /** Register a first-party adapter for a specific provider id (e.g. `deepseek`). */
  registerOverride(providerId: string, adapter: LlmProviderAdapter): void {
    const key = providerId.trim().toLowerCase();
    if (!key) return;
    this.register(adapter);
    this.overrides.set(key, adapter);
  }

  clearOverride(providerId: string): void {
    this.overrides.delete(providerId.trim().toLowerCase());
  }

  resolve(protocol: string, providerId?: string): LlmProviderAdapter {
    if (providerId) {
      const override = this.overrides.get(providerId.trim().toLowerCase());
      if (override) return override;
    }
    const normalized = protocol.trim().toLowerCase();
    for (const adapter of this.adapters) {
      if (adapter.protocols.includes(normalized)) return adapter;
    }
    if (this.adapters.length === 0) {
      throw new Error('No LLM adapter registered');
    }
    logger.warn(`No adapter declares protocol "${protocol}", falling back to the default adapter`);
    return this.adapters[0];
  }

  listProtocols(): string[] {
    const out = new Set<string>();
    for (const adapter of this.adapters) {
      for (const protocol of adapter.protocols) out.add(protocol);
    }
    return Array.from(out);
  }

  listOverrides(): string[] {
    return Array.from(this.overrides.keys());
  }
}

let registry: AdapterRegistry | null = null;

export function getAdapterRegistry(): AdapterRegistry {
  if (!registry) {
    registry = new AdapterRegistry([new PiAiAdapter()]);
  }
  return registry;
}

export function setAdapterRegistry(next: AdapterRegistry): void {
  registry = next;
}

export function resetAdapterRegistryForTests(): void {
  registry = null;
}
