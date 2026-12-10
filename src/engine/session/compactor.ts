import type { ContentPart, LlmMessage } from '../llm/types.js';
import type { SessionEvent } from './events.js';
import { isCompactionCheckpoint } from './events.js';

/**
 * Shadow Compaction (doc 03 §3.3).
 *
 * The journal is append-only: compaction never rewrites or truncates history, it
 * appends a `compaction_checkpoint` event and future prompts are rebuilt from the
 * latest checkpoint plus the recent window.
 */

const CJK_PATTERN = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/g;

/** Cheap local token estimator (no network, no tokenizer dependency). */
export function estimateTokens(text: string): number {
  const value = String(text || '');
  if (!value) return 0;
  const cjkCount = (value.match(CJK_PATTERN) || []).length;
  const otherCount = value.length - cjkCount;
  const raw = cjkCount / 1.5 + otherCount / 3.8;
  return Math.ceil(raw * 1.2);
}

export function estimatePartsTokens(parts: readonly ContentPart[]): number {
  let total = 0;
  for (const part of parts) {
    switch (part.type) {
      case 'text':
        total += estimateTokens(part.text);
        break;
      case 'thinking':
        total += estimateTokens(part.thinking);
        break;
      case 'tool_call':
        total += estimateTokens(part.name) + estimateTokens(part.argumentsJson);
        break;
      case 'tool_result':
        total += estimateTokens(part.content) + 8;
        break;
      case 'image':
        // A typical vision payload costs roughly 800 tokens.
        total += 800;
        break;
      case 'audio':
        total += 400;
        break;
      default:
        break;
    }
  }
  return total;
}

export function estimateMessagesTokens(messages: readonly LlmMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += 6 + estimatePartsTokens(message.content);
  }
  return total;
}

export interface BuildContextParams {
  events: readonly SessionEvent[];
  systemPrompt: string;
  contextWindow: number;
  keepRecentTurns?: number;
  /** Ratio of the context window that triggers compaction (default 0.75). */
  thresholdRatio?: number;
}

export interface BuiltContext {
  messages: LlmMessage[];
  checkpointSummary: string;
  estimatedTokens: number;
  totalEstimatedTokens: number;
  needsCompaction: boolean;
  /** Index of the first event (absolute) included in the recent window. */
  windowStartIndex: number;
}

export function eventsToMessages(events: readonly SessionEvent[]): LlmMessage[] {
  const messages: LlmMessage[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'user_message':
        messages.push({ role: 'user', content: event.content });
        break;
      case 'assistant_step':
        messages.push({ role: 'assistant', content: event.content });
        break;
      case 'tool_result':
        messages.push({
          role: 'tool',
          content: [
            {
              type: 'tool_result',
              toolCallId: event.toolCallId,
              name: event.toolName,
              content: event.content,
              isError: event.isError,
            },
          ],
        });
        break;
      default:
        break;
    }
  }
  return messages;
}

export function lastCheckpointIndex(events: readonly SessionEvent[]): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (isCompactionCheckpoint(events[i])) return i;
  }
  return -1;
}

function findTurnStarts(events: readonly SessionEvent[]): number[] {
  const starts: number[] = [];
  events.forEach((event, index) => {
    if (event.type === 'turn_start') starts.push(index);
  });
  return starts;
}

export function checkpointMessage(summary: string): LlmMessage {
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text: `[历史上下文摘要 · 由系统自动压缩生成]\n${summary}\n[/历史上下文摘要]`,
      },
    ],
  };
}

/**
 * Rebuild the prompt messages from the journal.
 * Returns whether the caller should run compaction before hitting the model.
 */
export function buildContext(params: BuildContextParams): BuiltContext {
  const thresholdRatio = params.thresholdRatio ?? 0.75;
  const cpIndex = lastCheckpointIndex(params.events);
  const checkpoint = cpIndex >= 0 ? params.events[cpIndex] : null;
  const checkpointSummary = checkpoint && isCompactionCheckpoint(checkpoint) ? checkpoint.summary : '';
  const tail = params.events.slice(cpIndex + 1);
  const messages = eventsToMessages(tail);
  if (checkpointSummary) messages.unshift(checkpointMessage(checkpointSummary));

  const systemTokens = estimateTokens(params.systemPrompt);
  const messageTokens = estimateMessagesTokens(messages);
  const totalEstimatedTokens = systemTokens + messageTokens;
  const budget = Math.floor(params.contextWindow * thresholdRatio);

  return {
    messages,
    checkpointSummary,
    estimatedTokens: messageTokens,
    totalEstimatedTokens,
    needsCompaction: totalEstimatedTokens > budget,
    windowStartIndex: cpIndex + 1,
  };
}

