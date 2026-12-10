import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as platformDB from '../../../db/platform.js';
import { resetSecretBoxForTests } from '../../crypto/secret-box.js';
import { PiAiAdapter, toPiAiModel, toPiAiContext } from '../adapters/pi-ai-adapter.js';
import { AdapterRegistry } from '../adapters/adapter-registry.js';
import { LlmRouter, classifyLlmError } from '../router.js';
import type {
  LlmGenerateRequest,
  LlmProviderAdapter,
  LlmStreamEvent,
  ResolvedModelConfig,
  ResolvedProviderConfig,
} from '../../types.js';

const provider: ResolvedProviderConfig = {
  id: 'anthropic-gw',
  label: 'Anthropic GW',
  protocol: 'anthropic-messages',
  baseUrl: 'https://example.invalid',
  apiKey: 'sk-test',
  authHeader: true,
  extraHeaders: {},
  timeoutMs: 5000,
};

const model: ResolvedModelConfig = {
  fullId: 'anthropic-gw/claude-test',
  providerId: 'anthropic-gw',
  modelId: 'claude-test',
  name: 'Claude Test',
  reasoning: true,
  inputModalities: ['text', 'image'],
  contextWindow: 200000,
  maxTokens: 8192,
  costInput: 3,
  costOutput: 15,
  costCacheRead: 0.3,
  costCacheWrite: 3.75,
};

