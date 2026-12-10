import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../session/session-store.js';
import { AgentLoop, type ToolCatalog, type ToolExecutor, type RoutedStreamer } from '../agent-loop.js';
import { InboxManager } from '../inbox-manager.js';
import type { LlmMessage, LlmToolDefinition } from '../../llm/types.js';
import type { RoutedStreamEvent } from '../../llm/router.js';
import type { ToolExecutionContext } from '../../tools/types.js';
import type { SteerMessage } from '../../types.js';

const ACCOUNT = 'acc_queue_steer';
const AGENT = 'agent_qs';
const SESSION = 'sess_qs_1';

function textReply(text: string): RoutedStreamEvent[] {
  return [
    { event: { type: 'text_delta', delta: text }, modelId: 'test/model' },
    { event: { type: 'usage', inputTokens: 10, outputTokens: 5 }, modelId: 'test/model' },
    { event: { type: 'done', stopReason: 'end_turn' }, modelId: 'test/model' },
  ];
}

function toolCallReply(id: string, name: string, args: string): RoutedStreamEvent[] {
  return [
    { event: { type: 'tool_call_start', index: 0, id, name }, modelId: 'test/model' },
    { event: { type: 'tool_call_delta', index: 0, argumentsDelta: args }, modelId: 'test/model' },
    { event: { type: 'tool_call_end', index: 0, id, name, argumentsJson: args }, modelId: 'test/model' },
    { event: { type: 'done', stopReason: 'tool_use' }, modelId: 'test/model' },
  ];
}

const catalog: ToolCatalog = {
  toLlmToolDefinitions: () => [
    { name: 'read_file', description: 'read', parameters: { type: 'object' } },
  ],
};

function makeCtx(tmpDir: string): ToolExecutionContext {
  return {
    turnId: 't_test',
    step: 1,
    accountId: ACCOUNT,
    username: 'tester',
    agentId: AGENT,
    isSuperAdmin: false,
    permissions: new Set(['agent:chat']),
    workspaceDir: path.join(tmpDir, 'workspaces', AGENT),
    signal: new AbortController().signal,
  };
}

describe('InboxManager structured queue & steering', () => {
  it('runs queued follow-ups in FIFO order after the active turn finishes, and supports edit/cancel', async () => {
    const inbox = new InboxManager();
    const order: string[] = [];
    const snapshots: number[] = [];
    const unsub = inbox.onQueueChange((snap) => snapshots.push(snap.queued.length));

    const lease = await inbox.acquire(ACCOUNT, AGENT, { sessionId: SESSION });

    const q1 = inbox.enqueueTurn(ACCOUNT, AGENT, SESSION, {
      requestId: 'r1',
      text: 'first queued',
      displayText: 'first queued',
      run: async (item) => {
        order.push(item.text);
      },
    });
    const q2 = inbox.enqueueTurn(ACCOUNT, AGENT, SESSION, {
      requestId: 'r2',
      text: 'second queued',
      displayText: 'second queued',
      run: async (item) => {
        order.push(item.text);
      },
    });
    const q3 = inbox.enqueueTurn(ACCOUNT, AGENT, SESSION, {
      requestId: 'r3',
      text: 'third queued',
      displayText: 'third queued',
      run: async (item) => {
        order.push(item.text);
      },
    });

    // Edit q1 and cancel q2 before active turn ends.
    const updated = inbox.updateQueued(ACCOUNT, AGENT, SESSION, q1.id, 'first edited', 'first edited');
    expect(updated?.text).toBe('first edited');
    expect(inbox.cancelQueued(ACCOUNT, AGENT, SESSION, q2.id)).toBe(true);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).queued.map((q) => q.id)).toEqual([q1.id, q3.id]);

    // Nothing has fired yet while active lease is held.
    expect(order).toEqual([]);

    lease.release();
    await new Promise((r) => setTimeout(r, 30));

    expect(order).toEqual(['first edited', 'third queued']);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).queued).toEqual([]);
    expect(snapshots.length).toBeGreaterThan(0);
    unsub();
  });

  it('pauses remaining queued items on abort and resumes only when resumeQueue is called', async () => {
    const inbox = new InboxManager();
    const ran: string[] = [];
    const lease = await inbox.acquire(ACCOUNT, AGENT, { sessionId: SESSION });

    inbox.enqueueTurn(ACCOUNT, AGENT, SESSION, {
      requestId: 'r_paused',
      text: 'wait for resume',
      displayText: 'wait for resume',
      run: async (item) => {
        ran.push(item.text);
      },
    });

    expect(inbox.abort(ACCOUNT, AGENT, SESSION)).toBe(true);
    lease.release();
    await new Promise((r) => setTimeout(r, 30));

    // Must remain paused and NOT auto-execute after a manual stop.
    expect(ran).toEqual([]);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).paused).toBe(true);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).queued).toHaveLength(1);

    // Explicit resume runs the queued item.
    inbox.resumeQueue(ACCOUNT, AGENT, SESSION);
    await new Promise((r) => setTimeout(r, 30));
    expect(ran).toEqual(['wait for resume']);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).paused).toBe(false);
  });

  it('promotes a queued item into steerQueue while a turn is running', async () => {
    const inbox = new InboxManager();
    const lease = await inbox.acquire(ACCOUNT, AGENT, { sessionId: SESSION });

    const q = inbox.enqueueTurn(ACCOUNT, AGENT, SESSION, {
      requestId: 'r_promo',
      text: '改用蓝色主题',
      displayText: '改用蓝色主题',
      run: async () => {},
    });

    const promoted = inbox.promoteQueuedToSteer(ACCOUNT, AGENT, SESSION, q.id);
    expect(promoted?.mode).toBe('steer');
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).queued).toHaveLength(0);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).pendingSteers).toHaveLength(1);

    const drained = inbox.drainSteers(ACCOUNT, AGENT, SESSION);
    expect(drained.map((s) => s.text)).toEqual(['改用蓝色主题']);
    expect(inbox.getQueueSnapshot(ACCOUNT, AGENT, SESSION).pendingSteers).toHaveLength(0);

    lease.release();
  });
});

