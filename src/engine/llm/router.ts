import { logger } from '../../util/logger.js';
import { getAdapterRegistry, type AdapterRegistry } from './adapters/adapter-registry.js';
import { resolveModelChain, resolveModelTarget } from './model-registry.js';
import type {
  LlmGenerateRequest,
  LlmMessage,
  LlmStreamEvent,
  LlmToolDefinition,
  ThinkingLevel,
} from './types.js';

/**
 * Unified LLM entry point with exponential-backoff retry and primary→fallback
 * failover (doc 02 §5.2).
 *
 * Safety rule: once any text / thinking / tool-call delta has been emitted for a
 * turn, we never silently switch models — the user would otherwise see two
 * different answers glued together. Fallback only happens before first output.
 */

export type FailoverReason = 'retry' | 'fallback' | 'fatal';

export interface FailoverInfo {
  from: string;
  to: string;
  reason: string;
}

export interface LlmRouterOptions {
  registry?: AdapterRegistry;
  maxRetries?: number;
  baseBackoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface StreamWithFallbackParams {
  accountId?: string;
  agentId?: string;
  modelOverride?: string;
  systemPrompt: string;
  messages: LlmMessage[];
  tools: LlmToolDefinition[];
  thinkingLevel: ThinkingLevel;
  maxTokens?: number;
  temperature?: number;
  signal: AbortSignal;
  sessionId?: string;
  onFailover?: (info: FailoverInfo) => void;
}

export interface RoutedStreamEvent {
  event: LlmStreamEvent;
  modelId: string;
}

const RETRY_PATTERN = /(?:^|\D)(429|500|502|503|504)(?:\D|$)|ECONNRESET|ETIMEDOUT|ECONNREFUSED|socket hang up|temporarily unavailable|rate.?limit|overloaded/i;
const FALLBACK_PATTERN = /(?:^|\D)(401|403|404|402)(?:\D|$)|insufficient_quota|quota|2056|invalid api key|unauthorized|forbidden|model.?(?:not.?(?:found|exist)|unavailable)/i;
const FATAL_PATTERN = /(?:^|\D)400(?:\D|$)|invalid.?request|context_length_exceeded|maximum context length|bad request/i;

export function classifyLlmError(message: string): FailoverReason {
  const text = String(message || '');
  if (RETRY_PATTERN.test(text)) return 'retry';
  if (FALLBACK_PATTERN.test(text)) return 'fallback';
  if (FATAL_PATTERN.test(text)) return 'fatal';
  return 'fallback';
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class LlmRouter {
  private readonly registry: AdapterRegistry;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: LlmRouterOptions = {}) {
    this.registry = options.registry || getAdapterRegistry();
    this.maxRetries = options.maxRetries ?? 2;
    this.baseBackoffMs = options.baseBackoffMs ?? 250;
    this.sleep = options.sleep || defaultSleep;
  }

  /** Resolve the provider/model chain that would be used for this turn. */
  async plan(params: { accountId?: string; agentId?: string; modelOverride?: string }): Promise<string[]> {
    return resolveModelChain(params);
  }

  async *streamWithFallback(params: StreamWithFallbackParams): AsyncGenerator<RoutedStreamEvent, void, unknown> {
    const chain = await this.plan({
      accountId: params.accountId,
      agentId: params.agentId,
      modelOverride: params.modelOverride,
    });
    if (chain.length === 0) {
      yield {
        event: { type: 'done', stopReason: 'error', error: '尚未配置任何可用模型' },
        modelId: '',
      };
      return;
    }

    let lastError = '';

    for (let index = 0; index < chain.length; index += 1) {
      const modelId = chain[index];
      const target = await resolveModelTarget(modelId);
      if (!target) {
        lastError = `模型不可用: ${modelId}`;
        continue;
      }

      let attempt = 0;
      while (attempt <= this.maxRetries) {
        if (params.signal.aborted) {
          yield { event: { type: 'done', stopReason: 'aborted' }, modelId };
          return;
        }

        const adapter = this.registry.resolve(target.provider.protocol, target.provider.id);
        const request: LlmGenerateRequest = {
          provider: target.provider,
          model: target.model,
          systemPrompt: params.systemPrompt,
          messages: params.messages,
          tools: params.tools,
          thinkingLevel: params.thinkingLevel,
          maxTokens: params.maxTokens,
          temperature: params.temperature,
          signal: params.signal,
          sessionId: params.sessionId,
        };

        let emitted = false;
        let terminal: LlmStreamEvent | null = null;

        try {
          for await (const event of adapter.stream(request)) {
            if (event.type === 'done') {
              terminal = event;
              break;
            }
            emitted = true;
            yield { event, modelId };
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          terminal = { type: 'done', stopReason: params.signal.aborted ? 'aborted' : 'error', error: message };
        }

        const done = terminal || { type: 'done' as const, stopReason: 'error' as const, error: '模型未返回结果' };

        if (done.type === 'done' && done.stopReason !== 'error') {
          yield { event: done, modelId };
          return;
        }

        const errorMessage = (done.type === 'done' && done.error) || '模型请求失败';
        lastError = errorMessage;

        if (done.type === 'done' && done.stopReason === 'aborted') {
          yield { event: { type: 'done', stopReason: 'aborted' }, modelId };
          return;
        }

        // Never fail over after partial output — the UI already rendered it.
        const reason = emitted ? 'fatal' : classifyLlmError(errorMessage);

        if (reason === 'retry' && attempt < this.maxRetries) {
          const delay = this.baseBackoffMs * 2 ** attempt;
          logger.warn(
            `LLM ${modelId} failed (${errorMessage}); retry ${attempt + 1}/${this.maxRetries} in ${delay}ms`,
          );
          attempt += 1;
          await this.sleep(delay);
          continue;
        }

        if (reason === 'fatal' && emitted) {
          yield { event: { type: 'done', stopReason: 'error', error: errorMessage }, modelId };
          return;
        }

        break; // move to next fallback
      }

      const nextModel = chain[index + 1];
      if (nextModel) {
        logger.warn(`LLM failover: ${modelId} -> ${nextModel} (${lastError})`);
        params.onFailover?.({
          from: modelId,
          to: nextModel,
          reason: lastError,
        });
      }
    }

    yield {
      event: { type: 'done', stopReason: 'error', error: lastError || '全部模型均调用失败' },
      modelId: chain[chain.length - 1] || '',
    };
  }
}

let sharedRouter: LlmRouter | null = null;

export function getLlmRouter(): LlmRouter {
  if (!sharedRouter) sharedRouter = new LlmRouter();
  return sharedRouter;
}

export function setLlmRouterForTests(router: LlmRouter | null): void {
  sharedRouter = router;
}
