import * as sessionsDB from '../db/sessions.js';

/**
 * Keeps the session directory row in sync with the transcript without pulling
 * the engine in — the delivery layer and the websocket handler both call this.
 */

const FILE_TAG_RE = /^\[[^\]]{1,40}\]\s*/;

/** Turns the first user utterance into a conversation title. */
export function deriveSessionTitle(content: string): string {
  const raw = String(content || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('[附件')) // attachment-only lines
    .join(' ');
  const cleaned = raw.replace(FILE_TAG_RE, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, 40);
}

/** Bumps ordering and, for a brand-new conversation, names it. */
export async function noteSessionActivity(params: {
  sessionId: string;
  direction: 'inbound' | 'outbound';
  content?: string;
}): Promise<void> {
  const sessionId = String(params.sessionId || '').trim();
  if (!sessionId) return;
  try {
    if (params.direction === 'inbound') {
      const title = deriveSessionTitle(params.content || '');
      if (title) {
        await sessionsDB.setAutoTitleIfEmpty(sessionId, title);
        return;
      }
    }
    await sessionsDB.touchSession(sessionId);
  } catch {
    // Bookkeeping must never break message delivery.
  }
}