describe('AgentLoop mid-turn steering', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-steer-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('injects mid-turn steering right after tool execution so step 2 sees it', async () => {
    const store = new SessionStore(tmpDir);
    const inbox = new InboxManager();
    const seenMessagesPerStep: LlmMessage[][] = [];
    const appliedSteers: Array<{ count: number; step: number }> = [];

    const lease = await inbox.acquire(ACCOUNT, AGENT, { sessionId: SESSION });

    const router: RoutedStreamer = {
      async *streamWithFallback(params: { messages: LlmMessage[]; tools: LlmToolDefinition[] }) {
        seenMessagesPerStep.push(params.messages);
        if (seenMessagesPerStep.length === 1) {
          for (const ev of toolCallReply('tc_1', 'read_file', '{"path":"App.vue"}')) yield ev;
        } else {
          for (const ev of textReply('已按你的中途引导改为深空蓝主题')) yield ev;
        }
      },
    };

    const executor: ToolExecutor = {
      async execute() {
        // Simulate the user sending mid-turn guidance while the tool is running.
        inbox.pushSteer(ACCOUNT, AGENT, SESSION, {
          requestId: 'steer_req_1',
          text: '配色改成深空蓝',
          displayText: '配色改成深空蓝',
        });
        return { ok: true, content: '{"ok":true,"content":"<template/>"}', isError: false };
      },
    };

    const loop = new AgentLoop({
      router,
      tools: catalog,
      toolExecutor: executor,
      sessionStore: store,
      buildSystemPrompt: () => 'system',
      createToolContext: () => makeCtx(tmpDir),
    });

    const result = await loop.runTurn({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: SESSION,
      text: '帮我做一个看板页面',
      source: 'chat',
      drainSteerMessages: () => inbox.drainSteers(ACCOUNT, AGENT, SESSION),
      onSteerApplied: (steers: SteerMessage[], step: number) => {
        appliedSteers.push({ count: steers.length, step });
      },
    });
    lease.release();

    expect(result.status).toBe('completed');
    expect(result.steps).toBe(2);
    expect(result.finalText).toContain('深空蓝');
    expect(appliedSteers).toEqual([{ count: 1, step: 1 }]);

    const step2Text = seenMessagesPerStep[1]
      .flatMap((m) => m.content)
      .map((p) => (p.type === 'text' ? p.text : ''))
      .join('\n');
    expect(step2Text).toContain('配色改成深空蓝');
  });

  it('catches steering that arrives during final text output before ending the turn', async () => {
    const store = new SessionStore(tmpDir);
    const inbox = new InboxManager();
    const lease = await inbox.acquire(ACCOUNT, AGENT, { sessionId: SESSION });
    let calls = 0;

    const router: RoutedStreamer = {
      async *streamWithFallback() {
        calls += 1;
        if (calls === 1) {
          // User pushes steering while model is writing its final answer.
          inbox.pushSteer(ACCOUNT, AGENT, SESSION, {
            requestId: 'steer_late',
            text: '顺便补充一下移动端适配说明',
          });
          for (const ev of textReply('初版答复')) yield ev;
        } else {
          for (const ev of textReply('补充了移动端适配说明')) yield ev;
        }
      },
    };

    const loop = new AgentLoop({
      router,
      tools: catalog,
      toolExecutor: { async execute() { return { ok: true, content: '{}', isError: false }; } },
      sessionStore: store,
      buildSystemPrompt: () => 'system',
      createToolContext: () => makeCtx(tmpDir),
    });

    const result = await loop.runTurn({
      accountId: ACCOUNT,
      agentId: AGENT,
      sessionId: SESSION,
      text: '写一个页面方案',
      source: 'chat',
      drainSteerMessages: () => inbox.drainSteers(ACCOUNT, AGENT, SESSION),
    });
    lease.release();

    expect(result.status).toBe('completed');
    expect(calls).toBe(2);
    expect(result.finalText).toBe('补充了移动端适配说明');
  });
});
