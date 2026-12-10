import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { TurnExecutionTrace } from '../engine/types.js';

/**
 * `messages.db` gained two additive columns (`turn_id`, `trace_json`). Old rows
 * keep loading with `undefined` on both, and a new row round-trips the whole
 * trimmed trace so history needs no extra request.
 */

function makeTrace(turnId: string): TurnExecutionTrace {
  return {
    version: 1,
    turnId,
    model: 'deepseek/deepseek-chat',
    thinkingLevel: 'medium',
    status: 'completed',
    startedAt: 1000,
    finishedAt: 2200,
    durationMs: 1200,
    steps: [
      {
        step: 1,
        thinking: '先读一下页面结构',
        thinkingDurationMs: 400,
        toolCalls: [
          {
            id: 'call_1',
            step: 1,
            toolName: 'loomcraft_miniprogram',
            status: 'success',
            startedAt: 1100,
            finishedAt: 1150,
            durationMs: 50,
            presentation: {
              category: 'edit',
              title: '编辑项目文件',
              action: 'edit_file',
              target: 'app/src/App.vue',
              files: [{ path: 'app/src/App.vue', op: 'edit', addedLines: 12, removedLines: 4 }],
              diff: { path: 'app/src/App.vue', oldText: 'const a = 1', newText: 'const a = 2' },
              resultSummary: '已更新 app/src/App.vue（+12 / -4 行）',
            },
          },
        ],
      },
    ],
    summary: {
      stepCount: 1,
      toolCallCount: 1,
      errorCount: 0,
      thinkingChars: 9,
      filesRead: 0,
      filesWritten: 1,
    },
  };
}

describe('message trace_json persistence', () => {
  let dataDir = '';
  let previousDataDir: string | undefined;
  let messageDB: typeof import('./message.js');

  beforeAll(async () => {
    previousDataDir = process.env.LOOMCRAFT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-msg-trace-'));
    process.env.LOOMCRAFT_DATA_DIR = dataDir;
    messageDB = await import('./message.js');
  });

  afterAll(() => {
    if (previousDataDir === undefined) {
      delete process.env.LOOMCRAFT_DATA_DIR;
    } else {
      process.env.LOOMCRAFT_DATA_DIR = previousDataDir;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('round-trips turn_id and trace_json through create → get → query', async () => {
    const trace = makeTrace('turn_trace_1');
    const created = await messageDB.createMessage({
      accountId: 'acc_trace',
      agentId: 'nova',
      sessionId: 'sess_trace_1',
      direction: 'outbound',
      contentType: 'text',
      content: '已经改好了',
      turnId: 'turn_trace_1',
      trace,
    });

    expect(created.turnId).toBe('turn_trace_1');
    expect(created.trace?.steps[0].toolCalls[0].presentation.diff).toEqual({
      path: 'app/src/App.vue',
      oldText: 'const a = 1',
      newText: 'const a = 2',
    });

    const byId = await messageDB.getMessageById(created.id);
    expect(byId?.turnId).toBe('turn_trace_1');
    expect(byId?.trace).toEqual(trace);

    const queried = await messageDB.queryMessages({
      accountId: 'acc_trace',
      agentId: 'nova',
      sessionId: 'sess_trace_1',
      page: 1,
      pageSize: 10,
    });
    expect(queried.data).toHaveLength(1);
    expect(queried.data[0].turnId).toBe('turn_trace_1');
    expect(queried.data[0].trace?.summary).toMatchObject({ toolCallCount: 1, filesWritten: 1 });
  });

  it('keeps legacy rows (no trace) readable with undefined fields', async () => {
    const legacy = await messageDB.createMessage({
      accountId: 'acc_trace',
      agentId: 'nova',
      sessionId: 'sess_trace_1',
      direction: 'inbound',
      contentType: 'text',
      content: '帮我改个页面',
    });
    expect(legacy.turnId).toBeUndefined();
    expect(legacy.trace).toBeUndefined();

    const byId = await messageDB.getMessageById(legacy.id);
    expect(byId?.content).toBe('帮我改个页面');
    expect(byId?.trace).toBeUndefined();
    expect(byId?.turnId).toBeUndefined();
  });

  it('accepts a message whose trace is absent but turn id present', async () => {
    const created = await messageDB.createMessage({
      accountId: 'acc_trace',
      agentId: 'nova',
      sessionId: 'sess_trace_1',
      direction: 'outbound',
      contentType: 'text',
      content: '纯文本回复',
      turnId: 'turn_no_trace',
    });
    expect(created.turnId).toBe('turn_no_trace');
    expect(created.trace).toBeUndefined();
    const byId = await messageDB.getMessageById(created.id);
    expect(byId?.turnId).toBe('turn_no_trace');
    expect(byId?.trace).toBeUndefined();
  });
});
