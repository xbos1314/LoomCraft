import type { ContentPart, LlmMessage } from '../llm/types.js';
import type { SessionEvent } from './events.js';
import { isCompactionCheckpoint } from './events.js';
import { logger } from '../../util/logger.js';

/**
 * Shadow Compaction + Micro-Compaction (doc 03 §2.3).
 *
 * The journal is append-only: compaction never rewrites or truncates history, it
 * appends a `compaction_checkpoint` event and future prompts are rebuilt from the
 * latest checkpoint plus the recent window.
 *
 * Micro-compaction is the cheap, always-on half of the story: every prompt
 * assembled for the model is slimmed down (stale `thinking` blocks dropped, old
 * mega `tool_result` outputs folded, early base64 images downgraded) *without*
 * touching `session.v1.jsonl`. It keeps single-Turn brute-force loops (15–30
 * consecutive file reads) from blowing the window when there is no Turn boundary
 * to cut on.
 */

const CJK_PATTERN = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/g;

/** Default compaction trigger: 75% of the *real* model context window. */
export const DEFAULT_THRESHOLD_RATIO = 0.75;
/** Used only when the effective model's window cannot be resolved. */
export const FALLBACK_CONTEXT_WINDOW = 128000;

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

/**
 * Micro-compaction knobs. Everything here only changes the prompt that is sent
 * to the model — the audit journal is left byte-for-byte intact.
 */
export interface MicroCompactOptions {
  /** Turn currently executing; its newest steps keep their thinking intact. */
  currentTurnId?: string;
  /** Newest N assistant steps (across turns) keep their `thinking` verbatim. */
  keepRecentThinkingSteps?: number;
  /** Most recent N turns whose user images stay intact (default 2). */
  keepRecentImageTurns?: number;
  /** Trailing `tool_result` blocks never folded (default 5). */
  keepRecentToolResults?: number;
  /** Character length above which an older `tool_result` may be folded (default 1500). */
  toolResultFoldChars?: number;
}

export interface MicroCompactStats {
  /**
   * `thinking` blocks shortened to a one-line placeholder. The block *itself*
   * stays in the prompt: some providers reject a replayed thinking-mode history
   * whose `thinking` part is missing, so it is shortened, never removed.
   */
  strippedThinking: number;
  /** Base64 image parts downgraded to a text placeholder. */
  downgradedImages: number;
  /** Old bulky `tool_result` payloads replaced by a short placeholder. */
  foldedToolResults: number;
  /** Estimated tokens saved by micro-compaction (raw − slimmed). */
  savedTokens: number;
  /** True when anything was actually slimmed. */
  applied: boolean;
}

const EMPTY_MICRO_STATS: MicroCompactStats = {
  strippedThinking: 0,
  downgradedImages: 0,
  foldedToolResults: 0,
  savedTokens: 0,
  applied: false,
};

export function emptyMicroCompactStats(): MicroCompactStats {
  return { ...EMPTY_MICRO_STATS };
}

function mergeMicroStats(...stats: Array<Partial<MicroCompactStats>>): MicroCompactStats {
  const merged = emptyMicroCompactStats();
  for (const stat of stats) {
    merged.strippedThinking += stat.strippedThinking || 0;
    merged.downgradedImages += stat.downgradedImages || 0;
    merged.foldedToolResults += stat.foldedToolResults || 0;
    merged.savedTokens += stat.savedTokens || 0;
  }
  merged.applied =
    merged.strippedThinking > 0 || merged.downgradedImages > 0 || merged.foldedToolResults > 0;
  return merged;
}

export const IMAGE_PLACEHOLDER_TEXT = '[历史图片附件，已省略二进制内容]';

/** One-line stand-in for a thinking blob that is no longer worth replaying. */
export function thinkingPlaceholder(originalLength: number): string {
  return `[历史思考已省略，原文 ${Math.max(0, Math.round(originalLength))} 字符]`;
}

interface MessageEntry {
  message: LlmMessage;
  turnId: string;
  kind: 'user_message' | 'assistant_step' | 'tool_result';
}

function eventTurnId(event: SessionEvent): string {
  const value = (event as { turnId?: unknown }).turnId;
  return typeof value === 'string' ? value : '';
}

