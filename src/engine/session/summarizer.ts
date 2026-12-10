import { logger } from '../../util/logger.js';
import type { ContentPart, LlmMessage, ThinkingLevel } from '../llm/types.js';
import { redactSecrets } from '../tools/pipeline.js';
import { SUMMARY_INSTRUCTIONS } from './compactor.js';
import type { RoutedStreamer } from '../loop/agent-loop.js';

/**
 * Real LLM summarizer for Shadow Compaction (doc 03 §2.3).
 *
 * Two hard rules:
 *
 * 1. the compaction request must never exceed the window itself — history is
 *    serialized into plain text with images and bulk tool output reduced to a
 *    one-line description before it is sent;
 * 2. the serialized transcript is `redactSecrets()`-ed, so an API key that once
 *    leaked into a tool output can never be re-emitted into a summary that is
 *    persisted to the journal and shipped to the browser.
 *
 * Failures must stay non-fatal: the caller (compactor) falls back to a
 * deterministic local digest, and the turn continues.
 */

export interface SummarizeParams {
  accountId: string;
  agentId: string;
  /** Model override of the turn; empty means "resolve the default chain". */
  modelOverride?: string;
  sessionId?: string;
  messages: LlmMessage[];
  instructions?: string;
  signal?: AbortSignal;
}

export type SummarizeFn = (params: SummarizeParams) => Promise<string>;

