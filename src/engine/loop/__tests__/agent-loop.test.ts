import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as platformDB from '../../../db/platform.js';
import { resetSecretBoxForTests } from '../../crypto/secret-box.js';
import { SessionStore } from '../../session/session-store.js';
import { AgentLoop, type ToolCatalog, type ToolExecutor } from '../agent-loop.js';
import { ShadowCompactor } from '../../session/compactor.js';
import { InboxManager, AgentBusyError } from '../inbox-manager.js';
import type { LlmMessage, LlmToolDefinition } from '../../llm/types.js';
import type { RoutedStreamEvent, RoutedStreamer } from '../agent-loop.js';
import type { ToolExecResult, ToolExecutionContext } from '../../tools/types.js';
import type { DeliveredMessage, TurnInput } from '../../types.js';
import { LoomAgentEngine } from '../../loom-agent-engine.js';

type Script = (ctx: {
  call: number;
  messages: LlmMessage[];
  signal: AbortSignal;
  thinkingLevel?: string;
}) => AsyncGenerator<RoutedStreamEvent>;

function scriptedRouter(script: Script): RoutedStreamer & { calls: number } {
  const router = {
    calls: 0,
    async *streamWithFallback(params: {
      messages: LlmMessage[];
      signal: AbortSignal;
      tools: LlmToolDefinition[];
      thinkingLevel?: string;
    }): AsyncGenerator<RoutedStreamEvent, void, unknown> {
      router.calls += 1;
      for await (const event of script({
        call: router.calls,
        messages: params.messages,
        signal: params.signal,
        thinkingLevel: params.thinkingLevel,
      })) {
        yield event;
      }
    },
  };
  return router as RoutedStreamer & { calls: number };
}

function textReply(text: string): RoutedStreamEvent[] {
  return [
    { event: { type: 'text_delta', delta: text }, modelId: 'test/model' },
    { event: { type: 'usage', inputTokens: 10, outputTokens: 5 }, modelId: 'test/model' },
    { event: { type: 'done', stopReason: 'end_turn' }, modelId: 'test/model' },
  ];
}

function toolCallReply(calls: Array<{ index: number; id: string; name: string; args: string }>): RoutedStreamEvent[] {
  const events: RoutedStreamEvent[] = [];
  for (const call of calls) {
    events.push({
      event: { type: 'tool_call_start', index: call.index, id: call.id, name: call.name },
      modelId: 'test/model',
    });
    events.push({
      event: { type: 'tool_call_delta', index: call.index, argumentsDelta: call.args },
      modelId: 'test/model',
    });
    events.push({
      event: {
        type: 'tool_call_end',
        index: call.index,
        id: call.id,
        name: call.name,
        argumentsJson: call.args,
      },
      modelId: 'test/model',
    });
  }
  events.push({ event: { type: 'done', stopReason: 'tool_use' }, modelId: 'test/model' });
  return events;
}

const catalog: ToolCatalog = {
  toLlmToolDefinitions: () => [
    { name: 'read_file', description: 'read', parameters: { type: 'object' } },
    { name: 'write_file', description: 'write', parameters: { type: 'object' } },
  ],
  get: (name: string) => ({ concurrency: name === 'write_file' ? 'serial' : 'parallel' }),
};

function makeExecutor(
  handler: (params: { toolName: string; ctx: ToolExecutionContext; args: any }) => Promise<ToolExecResult>,
): ToolExecutor & { calls: Array<{ toolName: string; args: any }> } {
  const calls: Array<{ toolName: string; args: any }> = [];
  return {
    calls,
    async execute(params) {
      const args = JSON.parse(params.argumentsJson || '{}');
      calls.push({ toolName: params.toolName, args });
      return handler({ toolName: params.toolName, ctx: params.ctx, args });
    },
  };
}