function toEntries(events: readonly SessionEvent[]): MessageEntry[] {
  const entries: MessageEntry[] = [];
  for (const event of events) {
    if (event.type === 'user_message') {
      entries.push({ message: { role: 'user', content: event.content.map((part) => ({ ...part })) }, turnId: eventTurnId(event), kind: 'user_message' });
    } else if (event.type === 'assistant_step') {
      entries.push({
        message: { role: 'assistant', content: event.content.map((part) => ({ ...part })) },
        turnId: eventTurnId(event),
        kind: 'assistant_step',
      });
    } else if (event.type === 'tool_result') {
      entries.push({
        message: {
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
        },
        turnId: eventTurnId(event),
        kind: 'tool_result',
      });
    }
  }
  return entries;
}

/**
 * Turn-aware slimming that must always happen:
 *
 * 1. `thinking` blocks outside the newest few steps are shortened to a one-line
 *    placeholder — the model does not need its own old reasoning back, and a
 *    single long tool-loop Turn can otherwise carry tens of thousands of tokens
 *    of stale thinking. The *part* is kept (never removed) and signed thinking
 *    is left untouched, because some providers reject a replayed thinking-mode
 *    history with missing / altered thought blocks.
 * 2. base64 images from turns older than the last `keepRecentImageTurns` are
 *    downgraded to a text placeholder (still tells the model a picture existed).
 */
export function microCompactMessages(
  events: readonly SessionEvent[],
  options: MicroCompactOptions = {},
): { messages: LlmMessage[]; stats: MicroCompactStats } {
  const entries = toEntries(events);
  if (entries.length === 0) return { messages: [], stats: emptyMicroCompactStats() };

  // Distinct turns in journal order — the tail of this list is "recent".
  const turnOrder: string[] = [];
  const seenTurns = new Set<string>();
  for (const entry of entries) {
    if (entry.turnId && !seenTurns.has(entry.turnId)) {
      seenTurns.add(entry.turnId);
      turnOrder.push(entry.turnId);
    }
  }
  const currentTurnId = String(options.currentTurnId || '') || turnOrder[turnOrder.length - 1] || '';
  const keepImageTurns = Math.max(0, options.keepRecentImageTurns ?? 2);
  const imageTurns = new Set(turnOrder.slice(Math.max(0, turnOrder.length - keepImageTurns)));
  // The newest steps keep their reasoning verbatim: the model continues from
  // them, everything older only needs a marker.
  const keepThinkingSteps = Math.max(0, options.keepRecentThinkingSteps ?? 2);
  const stepIndexes = entries
    .map((entry, index) => (entry.kind === 'assistant_step' ? index : -1))
    .filter((index) => index >= 0);
  const intactSteps = new Set(stepIndexes.slice(Math.max(0, stepIndexes.length - keepThinkingSteps)));

  let strippedThinking = 0;
  let downgradedImages = 0;
  const messages: LlmMessage[] = [];

  for (const [index, entry] of entries.entries()) {
    const parts: ContentPart[] = [];
    for (const part of entry.message.content) {
      if (entry.kind === 'assistant_step' && part.type === 'thinking') {
        const finishedTurn = entry.turnId !== currentTurnId;
        // Signed thinking is provider-validated content: shortening it would
        // corrupt the signature, so it is replayed as-is.
        if ((finishedTurn || !intactSteps.has(index)) && !part.signature) {
          strippedThinking += 1;
          parts.push({ type: 'thinking', thinking: thinkingPlaceholder(String(part.thinking || '').length) });
          continue;
        }
      }
      if (part.type === 'image' && entry.kind === 'user_message' && !imageTurns.has(entry.turnId)) {
        downgradedImages += 1;
        parts.push({ type: 'text', text: IMAGE_PLACEHOLDER_TEXT });
        continue;
      }
      parts.push(part);
    }
    // A step that only ever produced thinking carries no tool_call, so dropping
    // the whole message cannot break `tool_call` / `tool_result` pairing.
    if (parts.length === 0) continue;
    messages.push({ role: entry.message.role, content: parts });
  }

  return {
    messages,
    stats: mergeMicroStats({ strippedThinking, downgradedImages }),
  };
}

