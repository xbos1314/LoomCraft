export const LOOMCRAFT_CHANNEL_ID = 'loomcraft';

export function buildDirectSessionKey(accountId: string, agentId: string): string {
  return `agent:${agentId}:${LOOMCRAFT_CHANNEL_ID}:direct:${accountId}`;
}

export function parseAgentIdFromSessionKey(sessionKey: string | null | undefined): string | null {
  if (!sessionKey) {
    return null;
  }
  const match = /^agent:([^:]+):/.exec(sessionKey.trim());
  return match?.[1] || null;
}

