/**
 * Per-challenge server-side state, keyed by nonce.
 *
 * Two tables, both swept on insert:
 *
 * - `pending` holds challenges that have been issued but not solved yet. The
 *   answer to the puzzle lives **only** here — the token handed to the browser
 *   carries the nonce and nothing that reveals the solution. A signed token is
 *   not a confidential one: base64 is reversible, so anything placed in the
 *   payload is public.
 * - `consumed` holds challenges already solved, for as long as the token would
 *   otherwise stay valid, so a replay can be reported as such instead of
 *   looking like an unknown challenge.
 */

export interface PendingChallenge {
  /** Correct horizontal position, in percent of the track. */
  x: number;
  /** When this entry may be forgotten, in epoch milliseconds. */
  expiresAtMs: number;
  /** Wrong solutions charged against this challenge so far. */
  failures: number;
}

const consumed = new Map<string, number>();
const pending = new Map<string, PendingChallenge>();

/**
 * Ceiling on outstanding challenges. Issuing is cheap and unauthenticated, so
 * without a cap a client that requests and never submits could grow the table
 * without limit. Oldest entries go first (Map preserves insertion order).
 *
 * Kept deliberately small: the real cost of a full table is not memory (~200
 * bytes an entry) but eviction — a flood pushes out challenges that real users
 * are still solving. With the issuance rate limit in front, a normal user holds
 * one or two entries, so this is far from binding.
 */
const MAX_PENDING = 2_000;

function sweep(now: number): void {
  if (consumed.size + pending.size < 64) return;
  for (const [nonce, expiresAt] of consumed) {
    if (expiresAt <= now) consumed.delete(nonce);
  }
  for (const [nonce, entry] of pending) {
    if (entry.expiresAtMs <= now) pending.delete(nonce);
  }
}

/** Record a freshly issued challenge and the answer it should be checked against. */
export function rememberChallenge(
  nonce: string,
  x: number,
  expiresAtMs: number,
  now = Date.now(),
): void {
  sweep(now);
  pending.set(nonce, { x, expiresAtMs, failures: 0 });
  if (pending.size > MAX_PENDING) {
    for (const key of pending.keys()) {
      pending.delete(key);
      if (pending.size <= MAX_PENDING) break;
    }
  }
}

/** The pending challenge for `nonce`, or null when unknown or already expired. */
export function getChallenge(nonce: string, now = Date.now()): PendingChallenge | null {
  const entry = pending.get(nonce);
  if (!entry) return null;
  if (entry.expiresAtMs <= now) {
    pending.delete(nonce);
    return null;
  }
  return entry;
}

/** Forget a challenge — called once it has been solved. */
export function dropChallenge(nonce: string): void {
  pending.delete(nonce);
}

export function isNonceConsumed(nonce: string): boolean {
  return consumed.has(nonce);
}

/** Mark a nonce used. `expiresAtMs` is when the entry may be forgotten. */
export function consumeNonce(nonce: string, expiresAtMs: number, now = Date.now()): void {
  sweep(now);
  consumed.set(nonce, expiresAtMs);
}

/**
 * Charge one wrong solution against a challenge and report the guesses left.
 *
 * An unlimited supply of wrong answers turns the token into a free oracle: the
 * answer never leaves the server, but nothing stops a client from sweeping the
 * whole track on one challenge. Charging every failure — and spending the
 * challenge once the budget runs out — is what makes a guess cost something.
 */
export function chargeChallengeFailure(nonce: string, budget: number, now = Date.now()): number {
  const entry = pending.get(nonce);
  if (!entry) return 0;
  entry.failures += 1;
  const remaining = Math.max(0, budget - entry.failures);
  if (remaining === 0) {
    pending.delete(nonce);
    consumed.set(nonce, entry.expiresAtMs);
  }
  return remaining;
}

/** Test-only: drop replay state so cases do not leak into each other. */
export function __resetNonceStoreForTests(): void {
  consumed.clear();
  pending.clear();
}
