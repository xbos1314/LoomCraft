import type { ContentPart, TokenUsage } from '../llm/types.js';
import type { TurnStatus } from '../types.js';

/**
 * Event-sourced session journal (one JSON object per line, append-only).
 * The raw log is never rewritten in place so it stays replayable for auditing.
 */
export type SessionEvent =
  | { type: 'session_start'; id: string; accountId: string; agentId: string; ts: number }
  | {
      type: 'turn_start';
      turnId: string;
      source: string;
      model: string;
      thinkingLevel: string;
      ts: number;
    }
  | { type: 'user_message'; turnId: string; content: ContentPart[]; ts: number }
  | {
      type: 'assistant_step';
      turnId: string;
      step: number;
      content: ContentPart[];
      stopReason: string;
      model?: string;
      usage?: TokenUsage;
      ts: number;
    }
  | {
      type: 'tool_result';
      turnId: string;
      step: number;
      toolCallId: string;
      toolName: string;
      content: string;
      isError: boolean;
      durationMs: number;
      ts: number;
    }
  | {
      type: 'compaction_checkpoint';
      summary: string;
      coveredUntilLine: number;
      estimatedTokens: number;
      ts: number;
    }
  | { type: 'turn_end'; turnId: string; status: TurnStatus; error?: string; ts: number };

export type SessionEventType = SessionEvent['type'];

export function serializeEvent(event: SessionEvent): string {
  return `${JSON.stringify(event)}\n`;
}

export function parseEventLine(line: string): SessionEvent | null {
  const raw = line.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SessionEvent;
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isCompactionCheckpoint(
  event: SessionEvent,
): event is Extract<SessionEvent, { type: 'compaction_checkpoint' }> {
  return event.type === 'compaction_checkpoint';
}

export function isTurnStart(
  event: SessionEvent,
): event is Extract<SessionEvent, { type: 'turn_start' }> {
  return event.type === 'turn_start';
}

/** Human-readable one-liner for memory/compaction prompts. */
export function describeEvent(event: SessionEvent): string {
  switch (event.type) {
    case 'user_message':
      return `用户: ${event.content
        .map((part) => (part.type === 'text' ? part.text : `[${part.type}]`))
        .join(' ')}`;
    case 'assistant_step': {
      const text = event.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join(' ');
      const tools = event.content
        .filter((part): part is { type: 'tool_call'; id: string; name: string; argumentsJson: string } =>
          part.type === 'tool_call')
        .map((part) => part.name);
      return `助手: ${text}${tools.length > 0 ? ` [调用工具: ${tools.join(', ')}]` : ''}`;
    }
    case 'tool_result':
      return `工具结果(${event.toolName}): ${event.content.slice(0, 200)}`;
    case 'compaction_checkpoint':
      return `[历史摘要] ${event.summary}`;
    default:
      return '';
  }
}