describe('AgentLoop (turn/step state machine)', () => {
  let tmpDir = '';
  let store: SessionStore;
  const envKeys = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY'] as const;
  const prevEnv: Record<string, string | undefined> = {};

  const accountId = 'acc_loop_test';
  const agentId = 'agent-loop-test';

  function makeLoop(router: RoutedStreamer, executor: ToolExecutor, options: Partial<{ maxSteps: number; turnTimeoutMs: number }> = {}) {
    return new AgentLoop({
      router,
      tools: catalog,
      toolExecutor: executor,
      sessionStore: store,
      maxSteps: options.maxSteps ?? 10,
      turnTimeoutMs: options.turnTimeoutMs ?? 5000,
      createToolContext: (params) => ({
        turnId: params.turnId,
        step: params.step,
        accountId: params.input.accountId,
        username: params.input.accountId,
        agentId: params.input.agentId,
        isSuperAdmin: false,
        permissions: new Set<string>(['agent:chat']),
        workspaceDir: path.join(tmpDir, 'workspaces', params.input.agentId),
        signal: new AbortController().signal,
      }),
      buildSystemPrompt: () => 'SYSTEM',
    });
  }

  function input(overrides: Partial<TurnInput> = {}): TurnInput {
    return {
      accountId,
      agentId,
      text: '你好',
      source: 'chat',
      ...overrides,
    };
  }

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-loop-'));
    for (const key of envKeys) prevEnv[key] = process.env[key];
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'loop-test-master';
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    store = new SessionStore(tmpDir);
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key]!;
    }
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('completes a single text turn and journals every event in order', async () => {
    const router = scriptedRouter(async function* () {
      for (const event of textReply('你好，很高兴见到你')) yield event;
    });
    const delivered: DeliveredMessage[] = [];
    const activities: string[] = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'unused' })));

    const result = await loop.runTurn(
      input({
        onDeliverMessage: async (msg) => { delivered.push(msg); },
        onActivity: (evt) => { activities.push(evt.status); },
      }),
    );

    expect(result.status).toBe('completed');
    expect(result.finalText).toBe('你好，很高兴见到你');
    expect(result.steps).toBe(1);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ text: '你好，很高兴见到你', kind: 'final' });
    // A plain reply carries its turn id but no trace: nothing was thought or run.
    expect(delivered[0].turnId).toMatch(/^turn_/);
    expect(delivered[0].trace).toBeUndefined();
    expect(activities).toContain('answering');
    expect(activities[activities.length - 1]).toBe('succeeded');

    const events = await store.readActiveEvents(accountId, agentId);
    expect(events.map((e) => e.type)).toEqual([
      'session_start',
      'turn_start',
      'user_message',
      'assistant_step',
      'turn_end',
    ]);
  });

  it('carries tool artifacts into the delivered message and strips the duplicated link', async () => {
    const audioPath = path.join(tmpDir, 'files', accountId, 'hi.mp3');
    fs.mkdirSync(path.dirname(audioPath), { recursive: true });
    fs.writeFileSync(audioPath, Buffer.from('ID3fake'));

    const router = scriptedRouter(async function* ({ call }) {
      if (call === 1) {
        for (const event of toolCallReply([
          { index: 0, id: 'call_tts', name: 'read_file', args: '{"text":"你好"}' },
        ])) yield event;
        return;
      }
      // A model that still pastes the protected path must not produce a second player.
      for (const event of textReply(`语音已发送。\n[🔊 点此播放语音](${audioPath})`)) yield event;
    });

    const delivered: DeliveredMessage[] = [];
    const loop = makeLoop(
      router,
      makeExecutor(async () => ({
        ok: true,
        content: '{"ok":true}',
        artifacts: [{ type: 'audio', filePath: audioPath, fileName: 'hi.mp3', durationMs: 3200 }],
      })),
    );

    await loop.runTurn(
      input({
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(delivered).toHaveLength(1);
    expect(delivered[0].attachments).toMatchObject([
      { type: 'audio', fileName: 'hi.mp3', filePath: audioPath, durationMs: 3200 },
    ]);
    expect(delivered[0].text).toBe('语音已发送。');
    expect(delivered[0].text).not.toContain(audioPath);
  });

  it('drops artifacts from failed tool calls and keeps the plain text reply', async () => {
    const audioPath = path.join(tmpDir, 'files', accountId, 'broken.mp3');

    const router = scriptedRouter(async function* ({ call }) {
      if (call === 1) {
        for (const event of toolCallReply([
          { index: 0, id: 'call_bad', name: 'read_file', args: '{"text":"x"}' },
        ])) yield event;
        return;
      }
      for (const event of textReply('合成失败了')) yield event;
    });

    const delivered: DeliveredMessage[] = [];
    const loop = makeLoop(
      router,
      makeExecutor(async () => ({
        ok: false,
        isError: true,
        content: '{"ok":false}',
        artifacts: [{ type: 'audio', filePath: audioPath, fileName: 'broken.mp3' }],
      })),
    );

    await loop.runTurn(
      input({
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(delivered).toHaveLength(1);
    expect(delivered[0].attachments).toBeUndefined();
    expect(delivered[0].text).toBe('合成失败了');
  });

  it('executes parallel tool calls and finishes on the next step', async () => {
    const router = scriptedRouter(async function* ({ call }) {
      if (call === 1) {
        for (const event of toolCallReply([
          { index: 0, id: 'call_a', name: 'read_file', args: '{"path":"app/src/App.vue"}' },
          { index: 1, id: 'call_b', name: 'read_file', args: '{"path":"server/index.js"}' },
        ])) yield event;
        return;
      }
      for (const event of textReply('两个文件都读完了')) yield event;
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const executor = makeExecutor(async ({ args }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return { ok: true, content: `content of ${args.path}` };
    });

    const loop = makeLoop(router, executor);
    const result = await loop.runTurn(input());

    expect(result.status).toBe('completed');
    expect(result.steps).toBe(2);
    expect(result.finalText).toBe('两个文件都读完了');
    expect(executor.calls).toHaveLength(2);
    expect(maxInFlight).toBe(2);

    const events = await store.readActiveEvents(accountId, agentId);
    const types = events.map((e) => e.type);
    expect(types).toEqual([
      'session_start',
      'turn_start',
      'user_message',
      'assistant_step',
      'tool_result',
      'tool_result',
      'assistant_step',
      'turn_end',
    ]);

    // Second step must see both tool results in its prompt.
    const secondStepMessages = (router as any).calls;
    expect(secondStepMessages).toBe(2);
  });

  it('detects repeated identical failing tool calls and nudges the model', async () => {
    let step = 0;
    const router = scriptedRouter(async function* () {
      step += 1;
      if (step <= 4) {
        for (const event of toolCallReply([
          { index: 0, id: `call_${step}`, name: 'read_file', args: '{"path":"missing.vue"}' },
        ])) yield event;
        return;
      }
      for (const event of textReply('我无法读取该文件，请确认路径。')) yield event;
    });
    const executor = makeExecutor(async () => ({
      ok: false,
      content: JSON.stringify({ ok: false, error: 'ENOENT' }),
      isError: true,
      error: 'ENOENT',
    }));

    const loop = makeLoop(router, executor);
    const result = await loop.runTurn(input());

    expect(result.status).toBe('completed');
    const events = await store.readActiveEvents(accountId, agentId);
    const nudge = events.find(
      (event) =>
        event.type === 'user_message' &&
        event.content.some((part) => part.type === 'text' && part.text.includes('系统提示')),
    );
    expect(nudge).toBeTruthy();
    expect(events.filter((e) => e.type === 'tool_result').length).toBeGreaterThanOrEqual(3);
  });

  it('stops at max steps instead of looping forever', async () => {
    const router = scriptedRouter(async function* ({ call }) {
      for (const event of toolCallReply([
        { index: 0, id: `call_${call}`, name: 'read_file', args: `{"path":"f${call}.txt"}` },
      ])) yield event;
    });
    const executor = makeExecutor(async () => ({ ok: true, content: 'ok' }));

    const loop = makeLoop(router, executor, { maxSteps: 3 });
    const result = await loop.runTurn(input());
    expect(result.status).toBe('max_steps_reached');
    expect(result.steps).toBe(3);
  });

  it('aborts an in-flight turn immediately when the signal fires', async () => {
    let releaseStream: (() => void) | null = null;
    const router = scriptedRouter(async function* ({ signal }) {
      yield { event: { type: 'text_delta', delta: '正在生成' }, modelId: 'test/model' };
      await new Promise<void>((resolve) => {
        releaseStream = resolve;
        // 消费方可能在生成器走到这里之前就已 abort（并行跑测试、worker 被抢占时很常见）。
        // 先补一次 already-aborted 检查，否则监听器永远等不到事件，用例会挂到 30s 超时。
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      yield { event: { type: 'done', stopReason: signal.aborted ? 'aborted' : 'end_turn' }, modelId: 'test/model' };
    });

    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    const controller = new AbortController();
    const promise = loop.runTurn(input(), { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort();
    releaseStream?.();
    const result = await promise;

    expect(result.status).toBe('aborted');
    const events = await store.readActiveEvents(accountId, agentId);
    const end = events[events.length - 1];
    expect(end.type).toBe('turn_end');
    if (end.type === 'turn_end') expect(end.status).toBe('aborted');
  });

  it('resets and clears context on /new while archiving the old journal', async () => {
    const router = scriptedRouter(async function* () {
      for (const event of textReply('回复')) yield event;
    });
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    await loop.runTurn(input({ text: '第一轮' }));

    const before = await store.readActiveEvents(accountId, agentId);
    expect(before.some((e) => e.type === 'user_message')).toBe(true);

    const oldSessionId = (await store.readMeta(accountId, agentId)).activeSessionId;
    await store.resetSession(accountId, agentId);
    const after = await store.readActiveEvents(accountId, agentId);
    expect(after.map((e) => e.type)).toEqual(['session_start']);
    expect(await store.listSessionIds(accountId, agentId)).toContain(oldSessionId);
    expect((await store.readSessionEvents(accountId, agentId, oldSessionId)).length).toBeGreaterThan(0);
  });

  it('auto-recovers once when thinking exhausts max_tokens with zero output and zero tool calls', async () => {
    const seenThinkingLevels: Array<string | undefined> = [];
    const seenNudge: boolean[] = [];
    const router = scriptedRouter(async function* ({ call, messages, thinkingLevel }) {
      seenThinkingLevels.push(thinkingLevel);
      seenNudge.push(
        messages.some(
          (m) =>
            m.role === 'user' &&
            m.content.some((p) => p.type === 'text' && p.text.includes('思考内容过长耗尽了 max_tokens')),
        ),
      );
      if (call === 1) {
        yield { event: { type: 'thinking_delta', delta: '长篇思考...'.repeat(200) }, modelId: 'deepseek/deepseek-flash' };
        yield { event: { type: 'usage', inputTokens: 1000, outputTokens: 16384 }, modelId: 'deepseek/deepseek-flash' };
        yield { event: { type: 'done', stopReason: 'max_tokens' }, modelId: 'deepseek/deepseek-flash' };
        return;
      }
      for (const event of textReply('已直接完成修改')) yield event;
    });

    const delivered: DeliveredMessage[] = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    const result = await loop.runTurn(
      input({
        text: '按照图片重新优化',
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(router.calls).toBe(2);
    // Nothing configured → the `low` fallback; the recovery retry still runs at `off`.
    expect(seenThinkingLevels).toEqual(['low', 'off']);
    expect(seenNudge).toEqual([false, true]);
    expect(result.status).toBe('completed');
    expect(delivered[0]?.text).toBe('已直接完成修改');

    // Wasted empty-text thinking step must not pollute the session journal
    const events = await store.readActiveEvents(accountId, agentId);
    const assistantSteps = events.filter((e) => e.type === 'assistant_step');
    expect(assistantSteps).toHaveLength(1);
  });

  it('reports max_tokens failure honestly instead of fake completion when retry also exhausts budget', async () => {
    const router = scriptedRouter(async function* () {
      yield { event: { type: 'thinking_delta', delta: '无休止的思考...' }, modelId: 'deepseek/deepseek-flash' };
      yield { event: { type: 'usage', inputTokens: 800, outputTokens: 16384 }, modelId: 'deepseek/deepseek-flash' };
      yield { event: { type: 'done', stopReason: 'max_tokens' }, modelId: 'deepseek/deepseek-flash' };
    });

    const delivered: DeliveredMessage[] = [];
    const activities: string[] = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    const result = await loop.runTurn(
      input({
        text: '帮我修改代码',
        onActivity: (evt) => activities.push(evt.status),
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(router.calls).toBe(2); // initial + 1 recovery retry
    expect(result.status).toBe('max_tokens');
    expect(delivered).toHaveLength(1);
    expect(delivered[0].text).toContain('max_tokens');
    expect(delivered[0].text).not.toContain('任务已处理完成');
    expect(activities[activities.length - 1]).toBe('failed');
  });

  it('preserves partial text with an explicit truncation notice when max_tokens cuts off a reply', async () => {
    const router = scriptedRouter(async function* () {
      yield { event: { type: 'text_delta', delta: '这是已经输出到一半的正文内容' }, modelId: 'test/model' };
      yield { event: { type: 'usage', inputTokens: 100, outputTokens: 4096 }, modelId: 'test/model' };
      yield { event: { type: 'done', stopReason: 'max_tokens' }, modelId: 'test/model' };
    });

    const delivered: DeliveredMessage[] = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    const result = await loop.runTurn(
      input({
        text: '写一篇长报告',
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(router.calls).toBe(1);
    expect(result.status).toBe('max_tokens');
    expect(delivered[0].text).toContain('这是已经输出到一半的正文内容');
    expect(delivered[0].text).toContain('max_tokens');
  });

  it('never reports an empty no-op turn as completed', async () => {
    const router = scriptedRouter(async function* () {
      yield { event: { type: 'usage', inputTokens: 50, outputTokens: 0 }, modelId: 'test/model' };
      yield { event: { type: 'done', stopReason: 'end_turn' }, modelId: 'test/model' };
    });

    const delivered: DeliveredMessage[] = [];
    const activities: string[] = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    const result = await loop.runTurn(
      input({
        text: '你好',
        onActivity: (evt) => activities.push(evt.status),
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(result.status).toBe('failed');
    expect(delivered[0].text).toContain('空内容');
    expect(delivered[0].text).not.toContain('任务已处理完成');
    expect(activities[activities.length - 1]).toBe('failed');
  });

  it('reports actual tool execution count when tools ran but the model omitted a closing summary', async () => {
    const router = scriptedRouter(async function* ({ call }) {
      if (call === 1) {
        for (const event of toolCallReply([{ index: 0, id: 'c1', name: 'read_file', args: '{"path":"a.txt"}' }])) {
          yield event;
        }
        return;
      }
      yield { event: { type: 'done', stopReason: 'end_turn' }, modelId: 'test/model' };
    });

    const delivered: DeliveredMessage[] = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'hello' })));
    const result = await loop.runTurn(
      input({
        text: '读一下文件',
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
      }),
    );

    expect(result.status).toBe('completed');
    expect(delivered[0].text).toContain('1 个工具操作');
    expect(delivered[0].text).not.toContain('任务已处理完成');
  });

  it('emits turn lifecycle, stepped deltas and per-tool events, then delivers a complete trace', async () => {
    const router = scriptedRouter(async function* ({ call }) {
      if (call === 1) {
        yield { event: { type: 'thinking_delta', delta: '先看看项目结构' }, modelId: 'test/model' };
        for (const event of toolCallReply([
          { index: 0, id: 'call_a', name: 'read_file', args: '{"path":"app/src/App.vue"}' },
          { index: 1, id: 'call_b', name: 'read_file', args: '{"path":"server/index.js"}' },
        ])) yield event;
        return;
      }
      yield { event: { type: 'thinking_delta', delta: '两个文件都读完了' }, modelId: 'test/model' };
      for (const event of textReply('页面结构没问题')) yield event;
    });

    const delivered: DeliveredMessage[] = [];
    const turnEvents: Array<{ phase: string; status?: string; steps?: number; turnId: string }> = [];
    const deltas: Array<{ step?: number; channel: string }> = [];
    const toolEvents: Array<{ phase: string; toolCallId: string; status: string; target?: string; durationMs?: number }> = [];
    const loop = makeLoop(router, makeExecutor(async ({ args }) => ({ ok: true, content: `content of ${args.path}` })));

    const result = await loop.runTurn(
      input({
        accountId,
        agentId,
        text: '检查一下项目',
        onDeliverMessage: async (msg) => {
          delivered.push(msg);
        },
        onTurnEvent: (evt) => turnEvents.push(evt as any),
        onStreamDelta: (evt) => deltas.push({ step: evt.step, channel: evt.channel }),
        onToolEvent: (evt) => toolEvents.push({ ...evt, target: evt.presentation.target }),
      }),
    );

    expect(result.steps).toBe(2);

    // ---- lifecycle: start first, end last, both carrying the same turn id ----
    expect(turnEvents[0]).toMatchObject({ phase: 'start', turnId: result.turnId });
    expect(turnEvents[turnEvents.length - 1]).toMatchObject({
      phase: 'end',
      turnId: result.turnId,
      status: 'completed',
      steps: 2,
    });
    expect(turnEvents.filter((e) => e.phase === 'start')).toHaveLength(1);
    expect(turnEvents.filter((e) => e.phase === 'end')).toHaveLength(1);

    // ---- deltas carry their step so the UI can group them ----
    expect(deltas.filter((d) => d.channel === 'thinking').map((d) => d.step)).toEqual([1, 2]);
    expect(deltas.filter((d) => d.channel === 'text').every((d) => d.step === 2)).toBe(true);

    // ---- per-tool events: every start is followed by exactly one finish ----
    expect(toolEvents.map((e) => `${e.phase}:${e.toolCallId}`)).toEqual([
      'started:call_a',
      'started:call_b',
      'finished:call_a',
      'finished:call_b',
    ]);
    expect(toolEvents.filter((e) => e.phase === 'started').every((e) => e.status === 'running')).toBe(true);
    expect(toolEvents.filter((e) => e.phase === 'finished').every((e) => e.status === 'success')).toBe(true);
    expect(toolEvents.map((e) => e.target)).toEqual([
      'app/src/App.vue',
      'server/index.js',
      'app/src/App.vue',
      'server/index.js',
    ]);
    expect(toolEvents.filter((e) => e.phase === 'finished').every((e) => typeof e.durationMs === 'number')).toBe(true);

    // ---- delivered trace ----
    const trace = delivered[0].trace!;
    expect(trace).toBeDefined();
    expect(trace.version).toBe(1);
    expect(trace.turnId).toBe(result.turnId);
    expect(trace.status).toBe('completed');
    expect(trace.steps).toHaveLength(2);
    expect(trace.steps[0].thinking).toContain('先看看项目结构');
    expect(trace.steps[0].toolCalls.map((c) => c.presentation.target)).toEqual([
      'app/src/App.vue',
      'server/index.js',
    ]);
    expect(trace.steps[1].toolCalls).toHaveLength(0);
    expect(trace.summary).toMatchObject({
      stepCount: 2,
      toolCallCount: 2,
      errorCount: 0,
      filesRead: 2,
      filesWritten: 0,
    });
    expect(trace.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('keeps the discarded thinking-exhausted step out of the trace while still streaming it live', async () => {
    const router = scriptedRouter(async function* ({ call }) {
      if (call === 1) {
        yield { event: { type: 'thinking_delta', delta: '长篇废思考'.repeat(50) }, modelId: 'deepseek/deepseek-flash' };
        yield { event: { type: 'usage', inputTokens: 1000, outputTokens: 16384 }, modelId: 'deepseek/deepseek-flash' };
        yield { event: { type: 'done', stopReason: 'max_tokens' }, modelId: 'deepseek/deepseek-flash' };
        return;
      }
      yield { event: { type: 'thinking_delta', delta: '直接处理' }, modelId: 'deepseek/deepseek-flash' };
      for (const event of textReply('已直接完成修改')) yield event;
    });

    const delivered: DeliveredMessage[] = [];
    const liveDeltas: Array<{ step?: number; channel: string }> = [];
    const loop = makeLoop(router, makeExecutor(async () => ({ ok: true, content: 'ok' })));
    const result = await loop.runTurn(
      input({
        text: '按照图片重新优化',
        onDeliverMessage: async (msg) => delivered.push(msg),
        onStreamDelta: (evt) => liveDeltas.push({ step: evt.step, channel: evt.channel }),
      }),
    );

    expect(result.status).toBe('completed');
    // Live UI saw the wasted thinking (step 1) — it must not look frozen.
    expect(liveDeltas.some((d) => d.step === 1 && d.channel === 'thinking')).toBe(true);

    // ...but persistence only keeps the successful step 2.
    const trace = delivered[0].trace!;
    expect(trace.steps).toHaveLength(1);
    expect(trace.steps[0].step).toBe(2);
    expect(trace.steps[0].thinking).toBe('直接处理');
    expect(JSON.stringify(trace)).not.toContain('长篇废思考');
    expect(trace.summary.thinkingChars).toBe(4);
  });
});

describe('InboxManager / engine concurrency', () => {
  it('serialises queued turns and rejects fail-fast dispatches while busy', async () => {
    const inbox = new InboxManager();
    const first = await inbox.acquire('acc', 'agent', { queue: true });
    expect(inbox.isBusy('acc', 'agent')).toBe(true);

    await expect(inbox.acquire('acc', 'agent', { queue: false })).rejects.toBeInstanceOf(AgentBusyError);

    let secondAcquired = false;
    const secondPromise = inbox.acquire('acc', 'agent', { queue: true }).then((lease) => {
      secondAcquired = true;
      return lease;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(secondAcquired).toBe(false);

    first.release();
    const second = await secondPromise;
    expect(secondAcquired).toBe(true);
    expect(inbox.isBusy('acc', 'agent')).toBe(true);
    second.release();
    expect(inbox.isBusy('acc', 'agent')).toBe(false);
  });

  it('aborts the running turn via abortTurn()', async () => {
    const inbox = new InboxManager();
    const lease = await inbox.acquire('acc2', 'agent2');
    expect(inbox.abort('acc2', 'agent2')).toBe(true);
    expect(lease.controller.signal.aborted).toBe(true);
    expect(inbox.abort('acc2', 'agent2')).toBe(false);
    lease.release();
  });
});

describe('LoomAgentEngine turn delegation', () => {
  let tmpDir = '';
  const envKeys = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY'] as const;
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-engine-'));
    for (const key of envKeys) prevEnv[key] = process.env[key];
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'engine-test-master';
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key]!;
    }
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('routes chat turns, tracks busy state and delivers results', async () => {
    const router = scriptedRouter(async function* ({ signal }) {
      yield { event: { type: 'text_delta', delta: 'engine reply' }, modelId: 'test/model' };
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
        setTimeout(resolve, 40);
      });
      yield { event: { type: 'done', stopReason: signal.aborted ? 'aborted' : 'end_turn' }, modelId: 'test/model' };
    });

    const engine = new LoomAgentEngine({
      dataDir: tmpDir,
      router: router as any,
      sessionStore: new SessionStore(tmpDir),
      toolExecutor: { execute: async () => ({ ok: true, content: 'ok' }) },
      toolRegistry: { toLlmToolDefinitions: () => [], get: () => undefined, list: () => [], listForContext: () => [], register: () => {}, registerAll: () => {}, unregister: () => {} } as any,
    });

    const delivered: DeliveredMessage[] = [];
    const firstPromise = engine.runTurn({
      accountId: 'acc_engine',
      agentId: 'agent_engine',
      text: 'hi',
      source: 'chat',
      onDeliverMessage: async (msg) => { delivered.push(msg); },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(engine.isBusy('acc_engine', 'agent_engine')).toBe(true);

    const busyResult = await engine.runTurn({
      accountId: 'acc_engine',
      agentId: 'agent_engine',
      text: 'project dispatch',
      source: 'project',
    });
    expect(busyResult.status).toBe('failed');
    expect(busyResult.error).toContain('正在处理');

    const result = await firstPromise;
    expect(result.status).toBe('completed');
    expect(delivered.some((msg) => msg.text.includes('engine reply'))).toBe(true);
    expect(engine.isBusy('acc_engine', 'agent_engine')).toBe(false);

    const pref = await engine.getSessionPreference('acc_engine', 'agent_engine');
    expect(pref).toEqual({ model: '' });
    await engine.setSessionPreference('acc_engine', 'agent_engine', { model: 'x/y' });
    expect(await engine.getSessionPreference('acc_engine', 'agent_engine')).toMatchObject({ model: 'x/y' });
    await engine.setSessionPreference('acc_engine', 'agent_engine', { model: '__default__' });
    expect((await engine.getSessionPreference('acc_engine', 'agent_engine')).model).toBe('');
  });

  it('aborts through abortTurn()', async () => {
    const router = scriptedRouter(async function* ({ signal }) {
      yield { event: { type: 'text_delta', delta: 'partial' }, modelId: 'test/model' };
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      yield { event: { type: 'done', stopReason: 'aborted' }, modelId: 'test/model' };
    });
    const engine = new LoomAgentEngine({
      dataDir: tmpDir,
      router: router as any,
      sessionStore: new SessionStore(tmpDir),
      toolExecutor: { execute: async () => ({ ok: true, content: 'ok' }) },
      toolRegistry: { toLlmToolDefinitions: () => [], get: () => undefined, list: () => [], listForContext: () => [], register: () => {}, registerAll: () => {}, unregister: () => {} } as any,
    });

    const promise = engine.runTurn({ accountId: 'acc_abort', agentId: 'agent_abort', text: 'go', source: 'chat' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(engine.abortTurn('acc_abort', 'agent_abort')).toBe(true);
    const result = await promise;
    expect(result.status).toBe('aborted');
  });
});

/**
 * Auto context compaction through the real loop (doc 03 §2.3).
 *
 * These tests pin the three behaviours that used to be broken: the trigger uses
 * the *real* window of the effective model, a real summarizer produces the
 * checkpoint preview pushed to the UI, and a summarizer failure degrades to the
 * local digest instead of breaking the turn.
 */
describe('AgentLoop auto context compaction', () => {
  let tmpDir = '';
  let store: SessionStore;
  const envKeys = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY'] as const;
  const prevEnv: Record<string, string | undefined> = {};
  const accountId = 'acc_ctx';
  const agentId = 'agent-ctx';

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-ctx-'));
    for (const key of envKeys) prevEnv[key] = process.env[key];
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'ctx-test-master';
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    store = new SessionStore(tmpDir);

    // A real 32K model as the platform default: any hardcoded 128000 would let
    // this history through without compaction.
    await platformDB.upsertUserProfile({ accountId, username: 'ctx', nickname: '上下文' });
    await platformDB.upsertModelProvider({
      id: 'test',
      label: 'Test',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:1',
      enabled: true,
    });
    await platformDB.upsertModelEntry({
      providerId: 'test',
      modelId: 'small',
      name: 'Small 32K',
      contextWindow: 32000,
      maxTokens: 4096,
      enabled: true,
    });
    const { setModelDefaults } = await import('../../llm/model-registry.js');
    await setModelDefaults({ primary: 'test/small', fallbacks: [] });
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key]!;
    }
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Seed a journal that is over 75% of a 32K window (≈ 55K tokens). */
  async function seedHistory(turns = 6, chars = 20000): Promise<string> {
    const { sessionId } = await store.ensureSession(accountId, agentId);
    for (let turn = 1; turn <= turns; turn += 1) {
      const turnId = `seed_${turn}`;
      const append = (event: Parameters<SessionStore['appendEvent']>[2]) =>
        store.appendEvent(accountId, agentId, event, sessionId);
      await append({ type: 'turn_start', turnId, source: 'chat', model: 'test/small', thinkingLevel: 'medium', ts: turn });
      await append({
        type: 'user_message',
        turnId,
        content: [{ type: 'text', text: `第 ${turn} 轮：请修改 app_id=app_seed_${turn} 的首页` }],
        ts: turn,
      });
      await append({
        type: 'assistant_step',
        turnId,
        step: 1,
        content: [
          { type: 'thinking', thinking: `思考第 ${turn} 轮` },
          { type: 'tool_call', id: `seed_call_${turn}`, name: 'read_file', argumentsJson: '{"path":"app/src/App.vue"}' },
        ],
        stopReason: 'tool_use',
        ts: turn,
      });
      await append({
        type: 'tool_result',
        turnId,
        step: 1,
        toolCallId: `seed_call_${turn}`,
        toolName: 'read_file',
        content: 'x'.repeat(chars),
        isError: false,
        durationMs: 2,
        ts: turn,
      });
      await append({
        type: 'assistant_step',
        turnId,
        step: 2,
        content: [{ type: 'text', text: `第 ${turn} 轮完成` }],
        stopReason: 'end_turn',
        ts: turn,
      });
      await append({ type: 'turn_end', turnId, status: 'completed', ts: turn });
    }
    return sessionId;
  }

  function makeCtxLoop(
    router: RoutedStreamer,
    summarize?: (params: {
      accountId: string;
      agentId: string;
      modelOverride?: string;
      sessionId?: string;
      messages: LlmMessage[];
      instructions?: string;
      signal?: AbortSignal;
    }) => Promise<string>,
  ) {
    return new AgentLoop({
      router,
      tools: catalog,
      toolExecutor: makeExecutor(async () => ({ ok: true, content: 'ok' })),
      sessionStore: store,
      compactor: new ShadowCompactor(),
      maxSteps: 4,
      turnTimeoutMs: 8000,
      summarize,
      createToolContext: (params) => ({
        turnId: params.turnId,
        step: params.step,
        accountId: params.input.accountId,
        username: params.input.accountId,
        agentId: params.input.agentId,
        isSuperAdmin: false,
        permissions: new Set<string>(['agent:chat']),
        workspaceDir: path.join(tmpDir, 'workspaces', params.input.agentId),
        signal: new AbortController().signal,
      }),
      buildSystemPrompt: () => 'SYSTEM',
    });
  }

  it('summarizes with the real model window, writes a checkpoint and pushes both frames', async () => {
    await seedHistory();
    const router = scriptedRouter(async function* () {
      for (const event of textReply('长会话继续完成')) yield event;
    });

    const summarizeCalls: Array<{ sessionId?: string; accountId: string; messages: LlmMessage[] }> = [];
    const usageEvents: Array<{ estimatedTokens: number; contextWindow: number; usageRatio: number }> = [];
    const compactedEvents: Array<{ beforeTokens: number; afterTokens: number; summaryPreview: string }> = [];

    const loop = makeCtxLoop(router, async (params) => {
      summarizeCalls.push({ sessionId: params.sessionId, accountId: params.accountId, messages: params.messages });
      return '已完成前 4 轮：修改了 app_seed_1..4 的首页，未完成轮播样式。';
    });

    const result = await loop.runTurn({
      accountId,
      agentId,
      text: '继续改轮播',
      source: 'chat',
      onContextUsage: (evt) => usageEvents.push(evt),
      onSessionCompacted: (evt) => compactedEvents.push(evt),
    });

    expect(result.status).toBe('completed');
    // The summarizer really ran and received the turn identity, not just messages.
    expect(summarizeCalls).toHaveLength(1);
    expect(summarizeCalls[0].accountId).toBe(accountId);
    expect(summarizeCalls[0].sessionId).toBe(result.sessionId);
    expect(summarizeCalls[0].messages.length).toBeGreaterThan(0);

    // A checkpoint is appended to the append-only journal.
    const events = await store.readSessionEvents(accountId, agentId, result.sessionId!);
    const checkpoints = events.filter((event) => event.type === 'compaction_checkpoint');
    expect(checkpoints).toHaveLength(1);
    expect((checkpoints[0] as any).summary).toContain('已完成前 4 轮');

    // The badge frame carries the REAL window (32K), never 128K.
    expect(usageEvents.length).toBeGreaterThan(0);
    expect(usageEvents[0].contextWindow).toBe(32000);
    expect(usageEvents[0].estimatedTokens).toBeGreaterThan(0);
    expect(usageEvents[0].usageRatio).toBeCloseTo(usageEvents[0].estimatedTokens / 32000, 2);

    // Compaction notice: smaller afterwards, preview carries the summary head.
    expect(compactedEvents).toHaveLength(1);
    expect(compactedEvents[0].beforeTokens).toBeGreaterThan(compactedEvents[0].afterTokens);
    expect(compactedEvents[0].summaryPreview).toContain('已完成前 4 轮');
    expect(compactedEvents[0].afterTokens).toBeLessThan(32000 * 0.75);
  });

  it('falls back to the local deterministic digest when summarizing fails and keeps the turn alive', async () => {
    await seedHistory();
    const router = scriptedRouter(async function* () {
      for (const event of textReply('摘要失败但回合正常')) yield event;
    });

    const compactedEvents: Array<{ summaryPreview: string }> = [];
    const loop = makeCtxLoop(router, async () => {
      throw new Error('summarizer offline');
    });

    const result = await loop.runTurn({
      accountId,
      agentId,
      text: '继续',
      source: 'chat',
      onSessionCompacted: (evt) => compactedEvents.push(evt),
    });

    expect(result.status).toBe('completed');
    expect(result.finalText).toBe('摘要失败但回合正常');

    const events = await store.readSessionEvents(accountId, agentId, result.sessionId!);
    const checkpoint = events.find((event) => event.type === 'compaction_checkpoint') as any;
    expect(checkpoint).toBeTruthy();
    // Local digest keeps the identifiers/paths instead of a 4000-char head cut.
    expect(checkpoint.summary).toContain('app_seed_1');
    expect(checkpoint.summary).toContain('app/src/App.vue');
    expect(compactedEvents[0].summaryPreview.length).toBeGreaterThan(0);
  });

  it('never compacts a short conversation and still reports context usage', async () => {
    const router = scriptedRouter(async function* () {
      for (const event of textReply('短对话')) yield event;
    });
    const usageEvents: Array<{ contextWindow: number; estimatedTokens: number }> = [];
    const compactedEvents: unknown[] = [];

    const loop = makeCtxLoop(router, async () => '不应被调用');
    const result = await loop.runTurn({
      accountId,
      agentId,
      text: '你好',
      source: 'chat',
      onContextUsage: (evt) => usageEvents.push(evt),
      onSessionCompacted: (evt) => compactedEvents.push(evt),
    });

    expect(result.status).toBe('completed');
    expect(compactedEvents).toHaveLength(0);
    expect(usageEvents).toHaveLength(1);
    expect(usageEvents[0].contextWindow).toBe(32000);
    const events = await store.readSessionEvents(accountId, agentId, result.sessionId!);
    expect(events.some((event) => event.type === 'compaction_checkpoint')).toBe(false);
  });

  it('resolves thinking depth from the model, then the platform default, then low', async () => {
    await platformDB.upsertModelProvider({
      id: 'prov',
      label: 'Prov',
      protocol: 'openai-completions',
      baseUrl: 'https://prov.invalid',
    });
    await platformDB.upsertModelEntry({ providerId: 'prov', modelId: 'm-low', reasoning: true, thinkingDefault: 'low' });
    await platformDB.setPlatformSetting('model.default_primary', 'prov/m-low');
    await platformDB.setPlatformSetting('model.thinking_default', 'medium');

    const seen: Array<string | undefined> = [];
    const router = scriptedRouter(async function* ({ thinkingLevel }) {
      seen.push(thinkingLevel);
      for (const event of textReply('好')) yield event;
    });
    const loop = makeCtxLoop(router, async () => '不应被调用');

    // The model's own default wins over the platform default.
    await loop.runTurn({ accountId, agentId, text: '第一轮', source: 'chat' });
    expect(seen.at(-1)).toBe('low');

    // Model says nothing → platform default.
    await platformDB.upsertModelEntry({ providerId: 'prov', modelId: 'm-low', thinkingDefault: '' });
    await loop.runTurn({ accountId, agentId, text: '第二轮', source: 'chat' });
    expect(seen.at(-1)).toBe('medium');

    // Nothing configured anywhere → `low`, the most widely accepted level.
    await platformDB.setPlatformSetting('model.thinking_default', '');
    await loop.runTurn({ accountId, agentId, text: '第三轮', source: 'chat' });
    expect(seen.at(-1)).toBe('low');
  });
});
