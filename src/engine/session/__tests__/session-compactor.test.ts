import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../session-store.js';
import {
  ShadowCompactor,
  buildContext,
  buildDeterministicSummary,
  describeContextStatus,
  estimateMessagesTokens,
  estimateTokens,
  foldLargeToolResults,
  lastCheckpointIndex,
  microCompactMessages,
  IMAGE_PLACEHOLDER_TEXT,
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

/**
 * Auto context management (doc 03 §2.3).
 *
 * The trigger must follow the *real* window of the effective model, the prompt
 * sent to the model must be slimmed without ever touching the journal, and the
 * fallback summary must be information-dense instead of a head truncation.
 */

/** One Turn with `steps` tool round-trips of `chars` characters each. */
function toolLoopTurn(turn: number, steps: number, chars: number, char = 'y'): SessionEvent[] {
  const turnId = `turn_${turn}`;
  const events: SessionEvent[] = [
    { type: 'turn_start', turnId, source: 'chat', model: 'p/m', thinkingLevel: 'medium', ts: turn },
    { type: 'user_message', turnId, content: [{ type: 'text', text: `第 ${turn} 轮需求：批量修改页面` }], ts: turn },
  ];
  for (let step = 1; step <= steps; step += 1) {
    events.push({
      type: 'assistant_step',
      turnId,
      step,
      content: [
        { type: 'thinking', thinking: `思考 ${turn}-${step}` },
        { type: 'tool_call', id: `call_${turn}_${step}`, name: 'read_file', argumentsJson: `{"path":"f${step}.vue"}` },
      ],
      stopReason: 'tool_use',
      ts: turn,
    });
    events.push({
      type: 'tool_result',
      turnId,
      step,
      toolCallId: `call_${turn}_${step}`,
      toolName: 'read_file',
      content: char.repeat(chars),
      isError: false,
      durationMs: 3,
      ts: turn,
    });
  }
  events.push({
    type: 'assistant_step',
    turnId,
    step: steps + 1,
    content: [{ type: 'text', text: `第 ${turn} 轮完成` }],
    stopReason: 'end_turn',
    ts: turn,
  });
  events.push({ type: 'turn_end', turnId, status: 'completed', ts: turn });
  return events;
}

describe('auto context management', () => {
  it('triggers on the real context window instead of a hardcoded 128K', () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
    ];
    for (let turn = 1; turn <= 4; turn += 1) events.push(...turnEvents(turn, 20000));

    // ~25K tokens of history: over 75% of a 32K window, way under 75% of 128K.
    const small = buildContext({ events, systemPrompt: 'sys', contextWindow: 32000 });
    const large = buildContext({ events, systemPrompt: 'sys', contextWindow: 128000 });
    expect(small.needsCompaction).toBe(true);
    expect(large.needsCompaction).toBe(false);
    expect(small.totalEstimatedTokens).toBeGreaterThan(32000 * 0.75);
    expect(small.totalEstimatedTokens).toBeLessThan(128000 * 0.75);
  });

  it('shortens thinking of finished turns but keeps the part and the current turn', () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...turnEvents(1, 10),
      ...turnEvents(2, 10),
    ];
    const { messages, stats } = microCompactMessages(events, { currentTurnId: 'turn_2' });

    const assistants = messages.filter((message) => message.role === 'assistant');
    const oldTurnThinking = assistants[0].content.filter((part) => part.type === 'thinking');
    const currentTurnThinking = assistants[2].content.filter((part) => part.type === 'thinking');
    // The block stays (providers in thinking mode reject a history whose
    // `thinking` part vanished) but its payload is reduced to one line.
    expect(oldTurnThinking).toHaveLength(1);
    expect((oldTurnThinking[0] as any).thinking).toContain('历史思考已省略');
    expect((oldTurnThinking[0] as any).thinking.length).toBeLessThan(40);
    expect((currentTurnThinking[0] as any).thinking).toBe('思考第 2 轮');
    expect(stats.strippedThinking).toBe(1);

    // The journal itself is untouched: still one thinking block per old step.
    expect(events.filter((event) => event.type === 'assistant_step')[0]).toMatchObject({
      content: [{ type: 'thinking' }, { type: 'tool_call' }],
    });
  });

  it('shortens thinking of older steps inside one long current turn', () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...toolLoopTurn(1, 12, 200),
    ];
    const { messages, stats } = microCompactMessages(events, {
      currentTurnId: 'turn_1',
      keepRecentThinkingSteps: 2,
    });

    const thinking = messages
      .flatMap((message) => message.content)
      .filter((part): part is Extract<typeof part, { type: 'thinking' }> => part.type === 'thinking');
    // One block per step (never removed): only the newest step is replayed
    // verbatim, the 11 older ones carry a one-line stub.
    expect(thinking).toHaveLength(12);
    expect(thinking[11].thinking).toBe('思考 1-12');
    expect(thinking.slice(0, 11).every((part) => part.thinking.includes('历史思考已省略'))).toBe(true);
    expect(stats.strippedThinking).toBe(11);
    assertToolPairing(messages);
  });

  it('never rewrites signed thinking blocks', () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      { type: 'turn_start', turnId: 'turn_1', source: 'chat', model: 'p/m', thinkingLevel: 'medium', ts: 1 },
      {
        type: 'assistant_step',
        turnId: 'turn_1',
        step: 1,
        content: [{ type: 'thinking', thinking: '带签名的思考', signature: 'sig_abc' }],
        stopReason: 'end_turn',
        ts: 1,
      },
      { type: 'turn_end', turnId: 'turn_1', status: 'completed', ts: 1 },
      { type: 'turn_start', turnId: 'turn_2', source: 'chat', model: 'p/m', thinkingLevel: 'medium', ts: 2 },
      {
        type: 'assistant_step',
        turnId: 'turn_2',
        step: 1,
        content: [{ type: 'text', text: 'ok' }],
        stopReason: 'end_turn',
        ts: 2,
      },
      { type: 'turn_end', turnId: 'turn_2', status: 'completed', ts: 2 },
    ];
    const { messages, stats } = microCompactMessages(events, { currentTurnId: 'turn_2' });
    const thinking = messages
      .flatMap((message) => message.content)
      .find((part) => part.type === 'thinking') as any;
    expect(thinking.thinking).toBe('带签名的思考');
    expect(thinking.signature).toBe('sig_abc');
    expect(stats.strippedThinking).toBe(0);
  });

  it('folds bulky tool results of one long turn while keeping tool pairs intact', () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...toolLoopTurn(1, 8, 8000),
    ];

    const built = buildContext({
      events,
      systemPrompt: 'sys',
      contextWindow: 20000,
      currentTurnId: 'turn_1',
      microCompact: { keepRecentToolResults: 5, toolResultFoldChars: 1500 },
    });

    const toolParts = built.messages.flatMap((message) =>
      message.content.filter((part): part is Extract<typeof part, { type: 'tool_result' }> => part.type === 'tool_result'),
    );
    // Never delete a tool_result: the pairing with its tool_call must survive.
    expect(toolParts).toHaveLength(8);
    assertToolPairing(built.messages);

    const folded = toolParts.filter((part) => part.content.includes('工具输出已折叠'));
    expect(folded.length).toBe(3);
    expect(folded.every((part) => part.content.includes('read_file'))).toBe(true);
    // The 5 most recent outputs stay byte-for-byte intact.
    expect(toolParts.slice(-5).every((part) => part.content === 'y'.repeat(8000))).toBe(true);
    expect(built.microStats.foldedToolResults).toBe(3);
    expect(built.microStats.applied).toBe(true);
  });

  it('cannot cut on a turn boundary inside a single turn and still shrinks the prompt', async () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...toolLoopTurn(1, 15, 9000),
    ];
    const compactor = new ShadowCompactor();
    const result = await compactor.compact({
      events,
      systemPrompt: 'sys',
      contextWindow: 20000,
      currentTurnId: 'turn_1',
      summarize: async () => '不应被调用：单 Turn 没有可切割的 Turn 边界',
    });

    expect(result.compacted).toBe(false);
    expect(result.checkpoint).toBeUndefined();
    expect(result.microCompacted).toBe(true);
    assertToolPairing(result.messages);
    const toolParts = result.messages
      .flatMap((message) => message.content)
      .filter((part) => part.type === 'tool_result');
    expect(toolParts).toHaveLength(15);
    expect(toolParts.filter((part) => part.content.includes('工具输出已折叠')).length).toBe(10);
  });

  it('downgrades base64 images older than the last two turns', () => {
    const withImage = (turn: number): SessionEvent[] => {
      const turnId = `turn_${turn}`;
      return [
        { type: 'turn_start', turnId, source: 'chat', model: 'p/m', thinkingLevel: 'medium', ts: turn },
        {
          type: 'user_message',
          turnId,
          content: [
            { type: 'text', text: `第 ${turn} 轮：按图改` },
            { type: 'image', mimeType: 'image/png', dataBase64: 'A'.repeat(200000) },
          ],
          ts: turn,
        },
        {
          type: 'assistant_step',
          turnId,
          step: 1,
          content: [{ type: 'text', text: `第 ${turn} 轮完成` }],
          stopReason: 'end_turn',
          ts: turn,
        },
        { type: 'turn_end', turnId, status: 'completed', ts: turn },
      ];
    };
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...withImage(1),
      ...withImage(2),
      ...withImage(3),
    ];

    const { messages, stats } = microCompactMessages(events, {
      currentTurnId: 'turn_3',
      keepRecentImageTurns: 2,
    });
    const imageUsers = messages.filter((message) => message.role === 'user');
    expect(imageUsers[0].content.some((part) => part.type === 'image')).toBe(false);
    expect(imageUsers[0].content.some((part) => part.type === 'text' && part.text === IMAGE_PLACEHOLDER_TEXT)).toBe(true);
    // Turn 2 and 3 are still inside the recent window: real images stay.
    expect(imageUsers[1].content.some((part) => part.type === 'image')).toBe(true);
    expect(imageUsers[2].content.some((part) => part.type === 'image')).toBe(true);
    expect(stats.downgradedImages).toBe(1);
  });

  it('keeps identifiers and recent turns in the deterministic fallback summary', () => {
    const oldest: LlmMessage = {
      role: 'user',
      content: [{ type: 'text', text: `陈旧内容 ${'z'.repeat(20000)}` }],
    };
    const middle: LlmMessage = {
      role: 'assistant',
      content: [
        { type: 'tool_call', id: 'call_1', name: 'loomcraft_miniprogram', argumentsJson: '{"action":"edit_file","app_id":"app_abc123"}' },
      ],
    };
    const recent: LlmMessage = {
      role: 'user',
      content: [{ type: 'text', text: '请继续改 app/src/App.vue 的首页轮播，document_id=doc_xyz789' }],
    };
    const summary = buildDeterministicSummary([oldest, middle, recent]);

    expect(summary.length).toBeLessThanOrEqual(8000);
    expect(summary).toContain('app_abc123');
    expect(summary).toContain('doc_xyz789');
    expect(summary).toContain('app/src/App.vue');
    expect(summary).toContain('首页轮播');
    // Not a blind head-truncation of the earliest text.
    expect(summary).not.toContain('z'.repeat(5000));
  });

  it('reports checkpoint state without mutating the journal', () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...turnEvents(1, 400),
      {
        type: 'compaction_checkpoint',
        summary: '前 1 轮已完成',
        coveredUntilLine: 6,
        estimatedTokens: 120,
        ts: 424242,
      },
      ...turnEvents(2, 400),
    ];
    const status = describeContextStatus({ events, contextWindow: 32000 });
    expect(status.context_window).toBe(32000);
    expect(status.threshold_ratio).toBe(0.75);
    expect(status.checkpoint_count).toBe(1);
    expect(status.last_compacted_at).toBe(424242);
    expect(status.estimated_tokens).toBeGreaterThan(0);
    expect(status.usage_ratio).toBeCloseTo(status.estimated_tokens / 32000, 2);
    expect(lastCheckpointIndex(events)).toBe(7);
  });

  it('redacts the summary before it can reach the journal or the browser', async () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
    ];
    for (let turn = 1; turn <= 8; turn += 1) events.push(...turnEvents(turn, 12000));

    const compactor = new ShadowCompactor();
    const result = await compactor.compact({
      events,
      systemPrompt: 'sys',
      contextWindow: 20000,
      keepRecentTurns: 2,
      summarize: async () => '摘要中包含 apiKey=sk-live-abcdefghijklmnopqrstuvwxyz 需要脱敏',
      redact: async (text) => text.replace(/sk-live-\w+/g, 'sk-***REDACTED***'),
    });

    expect(result.compacted).toBe(true);
    expect(result.summary).toContain('sk-***REDACTED***');
    expect(result.summary).not.toContain('sk-live-');
    expect((result.messages[0].content[0] as any).text).toContain('sk-***REDACTED***');
  });

  it('folds only when the prompt is over budget and preserves part identity', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        content: [
          { type: 'tool_call', id: 'c1', name: 'read_file', argumentsJson: '{}' },
          { type: 'tool_call', id: 'c2', name: 'read_file', argumentsJson: '{}' },
        ],
      },
      { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'c1', name: 'read_file', content: 'a'.repeat(4000) }] },
      { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'c2', name: 'read_file', content: 'b'.repeat(4000), isError: true }] },
    ];
    const folded = foldLargeToolResults(messages, { keepRecentToolResults: 1, toolResultFoldChars: 1500 });
    const parts = folded.messages.flatMap((message) => message.content).filter((part) => part.type === 'tool_result');
    expect(parts).toHaveLength(2);
    expect((parts[0] as any).toolCallId).toBe('c1');
    expect((parts[0] as any).content).toContain('工具输出已折叠');
    expect((parts[1] as any).content).toBe('b'.repeat(4000));
    expect(folded.stats.foldedToolResults).toBe(1);

    // Below the threshold the caller never folds: same array, no changes.
    const untouched = foldLargeToolResults(messages, { keepRecentToolResults: 5 });
    expect(untouched.stats.applied).toBe(false);
    expect(untouched.messages).toEqual(messages);
  });
});

