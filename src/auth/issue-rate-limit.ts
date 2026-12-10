import { getLoginCaptchaIssuePerMinute } from "../config/env.js";

/**
 * Issuance rate limit for `GET /auth/captcha`.
 *
 * This is hygiene, not a defence. Minting a challenge costs ~0.03 ms and ~3.9 kB
 * (measured), so a single client cannot meaningfully burn CPU here — Node's HTTP
 * layer saturates long before the renderer does. What the limit does buy:
 *
 * - bounds how fast one client can churn the `pending` table, where flooding it
 *   evicts other users' challenges and makes them see "verification expired";
 * - bounds the bandwidth and log volume of an unauthenticated endpoint that
 *   returns a multi-kilobyte body per request.
 *
 * Token bucket rather than a fixed window: a user who fails a few logins
 * re-fetches in quick bursts, which a window either over-limits or lets through
 * at twice the intended rate across its seam. Capacity and refill are the same
 * number, so `30/min` means "30 at once, then one every two seconds" and there
 * is no separate burst parameter to explain.
 */

interface Bucket {
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 20_000;

function capacity(): number {
  return getLoginCaptchaIssuePerMinute();
}

function refill(bucket: Bucket, now: number, limit: number): void {
  const elapsed = Math.max(0, now - bucket.updatedAt);
  bucket.tokens = Math.min(limit, bucket.tokens + elapsed * (limit / 60_000));
  bucket.updatedAt = now;
}

function sweep(now: number, limit: number): void {
  if (buckets.size < MAX_BUCKETS / 2) return;
  // A bucket that has refilled to capacity is indistinguishable from one that
  // was never seen, so dropping it loses nothing.
  for (const [key, bucket] of buckets) {
    refill(bucket, now, limit);
    if (bucket.tokens >= limit) buckets.delete(key);
  }
}

export interface IssueGate {
  ok: boolean;
  /** Milliseconds until at least one token is available. */
  retryAfterMs: number;
}

/**
 * Take one token for `key`, or report how long to wait.
 *
 * A limit of 0 disables the limiter entirely, which is what an operator wants
 * when something in front already handles rate limiting.
 *
 * `limitOverride` exists for buckets with a different budget on the same map —
 * notably `POST /auth`, where every attempt costs one RSA private-key operation
 * and therefore needs a ceiling of its own. Keys must stay disjoint between
 * budgets (they are prefixed by the caller), because the bucket's capacity is
 * read at call time.
 */
export function takeIssueToken(key: string, now = Date.now(), limitOverride?: number): IssueGate {
  const limit = limitOverride ?? capacity();
  if (limit <= 0) return { ok: true, retryAfterMs: 0 };

  sweep(now, limit);

  const bucket = buckets.get(key) ?? { tokens: limit, updatedAt: now };
  refill(bucket, now, limit);

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    buckets.set(key, bucket);
    return { ok: true, retryAfterMs: 0 };
  }

  buckets.set(key, bucket);
  return { ok: false, retryAfterMs: Math.ceil((1 - bucket.tokens) / (limit / 60_000)) };
}

/** Test-only. */
export function __resetIssueLimitForTests(): void {
  buckets.clear();
}
