import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLlmSummarizer, serializeConversation } from '../summarizer.js';
import { SUMMARY_INSTRUCTIONS } from '../compactor.js';
import { resetPlatformDbCacheForTests } from '../../../db/platform.js';
import type { LlmMessage } from '../../llm/types.js';
import type { RoutedStreamEvent, RoutedStreamer } from '../../loop/agent-loop.js';

/**
 * The summarizer is the only place where *old history* is re-sent to a model.
 * Two invariants: its request can never exceed the window itself (images and
 * bulk tool output are described, not replayed), and nothing secret that once
 * leaked into a tool output may reach the summary that is persisted.
 */

function captureRouter(text = '摘要正文'): RoutedStreamer & { params: any } {
  const holder = {
    params: null as any,
    async *streamWithFallback(params: any): AsyncGenerator<RoutedStreamEvent> {
      holder.params = params;
      if (text) yield { event: { type: 'text_delta', delta: text }, modelId: 'test/model' };
      yield { event: { type: 'done', stopReason: 'end_turn' }, modelId: 'test/model' };
    },
  };
  return holder as unknown as RoutedStreamer & { params: any };
}

const PREV_SECRET = process.env.LOOMCRAFT_TOKEN_SECRET;
const PREV_DATA_DIR = process.env.LOOMCRAFT_DATA_DIR;
let tmpDir = '';

// `redactSecrets()` reads the platform model providers: keep the test off the
// real `~/.loomcraft` data directory.
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-summarizer-'));
  process.env.LOOMCRAFT_DATA_DIR = tmpDir;
  resetPlatformDbCacheForTests();
});

afterEach(() => {
  resetPlatformDbCacheForTests();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (PREV_DATA_DIR === undefined) delete process.env.LOOMCRAFT_DATA_DIR;
  else process.env.LOOMCRAFT_DATA_DIR = PREV_DATA_DIR;
  if (PREV_SECRET === undefined) delete process.env.LOOMCRAFT_TOKEN_SECRET;
  else process.env.LOOMCRAFT_TOKEN_SECRET = PREV_SECRET;
});