/**
 * Regression from a real session (chatclaw/…/milo, 2026-12-11).
 *
 * One 40-step tool-loop Turn had no Turn boundary left to cut on, yet a
 * checkpoint already existed. The compactor re-summarized that checkpoint with
 * an empty `oldEvents` slice, producing nested summaries and repeatedly calling
 * the summarizer for nothing.
 */
describe('compaction must not re-summarize an existing checkpoint', () => {
  it('returns early when the only un-checkpointed history is the current turn', async () => {
    const events: SessionEvent[] = [
      { type: 'session_start', id: 's1', accountId: ACCOUNT, agentId: AGENT, ts: 1 },
      ...turnEvents(1, 4000),
      {
        type: 'compaction_checkpoint',
        summary: '第 1 轮已完成首页改造',
        coveredUntilLine: 6,
        estimatedTokens: 120,
        ts: 2,
      },
      // A second long Turn after the checkpoint: the window is already over
      // budget, but there is nothing older than the current Turn to cut on.
      ...toolLoopTurn(2, 10, 9000),
    ];

    let summarizeCalls = 0;
    const compactor = new ShadowCompactor();
    const result = await compactor.compact({
      events,
      systemPrompt: 'sys',
      contextWindow: 20000,
      keepRecentTurns: 3,
      currentTurnId: 'turn_2',
      summarize: async () => {
        summarizeCalls += 1;
        return '不应被调用：检查点之前没有新的历史';
      },
    });

    expect(summarizeCalls).toBe(0);
    expect(result.compacted).toBe(false);
    expect(result.checkpoint).toBeUndefined();
    // The previous summary is still the first message: no nested shells.
    expect((result.messages[0].content[0] as any).text).toContain('第 1 轮已完成首页改造');
    // Exactly one injected summary message, and it is the original one: no
    // nested shell and no degraded local digest.
    const summaryTexts = result.messages
      .flatMap((message) => message.content)
      .filter((part) => part.type === 'text')
      .map((part) => (part as any).text as string)
      .filter((text) => text.includes('历史上下文摘要') || text.includes('本地确定性摘要'));
    expect(summaryTexts).toHaveLength(1);
    expect(summaryTexts[0]).toContain('第 1 轮已完成首页改造');
    expect(summaryTexts[0]).not.toContain('本地确定性摘要');
    // The prompt was still slimmed by micro-compaction.
    expect(result.microCompacted).toBe(true);
    assertToolPairing(result.messages);
  });
});
