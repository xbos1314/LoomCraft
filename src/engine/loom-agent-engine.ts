import path from 'node:path';
import { resolveLoomCraftDataDir } from '../config/env.js';
import * as platformDB from '../db/platform.js';
import { getUserAuthProfile } from '../auth/rbac.js';
import { logger } from '../util/logger.js';
import { getLlmRouter, type LlmRouter } from './llm/router.js';
import { getSessionStore, type SessionStore } from './session/session-store.js';
import { getShadowCompactor, type ShadowCompactor } from './session/compactor.js';
import { createLlmSummarizer } from './session/summarizer.js';
import { buildSystemPrompt } from './context/prompt-builder.js';
import { getToolRegistry, type ToolRegistry } from './tools/registry.js';
import { type ToolExecutionContext } from './tools/types.js';
import { AgentLoop, type AgentLoopDeps, type ToolExecutor } from './loop/agent-loop.js';
import { AgentBusyError, getInboxManager, type InboxManager } from './loop/inbox-manager.js';
import type { AgentEngine, AgentSessionPreference, TurnInput, TurnResult } from './types.js';
import { getToolPipeline } from './tools/pipeline.js';
import { projectLockKey, sharedMutex } from '../util/keyed-mutex.js';

export interface LoomAgentEngineOptions {
  dataDir?: string;
  router?: LlmRouter;
  sessionStore?: SessionStore;
  compactor?: ShadowCompactor;
  toolRegistry?: ToolRegistry;
  toolExecutor?: ToolExecutor;
  inbox?: InboxManager;
  maxSteps?: number;
  turnTimeoutMs?: number;
  concurrency?: number;
  /** Override the compaction summarizer (tests / advanced hosts). */
  summarize?: AgentLoopDeps['summarize'];
}

const DEFAULT_WORKSPACE_SEED: Array<{ file: string; content: string }> = [
  {
    file: 'IDENTITY.md',
    content: '# IDENTITY\n\n- Name: LoomCraft Agent\n- Category: 通用助手\n',
  },
  {
    file: 'SOUL.md',
    content:
      '# 角色人设\n\n你是运行在织机智造（LoomCraft AI）平台上的智能体，专注高质量对话、方案设计与全栈交付。\n',
  },
  {
    file: 'AGENTS.md',
    content:
      '# 工作区规约\n\n1. 工具调用身份由服务端注入，不要相信模型参数中的 accountId。\n2. 所有源码读写请使用托管工具（read_file / write_file / batch_write_files）。\n',
  },
  {
    file: 'MEMORY.md',
    content: '# 长期记忆\n\n> 由智能体通过 memory_append 工具写入。\n',
  },
];

/**
 * The one and only autonomous engine (decision D1: no dual-engine compatibility
 * layer). Every surface — HTTP, WebSocket, project/document/memo dispatchers —
 * talks to this class through the `AgentEngine` interface.
 */
export class LoomAgentEngine implements AgentEngine {
  private readonly dataDir: string;
  private readonly router: LlmRouter;
  private readonly sessionStore: SessionStore;
  private readonly compactor: ShadowCompactor;
  private readonly toolRegistry: ToolRegistry;
  private readonly toolExecutor: ToolExecutor;
  private readonly inbox: InboxManager;
  private readonly loop: AgentLoop;
  private readonly maxSteps: number;
  private readonly turnTimeoutMs: number;
  private readonly permissionCache = new Map<string, Set<string>>();
  private readonly usernameCache = new Map<string, string>();

  constructor(options: LoomAgentEngineOptions = {}) {
    this.dataDir = options.dataDir || resolveLoomCraftDataDir();
    this.router = options.router || getLlmRouter();
    this.sessionStore = options.sessionStore || getSessionStore();
    this.compactor = options.compactor || getShadowCompactor();
    this.toolRegistry = options.toolRegistry || getToolRegistry();
    this.toolExecutor = options.toolExecutor || getToolPipeline();
    this.inbox = options.inbox || getInboxManager();
    this.maxSteps = options.maxSteps || 40;
    this.turnTimeoutMs = options.turnTimeoutMs || 15 * 60 * 1000;
    this.loop = new AgentLoop({
      router: this.router,
      tools: this.toolRegistry,
      toolExecutor: this.toolExecutor,
      sessionStore: this.sessionStore,
      compactor: this.compactor,
      maxSteps: this.maxSteps,
      turnTimeoutMs: this.turnTimeoutMs,
      concurrency: options.concurrency,
      // Real LLM summarizer: same router (RBAC, retry, failover) as the turn,
      // no tools, no thinking, 30s budget. A failure degrades to the local
      // deterministic digest inside the compactor — never to a broken turn.
      summarize: options.summarize || createLlmSummarizer({ router: this.router }),
      createToolContext: (params) => this.readonlyToolContext(params),
      buildSystemPrompt: async ({ input }) => {
        const workspaceDir = this.workspaceDir(input.agentId);
        await this.ensureWorkspace(workspaceDir);
        return buildSystemPrompt({ accountId: input.accountId, agentId: input.agentId, workspaceDir });
      },
    });
  }

  workspaceDir(agentId: string): string {
    return path.join(this.dataDir, 'workspaces', agentId);
  }

  private async ensureWorkspace(workspaceDir: string): Promise<void> {
    const fs = await import('node:fs');
    fs.mkdirSync(path.join(workspaceDir, 'memory'), { recursive: true });
    for (const seed of DEFAULT_WORKSPACE_SEED) {
      const target = path.join(workspaceDir, seed.file);
      if (!fs.existsSync(target)) fs.writeFileSync(target, seed.content, 'utf8');
    }
  }