describe('LLM compaction summarizer', () => {
  it('calls the router with a tool-free, thinking-free, capped request', async () => {
    const router = captureRouter('前 3 轮已完成首页改造');
    const summarize = createLlmSummarizer({ router });

    const summary = await summarize({
      accountId: 'acc',
      agentId: 'agent',
      modelOverride: 'test/small',
      sessionId: 'sess_1',
      messages: [{ role: 'user', content: [{ type: 'text', text: '请改首页' }] }],
    });

    expect(summary).toBe('前 3 轮已完成首页改造');
    expect(router.params.systemPrompt).toBe(SUMMARY_INSTRUCTIONS);
    expect(router.params.tools).toEqual([]);
    expect(router.params.thinkingLevel).toBe('off');
    expect(router.params.maxTokens).toBe(2048);
    expect(router.params.accountId).toBe('acc');
    expect(router.params.agentId).toBe('agent');
    expect(router.params.modelOverride).toBe('test/small');
    expect(router.params.sessionId).toBe('sess_1');
    expect(router.params.messages[0].content[0].text).toContain('请改首页');
  });

  it('honours custom instructions', async () => {
    const router = captureRouter('ok');
    const summarize = createLlmSummarizer({ router });
    await summarize({
      accountId: 'acc',
      agentId: 'agent',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
      instructions: '只输出要点',
    });
    expect(router.params.systemPrompt).toBe('只输出要点');
  });

  it('describes images and bulk tool output instead of replaying them', async () => {
    const messages: LlmMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '按这张图改' },
          { type: 'image', mimeType: 'image/png', dataBase64: 'B'.repeat(400_000) },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'tool_result', toolCallId: 'c1', name: 'read_file', content: 'h'.repeat(60_000) }],
      },
    ];
    const serialized = await serializeConversation(messages, { maxChars: 10_000 });

    expect(serialized).toContain('[图片附件 image/png');
    expect(serialized).toContain('二进制已省略');
    expect(serialized).not.toContain('B'.repeat(1000));
    expect(serialized.length).toBeLessThan(10_000);
    expect(serialized).toContain('中段已省略');
  });

  it('redacts secrets before the transcript is sent', async () => {
    process.env.LOOMCRAFT_TOKEN_SECRET = 'super-secret-token-value';
    const serialized = await serializeConversation([
      { role: 'user', content: [{ type: 'text', text: 'token=super-secret-token-value 帮我检查' }] },
    ]);
    expect(serialized).not.toContain('super-secret-token-value');
    expect(serialized).toContain('***REDACTED***');
  });

  it('rejects an empty model reply so the caller can fall back', async () => {
    const router = captureRouter('');
    const summarize = createLlmSummarizer({ router });
    await expect(
      summarize({
        accountId: 'acc',
        agentId: 'agent',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
      }),
    ).rejects.toThrow(/空内容/);
  });

  it('times out a hung summarizer instead of blocking the turn', async () => {
    const router = {
      async *streamWithFallback(params: any): AsyncGenerator<RoutedStreamEvent> {
        await new Promise<void>((resolve) => {
          params.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        yield { event: { type: 'done', stopReason: 'aborted' }, modelId: 'test/model' };
      },
    } as unknown as RoutedStreamer;
    const summarize = createLlmSummarizer({ router, timeoutMs: 1000 });

    await expect(
      summarize({
        accountId: 'acc',
        agentId: 'agent',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
      }),
    ).rejects.toThrow(/超时|取消/);
  });

  it('retries with thinking enabled when the model refuses thinking-off', async () => {
    // MiniMax M3.x answers 400 "requires adaptive thinking; thinking.type=disabled
    // is not allowed" — a capability mismatch, not a transient error. Retrying the
    // summary with thinking on keeps the real summary instead of degrading to the
    // local digest (this is exactly what happened in a real session).
    const calls: any[] = [];
    const router = {
      async *streamWithFallback(params: any): AsyncGenerator<RoutedStreamEvent> {
        calls.push({ thinkingLevel: params.thinkingLevel, maxTokens: params.maxTokens });
        if (params.thinkingLevel === 'off') {
          yield {
            event: {
              type: 'done',
              stopReason: 'error',
              error:
                '400 {"message":"invalid params, model requires adaptive thinking; thinking.type=\"disabled\" is not allowed (2013)"}',
            },
            modelId: 'minimax/MiniMax-M3.1-Flash',
          };
          return;
        }
        yield { event: { type: 'text_delta', delta: '带思考的摘要' }, modelId: 'minimax/MiniMax-M3.1-Flash' };
        yield { event: { type: 'done', stopReason: 'end_turn' }, modelId: 'minimax/MiniMax-M3.1-Flash' };
      },
    } as unknown as RoutedStreamer;

    const summarize = createLlmSummarizer({ router });
    const params = {
      accountId: 'acc',
      agentId: 'agent-think',
      messages: [{ role: 'user', content: [{ type: 'text' as const, text: '历史' }] }],
    };
    expect(await summarize(params)).toBe('带思考的摘要');
    expect(calls).toHaveLength(2);
    expect(calls[0].thinkingLevel).toBe('off');
    expect(calls[1].thinkingLevel).toBe('adaptive');
    // Reasoning must fit inside the output budget, so it is raised.
    expect(calls[1].maxTokens).toBeGreaterThanOrEqual(4096);

    // The rejection is remembered: the next summary skips the doomed attempt.
    calls.length = 0;
    expect(await summarize(params)).toBe('带思考的摘要');
    expect(calls).toHaveLength(1);
    expect(calls[0].thinkingLevel).toBe('adaptive');
  });

  it('does not retry on unrelated errors', async () => {
    let calls = 0;
    const router = {
      async *streamWithFallback(): AsyncGenerator<RoutedStreamEvent> {
        calls += 1;
        yield { event: { type: 'done', stopReason: 'error', error: '500 upstream exploded' }, modelId: 'm' };
      },
    } as unknown as RoutedStreamer;
    const summarize = createLlmSummarizer({ router });
    await expect(
      summarize({
        accountId: 'acc',
        agentId: 'agent-500',
        messages: [{ role: 'user', content: [{ type: 'text', text: '历史' }] }],
      }),
    ).rejects.toThrow(/500/);
    expect(calls).toBe(1);
  });
});
