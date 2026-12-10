/**
 * Provider-agnostic LLM protocol types (M1).
 *
 * `pi-ai` (or any other transport) must never leak into this module:
 * the loop/session/handlers layers only ever see these structures.
 */

export type ThinkingLevel =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'adaptive';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; dataBase64: string }
  | { type: 'audio'; mimeType: string; dataBase64: string }
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'tool_call'; id: string; name: string; argumentsJson: string }
  | { type: 'tool_result'; toolCallId: string; name: string; content: string; isError?: boolean };

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ContentPart[];
}

export interface LlmToolDefinition {
  name: string;
  description: string;
  /** JSON Schema generated from TypeBox. */
  parameters: Record<string, unknown>;
}

export interface ResolvedProviderConfig {
  id: string;
  label: string;
  protocol: string;
  baseUrl: string;
  apiKey: string;
  authHeader: boolean;
  extraHeaders: Record<string, string>;
  timeoutMs: number;
}

export interface ResolvedModelConfig {
  fullId: string;
  providerId: string;
  modelId: string;
  name: string;
  reasoning: boolean;
  /**
   * Thinking level configured on the model itself (`model_entries.thinking_default`).
   * Undefined means "no model-level preference" — the caller then falls back to the
   * session/platform default.
   */
  thinkingDefault?: ThinkingLevel;
  inputModalities: string[];
  contextWindow: number;
  maxTokens: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
}

export interface LlmGenerateRequest {
  provider: ResolvedProviderConfig;
  model: ResolvedModelConfig;
  systemPrompt: string;
  messages: LlmMessage[];
  tools: LlmToolDefinition[];
  thinkingLevel: ThinkingLevel;
  maxTokens?: number;
  temperature?: number;
  signal: AbortSignal;
  sessionId?: string;
}

export type LlmStopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'aborted' | 'error';

export type LlmStreamEvent =
  | { type: 'thinking_delta'; delta: string }
  | { type: 'thinking_signature'; signature: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; argumentsDelta: string }
  | { type: 'tool_call_end'; index: number; id: string; name: string; argumentsJson: string }
  | {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  | { type: 'done'; stopReason: LlmStopReason; error?: string };

export interface LlmProbeResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  statusCode?: number;
}

export interface LlmProviderAdapter {
  readonly protocols: readonly string[];
  stream(req: LlmGenerateRequest): AsyncGenerator<LlmStreamEvent, void, unknown>;
  probe(
    provider: ResolvedProviderConfig,
    modelId: string,
    signal: AbortSignal,
  ): Promise<LlmProbeResult>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export const THINKING_LEVELS: ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'adaptive',
];

export function normalizeThinkingLevel(value: unknown): ThinkingLevel {
  const raw = String(value || '').trim().toLowerCase();
  // `low` is the fallback rather than `medium`: it is the level the widest set
  // of providers accepts, so an unrecognised setting degrades to something that
  // still works instead of to a value some models reject.
  return (THINKING_LEVELS as string[]).includes(raw) ? (raw as ThinkingLevel) : 'low';
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  const raw = String(value || '').trim().toLowerCase();
  return (THINKING_LEVELS as string[]).includes(raw);
}
