import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import argon2 from "argon2";

import { logger } from "../util/logger.js";
import { resolveLoomCraftDataDir } from "../config/env.js";

// ---------------------------------------------------------------------------
// Account data types
// ---------------------------------------------------------------------------

export interface ChatClawAccountData {
  username: string;
  passwordHash: string;
  accountId: string;
  createdAt: string;
  lastConnected?: string;
  avatarUrl?: string;
  agentIds?: string[];
}

// ---------------------------------------------------------------------------
// Account index (persistent list of registered account IDs)
// ---------------------------------------------------------------------------

export function resolveChatClawStateDir(): string {
  return resolveLoomCraftDataDir();
}

function resolveAccountIndexPath(): string {
  return path.join(resolveChatClawStateDir(), "accounts.json");
}

/** Returns all registered accountIds */
export function listIndexedChatClawAccountIds(): string[] {
  const filePath = resolveAccountIndexPath();
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.trim() !== "");
  } catch {
    return [];
  }
}

/** Add accountId to the persistent index */
export function registerChatClawAccountId(accountId: string): void {
  const dir = resolveChatClawStateDir();
  fs.mkdirSync(dir, { recursive: true });

  const existing = listIndexedChatClawAccountIds();
  if (existing.includes(accountId)) return;

  const updated = [...existing, accountId];
  fs.writeFileSync(resolveAccountIndexPath(), JSON.stringify(updated, null, 2), "utf-8");
}

/** Remove accountId from the persistent index */
export function unregisterChatClawAccountId(accountId: string): void {
  const existing = listIndexedChatClawAccountIds();
  const updated = existing.filter((id) => id !== accountId);
  if (updated.length !== existing.length) {
    fs.writeFileSync(resolveAccountIndexPath(), JSON.stringify(updated, null, 2), "utf-8");
  }
}

// ---------------------------------------------------------------------------
// Account store (per-account credential files)
// ---------------------------------------------------------------------------

function resolveAccountsDir(): string {
  return path.join(resolveChatClawStateDir(), "accounts");
}

function resolveAccountPath(accountId: string): string {
  return path.join(resolveAccountsDir(), `${accountId}.json`);
}

function readAccountFile(filePath: string): ChatClawAccountData | null {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf-8")) as ChatClawAccountData;
    }
  } catch {
    // ignore
  }
  return null;
}

/** Load account data by ID */
export function loadChatClawAccount(accountId: string): ChatClawAccountData | null {
  return readAccountFile(resolveAccountPath(accountId));
}

/** Generate accountId from username */
export function generateAccountIdFromUsername(username: string): string {
  const hash = crypto.createHash("sha256").update(username.toLowerCase()).digest("hex").slice(0, 16);
  return `chatclaw_${hash}`;
}

/** Hash password */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password);
}

/** Verify password */
export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return argon2.verify(passwordHash, password);
}

/**
 * A throwaway hash, generated once with the same parameters as a real password
 * hash, so a login attempt for a non-existent user costs the same as a wrong
 * password. Without it the missing-user path returns immediately while the
 * wrong-password path spends tens of milliseconds in argon2 — a timing oracle
 * that reveals which usernames exist, which no rate limit can hide.
 */
let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash(crypto.randomBytes(32).toString("hex"));
  }
  return dummyHashPromise;
}

// Warm it at load time: generating the hash on the first unknown-user attempt
// would make that one request slower than a wrong-password attempt, which is the
// same timing signal this is meant to remove.
void getDummyHash().catch(() => {
  // A failure here only costs timing uniformity, never correctness: the next
  // attempt regenerates it.
  dummyHashPromise = null;
});

/** Persist account data */
export function saveChatClawAccount(data: ChatClawAccountData): void {
  const dir = resolveAccountsDir();
  fs.mkdirSync(dir, { recursive: true });

  const normalizedData: ChatClawAccountData = {
    ...data,
    agentIds: Array.isArray(data.agentIds)
      ? Array.from(new Set(data.agentIds.map((id) => id.trim()).filter((id) => id.length > 0)))
      : undefined,
  };

  const filePath = resolveAccountPath(normalizedData.accountId);
  fs.writeFileSync(filePath, JSON.stringify(normalizedData, null, 2), "utf-8");
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // best-effort
  }
}