export interface LlmSummarizerOptions {
  router: RoutedStreamer;
  /** Hard timeout for the summarization round-trip (default 30s). */
  timeoutMs?: number;
  /** Output budget of the summary itself (default 2048). */
  maxTokens?: number;
  /** Serialized transcript budget in characters (default 48000 ≈ 16K tokens). */
  maxInputChars?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_INPUT_CHARS = 48_000;
/** A thinking-enabled summary needs room for the reasoning inside the budget. */
const THINKING_MIN_TOKENS = 4096;
/** Providers that reject `thinking: disabled` (MiniMax M3.x, some Qwen/Kimi). */
const THINKING_REQUIRED_PATTERN =
  /requires adaptive thinking|thinking.*(?:disabled|not allowed|required)|reasoning.*(?:disabled|not allowed|required)/i;
/**
 * Per account/agent/model memory of "thinking must stay on", so the doomed
 * `thinkingLevel: 'off'` attempt is only paid once per process.
 */
const thinkingOffRejected = new Set<string>();

function clamp(text: string, max: number): string {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function bytesToKb(base64: string): number {
  // base64 payload → approximate binary size.
  return Math.max(1, Math.round((String(base64 || '').length * 3) / 4 / 1024));
}

function describePart(part: ContentPart): string {
  switch (part.type) {
    case 'text':
      return clamp(part.text, 4000);
    case 'thinking':
      return `[思考过程 ${String(part.thinking || '').length} 字，已省略]`;
    case 'tool_call':
      return `▶ 调用 ${part.name}(${clamp(part.argumentsJson, 400)})`;
    case 'tool_result': {
      const raw = String(part.content || '');
      const head = raw.slice(0, 700);
      const tail = raw.length > 900 ? ` … ${raw.slice(-180)}` : '';
      const note = raw.length > 900 ? `（原始 ${raw.length} 字符，中段已省略）` : '';
      return `◀ 结果 ${part.name}${part.isError ? '（失败）' : ''}: ${head}${tail}${note}`;
    }
    case 'image':
      return `[图片附件 ${part.mimeType || 'image'}，约 ${bytesToKb(part.dataBase64)} KB，二进制已省略]`;
    case 'audio':
      return `[语音附件 ${part.mimeType || 'audio'}，约 ${bytesToKb(part.dataBase64)} KB，二进制已省略]`;
    default:
      return '';
  }
}

function describeMessage(message: LlmMessage): string {
  const who = message.role === 'user' ? '### 用户' : message.role === 'assistant' ? '### 助手' : '### 工具';
  const body = message.content
    .map((part) => describePart(part))
    .filter(Boolean)
    .join('\n');
  return body ? `${who}\n${body}` : '';
}

/**
 * Flatten the LLM message list into a plain-text transcript.
 *
 * The most recent part of the history is what matters for a summary, so when the
 * budget is exceeded the *oldest* blocks are dropped (and announced) instead of
 * truncating the tail.
 */
export async function serializeConversation(
  messages: readonly LlmMessage[],
  options: { maxChars?: number } = {},
): Promise<string> {
  const maxChars = Math.max(2000, options.maxChars ?? DEFAULT_MAX_INPUT_CHARS);
  const blocks = messages.map((message) => describeMessage(message)).filter(Boolean);

  const kept: string[] = [];
  let used = 0;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (used + block.length + 2 > maxChars) break;
    kept.push(block);
    used += block.length + 2;
  }
  kept.reverse();
  const dropped = blocks.length - kept.length;
  const header = dropped > 0 ? `（更早的 ${dropped} 条消息因体积过大已省略）\n\n` : '';

  return redactSecrets(`${header}${kept.join('\n\n')}`);
}

/**
 * Build the `summarize` callback handed to `AgentLoop` / `ShadowCompactor`.
 * Throws on timeout, model error or empty output — the caller degrades to the
 * deterministic digest and the turn keeps going.
 */
export function createLlmSummarizer(options: LlmSummarizerOptions): SummarizeFn {
  const timeoutMs = Math.max(1000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxTokens = Math.max(256, options.maxTokens ?? 2048);
  const maxInputChars = Math.max(2000, options.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS);

  return async function summarize(params: SummarizeParams): Promise<string> {
    const transcript = await serializeConversation(params.messages, { maxChars: maxInputChars });
    if (!transcript.trim()) throw new Error('待压缩历史为空');

    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();
    params.signal?.addEventListener('abort', abortFromParent, { once: true });
    if (params.signal?.aborted) controller.abort();

    let text = '';
    try {
      const streamOnce = async (thinkingLevel: ThinkingLevel, budget: number): Promise<string> => {
        let collected = '';
        for await (const routed of options.router.streamWithFallback({
          accountId: params.accountId,
          agentId: params.agentId,
          modelOverride: params.modelOverride || undefined,
          systemPrompt: params.instructions || SUMMARY_INSTRUCTIONS,
          messages: [{ role: 'user', content: [{ type: 'text', text: transcript }] }],
          tools: [],
          thinkingLevel,
          maxTokens: budget,
          temperature: 0.2,
          signal: controller.signal,
          sessionId: params.sessionId,
        })) {
          const event = routed.event;
          if (event.type === 'text_delta') {
            collected += event.delta;
          } else if (event.type === 'done') {
            if (event.stopReason === 'error') {
              throw new Error(event.error || '摘要模型请求失败');
            }
            if (event.stopReason === 'aborted' && !timedOut) {
              throw new Error('摘要请求已被取消');
            }
          }
        }
        return collected;
      };

      const key = `${params.accountId}/${params.agentId}/${params.modelOverride || ''}`;
      if (thinkingOffRejected.has(key)) {
        // Already learned this provider refuses "thinking disabled" (e.g. MiniMax
        // M3.1 requires adaptive thinking): go straight to the enabled level.
        text = await streamOnce('adaptive', Math.max(maxTokens, THINKING_MIN_TOKENS));
      } else {
        try {
          text = await streamOnce('off', maxTokens);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // "thinking.type=disabled is not allowed" is a *capability* mismatch,
          // not a transient failure: retry once with thinking enabled instead of
          // degrading the whole summary to the local digest.
          if (!THINKING_REQUIRED_PATTERN.test(message)) throw err;
          thinkingOffRejected.add(key);
          logger.warn(
            `Summarizer model requires thinking; retrying with adaptive thinking (${message})`,
          );
          text = await streamOnce('adaptive', Math.max(maxTokens, THINKING_MIN_TOKENS));
        }
      }
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', abortFromParent);
    }

    if (timedOut) throw new Error(`摘要超时（>${timeoutMs}ms）`);
    const summary = String(text || '').trim();
    if (!summary) throw new Error('摘要模型返回了空内容');
    logger.info(
      `Compaction summary generated (${summary.length} chars) for ${params.accountId}/${params.agentId}`,
    );
    return summary;
  };
}