function foldedToolResultContent(part: Extract<ContentPart, { type: 'tool_result' }>): string {
  const raw = String(part.content || '');
  const status = part.isError ? '失败' : '成功';
  const head = raw.slice(0, 400);
  const omitted = raw.length > 400 ? '…（其余内容已省略）' : '';
  return [
    `[工具输出已折叠 · ${part.name} · ${status} · 原始 ${raw.length} 字符]`,
    head,
    omitted,
    '如需细节请重新调用该工具，或用 read_file 的 start_line / end_line 分段读取。',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Fold old bulky `tool_result` payloads in an already-assembled prompt.
 *
 * Only the *content string* of an existing `tool_result` part is rewritten — the
 * part itself (and therefore the `tool_call` it answers) stays in place, so the
 * pairing invariant holds for every provider.
 */
export function foldLargeToolResults(
  messages: readonly LlmMessage[],
  options: { keepRecentToolResults?: number; toolResultFoldChars?: number } = {},
): { messages: LlmMessage[]; stats: MicroCompactStats } {
  const keep = Math.max(0, options.keepRecentToolResults ?? 5);
  const minChars = Math.max(200, options.toolResultFoldChars ?? 1500);

  const locations: Array<{ messageIndex: number; partIndex: number }> = [];
  messages.forEach((message, messageIndex) => {
    message.content.forEach((part, partIndex) => {
      if (part.type === 'tool_result') locations.push({ messageIndex, partIndex });
    });
  });
  const foldable = new Set(locations.slice(0, Math.max(0, locations.length - keep)).map((l) => `${l.messageIndex}:${l.partIndex}`));
  if (foldable.size === 0) return { messages: [...messages], stats: emptyMicroCompactStats() };

  let folded = 0;
  let savedTokens = 0;
  const next = messages.map((message, messageIndex) => {
    let touched = false;
    const content = message.content.map((part, partIndex) => {
      if (!foldable.has(`${messageIndex}:${partIndex}`) || part.type !== 'tool_result') return part;
      const raw = String(part.content || '');
      if (raw.length <= minChars) return part;
      const replacement = foldedToolResultContent(part);
      if (replacement.length >= raw.length) return part;
      touched = true;
      folded += 1;
      savedTokens += Math.max(0, estimateTokens(raw) - estimateTokens(replacement));
      return { ...part, content: replacement };
    });
    return touched ? { ...message, content } : message;
  });

  return {
    messages: next,
    stats: mergeMicroStats({ foldedToolResults: folded, savedTokens }),
  };
}

export interface BuildContextParams {
  events: readonly SessionEvent[];
  systemPrompt: string;
  contextWindow: number;
  keepRecentTurns?: number;
  /** Ratio of the context window that triggers compaction (default 0.75). */
  thresholdRatio?: number;
  /** Turn currently executing — its `thinking` blocks are kept. */
  currentTurnId?: string;
  /** Micro-compaction tuning; pass `false` to disable it entirely. */
  microCompact?: MicroCompactOptions | false;
}

export interface BuiltContext {
  messages: LlmMessage[];
  checkpointSummary: string;
  /** Tokens of the messages actually sent (after micro-compaction). */
  estimatedTokens: number;
  /** `estimatedTokens` + system prompt. */
  totalEstimatedTokens: number;
  /** Tokens of the un-slimmed history (used for telemetry/tests). */
  rawEstimatedTokens: number;
  needsCompaction: boolean;
  /** Index of the first event (absolute) included in the recent window. */
  windowStartIndex: number;
  microStats: MicroCompactStats;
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
  const thresholdRatio = params.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO;
  const cpIndex = lastCheckpointIndex(params.events);
  const checkpoint = cpIndex >= 0 ? params.events[cpIndex] : null;
  const checkpointSummary = checkpoint && isCompactionCheckpoint(checkpoint) ? checkpoint.summary : '';
  const tail = params.events.slice(cpIndex + 1);

  const microOptions: MicroCompactOptions | null =
    params.microCompact === false
      ? null
      : {
          currentTurnId: params.currentTurnId ?? params.microCompact?.currentTurnId,
          keepRecentImageTurns: params.microCompact?.keepRecentImageTurns,
          keepRecentToolResults: params.microCompact?.keepRecentToolResults,
          toolResultFoldChars: params.microCompact?.toolResultFoldChars,
        };

  const rawMessages = eventsToMessages(tail);
  const rawEstimatedTokens = estimateMessagesTokens(rawMessages);

  let messages = rawMessages;
  let stats = emptyMicroCompactStats();
  if (microOptions) {
    const slimmed = microCompactMessages(tail, microOptions);
    messages = slimmed.messages;
    stats = slimmed.stats;
  }
  if (checkpointSummary) messages = [checkpointMessage(checkpointSummary), ...messages];

  const systemTokens = estimateTokens(params.systemPrompt);
  const budget = Math.floor(params.contextWindow * thresholdRatio);

  let messageTokens = estimateMessagesTokens(messages);
  let totalEstimatedTokens = systemTokens + messageTokens;

  // Only fold bulk once we are actually over budget: below the threshold the
  // model deserves the full tool output.
  if (microOptions && totalEstimatedTokens > budget) {
    const folded = foldLargeToolResults(messages, {
      keepRecentToolResults: microOptions.keepRecentToolResults,
      toolResultFoldChars: microOptions.toolResultFoldChars,
    });
    if (folded.stats.foldedToolResults > 0) {
      messages = folded.messages;
      messageTokens = estimateMessagesTokens(messages);
      totalEstimatedTokens = systemTokens + messageTokens;
      stats = mergeMicroStats(stats, folded.stats);
    }
  }
  stats.savedTokens = Math.max(stats.savedTokens, rawEstimatedTokens - messageTokens);

  return {
    messages,
    checkpointSummary,
    estimatedTokens: messageTokens,
    totalEstimatedTokens,
    rawEstimatedTokens,
    needsCompaction: totalEstimatedTokens > budget,
    windowStartIndex: cpIndex + 1,
    microStats: stats,
  };
}

export interface CompactParams {
  events: readonly SessionEvent[];
  systemPrompt: string;
  contextWindow: number;
  keepRecentTurns?: number;
  thresholdRatio?: number;
  /** Turn currently executing; forwarded to micro-compaction. */
  currentTurnId?: string;
  /**
   * Optional sanitizer (typically `redactSecrets`) applied to the summary before
   * it is embedded into the prompt and written to the journal.
   */
  redact?: (text: string) => Promise<string> | string;
  /** Summarizer (LLM call). Must return structured, information-dense text. */
  summarize: (params: { messages: LlmMessage[]; reason: string; instructions?: string }) => Promise<string>;
}

export interface CompactResult {
  compacted: boolean;
  messages: LlmMessage[];
  summary: string;
  checkpoint?: { summary: string; coveredUntilLine: number; estimatedTokens: number };
  estimatedTokens: number;
  /** True when the prompt was slimmed without a checkpoint (micro-compaction only). */
  microCompacted?: boolean;
  microStats?: MicroCompactStats;
}

export const SUMMARY_INSTRUCTIONS = [
  '请把以下较早的对话压缩成一段结构化中文摘要，必须保留：',
  '1. 当前正在开发的 app_id / document_id / memo_id 及其最新状态；',
  '2. 用户已确认的风格、需求约束与关键决策；',
  '3. 已修改或创建的关键文件路径、未完成事项与已知风险。',
  '只输出摘要正文，不要输出多余解释。',
].join('\n');

const IDENTIFIER_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'app_id', pattern: /app_id\s*[:=]\s*["'`]?([A-Za-z0-9_-]{3,64})/gi },
  { label: 'document_id', pattern: /document_id\s*[:=]\s*["'`]?([A-Za-z0-9_-]{3,64})/gi },
  { label: 'memo_id', pattern: /memo_id\s*[:=]\s*["'`]?([A-Za-z0-9_-]{3,64})/gi },
  { label: 'id', pattern: /\b((?:app|mp|doc|memo|sess|turn)_[a-z0-9]{6,})\b/gi },
];

const FILE_PATH_PATTERN =
  /(?:[\w.@-]+\/)*[\w.@-]+\.(?:vue|tsx?|jsx?|mjs|cjs|css|scss|less|html|json|md|py|go|rs|java|kt|swift|php|rb|sql|ya?ml|toml|sh|txt|svg|png|jpg|jpeg|webp)/gi;

function clampText(value: string, max: number): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function partDigest(part: ContentPart): string {
  switch (part.type) {
    case 'text':
      return part.text;
    case 'thinking':
      return '';
    case 'tool_call':
      return `[调用 ${part.name} ${clampText(part.argumentsJson, 120)}]`;
    case 'tool_result':
      return `[工具 ${part.name} ${part.isError ? '失败' : '成功'}] ${clampText(part.content, 160)}`;
    case 'image':
      return '[图片]';
    case 'audio':
      return '[语音]';
    default:
      return '';
  }
}

function messageDigest(message: LlmMessage): string {
  const body = message.content
    .map((part) => partDigest(part))
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!body) return '';
  const who = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '工具';
  return `- ${who}: ${clampText(body, 300)}`;
}

/**
 * Deterministic, information-dense local summary used when the LLM summarizer is
 * unavailable. Deliberately *not* "take the oldest 4000 chars": the earliest
 * turns are the least useful part of a long session, while identifiers and file
 * paths mentioned anywhere are the most useful.
 */
export function buildDeterministicSummary(messages: readonly LlmMessage[]): string {
  const blob = messages
    .map((message) => message.content.map((part) => partDigest(part)).join(' '))
    .join('\n');

  const identifiers = new Map<string, Set<string>>();
  for (const { label, pattern } of IDENTIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(blob)) !== null) {
      const value = String(match[1] || '').trim();
      if (!value) continue;
      const bucket = identifiers.get(label) || new Set<string>();
      if (bucket.size >= 12) break;
      bucket.add(value);
      identifiers.set(label, bucket);
    }
  }
  const files = new Set<string>();
  FILE_PATH_PATTERN.lastIndex = 0;
  let fileMatch: RegExpExecArray | null;
  while ((fileMatch = FILE_PATH_PATTERN.exec(blob)) !== null && files.size < 16) {
    const value = String(fileMatch[0] || '').trim();
    if (value && !value.startsWith('http')) files.add(value);
  }

  // Keep the newest lines, then restore chronological order.
  const lines: string[] = [];
  let budget = 3600;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const line = messageDigest(messages[i]);
    if (!line) continue;
    if (line.length > budget) break;
    budget -= line.length + 1;
    lines.push(line);
  }
  lines.reverse();

  const sections: string[] = ['[本地确定性摘要 · 摘要模型不可用时的兜底]'];
  const identifierLines: string[] = [];
  for (const [label, values] of identifiers) {
    if (values.size === 0) continue;
    identifierLines.push(`- ${label}: ${Array.from(values).join('、')}`);
  }
  if (files.size > 0) identifierLines.push(`- 涉及文件: ${Array.from(files).join('、')}`);
  if (identifierLines.length > 0) {
    sections.push('## 关键标识', ...identifierLines);
  }
  if (lines.length > 0) {
    sections.push(`## 对话要点（保留最近 ${lines.length} 条，按时间顺序）`, ...lines);
  }
  sections.push('## 说明', '以上为本地兜底摘要，细节可能不完整；如缺少信息请重新读取相关文件或询问用户。');

  return sections.join('\n').slice(0, 8000);
}

export class ShadowCompactor {
  async compact(params: CompactParams): Promise<CompactResult> {
    const keepRecentTurns = Math.max(1, params.keepRecentTurns ?? 3);
    const built = buildContext({
      events: params.events,
      systemPrompt: params.systemPrompt,
      contextWindow: params.contextWindow,
      keepRecentTurns,
      thresholdRatio: params.thresholdRatio,
      currentTurnId: params.currentTurnId,
    });

    if (!built.needsCompaction) {
      return {
        compacted: false,
        messages: built.messages,
        summary: built.checkpointSummary,
        estimatedTokens: built.totalEstimatedTokens,
        microStats: built.microStats,
      };
    }

    const cpIndex = lastCheckpointIndex(params.events);
    const tail = params.events.slice(cpIndex + 1);
    const turnStarts = findTurnStarts(tail);
    // Everything before the Nth-from-last turn boundary can be summarized;
    // cutting on a turn boundary keeps every tool_call/tool_result pair intact.
    const keepFromTurn = Math.max(0, turnStarts.length - keepRecentTurns);
    const cutIndex = turnStarts.length > keepRecentTurns ? turnStarts[keepFromTurn] : 0;

    if (cutIndex <= 0) {
      // No safe Turn boundary to cut on (typical for one long tool-loop Turn).
      // Never re-summarize the existing checkpoint: there is no *new* history to
      // fold in, and doing so would only nest one summary inside another while
      // dropping the detail it already held. Micro-compaction already shrank the
      // prompt as far as it safely can.
      return {
        compacted: false,
        messages: built.messages,
        summary: '',
        estimatedTokens: built.totalEstimatedTokens,
        microCompacted: built.microStats.applied,
        microStats: built.microStats,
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
    } catch (err) {
      // Compaction must never break a turn: fall back to a deterministic digest.
      // Say so in the log — a silent fallback makes a degraded summary impossible
      // to explain later.
      logger.warn(
        `Compaction summarizer failed (${built.totalEstimatedTokens} tokens over budget), using local digest: ${String(err)}`,
      );
      summary = buildDeterministicSummary(oldMessages);
    }
    summary = String(summary || '').trim().slice(0, 8000);
    if (!summary) summary = buildDeterministicSummary(oldMessages);
    // Sanitize before anything else uses it: the same string is embedded into
    // the prompt, persisted as a checkpoint and previewed to the browser.
    if (params.redact) summary = String((await params.redact(summary)) || '').trim().slice(0, 8000);
    if (!summary) summary = '[历史上下文摘要生成失败，已跳过摘要内容]';

    const recentEvents = tail.slice(cutIndex);
    let messages = [checkpointMessage(summary), ...eventsToMessages(recentEvents)];
    let estimatedTokens = estimateTokens(summary) + estimateMessagesTokens(eventsToMessages(recentEvents));

    // Still over budget after the cut (a single huge recent Turn, e.g. 20 file
    // reads)? Fold its older tool outputs too, keeping the newest few intact.
    const budget = Math.floor(params.contextWindow * (params.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO));
    if (estimateTokens(params.systemPrompt) + estimatedTokens > budget) {
      const folded = foldLargeToolResults(messages, { keepRecentToolResults: 5, toolResultFoldChars: 1500 });
      if (folded.stats.foldedToolResults > 0) {
        messages = folded.messages;
        estimatedTokens = estimateMessagesTokens(messages);
      }
    }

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
      microStats: built.microStats,
    };
  }
}

/** Read-only context budget snapshot served by `GET /api/sessions/:id/context`. */
export interface ContextStatus {
  estimated_tokens: number;
  context_window: number;
  usage_ratio: number;
  threshold_ratio: number;
  checkpoint_count: number;
  last_compacted_at: number | null;
}

export function describeContextStatus(params: {
  events: readonly SessionEvent[];
  systemPrompt?: string;
  contextWindow: number;
  thresholdRatio?: number;
  currentTurnId?: string;
}): ContextStatus {
  const contextWindow = Math.max(1, Math.floor(params.contextWindow || FALLBACK_CONTEXT_WINDOW));
  const thresholdRatio = params.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO;
  const built = buildContext({
    events: params.events,
    systemPrompt: params.systemPrompt || '',
    contextWindow,
    thresholdRatio,
    currentTurnId: params.currentTurnId,
  });
  const checkpoints = params.events.filter(isCompactionCheckpoint);
  const last = checkpoints[checkpoints.length - 1];
  return {
    estimated_tokens: built.totalEstimatedTokens,
    context_window: contextWindow,
    // Two decimals on purpose: the UI badge only needs whole percents.
    usage_ratio: Math.round((built.totalEstimatedTokens / contextWindow) * 100) / 100,
    threshold_ratio: thresholdRatio,
    checkpoint_count: checkpoints.length,
    last_compacted_at: last ? Number(last.ts) || null : null,
  };
}

let sharedCompactor: ShadowCompactor | null = null;

export function getShadowCompactor(): ShadowCompactor {
  if (!sharedCompactor) sharedCompactor = new ShadowCompactor();
  return sharedCompactor;
}
