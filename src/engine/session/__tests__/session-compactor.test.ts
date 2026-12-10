import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../session-store.js';
import {
  ShadowCompactor,
  buildContext,
  estimateMessagesTokens,
  estimateTokens,
  lastCheckpointIndex,
} from '../compactor.js';
import type { SessionEvent } from '../events.js';
import { serializeEvent, parseEventLine, isCompactionCheckpoint } from '../events.js';
import type { LlmMessage } from '../../llm/types.js';

const ACCOUNT = 'acc_compact';
const AGENT = 'agent_compact';

function turnEvents(turn: number, big: number): SessionEvent[] {
  const turnId = `turn_${turn}`;
  return [
    { type: 'turn_start', turnId, source: 'chat', model: 'm/m', thinkingLevel: 'medium', ts: turn },
    { type: 'user_message', turnId, content: [{ type: 'text', text: `第 ${turn} 轮需求：请修改第 ${turn} 个页面` }], ts: turn },
    {
      type: 'assistant_step',
      turnId,
      step: 1,
      content: [
        { type: 'thinking', thinking: `思考第 ${turn} 轮` },
        { type: 'tool_call', id: `call_${turn}`, name: 'read_file', argumentsJson: `{"path":"f${turn}.vue"}` },
      ],
      stopReason: 'tool_use',
      ts: turn,
    },
    {
      type: 'tool_result',
      turnId,
      step: 1,
      toolCallId: `call_${turn}`,
      toolName: 'read_file',
      content: 'x'.repeat(big),
      isError: false,
      durationMs: 5,
      ts: turn,
    },
    {
      type: 'assistant_step',
      turnId,
      step: 2,
      content: [{ type: 'text', text: `第 ${turn} 轮已完成` }],
      stopReason: 'end_turn',
      ts: turn,
    },
    { type: 'turn_end', turnId, status: 'completed', ts: turn },
  ];
}

function assertToolPairing(messages: LlmMessage[]): void {
  const seenCalls = new Set<string>();
  for (const message of messages) {
    for (const part of message.content) {
      if (part.type === 'tool_call') seenCalls.add(part.id);
      if (part.type === 'tool_result') {
        expect(seenCalls.has(part.toolCallId)).toBe(true);
      }
    }
  }
}

describe('session JSONL store', () => {
  let tmpDir = '';
  const envKeys = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY'] as const;
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-session-'));
    for (const key of envKeys) prevEnv[key] = process.env[key];
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'session-test-master';
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key]!;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('appends events and replays them byte-for-byte', async () => {
    const store = new SessionStore(tmpDir);
    const { meta } = await store.ensureSession(ACCOUNT, AGENT);
    const events = turnEvents(1, 10);
    for (const event of events) await store.appendEvent(ACCOUNT, AGENT, event);

    const replayed = await store.readActiveEvents(ACCOUNT, AGENT);
    expect(replayed.map((e) => e.type)).toEqual([
      'session_start',
      'turn_start',
      'user_message',
      'assistant_step',
      'tool_result',
      'assistant_step',
      'turn_end',
    ]);
    expect(replayed.slice(1)).toEqual(events);

    const raw = fs.readFileSync(store.journalPath(ACCOUNT, AGENT, meta.activeSessionId), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(7);
    expect(parseEventLine(raw.split('\n')[0])?.type).toBe('session_start');
  });

  it('archives the previous journal on /new and keeps it readable', async () => {
    const store = new SessionStore(tmpDir);
    await store.ensureSession(ACCOUNT, AGENT);
    for (const event of turnEvents(1, 10)) await store.appendEvent(ACCOUNT, AGENT, event);
    const oldSession = (await store.readMeta(ACCOUNT, AGENT)).activeSessionId;

    const newSession = await store.resetSession(ACCOUNT, AGENT);
    expect(newSession).not.toBe(oldSession);
    expect((await store.readActiveEvents(ACCOUNT, AGENT)).map((e) => e.type)).toEqual(['session_start']);
    expect(await store.readSessionEvents(ACCOUNT, AGENT, oldSession)).toHaveLength(7);
  });

  it('persists model and thinking preferences, and clears overrides with "__default__"', async () => {
    const store = new SessionStore(tmpDir);
    await store.setPreference(ACCOUNT, AGENT, { model: 'deepseek/deepseek-v4-flash', thinkingLevel: 'high' });
    expect(await store.getPreference(ACCOUNT, AGENT)).toEqual({
      model: 'deepseek/deepseek-v4-flash',
      thinkingLevel: 'high',
    });
    await store.setPreference(ACCOUNT, AGENT, { model: '__default__' });
    expect((await store.getPreference(ACCOUNT, AGENT)).model).toBe('');
    await store.recordUsage(ACCOUNT, AGENT, { inputTokens: 12, outputTokens: 7 });
    await store.recordUsage(ACCOUNT, AGENT, { inputTokens: 3, outputTokens: 1 });
    const meta = await store.readMeta(ACCOUNT, AGENT);
    expect(meta.totalInputTokens).toBe(15);
    expect(meta.totalOutputTokens).toBe(8);
  });

  it('round-trips event serialization safely and ignores corrupt lines', () => {
    const event: SessionEvent = {
      type: 'turn_end',
      turnId: 'turn_x',
      status: 'completed',
      ts: Date.now(),
    };
    expect(parseEventLine(serializeEvent(event))).toEqual(event);
    expect(parseEventLine('not-json')).toBeNull();
    expect(parseEventLine('')).toBeNull();
  });
});

