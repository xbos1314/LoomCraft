export type AgentActivityPhase = 'idle' | 'thinking' | 'tool' | 'answering' | 'compacting' | 'stopping' | 'succeeded' | 'failed';

export interface AgentActivityPayload {
  type: 'agent_activity' | 'agent_activity_snapshot';
  agent_id: string;
  /** Conversation the activity belongs to. Absent for legacy agent-wide calls. */
  session_id?: string;
  revision: number;
  at: string;
  phase: AgentActivityPhase;
  status: 'running' | 'completed' | 'failed';
  label: string;
  tool_name?: string;
}

type ActivityListener = (accountId: string, payload: AgentActivityPayload) => void;

const LABELS: Record<AgentActivityPhase, string> = {
  idle: '准备就绪',
  thinking: '正在思考',
  tool: '正在调用工具',
  answering: '正在回复',
  compacting: '正在整理上下文',
  stopping: '正在停止',
  succeeded: '处理完成',
  failed: '处理失败',
};

function activityKey(accountId: string, agentId: string, sessionId?: string): string {
  const base = `${accountId}:${agentId}`;
  const resolved = String(sessionId || '').trim();
  return resolved ? `${base}:${resolved}` : base;
}

function agentKeyPrefix(accountId: string, agentId: string): string {
  return `${accountId}:${agentId}:`;
}

function publicStatus(phase: AgentActivityPhase): AgentActivityPayload['status'] {
  if (phase === 'failed') return 'failed';
  if (phase === 'idle' || phase === 'succeeded') return 'completed';
  return 'running';
}

function safeToolName(name: unknown): string {
  const value = String(name || '').trim();
  if (!value) return '';
  return value.replace(/[^\w:.-]/g, '').slice(0, 80);
}

function activityLabel(phase: AgentActivityPhase, toolName?: string): string {
  if (phase === 'tool' && toolName) return `正在调用 ${toolName}`;
  return LABELS[phase];
}

class AgentActivityPublisher {
  private readonly latest = new Map<string, AgentActivityPayload>();
  private readonly listeners = new Set<ActivityListener>();

  publish(
    accountId: string,
    agentId: string,
    phase: AgentActivityPhase,
    options: { toolName?: unknown; sessionId?: string } = {},
  ): void {
    const resolvedAgentId = String(agentId || '').trim();
    if (!accountId || !resolvedAgentId) return;
    const sessionId = String(options.sessionId || '').trim();
    const key = activityKey(accountId, resolvedAgentId, sessionId);
    const previous = this.latest.get(key);
    const toolName = safeToolName(options.toolName);
    const same = previous
      && previous.phase === phase
      && (previous.tool_name || '') === toolName;
    if (same) return;
    const revision = (previous?.revision ?? 0) + 1;
    const payload: AgentActivityPayload = {
      type: 'agent_activity',
      agent_id: resolvedAgentId,
      revision,
      at: new Date().toISOString(),
      phase,
      status: publicStatus(phase),
      label: activityLabel(phase, toolName),
    };
    if (sessionId) payload.session_id = sessionId;
    if (toolName) payload.tool_name = toolName;
    this.latest.set(key, payload);
    for (const listener of this.listeners) listener(accountId, payload);
  }

  /** Session-scoped lookup, or the most recently updated session of the agent. */
  getLatest(accountId: string, agentId: string, sessionId?: string): AgentActivityPayload | null {
    const resolvedAgentId = String(agentId || '').trim();
    if (!accountId || !resolvedAgentId) return null;
    const resolvedSession = String(sessionId || '').trim();
    if (resolvedSession) {
      // Strictly session-scoped: an agent-wide signal says nothing about which
      // conversation is running, so it must not leak into a specific one.
      const payload = this.latest.get(activityKey(accountId, resolvedAgentId, resolvedSession));
      return payload ? { ...payload } : null;
    }
    const prefix = agentKeyPrefix(accountId, resolvedAgentId);
    const candidates = [...this.latest.entries()].filter(
      ([key]) => key === `${accountId}:${resolvedAgentId}` || key.startsWith(prefix),
    );
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => String(b[1].at || '').localeCompare(String(a[1].at || '')));
    return { ...candidates[0][1] };
  }

  /**
   * Busy check. With a session id only that conversation counts: a brand-new
   * conversation can never be busy, and an agent-wide signal cannot tell us
   * which conversation it belongs to, so it must not block a specific one.
   */
  isRunning(accountId: string, agentId: string, sessionId?: string): boolean {
    const resolvedSession = String(sessionId || '').trim();
    if (resolvedSession) {
      return this.latest.get(activityKey(accountId, agentId, resolvedSession))?.status === 'running';
    }
    const prefix = agentKeyPrefix(accountId, agentId);
    return [...this.latest.entries()].some(
      ([key, payload]) =>
        (key === `${accountId}:${agentId}` || key.startsWith(prefix)) && payload.status === 'running',
    );
  }

  /** Every running session of the account — the UI draws one dot per conversation. */
  overview(accountId: string): AgentActivityPayload[] {
    const prefix = `${accountId}:`;
    return [...this.latest.entries()]
      .filter(([key, payload]) => key.startsWith(prefix) && payload.status === 'running')
      .map(([, payload]) => ({ ...payload, type: 'agent_activity_snapshot' as const }))
      .sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')));
  }

  subscribe(listener: ActivityListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export const agentActivityPublisher = new AgentActivityPublisher();

export function publishAgentActivity(
  accountId: string,
  agentId: string,
  phase: AgentActivityPhase,
  options: { toolName?: unknown; sessionId?: string } = {},
): void {
  agentActivityPublisher.publish(accountId, agentId, phase, options);
}

export function getAgentSessionActivity(
  accountId: string,
  agentId: string,
  sessionId?: string,
): AgentActivityPayload | null {
  return agentActivityPublisher.getLatest(accountId, agentId, sessionId);
}

export function isAgentSessionBusy(accountId: string, agentId: string, sessionId?: string): boolean {
  return agentActivityPublisher.isRunning(accountId, agentId, sessionId);
}

export function withAgentActivityReplyOptions<T extends Record<string, any>>(
  replyOptions: T,
  context: { accountId: string; agentId: string; sessionId?: string },
): T & Record<string, unknown> {
  const base = replyOptions || ({} as T);
  const publish = (phase: AgentActivityPhase, options: { toolName?: unknown } = {}) => {
    publishAgentActivity(context.accountId, context.agentId, phase, {
      ...options,
      sessionId: context.sessionId,
    });
  };
  return {
    ...base,
    onReplyStart: async () => {
      await base.onReplyStart?.();
      publish('thinking');
    },
    onReasoningStream: async (payload: unknown) => {
      await base.onReasoningStream?.(payload);
      publish('thinking');
    },
    onReasoningEnd: async () => {
      await base.onReasoningEnd?.();
      publish('answering');
    },
    onAssistantMessageStart: async () => {
      await base.onAssistantMessageStart?.();
      publish('answering');
    },
    onPartialReply: async (payload: unknown) => {
      await base.onPartialReply?.(payload);
      publish('answering');
    },
    onToolStart: async (payload: { name?: string; phase?: string }) => {
      await base.onToolStart?.(payload);
      publish('tool', { toolName: payload?.name });
    },
    onCompactionStart: async () => {
      await base.onCompactionStart?.();
      publish('compacting');
    },
    onCompactionEnd: async () => {
      await base.onCompactionEnd?.();
      publish('thinking');
    },
  };
}
