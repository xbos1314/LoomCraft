import { getLoginLockMs, getLoginMaxFails, getLoginMaxFailsPerIp } from "../config/env.js";

/**
 * Consecutive-failure throttle for `POST /auth`.
 *
 * A captcha only proves the request came from a browser; it does not stop a
 * client that keeps trying passwords. This counter is what actually caps
 * credential stuffing, so the two belong together.
 *
 * Counters are in-process. A restart clears them, which is an acceptable
 * trade-off: the platform is single-node by design and the lock window is short.
 */

interface Bucket {
  fails: number;
  lockedUntil: number;
  lastAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 20_000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;
/** Forgetting an idle bucket is safe: it has no active lock. */
const IDLE_EXPIRY_MS = 24 * 60 * 60 * 1000;

export interface ThrottleState {
  locked: boolean;
  retryAfterMs: number;
}

export interface FailureResult extends ThrottleState {
  /** Attempts left before the first lock; 0 once locked. */
  remaining: number;
}

function sweep(now: number): void {
  if (buckets.size < MAX_BUCKETS / 2) return;
  for (const [key, bucket] of buckets) {
    if (bucket.lockedUntil <= now && now - bucket.lastAt > IDLE_EXPIRY_MS) {
      buckets.delete(key);
    }
  }
}

function lockDurationFor(fails: number, maxFails: number): number {
  const overage = Math.max(0, fails - maxFails);
  // First lock is the configured window; each further failure doubles it.
  return Math.min(getLoginLockMs() * 2 ** Math.min(overage, 10), MAX_LOCK_MS);
}

/**
 * Failure budget for one key.
 *
 * The `ip:` key counts every username seen from that address, so it is given
 * more room than the `pair:` key: five typo'd passwords at one desk must not
 * take a whole office offline. An address that sprays many accounts still trips
 * the shared key, which is exactly what it is there for.
 */
function maxFailsForKey(key: string): number {
  return key.startsWith("ip:") ? getLoginMaxFailsPerIp() : getLoginMaxFails();
}

/**
 * Idle window after which the failure count starts over.
 *
 * Without this, `fails` only ever grows: a locked client cannot reach the
 * counter (the pre-check returns 429 first), so the streak never breaks and the
 * duration ratchets up to 24h forever. One extra failure per day would then keep
 * the platform locked permanently.
 *
 * It must be **longer** than a single lock, or escalation becomes unreachable:
 * the moment the lock lifts, `now - lastAt` would already equal the lock length
 * and the counter would reset to zero every time. With the default 15-minute
 * lock this window is one hour, so an attacker who resumes right after each
 * unlock still accumulates failures and climbs the ladder, while someone who
 * mistyped earlier in the day is not punished.
 */
function decayWindowMs(): number {
  return Math.max(getLoginLockMs() * 2, 60 * 60 * 1000);
}

export function getLoginThrottle(keys: string[], now = Date.now()): ThrottleState {
  let retryAfterMs = 0;
  for (const key of keys) {
    const bucket = buckets.get(key);
    if (bucket && bucket.lockedUntil > now) {
      retryAfterMs = Math.max(retryAfterMs, bucket.lockedUntil - now);
    }
  }
  return { locked: retryAfterMs > 0, retryAfterMs };
}

export function recordLoginFailure(keys: string[], now = Date.now()): FailureResult {
  sweep(now);
  const decayMs = decayWindowMs();
  let retryAfterMs = 0;
  let remaining = Number.POSITIVE_INFINITY;

  for (const key of keys) {
    const maxFails = maxFailsForKey(key);
    const bucket = buckets.get(key) ?? { fails: 0, lockedUntil: 0, lastAt: now };
    // Quiet for a full window: treat this as a new streak. A bucket that is
    // still locked has a recent `lastAt`, so it never resets mid-lock.
    if (now - bucket.lastAt >= decayMs && bucket.lockedUntil <= now) {
      bucket.fails = 0;
      bucket.lockedUntil = 0;
    }
    bucket.fails += 1;
    bucket.lastAt = now;
    if (bucket.fails >= maxFails) {
      bucket.lockedUntil = now + lockDurationFor(bucket.fails, maxFails);
    }
    buckets.set(key, bucket);
    // Report the tightest budget of the two: that is the one that will lock
    // this client first.
    remaining = Math.min(remaining, Math.max(0, maxFails - bucket.fails));
    if (bucket.lockedUntil > now) {
      retryAfterMs = Math.max(retryAfterMs, bucket.lockedUntil - now);
    }
  }

  return {
    locked: retryAfterMs > 0,
    retryAfterMs,
    remaining: Number.isFinite(remaining) ? remaining : 0,
  };
}

export function clearLoginFailures(keys: string[]): void {
  for (const key of keys) buckets.delete(key);
}

/** Test-only. */
export function __resetLoginThrottleForTests(): void {
  buckets.clear();
}
