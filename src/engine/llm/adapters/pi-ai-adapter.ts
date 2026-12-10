/**
 * Default universal multi-protocol transport adapter.
 *
 * ⚠️ This is the ONLY file allowed to reference `@mariozechner/pi-ai`.
 * Everything above (loop / session / http handlers / model registry) talks to
 * the `LlmProviderAdapter` interface defined in `../types.ts`, so the transport
 * can be replaced (or a first-party direct adapter registered per provider)
 * without touching the rest of the platform.
 */
import { streamSimple } from '@mariozechner/pi-ai';
import { logger } from '../../../util/logger.js';
import type {
  ContentPart,
  LlmGenerateRequest,
  LlmMessage,
  LlmProbeResult,
  LlmProviderAdapter,
  LlmStopReason,
  LlmStreamEvent,
  ResolvedModelConfig,
  ResolvedProviderConfig,
  ThinkingLevel,
} from '../types.js';

/**
 * Minimal structural view of the pi-ai streaming surface.
 * Declared locally so tests can inject a mock transport and so that the rest of
 * this file does not depend on pi-ai's internal type graph (typebox versions).
 */
export type PiAiStreamEventLike = Record<string, any>;
export type PiAiStreamFn = (
  model: Record<string, any>,
  context: Record<string, any>,
  options?: Record<string, any>,
) => AsyncIterable<PiAiStreamEventLike>;

const DEFAULT_PROTOCOLS = [
  'openai-completions',
  'anthropic-messages',
  'openai-responses',
  'google-generative-ai',
  'ollama',
] as const;

const PI_AI_API_BY_PROTOCOL: Record<string, string> = {
  'openai-completions': 'openai-completions',
  'anthropic-messages': 'anthropic-messages',
  'openai-responses': 'openai-responses',
  'google-generative-ai': 'google-generative-ai',
  // pi-ai speaks OpenAI-compatible HTTP for local Ollama / vLLM servers.
  ollama: 'openai-completions',
};

const PI_THINKING_BY_LEVEL: Record<string, string | undefined> = {
  off: undefined,
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  // Adaptive thinking is provider-side; ask for a high budget.
  adaptive: 'high',
};