describe('Shadow Compaction', () => {
  it('estimates CJK text as heavier than latin text', () => {
    const zh = estimateTokens('这是一个用于测试的中文句子，包含较多汉字');
    const en = estimateTokens('this is an english sentence used for token estimation');
    expect(zh).toBeGreaterThan(0);
    expect(en).toBeGreaterThan(0);
    expect(zh / 27).toBeGreaterThan(en / 53);
  });

  it('does not compact short conversations', async () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...turnEvents(1, 100),
    ];
    const compactor = new ShadowCompactor();
    const result = await compactor.compact({
      events,
      systemPrompt: 'system',
      contextWindow: 200000,
      summarize: async () => 'never called',
    });
    expect(result.compacted).toBe(false);
    expect(lastCheckpointIndex(events)).toBe(-1);
  });

  it('compacts long histories into a checkpoint while keeping tool pairs intact', async () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
    ];
    for (let turn = 1; turn <= 8; turn += 1) events.push(...turnEvents(turn, 12000));

    const before = buildContext({ events, systemPrompt: 'system', contextWindow: 20000 });
    expect(before.needsCompaction).toBe(true);

    let summarizeInput: LlmMessage[] = [];
    const compactor = new ShadowCompactor();
    const result = await compactor.compact({
      events,
      systemPrompt: 'system',
      contextWindow: 20000,
      keepRecentTurns: 2,
      summarize: async ({ messages }) => {
        summarizeInput = messages;
        return '已完成前 6 轮：修改了 f1..f6.vue，未完成收尾样式。';
      },
    });

    expect(result.compacted).toBe(true);
    expect(result.checkpoint).toBeTruthy();
    expect(result.checkpoint!.coveredUntilLine).toBeGreaterThan(0);
    expect(result.messages[0].content[0]).toMatchObject({ type: 'text' });
    expect((result.messages[0].content[0] as any).text).toContain('已完成前 6 轮');
    assertToolPairing(result.messages);
    expect(summarizeInput.length).toBeGreaterThan(0);

    // Recent window must contain the newest turns only.
    const flattened = result.messages
      .flatMap((m) => m.content)
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');
    expect(flattened).toContain('第 8 轮');
    expect(flattened).not.toContain('第 1 轮需求');

    // Compacted context must be materially smaller than the raw history.
    const rawTokens = estimateMessagesTokens(
      events
        .filter((e) => e.type === 'user_message' || e.type === 'assistant_step' || e.type === 'tool_result')
        .flatMap((event) => {
          if (event.type === 'user_message') return [{ role: 'user' as const, content: event.content }];
          if (event.type === 'assistant_step') return [{ role: 'assistant' as const, content: event.content }];
          if (event.type === 'tool_result') {
            return [{
              role: 'tool' as const,
              content: [{ type: 'tool_result' as const, toolCallId: event.toolCallId, name: event.toolName, content: event.content }],
            }];
          }
          return [];
        }),
    );
    expect(estimateMessagesTokens(result.messages)).toBeLessThan(rawTokens);
  });

  it('falls back to a deterministic digest when the summarizer fails', async () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
    ];
    for (let turn = 1; turn <= 6; turn += 1) events.push(...turnEvents(turn, 9000));

    const compactor = new ShadowCompactor();
    const result = await compactor.compact({
      events,
      systemPrompt: 'system',
      contextWindow: 12000,
      keepRecentTurns: 1,
      summarize: async () => {
        throw new Error('summarizer offline');
      },
    });
    expect(result.compacted).toBe(true);
    expect(result.summary.length).toBeGreaterThan(0);
    assertToolPairing(result.messages);
  });

  it('recognises existing checkpoints in the journal', () => {
    const events: SessionEvent[] = [
      {
        type: 'compaction_checkpoint',
        summary: 'old summary',
        coveredUntilLine: 12,
        estimatedTokens: 100,
        ts: 1,
      },
      ...turnEvents(9, 10),
    ];
    expect(lastCheckpointIndex(events)).toBe(0);
    const checkpoint = events[0];
    expect(isCompactionCheckpoint(checkpoint)).toBe(true);
    const built = buildContext({ events, systemPrompt: 'sys', contextWindow: 100000 });
    expect((built.messages[0].content[0] as any).text).toContain('old summary');
  });
});
