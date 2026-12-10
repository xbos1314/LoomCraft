import fs from 'node:fs/promises';
import path from 'node:path';

import * as platformDB from '../db/platform.js';
import * as sessionsDB from '../db/sessions.js';
import * as messageDB from '../db/message.js';
import { resolveLoomCraftDataDir } from '../config/env.js';
import { logger } from '../util/logger.js';
import { getSessionStore } from '../engine/session/session-store.js';
import { syncAgentSessions } from './session-service.js';

/**
 * One-shot, idempotent upgrade to session-aware storage.
 *
 * Before this feature an agent had exactly one implicit conversation
 * (`meta.activeSessionId`) and `messages` rows carried no session. Migration:
 *
 *  1. adopt every journal on disk into `sessions.db` (title from the first user
 *     utterance, createdAt from the first event) — nothing is renamed or merged;
 *  2. attach the pre-session transcript rows to the agent's active journal, so
 *     the history a user already sees lands in the conversation they'll open.
 */

const SESSION_FILE_SUFFIX = '.v1.jsonl';

function safeSegment(value: string): string {
  return String(value || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

export interface SessionMigrationReport {
  adopted: number;
  backfilled: number;
  owners: number;
  /** Empty journals left behind by the old `/new` handling that were removed. */
  pruned: number;
}

export async function migrateSessions(): Promise<SessionMigrationReport> {
  const report: SessionMigrationReport = { adopted: 0, backfilled: 0, owners: 0, pruned: 0 };
  const store = getSessionStore();

  const accounts = new Set<string>();
  try {
    for (const profile of await platformDB.listUserProfiles()) {
      if (profile.accountId) accounts.add(String(profile.accountId));
    }
  } catch (err) {
    logger.warn(`Session migration: account list unavailable (${String(err)})`);
  }

  // Owner pairs still holding pre-session rows (also covers deleted accounts).
  const unassigned = await messageDB.listUnassignedSessionOwners();
  for (const owner of unassigned) {
    if (owner.accountId) accounts.add(owner.accountId);
  }

  // ---- 1) Adopt journals written before the catalog existed ----
  const sessionsRoot = path.join(resolveLoomCraftDataDir(), 'sessions');
  let accountDirs: string[] = [];
  try {
    accountDirs = await fs.readdir(sessionsRoot);
  } catch {
    accountDirs = [];
  }

  for (const dirName of accountDirs) {
    const accountId =
      [...accounts].find((candidate) => candidate === dirName) ||
      [...accounts].find((candidate) => safeSegment(candidate) === dirName) ||
      '';
    if (!accountId) continue; // unknown account: never adopt orphaned data

    let agentDirs: string[] = [];
    try {
      agentDirs = await fs.readdir(path.join(sessionsRoot, dirName));
    } catch {
      continue;
    }
    for (const agentDir of agentDirs) {
      const agentId = agentDir; // safeSegment is identity for agent slugs
      const agentPath = path.join(sessionsRoot, dirName, agentDir);
      let entries: string[] = [];
      try {
        entries = await fs.readdir(agentPath);
      } catch {
        continue;
      }
      if (!entries.some((name) => name.endsWith(SESSION_FILE_SUFFIX))) continue;

      // Drop empty journals first: they must not be adopted or counted.
      report.pruned += await pruneEmptyJournals(store, accountId, agentId, entries);

      const before = await sessionsDB.countSessions({ accountId, agentId, status: 'all' });
      await syncAgentSessions(accountId, agentId);
      const after = await sessionsDB.countSessions({ accountId, agentId, status: 'all' });
      report.adopted += Math.max(0, after - before);
    }
  }

  // ---- 2) Attach legacy transcript rows to the active conversation ----
  for (const owner of unassigned) {
    report.owners += 1;
    try {
      const meta = await store.readMeta(owner.accountId, owner.agentId);
      const cacheMatch = await sessionsDB.getSessionForOwner(meta.activeSessionId, owner.accountId, owner.agentId);
      let targetId = cacheMatch?.id || '';
      if (!targetId) {
        const latest = await sessionsDB.getLatestActiveSession(owner.accountId, owner.agentId);
        targetId = latest?.id || '';
      }
      if (!targetId) {
        // No journal at all: synthesize one from the transcript.
        const first = await messageDB.getFirstInboundMessage(owner.accountId, owner.agentId);
        const sessionId = await store.createSession(owner.accountId, owner.agentId);
        await sessionsDB.ensureSessionRecord({
          id: sessionId,
          accountId: owner.accountId,
          agentId: owner.agentId,
          title: first ? String(first.content || '').replace(/\s+/g, ' ').trim().slice(0, 40) : '',
          createdAt: first?.createdAt,
        });
        targetId = sessionId;
      }
      const changed = await messageDB.backfillMessagesSession(owner.accountId, owner.agentId, targetId);
      report.backfilled += changed;
      if (changed > 0) {
        await sessionsDB.touchSession(targetId);
      }
    } catch (err) {
      logger.warn(
        `Session migration: backfill failed for ${owner.accountId}/${owner.agentId} (${String(err)})`,
      );
    }
  }

  if (report.adopted || report.backfilled || report.pruned) {
    logger.info(
      `Session migration: adopted ${report.adopted} journal(s), attached ${report.backfilled} message row(s) across ${report.owners} owner(s), pruned ${report.pruned} empty journal(s)`,
    );
  }
  return report;
}

/**
 * Removes journals that never received a single event beyond `session_start`.
 *
 * Older builds called `ensureSession()` before minting the real id, so every
 * agent accumulated an empty journal (one per `/new`). They carry no content and
 * have no catalog row, yet `syncAgentSessions` used to surface them as blank
 * conversations. A journal that already has a catalog row is never touched — the
 * user may deliberately have an empty conversation open.
 */
async function pruneEmptyJournals(
  store: ReturnType<typeof getSessionStore>,
  accountId: string,
  agentId: string,
  entries: string[],
): Promise<number> {
  const sessionIds = entries
    .filter((name) => name.endsWith(SESSION_FILE_SUFFIX))
    .map((name) => name.slice(0, -SESSION_FILE_SUFFIX.length));

  const empty: string[] = [];
  for (const sessionId of sessionIds) {
    if (await sessionsDB.getSessionById(sessionId)) continue;
    const header = await store.readSessionHeader(accountId, agentId, sessionId);
    if (header.exists && !header.hasContent) empty.push(sessionId);
  }
  if (empty.length === 0) return 0;

  for (const sessionId of empty) {
    try {
      await fs.rm(store.journalPath(accountId, agentId, sessionId), { force: true });
    } catch (err) {
      logger.warn(`Session migration: could not prune ${accountId}/${agentId}/${sessionId} (${String(err)})`);
    }
  }

  // `meta.activeSessionId` may point at one of them; repoint to a surviving
  // journal so legacy clients keep landing in a real conversation.
  const meta = await store.readMeta(accountId, agentId);
  if (empty.includes(meta.activeSessionId)) {
    const survivors = sessionIds.filter((id) => !empty.includes(id));
    if (survivors.length > 0) {
      await store.ensureSession(accountId, agentId, survivors[survivors.length - 1]);
    }
  }
  return empty.length;
}