function baseRequest(overrides: Partial<LlmGenerateRequest> = {}): LlmGenerateRequest {
  return {
    provider,
    model,
    systemPrompt: 'You are a test agent.',
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
    tools: [
      {
        name: 'read_file',
        description: 'Read a project file',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ],
    thinkingLevel: 'high',
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function collect(gen: AsyncGenerator<LlmStreamEvent, void, unknown>): Promise<LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of gen) events.push(event);
  return events;
}

describe('PiAiAdapter protocol mapping', () => {
  it('maps thinking + signature + text + parallel tool calls + usage', async () => {
    const adapter = new PiAiAdapter({
      streamFn: async function* () {
        yield { type: 'start', partial: { content: [] } };
        yield { type: 'thinking_start', contentIndex: 0, partial: { content: [] } };
        yield { type: 'thinking_delta', contentIndex: 0, delta: '先分析需求' };
        yield {
          type: 'thinking_end',
          contentIndex: 0,
          content: '先分析需求',
          partial: { content: [{ type: 'thinking', thinking: '先分析需求', thinkingSignature: 'sig-abc' }] },
        };
        yield { type: 'text_delta', contentIndex: 1, delta: '好的，' };
        yield { type: 'text_delta', contentIndex: 1, delta: '我来读取文件。' };
        yield {
          type: 'toolcall_start',
          contentIndex: 2,
          partial: { content: [{}, {}, { type: 'toolCall', id: 'call_1', name: 'read_file' }] },
        };
        yield { type: 'toolcall_delta', contentIndex: 2, delta: '{"path":' };
        yield { type: 'toolcall_delta', contentIndex: 2, delta: '"app/src/App.vue"}' };
        yield {
          type: 'toolcall_end',
          contentIndex: 2,
          toolCall: { type: 'toolCall', id: 'call_1', name: 'read_file', arguments: { path: 'app/src/App.vue' } },
          partial: { content: [] },
        };
        yield {
          type: 'toolcall_start',
          contentIndex: 3,
          partial: { content: [{}, {}, {}, { type: 'toolCall', id: 'call_2', name: 'read_file' }] },
        };
        yield { type: 'toolcall_delta', contentIndex: 3, delta: '{"path":"server/index.js"}' };
        yield {
          type: 'toolcall_end',
          contentIndex: 3,
          toolCall: {
            type: 'toolCall',
            id: 'call_2',
            name: 'read_file',
            arguments: { path: 'server/index.js' },
          },
          partial: { content: [] },
        };
        yield {
          type: 'done',
          reason: 'toolUse',
          message: {
            usage: { input: 120, output: 40, cacheRead: 64, cacheWrite: 8 },
            stopReason: 'toolUse',
          },
        };
      },
    });

    const events = await collect(adapter.stream(baseRequest()));

    expect(events[0]).toEqual({ type: 'thinking_delta', delta: '先分析需求' });
    expect(events[1]).toEqual({ type: 'thinking_signature', signature: 'sig-abc' });
    expect(events[2]).toEqual({ type: 'text_delta', delta: '好的，' });
    expect(events[3]).toEqual({ type: 'text_delta', delta: '我来读取文件。' });

    const starts = events.filter((e) => e.type === 'tool_call_start') as Array<{ id: string; name: string; index: number }>;
    expect(starts).toHaveLength(2);
    expect(starts[0].id).toBe('call_1');
    expect(starts[1].index).toBe(3);

    const ends = events.filter((e) => e.type === 'tool_call_end') as Array<{ argumentsJson: string; id: string }>;
    expect(ends).toHaveLength(2);
    expect(JSON.parse(ends[0].argumentsJson)).toEqual({ path: 'app/src/App.vue' });
    expect(JSON.parse(ends[1].argumentsJson)).toEqual({ path: 'server/index.js' });

    const usage = events.find((e) => e.type === 'usage') as any;
    expect(usage).toMatchObject({ inputTokens: 120, outputTokens: 40, cacheReadTokens: 64, cacheWriteTokens: 8 });

    const done = events[events.length - 1] as any;
    expect(done).toEqual({ type: 'done', stopReason: 'tool_use' });
  });

  it('handles OpenAI-completions style reasoning_content and text-only completions', async () => {
    const openaiProvider: ResolvedProviderConfig = {
      ...provider,
      id: 'openai-gw',
      protocol: 'openai-completions',
      authHeader: false,
    };
    const adapter = new PiAiAdapter({
      streamFn: async function* () {
        yield { type: 'thinking_delta', contentIndex: 0, delta: 'reasoning step' };
        yield { type: 'text_delta', contentIndex: 1, delta: 'final answer' };
        yield { type: 'done', reason: 'stop', message: { usage: { input: 5, output: 2 } } };
      },
    });

    const events = await collect(
      adapter.stream(
        baseRequest({
          provider: openaiProvider,
          model: { ...model, fullId: 'openai-gw/gpt-test', providerId: 'openai-gw', modelId: 'gpt-test' },
          tools: [],
        }),
      ),
    );
    expect(events).toEqual([
      { type: 'thinking_delta', delta: 'reasoning step' },
      { type: 'text_delta', delta: 'final answer' },
      { type: 'usage', inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { type: 'done', stopReason: 'end_turn' },
    ]);
  });

  it('stops within one tick once the AbortSignal fires', async () => {
    const controller = new AbortController();
    let yieldedAfterAbort = 0;
    const adapter = new PiAiAdapter({
      streamFn: async function* () {
        yield { type: 'text_delta', contentIndex: 0, delta: 'first' };
        controller.abort();
        for (let i = 0; i < 5; i += 1) {
          yieldedAfterAbort += 1;
          yield { type: 'text_delta', contentIndex: 0, delta: `chunk-${i}` };
        }
        yield { type: 'done', reason: 'stop', message: { usage: {} } };
      },
    });

    const events = await collect(adapter.stream(baseRequest({ signal: controller.signal })));
    const done = events[events.length - 1] as any;
    expect(done).toEqual({ type: 'done', stopReason: 'aborted' });
    expect(events.filter((e) => e.type === 'text_delta')).toHaveLength(1);
    // No chunk produced after the abort is ever forwarded to the caller.
    expect(events.some((e) => e.type === 'text_delta' && e.delta.startsWith('chunk-'))).toBe(false);
    expect(yieldedAfterAbort).toBeLessThanOrEqual(1);
  });

  it('surfaces provider errors as a terminal done event', async () => {
    const adapter = new PiAiAdapter({
      streamFn: async function* () {
        yield { type: 'error', reason: 'error', error: { errorMessage: '402 insufficient_quota' } };
      },
    });
    const events = await collect(adapter.stream(baseRequest()));
    expect(events[events.length - 1]).toEqual({
      type: 'done',
      stopReason: 'error',
      error: '402 insufficient_quota',
    });
  });

  it('builds a pi-ai model descriptor and context without leaking transport details', () => {
    const descriptor = toPiAiModel(provider, model);
    expect(descriptor.api).toBe('anthropic-messages');
    expect(descriptor.provider).toBe('anthropic-gw');
    expect(descriptor.headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(descriptor.input).toEqual(['text', 'image']);

    const ollama = toPiAiModel({ ...provider, protocol: 'ollama', authHeader: false }, model);
    expect(ollama.api).toBe('openai-completions');
    expect(ollama.headers.Authorization).toBeUndefined();

    const context = toPiAiContext({
      systemPrompt: 'sys',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'calling' },
            { type: 'tool_call', id: 'c1', name: 'read_file', argumentsJson: '{"path":"a"}' },
          ],
        },
        {
          role: 'tool',
          content: [{ type: 'tool_result', toolCallId: 'c1', name: 'read_file', content: 'ok' }],
        },
      ],
      tools: [{ name: 'read_file', description: 'd', parameters: { type: 'object' } }],
    });
    expect(context.systemPrompt).toBe('sys');
    expect(context.messages[0].role).toBe('user');
    expect(context.messages[1].content[1]).toMatchObject({ type: 'toolCall', id: 'c1', name: 'read_file' });
    expect(context.messages[2]).toMatchObject({ role: 'toolResult', toolCallId: 'c1', isError: false });
    expect(context.tools[0].name).toBe('read_file');
  });
});