/** Remove all files associated with an account */
export function clearChatClawAccount(accountId: string): void {
  const dir = resolveAccountsDir();
  try {
    fs.unlinkSync(path.join(dir, `${accountId}.json`));
  } catch {
    // ignore if not found
  }
}

/** Update account avatar */
export function updateChatClawAccountAvatar(accountId: string, avatarUrl: string): ChatClawAccountData | null {
  const account = loadChatClawAccount(accountId);
  if (!account) {
    return null;
  }

  account.avatarUrl = avatarUrl;
  saveChatClawAccount(account);
  logger.info(`Updated avatar for account ${accountId}: ${avatarUrl}`);
  return account;
}

/** Find account by username */
export function findAccountByUsername(username: string): ChatClawAccountData | null {
  const accountId = generateAccountIdFromUsername(username);
  return loadChatClawAccount(accountId);
}

/** Create new account */
export async function createAccount(username: string, password: string): Promise<ChatClawAccountData> {
  const accountId = generateAccountIdFromUsername(username);
  const passwordHash = await hashPassword(password);

  const newAccount: ChatClawAccountData = {
    username,
    passwordHash,
    accountId,
    createdAt: new Date().toISOString(),
    lastConnected: new Date().toISOString(),
  };

  saveChatClawAccount(newAccount);
  registerChatClawAccountId(accountId);

  logger.info(`Created new chatclaw account: ${accountId} (username: ${username})`);
  return newAccount;
}

/** Authenticate user */
export async function authenticateUser(username: string, password: string): Promise<ChatClawAccountData | null> {
  const account = findAccountByUsername(username);

  if (!account) {
    // Burn the same argon2 cost as a real check before reporting failure, so
    // response timing does not distinguish "no such user" from "wrong password".
    await verifyPassword(password, await getDummyHash());
    return null;
  }

  if (!(await verifyPassword(password, account.passwordHash))) {
    return null;
  }

  // Update last connected time
  account.lastConnected = new Date().toISOString();
  saveChatClawAccount(account);

  return account;
}

/** Reset account password by username */
export async function resetAccountPassword(username: string, newPassword: string): Promise<ChatClawAccountData | null> {
  const account = findAccountByUsername(username);
  if (!account) {
    return null;
  }

  account.passwordHash = await hashPassword(newPassword);
  account.lastConnected = new Date().toISOString();
  saveChatClawAccount(account);
  logger.info(`Reset password for chatclaw account: ${account.accountId} (username: ${username})`);
  return account;
}

export function listAllowedAgentIds(accountId: string): string[] {
  const account = loadChatClawAccount(accountId);
  if (!Array.isArray(account?.agentIds)) {
    return [];
  }
  return account.agentIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
}

export function canAccountAccessAgent(accountId: string, agentId: string): boolean {
  const allowedAgentIds = listAllowedAgentIds(accountId);
  if (allowedAgentIds.length === 0) {
    return true;
  }
  return allowedAgentIds.includes(agentId);
}

export function setAllowedAgentIds(accountId: string, agentIds: string[]): ChatClawAccountData | null {
  const account = loadChatClawAccount(accountId);
  if (!account) {
    return null;
  }

  account.agentIds = agentIds;
  saveChatClawAccount(account);
  return loadChatClawAccount(accountId);
}

export function clearAllowedAgentIds(accountId: string): ChatClawAccountData | null {
  const account = loadChatClawAccount(accountId);
  if (!account) {
    return null;
  }

  delete account.agentIds;
  saveChatClawAccount(account);
  return loadChatClawAccount(accountId);
}

// ---------------------------------------------------------------------------
// Account id normalisation (inlined — no host SDK dependency)
// ---------------------------------------------------------------------------

/** Lowercase, strip unsupported characters and keep `chatclaw_<slug>` stable. */
export function normalizeAccountId(raw: string): string {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return "";
  return value.replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
}