export interface CompactParams {
  events: readonly SessionEvent[];
  systemPrompt: string;
  contextWindow: number;
  keepRecentTurns?: number;
  thresholdRatio?: number;
  /** Summarizer (LLM call). Must return structured, information-dense text. */
  summarize: (params: { messages: LlmMessage[]; reason: string; instructions?: string }) => Promise<string>;
}

export interface CompactResult {
  compacted: boolean;
  messages: LlmMessage[];
  summary: string;
  checkpoint?: { summary: string; coveredUntilLine: number; estimatedTokens: number };
  estimatedTokens: number;
}

export const SUMMARY_INSTRUCTIONS = [
  '请把以下较早的对话压缩成一段结构化中文摘要，必须保留：',
  '1. 当前正在开发的 app_id / document_id / memo_id 及其最新状态；',
  '2. 用户已确认的风格、需求约束与关键决策；',
  '3. 已修改或创建的关键文件路径、未完成事项与已知风险。',
  '只输出摘要正文，不要输出多余解释。',
].join('\n');

export class ShadowCompactor {
  async compact(params: CompactParams): Promise<CompactResult> {
    const keepRecentTurns = Math.max(1, params.keepRecentTurns ?? 3);
    const built = buildContext({
      events: params.events,
      systemPrompt: params.systemPrompt,
      contextWindow: params.contextWindow,
      keepRecentTurns,
      thresholdRatio: params.thresholdRatio,
    });

    if (!built.needsCompaction) {
      return {
        compacted: false,
        messages: built.messages,
        summary: built.checkpointSummary,
        estimatedTokens: built.totalEstimatedTokens,
      };
    }

    const cpIndex = lastCheckpointIndex(params.events);
    const tail = params.events.slice(cpIndex + 1);
    const turnStarts = findTurnStarts(tail);
    // Everything before the Nth-from-last turn boundary can be summarized;
    // cutting on a turn boundary keeps every tool_call/tool_result pair intact.
    const keepFromTurn = Math.max(0, turnStarts.length - keepRecentTurns);
    const cutIndex = turnStarts.length > keepRecentTurns ? turnStarts[keepFromTurn] : 0;

    if (cutIndex <= 0 && !built.checkpointSummary) {
      // Nothing safe to drop yet — send what we have and let the model shrink output.
      return {
        compacted: false,
        messages: built.messages,
        summary: '',
        estimatedTokens: built.totalEstimatedTokens,
      };
    }

    const oldEvents = tail.slice(0, cutIndex);
    const oldMessages = eventsToMessages(oldEvents);
    if (built.checkpointSummary) {
      oldMessages.unshift(checkpointMessage(built.checkpointSummary));
    }

    let summary: string;
    try {
      summary = await params.summarize({
        messages: oldMessages,
        reason: `context ${built.totalEstimatedTokens} tokens > budget`,
        instructions: SUMMARY_INSTRUCTIONS,
      });
    } catch {
      // Compaction must never break a turn: fall back to a deterministic digest.
      summary = oldMessages
        .map((message) =>
          message.content
            .map((part) => (part.type === 'text' ? part.text : `[${part.type}]`))
            .join(' '),
        )
        .join('\n')
        .slice(0, 4000);
    }
    summary = String(summary || '').trim().slice(0, 8000);

    const recentEvents = tail.slice(cutIndex);
    const messages = [checkpointMessage(summary), ...eventsToMessages(recentEvents)];
    const estimatedTokens = estimateTokens(summary) + estimateMessagesTokens(eventsToMessages(recentEvents));

    return {
      compacted: true,
      messages,
      summary,
      checkpoint: {
        summary,
        coveredUntilLine: cpIndex + 1 + cutIndex,
        estimatedTokens,
      },
      estimatedTokens,
    };
  }
}

let sharedCompactor: ShadowCompactor | null = null;

export function getShadowCompactor(): ShadowCompactor {
  if (!sharedCompactor) sharedCompactor = new ShadowCompactor();
  return sharedCompactor;
}