// ============ Router: retry + failover ============

function fakeAdapter(behaviour: {
  onCall?: (n: number) => void;
  events: (n: number) => LlmStreamEvent[];
  protocol?: string;
}): LlmProviderAdapter {
  let calls = 0;
  return {
    protocols: [behaviour.protocol || 'openai-completions'],
    async *stream() {
      calls += 1;
      behaviour.onCall?.(calls);
      for (const event of behaviour.events(calls)) yield event;
    },
    async probe() {
      return { ok: true, latencyMs: 1, message: 'ok' };
    },
  };
}

describe('LlmRouter retry and fallback', () => {
  let tmpDir = '';
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-router-'));
    for (const key of ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_TOKEN_SECRET'] as const) {
      prevEnv[key] = process.env[key];
    }
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'router-test-master-key';
    delete process.env.LOOMCRAFT_TOKEN_SECRET;
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();

    await platformDB.upsertModelProvider({
      id: 'primary',
      protocol: 'openai-completions',
      baseUrl: 'https://primary.invalid',
      apiKeyEncrypted: '',
    });
    await platformDB.upsertModelProvider({
      id: 'backup',
      protocol: 'openai-completions',
      baseUrl: 'https://backup.invalid',
      apiKeyEncrypted: '',
    });
    await platformDB.upsertModelEntry({ providerId: 'primary', modelId: 'main', name: 'Main' });
    await platformDB.upsertModelEntry({ providerId: 'backup', modelId: 'alt', name: 'Alt' });
    await platformDB.setPlatformSetting('model.default_primary', 'primary/main');
    await platformDB.setPlatformSetting('model.default_fallbacks', ['backup/alt']);
  });

  afterEach(() => {
    for (const key of ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_TOKEN_SECRET'] as const) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key]!;
    }
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails over to the fallback model on quota errors', async () => {
    const registry = new AdapterRegistry();
    let primaryCalls = 0;
    registry.registerOverride(
      'primary',
      fakeAdapter({
        onCall: (n) => { primaryCalls = n; },
        events: () => [{ type: 'done', stopReason: 'error', error: '402 insufficient_quota' }],
      }),
    );
    registry.registerOverride(
      'backup',
      fakeAdapter({
        events: () => [
          { type: 'text_delta', delta: '备用模型回复' },
          { type: 'usage', inputTokens: 3, outputTokens: 2 },
          { type: 'done', stopReason: 'end_turn' },
        ],
      }),
    );

    const failovers: string[] = [];
    const router = new LlmRouter({ registry, sleep: async () => {} });
    const events: LlmStreamEvent[] = [];
    for await (const routed of router.streamWithFallback({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      tools: [],
      thinkingLevel: 'off',
      signal: new AbortController().signal,
      onFailover: (info) => failovers.push(`${info.from}->${info.to}`),
    })) {
      events.push(routed.event);
    }

    expect(primaryCalls).toBe(1);
    expect(failovers).toEqual(['primary/main->backup/alt']);
    expect(events).toContainEqual({ type: 'text_delta', delta: '备用模型回复' });
    expect(events[events.length - 1]).toEqual({ type: 'done', stopReason: 'end_turn' });
  });

  it('retries the same model on 429 with exponential backoff, then succeeds', async () => {
    const registry = new AdapterRegistry();
    const delays: number[] = [];
    const calls: number[] = [];
    registry.registerOverride(
      'primary',
      fakeAdapter({
        onCall: (n) => calls.push(n),
        events: (n) =>
          n < 3
            ? [{ type: 'done', stopReason: 'error', error: '429 rate limit exceeded' }]
            : [
                { type: 'text_delta', delta: 'ok' },
                { type: 'done', stopReason: 'end_turn' },
              ],
      }),
    );

    const router = new LlmRouter({
      registry,
      maxRetries: 2,
      baseBackoffMs: 50,
      sleep: async (ms) => { delays.push(ms); },
    });

    const events: LlmStreamEvent[] = [];
    for await (const routed of router.streamWithFallback({
      systemPrompt: 'sys',
      messages: [],
      tools: [],
      thinkingLevel: 'off',
      signal: new AbortController().signal,
    })) {
      events.push(routed.event);
    }

    expect(calls).toEqual([1, 2, 3]);
    expect(delays).toEqual([50, 100]);
    expect(events[events.length - 1]).toEqual({ type: 'done', stopReason: 'end_turn' });
  });

  it('never switches models after partial output was streamed', async () => {
    const registry = new AdapterRegistry();
    let backupCalls = 0;
    registry.registerOverride(
      'primary',
      fakeAdapter({
        events: () => [
          { type: 'text_delta', delta: '部分输出' },
          { type: 'done', stopReason: 'error', error: '402 insufficient_quota' },
        ],
      }),
    );
    registry.registerOverride(
      'backup',
      fakeAdapter({
        onCall: (n) => { backupCalls = n; },
        events: () => [{ type: 'text_delta', delta: '不应出现' }],
      }),
    );

    const router = new LlmRouter({ registry, sleep: async () => {} });
    const events: LlmStreamEvent[] = [];
    for await (const routed of router.streamWithFallback({
      systemPrompt: 'sys',
      messages: [],
      tools: [],
      thinkingLevel: 'off',
      signal: new AbortController().signal,
    })) {
      events.push(routed.event);
    }

    expect(backupCalls).toBe(0);
    expect(events[events.length - 1]).toMatchObject({ type: 'done', stopReason: 'error' });
  });

  it('classifies transport errors correctly', () => {
    expect(classifyLlmError('HTTP 429 Too Many Requests')).toBe('retry');
    expect(classifyLlmError('read ECONNRESET')).toBe('retry');
    expect(classifyLlmError('401 Unauthorized')).toBe('fallback');
    expect(classifyLlmError('insufficient_quota')).toBe('fallback');
    expect(classifyLlmError('400 invalid_request_error')).toBe('fatal');
  });
});
