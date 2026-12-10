/**
 * The conversation each agent was last looking at.
 *
 * Shared by the studio and the project center: when a task is dispatched from one
 * view and the user is sent to the other, both sides must agree on which session
 * to restore, otherwise the freshly dispatched request appears to vanish.
 */

const LAST_SESSION_PREFIX = 'loomcraft:lastSession:';

export function lastSessionStorageKey(agentId: string): string {
  return `${LAST_SESSION_PREFIX}${agentId}`;
}

export function getLastSession(agentId: string): string {
  if (!agentId) return '';
  try {
    return localStorage.getItem(lastSessionStorageKey(agentId)) || '';
  } catch {
    return '';
  }
}

export function rememberLastSession(agentId: string, sessionId: string): void {
  if (!agentId || !sessionId) return;
  try {
    localStorage.setItem(lastSessionStorageKey(agentId), sessionId);
  } catch {
    // Private mode / quota: the id is still adopted in memory for this tab.
  }
}

export function forgetLastSession(agentId: string): void {
  if (!agentId) return;
  try {
    localStorage.removeItem(lastSessionStorageKey(agentId));
  } catch {
    // ignore
  }
}
