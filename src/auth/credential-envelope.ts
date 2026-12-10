import { consumeNonce, isNonceConsumed } from "./nonce-store.js";
import { decryptCredential, findCredentialKey } from "./credential-key.js";

/**
 * Opens the credential envelope carried by `POST /auth`.
 *
 * The wire shape is `{ kid, credential }`, where `credential` is the base64url
 * RSA-OAEP ciphertext of:
 *
 * ```json
 * { "v": 1, "u": "<username>", "p": "<password>", "ts": 1733900000000, "n": "<nonce>" }
 * ```
 *
 * `ts` and `n` are not decoration. RSA-OAEP is randomised, so the ciphertext
 * cannot be compared for equality, but it can be **replayed verbatim**. Without
 * a freshness check, one captured login is a permanent skeleton key for that
 * account, independent of the password ever changing. The timestamp bounds the
 * window; the nonce makes each envelope usable exactly once inside it.
 *
 * `v` exists so a future format (for example a hybrid AES-GCM body) can ship
 * without guessing what an old client sent.
 */

export const ENVELOPE_VERSION = 1;

/** How far `ts` may drift from server time before the envelope is stale. */
export const ENVELOPE_MAX_AGE_MS = 60_000;

/** How long a spent nonce is remembered — comfortably longer than the window. */
export const ENVELOPE_NONCE_TTL_MS = 120_000;

const MAX_KID_LENGTH = 128;
const MAX_CREDENTIAL_LENGTH = 4096;
const MAX_USERNAME_LENGTH = 320;
const MAX_PASSWORD_LENGTH = 1024;
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export type EnvelopeFailure =
  | "missing"
  | "malformed"
  | "unknown_kid"
  | "decrypt_failed"
  | "stale_timestamp"
  | "replayed";

export type EnvelopeResult =
  | { ok: true; username: string; password: string; kid: string }
  | { ok: false; reason: EnvelopeFailure };

function fail(reason: EnvelopeFailure): EnvelopeResult {
  return { ok: false, reason };
}

export interface EnvelopeInput {
  kid?: unknown;
  credential?: unknown;
}

export function openCredentialEnvelope(input: EnvelopeInput, now = Date.now()): EnvelopeResult {
  const { kid, credential } = input;

  if (typeof kid !== "string" || typeof credential !== "string") return fail("missing");
  if (!kid || kid.length > MAX_KID_LENGTH) return fail("malformed");
  if (!credential || credential.length > MAX_CREDENTIAL_LENGTH) return fail("malformed");
  if (!BASE64URL.test(credential)) return fail("malformed");

  const key = findCredentialKey(kid);
  if (!key) return fail("unknown_kid");

  let plaintext: Buffer;
  try {
    plaintext = decryptCredential(key, Buffer.from(credential, "base64url"));
  } catch {
    // A wrong key, a corrupted body and a deliberately malformed ciphertext are
    // indistinguishable to the caller on purpose: the response says nothing
    // about which of those happened.
    return fail("decrypt_failed");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(plaintext.toString("utf8"));
  } catch {
    return fail("malformed");
  }
  if (!payload || typeof payload !== "object") return fail("malformed");

  const body = payload as Record<string, unknown>;
  if (body.v !== ENVELOPE_VERSION) return fail("malformed");

  const username = typeof body.u === "string" ? body.u.trim() : "";
  const password = typeof body.p === "string" ? body.p : "";
  if (!username || username.length > MAX_USERNAME_LENGTH) return fail("malformed");
  if (!password || password.length > MAX_PASSWORD_LENGTH) return fail("malformed");

  const ts = typeof body.ts === "number" ? body.ts : NaN;
  if (!Number.isFinite(ts)) return fail("malformed");
  if (Math.abs(now - ts) > ENVELOPE_MAX_AGE_MS) return fail("stale_timestamp");

  const nonce = typeof body.n === "string" ? body.n : "";
  if (!nonce || nonce.length > 64) return fail("malformed");
  if (isNonceConsumed(nonce)) return fail("replayed");

  // Spent only once everything above passed, so a bad timestamp does not burn a
  // nonce that a well-formed retry could still use.
  consumeNonce(nonce, now + ENVELOPE_NONCE_TTL_MS, now);

  return { ok: true, username, password, kid };
}

/** Message shown to the client for each failure. Deliberately uniform. */
export function envelopeFailureMessage(reason: EnvelopeFailure): string {
  switch (reason) {
    case "unknown_kid":
      return "登录凭证已过期，请刷新页面后重试";
    case "stale_timestamp":
      return "登录请求已超时，请检查设备时间后重试";
    case "replayed":
      return "该登录请求已使用过，请重新提交";
    default:
      return "登录凭证无效，请刷新页面后重试";
  }
}
