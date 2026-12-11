import { computed, ref, type Ref } from 'vue';
import { api, sessionList } from '../api/client';
import { sessionStore } from '../stores/session';

/**
 * Shared dispatch-target rules for "pick an agent + pick a conversation" flows
 * (project center create/revise, document knowledge-base 智造 panel).
 *
 * The one rule that must never drift: **a brand-new conversation is always
 * dispatchable** — it cannot collide with anything, so a busy agent must not
 * block it. Only reusing an existing conversation has to wait for that
 * conversation to go idle.
 */

/** Sentinel for "start a fresh conversation"; matches the server contract. */
export const NEW_SESSION_ID = '__new__';

export interface DispatchSession {
  id: string;
  title?: string;
  message_count?: number;
  busy?: boolean;
}

export function isNewSession(sessionId?: string): boolean {
  const id = String(sessionId || '').trim();
  return !id || id === NEW_SESSION_ID;
}

function normalizeId(value?: string): string {
  return String(value || '').trim();
}

export function useDispatchSession(params: {
  agentId: Ref<string>;
  sessionId: Ref<string>;
}) {
  const sessions = ref<DispatchSession[]>([]);
  const loadingSessions = ref(false);
  const serverBusy = ref(false);
  const serverBusyLabel = ref('');

  const isNew = computed(() => isNewSession(params.sessionId.value));

  /** Live WebSocket activity for *this* conversation only (never agent-wide). */
  const liveActivity = computed(() => {
    if (isNew.value) return null;
    const agentId = normalizeId(params.agentId.value);
    const sessionId = normalizeId(params.sessionId.value);
    if (!agentId || !sessionId) return null;
    return (
      sessionStore.activeActivities.find(
        (a) => a.agent_id === agentId && a.status === 'running' && a.session_id === sessionId,
      ) || null
    );
  });

  const isBusy = computed(
    () =>
      !isNew.value &&
      Boolean(normalizeId(params.agentId.value)) &&
      (liveActivity.value?.status === 'running' || serverBusy.value),
  );
  const busyLabel = computed(
    () => liveActivity.value?.label || serverBusyLabel.value || '正在处理任务',
  );

  function clearServerBusy(): void {
    serverBusy.value = false;
    serverBusyLabel.value = '';
  }

  /**
   * Ask the server about the *selected conversation* (not the agent).
   * Skipped entirely for a new conversation, which is always free.
   */
  async function refreshBusy(): Promise<void> {
    if (isNew.value) {
      clearServerBusy();
      return;
    }
    const agentId = normalizeId(params.agentId.value);
    const sessionId = normalizeId(params.sessionId.value);
    if (!agentId || !sessionId) {
      clearServerBusy();
      return;
    }
    try {
      const res = await api.agentModels(agentId, sessionId);
      // The user may have switched agent/session while we were waiting.
      if (normalizeId(params.agentId.value) !== agentId) return;
      if (normalizeId(params.sessionId.value) !== sessionId) return;
      serverBusy.value = Boolean(res?.session?.busy);
      serverBusyLabel.value = String(res?.session?.activity?.label || '');
    } catch {
      clearServerBusy();
    }
  }

  /**
   * Load the agent's active conversations and keep the current selection valid.
   * `preferredSessionId` is bound first (project revisions keep their thread).
   */
  async function loadSessions(agentId: string, preferredSessionId = ''): Promise<void> {
    sessions.value = [];
    const target = normalizeId(agentId);
    if (!target) return;
    loadingSessions.value = true;
    try {
      const res = await api.sessions(target, 'active');
      if (normalizeId(params.agentId.value) !== target) return;
      sessions.value = sessionList(res) as DispatchSession[];
      const preferred = normalizeId(preferredSessionId);
      if (preferred && sessions.value.some((s) => s.id === preferred)) {
        params.sessionId.value = preferred;
      } else if (!isNewSession(params.sessionId.value)) {
        const stillExists = sessions.value.some((s) => s.id === params.sessionId.value);
        if (!stillExists) params.sessionId.value = NEW_SESSION_ID;
      }
      if (isNew.value) clearServerBusy();
      else await refreshBusy();
    } catch {
      sessions.value = [];
    } finally {
      loadingSessions.value = false;
    }
  }

  /** Drop every trace of the previous agent / document. */
  function reset(): void {
    sessions.value = [];
    loadingSessions.value = false;
    clearServerBusy();
  }

  /**
   * Pre-submit guard. A new conversation always passes; an existing one is
   * re-checked against live activity and the server's authoritative state.
   * Returns a user-facing message, or `''` when the dispatch may proceed.
   */
  async function ensureIdle(): Promise<string> {
    if (isNew.value) return '';
    const agentId = normalizeId(params.agentId.value);
    const sessionId = normalizeId(params.sessionId.value);
    if (!agentId || !sessionId) return '';
    const live = sessionStore.activeActivities.find(
      (a) => a.agent_id === agentId && a.status === 'running' && a.session_id === sessionId,
    );
    if (live) {
      return `所选会话正在工作中（${live.label || '正在处理任务'}），请等待其完成或切换其他会话后再提交`;
    }
    try {
      const res = await api.agentModels(agentId, sessionId);
      if (res?.session?.busy) {
        serverBusy.value = true;
        serverBusyLabel.value = String(res?.session?.activity?.label || '正在处理任务');
        return `所选会话正在工作中（${serverBusyLabel.value}），请等待其完成或切换其他会话后再提交`;
      }
    } catch {
      // Network hiccup must not block dispatch: the server re-checks anyway.
    }
    return '';
  }

  return {
    sessions,
    loadingSessions,
    serverBusy,
    serverBusyLabel,
    isNew,
    liveActivity,
    isBusy,
    busyLabel,
    loadSessions,
    refreshBusy,
    ensureIdle,
    clearServerBusy,
    reset,
  };
}