function mapStopReason(reason: unknown): LlmStopReason {
  switch (String(reason || '')) {
    case 'toolUse':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    case 'aborted':
      return 'aborted';
    case 'error':
      return 'error';
    case 'stop':
      return 'end_turn';
    default:
      return 'end_turn';
  }
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function partToPiContent(part: ContentPart): Record<string, any> | null {
  switch (part.type) {
    case 'text':
      return part.text ? { type: 'text', text: part.text } : null;
    case 'image':
      return { type: 'image', data: part.dataBase64, mimeType: part.mimeType };
    case 'thinking':
      return part.thinking
        ? { type: 'thinking', thinking: part.thinking, thinkingSignature: part.signature }
        : null;
    case 'tool_call':
      return {
        type: 'toolCall',
        id: part.id,
        name: part.name,
        arguments: safeParseJson(part.argumentsJson),
      };
    default:
      return null;
  }
}

function safeParseJson(raw: string): Record<string, any> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Convert normalized LoomCraft messages into a pi-ai `Context`.
 * Audio parts are surfaced as descriptive text: native audio understanding and
 * Whisper-compatible transcription both happen before this layer (D6).
 */
export function toPiAiContext(req: {
  systemPrompt: string;
  messages: LlmMessage[];
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
}): Record<string, any> {
  const messages: Array<Record<string, any>> = [];

  for (const message of req.messages) {
    if (message.role === 'system') {
      const text = message.content
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
      if (text.trim()) messages.push({ role: 'user', content: text });
      continue;
    }

    if (message.role === 'user') {
      const blocks: Array<Record<string, any>> = [];
      for (const part of message.content) {
        if (part.type === 'audio') {
          blocks.push({ type: 'text', text: `[语音附件 ${part.mimeType}]（如需转写请调用 ASR 工具）` });
          continue;
        }
        const mapped = partToPiContent(part);
        if (mapped) blocks.push(mapped);
      }
      if (blocks.length === 0) continue;
      if (blocks.every((b) => b.type === 'text')) {
        messages.push({ role: 'user', content: blocks.map((b) => b.text).join('\n'), timestamp: Date.now() });
      } else {
        messages.push({ role: 'user', content: blocks, timestamp: Date.now() });
      }
      continue;
    }

    if (message.role === 'assistant') {
      const content = message.content
        .map((part) => partToPiContent(part))
        .filter((part): part is Record<string, any> => part != null);
      messages.push({
        role: 'assistant',
        content,
        api: 'openai-completions',
        provider: 'loomcraft',
        model: 'loomcraft',
        usage: emptyUsage(),
        stopReason: content.some((p) => p.type === 'toolCall') ? 'toolUse' : 'stop',
        timestamp: Date.now(),
      });
      continue;
    }

    // role === 'tool': each tool result becomes its own toolResult message.
    for (const part of message.content) {
      if (part.type !== 'tool_result') continue;
      messages.push({
        role: 'toolResult',
        toolCallId: part.toolCallId,
        toolName: part.name,
        content: [{ type: 'text', text: part.content ?? '' }],
        isError: Boolean(part.isError),
        timestamp: Date.now(),
      });
    }
  }

  const tools = req.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  return {
    systemPrompt: req.systemPrompt,
    messages,
    ...(tools.length > 0 ? { tools } : {}),
  };
}

function emptyUsage(): Record<string, any> {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** Build the pi-ai `Model` descriptor for a resolved LoomCraft provider+model pair. */
export function toPiAiModel(
  provider: ResolvedProviderConfig,
  model: ResolvedModelConfig,
): Record<string, any> {
  const api = PI_AI_API_BY_PROTOCOL[provider.protocol] || provider.protocol;
  const headers: Record<string, string> = { ...(provider.extraHeaders || {}) };
  if (provider.apiKey && provider.authHeader) {
    // Anthropic-compatible endpoints (DeepSeek / MiniMax) expect a Bearer token.
    headers.Authorization = `Bearer ${provider.apiKey}`;
  }
  const input = (model.inputModalities || []).filter(
    (item) => item === 'text' || item === 'image',
  ) as Array<'text' | 'image'>;
  return {
    id: model.modelId,
    name: model.name || model.modelId,
    api,
    provider: provider.id,
    baseUrl: provider.baseUrl,
    reasoning: Boolean(model.reasoning),
    input: input.length > 0 ? input : ['text'],
    cost: {
      input: model.costInput || 0,
      output: model.costOutput || 0,
      cacheRead: model.costCacheRead || 0,
      cacheWrite: model.costCacheWrite || 0,
    },
    contextWindow: model.contextWindow || 128000,
    maxTokens: model.maxTokens || 8192,
    headers,
  };
}

export interface PiAiAdapterOptions {
  /** Optional transport override (used by unit tests and future hot-swaps). */
  streamFn?: PiAiStreamFn;
}

export class PiAiAdapter implements LlmProviderAdapter {
  readonly protocols: readonly string[] = DEFAULT_PROTOCOLS;
  private readonly streamFn: PiAiStreamFn;

  constructor(options: PiAiAdapterOptions = {}) {
    this.streamFn = options.streamFn || ((model, context, options) =>
      streamSimple(model as any, context as any, options as any) as unknown as AsyncIterable<PiAiStreamEventLike>);
  }

  async *stream(req: LlmGenerateRequest): AsyncGenerator<LlmStreamEvent, void, unknown> {
    const piModel = toPiAiModel(req.provider, req.model);
    const context = toPiAiContext({
      systemPrompt: req.systemPrompt,
      messages: req.messages,
      tools: req.tools,
    });
    const reasoning = PI_THINKING_BY_LEVEL[req.thinkingLevel] as
      | 'minimal'
      | 'low'
      | 'medium'
      | 'high'
      | 'xhigh'
      | undefined;

    const options: Record<string, any> = {
      apiKey: req.provider.apiKey || undefined,
      signal: req.signal,
      maxTokens: req.maxTokens ?? req.model.maxTokens,
      timeoutMs: req.provider.timeoutMs,
      headers: piModel.headers,
      sessionId: req.sessionId,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(reasoning && req.model.reasoning ? { reasoning } : {}),
    };

    const toolIndexById = new Map<string, number>();
    let emittedUsage = false;

    try {
      const stream = this.streamFn(piModel, context, options);
      for await (const event of stream) {
        if (req.signal.aborted) {
          yield { type: 'done', stopReason: 'aborted' };
          return;
        }
        const type = String(event?.type || '');

        if (type === 'thinking_delta') {
          const delta = toText(event.delta);
          if (delta) yield { type: 'thinking_delta', delta };
          continue;
        }

        if (type === 'thinking_end') {
          const block = event?.partial?.content?.[Number(event?.contentIndex ?? 0)];
          const signature = toText(block?.thinkingSignature);
          if (signature) yield { type: 'thinking_signature', signature };
          continue;
        }

        if (type === 'text_delta') {
          const delta = toText(event.delta);
          if (delta) yield { type: 'text_delta', delta };
          continue;
        }

        if (type === 'toolcall_start') {
          const index = Number(event?.contentIndex ?? 0);
          const block = event?.partial?.content?.[index] || {};
          const id = toText(block.id) || `tool-${index}`;
          const name = toText(block.name);
          if (name) toolIndexById.set(id, index);
          yield { type: 'tool_call_start', index, id, name };
          continue;
        }

        if (type === 'toolcall_delta') {
          const index = Number(event?.contentIndex ?? 0);
          const delta = toText(event.delta);
          if (delta) yield { type: 'tool_call_delta', index, argumentsDelta: delta };
          continue;
        }

        if (type === 'toolcall_end') {
          const index = Number(event?.contentIndex ?? 0);
          const toolCall = event?.toolCall || {};
          const id = toText(toolCall.id) || `tool-${index}`;
          yield {
            type: 'tool_call_end',
            index,
            id,
            name: toText(toolCall.name),
            argumentsJson: JSON.stringify(toolCall.arguments ?? {}),
          };
          continue;
        }

        if (type === 'done') {
          const message = event?.message || {};
          const usage = message.usage || {};
          if (!emittedUsage) {
            emittedUsage = true;
            yield {
              type: 'usage',
              inputTokens: Number(usage.input ?? 0),
              outputTokens: Number(usage.output ?? 0),
              cacheReadTokens: Number(usage.cacheRead ?? 0),
              cacheWriteTokens: Number(usage.cacheWrite ?? 0),
            };
          }
          yield { type: 'done', stopReason: mapStopReason(event?.reason) };
          return;
        }

        if (type === 'error') {
          const errorMessage = toText(event?.error?.errorMessage) || '模型请求失败';
          const aborted = req.signal.aborted || String(event?.reason) === 'aborted';
          yield {
            type: 'done',
            stopReason: aborted ? 'aborted' : 'error',
            error: aborted ? undefined : errorMessage,
          };
          return;
        }
      }

      if (req.signal.aborted) {
        yield { type: 'done', stopReason: 'aborted' };
        return;
      }
      yield { type: 'done', stopReason: 'end_turn' };
    } catch (err) {
      if (req.signal.aborted) {
        yield { type: 'done', stopReason: 'aborted' };
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`pi-ai stream failed for ${req.provider.id}/${req.model.modelId}: ${message}`);
      yield { type: 'done', stopReason: 'error', error: message };
    }
  }

  async probe(
    provider: ResolvedProviderConfig,
    modelId: string,
    signal: AbortSignal,
  ): Promise<LlmProbeResult> {
    const startedAt = Date.now();
    const model: ResolvedModelConfig = {
      fullId: `${provider.id}/${modelId}`,
      providerId: provider.id,
      modelId,
      name: modelId,
      reasoning: false,
      inputModalities: ['text'],
      contextWindow: 32000,
      maxTokens: 16,
      costInput: 0,
      costOutput: 0,
      costCacheRead: 0,
      costCacheWrite: 0,
    };
    try {
      for await (const event of this.stream({
        provider,
        model,
        systemPrompt: 'You are a connectivity probe. Reply with OK.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
        tools: [],
        thinkingLevel: 'off',
        maxTokens: 16,
        signal,
      })) {
        if (event.type === 'done') {
          const latencyMs = Date.now() - startedAt;
          if (event.stopReason === 'error') {
            return { ok: false, latencyMs, message: event.error || '模型请求失败' };
          }
          if (event.stopReason === 'aborted') {
            return { ok: false, latencyMs, message: '连接超时或已取消' };
          }
          return { ok: true, latencyMs, message: `接口响应正常 (${latencyMs}ms)` };
        }
      }
      return { ok: true, latencyMs: Date.now() - startedAt, message: '接口响应正常' };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export type { ThinkingLevel };