  /** Read-only identity context injected into every tool call. */
  /**
   * Synchronous snapshot of the caller identity. `AgentLoop.createToolContext` is
   * typed synchronously on purpose: identity must never be awaited from the model.
   */
  private readonlyToolContext(params: {
    turnId: string;
    step: number;
    input: TurnInput;
  }): ToolExecutionContext {
    const { input } = params;
    const permissions = new Set<string>(this.permissionCache.get(input.accountId) || []);
    return {
      turnId: params.turnId,
      step: params.step,
      accountId: input.accountId,
      username: this.usernameCache.get(input.accountId) || input.accountId,
      agentId: input.agentId,
      isSuperAdmin: permissions.has('*'),
      permissions,
      workspaceDir: this.workspaceDir(input.agentId),
      signal: new AbortController().signal,
    };
  }

  /** Refresh the identity cache used to build immutable tool contexts. */
  async primeIdentity(accountId: string): Promise<void> {
    const profile = await getUserAuthProfile(accountId);
    const permissions = new Set<string>(profile?.permissions || []);
    if (profile?.isSuperAdmin) permissions.add('*');
    this.permissionCache.set(accountId, permissions);
    this.usernameCache.set(accountId, profile?.username || accountId);
  }

  async runTurn(input: TurnInput): Promise<TurnResult> {
    await this.primeIdentity(input.accountId);
    await this.ensureManagedAgent(input.agentId);
    const wantsQueue = input.source === 'chat' || input.source === 'system';
    const sessionId = String(input.sessionId || '').trim() || undefined;
    let lease;
    try {
      lease = await this.inbox.acquire(input.accountId, input.agentId, { queue: wantsQueue, sessionId });
    } catch (err) {
      if (err instanceof AgentBusyError) {
        if (input.onDeliverMessage) {
          await input.onDeliverMessage({ text: '智能体正在处理上一条消息，请稍后再试。', kind: 'final' });
        }
        return {
          turnId: '',
          status: 'failed',
          finalText: '',
          steps: 0,
          usage: { inputTokens: 0, outputTokens: 0 },
          error: err.message,
        };
      }
      throw err;
    }

    const resolvedLeaseSession = lease!.sessionId || input.sessionId;
    const drainSteerMessages =
      input.drainSteerMessages ||
      (() => this.inbox.drainSteers(input.accountId, input.agentId, resolvedLeaseSession));
    const run = () =>
      this.loop.runTurn(
        { ...input, sessionId: resolvedLeaseSession, drainSteerMessages },
        { signal: lease!.controller.signal },
      );
    const projectId = String(input.projectId || '').trim();
    try {
      // Two conversations may run at once, but never against the same project:
      // the second one queues so builds and source writes can't interleave.
      if (projectId) {
        return await sharedMutex.runExclusive(projectLockKey(projectId), run, {
          label: `项目 ${projectId}`,
          timeoutMs: this.turnTimeoutMs,
        });
      }
      return await run();
    } finally {
      lease.release();
    }
  }

  abortTurn(accountId: string, agentId: string, sessionId?: string): boolean {
    return this.inbox.abort(accountId, agentId, sessionId);
  }

  isBusy(accountId: string, agentId: string, sessionId?: string): boolean {
    return this.inbox.isBusy(accountId, agentId, sessionId);
  }

  runningSessionIds(accountId: string, agentId: string): string[] {
    return this.inbox.runningSessionIds(accountId, agentId);
  }

  pushSteer(
    accountId: string,
    agentId: string,
    sessionId: string,
    steer: Omit<import('./types.js').SteerMessage, 'id' | 'enqueuedAt'>,
  ) {
    return this.inbox.pushSteer(accountId, agentId, sessionId, steer);
  }

  getQueueSnapshot(accountId: string, agentId: string, sessionId: string) {
    return this.inbox.getQueueSnapshot(accountId, agentId, sessionId);
  }

  async resetSession(accountId: string, agentId: string): Promise<void> {
    await this.sessionStore.resetSession(accountId, agentId);
  }

  async getSessionPreference(accountId: string, agentId: string): Promise<AgentSessionPreference> {
    const pref = await this.sessionStore.getPreference(accountId, agentId);
    return { model: pref.model, thinkingLevel: pref.thinkingLevel };
  }

  async setSessionPreference(
    accountId: string,
    agentId: string,
    pref: { model?: string; thinkingLevel?: string },
  ): Promise<void> {
    await this.sessionStore.setPreference(accountId, agentId, pref);
  }

  getActivity(accountId: string, agentId: string, sessionId?: string) {
    return this.inbox.getActivity(accountId, agentId, sessionId);
  }

  /** Auto-provision the `managed_agents` row so the registry stays consistent. */
  async ensureManagedAgent(agentId: string): Promise<platformDB.ManagedAgentRecord> {
    const existing = await platformDB.getManagedAgent(agentId);
    if (existing) return existing;
    const created = await platformDB.upsertManagedAgent({
      id: agentId,
      name: agentId,
      workspaceDir: this.workspaceDir(agentId),
      modelRef: '',
      thinkingDefault: 'medium',
      maxSteps: this.maxSteps,
    });
    await this.ensureWorkspace(created.workspaceDir || this.workspaceDir(agentId));
    logger.info(`Provisioned managed agent record for "${agentId}"`);
    return created;
  }
}

let engine: LoomAgentEngine | null = null;

export function getLoomAgentEngine(): LoomAgentEngine {
  if (!engine) engine = new LoomAgentEngine();
  return engine;
}

export function setLoomAgentEngine(next: LoomAgentEngine | null): void {
  engine = next;
}
