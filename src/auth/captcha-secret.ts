import crypto from "node:crypto";
import { loadLoomCraftEnv } from "../config/env.js";

loadLoomCraftEnv();

/**
 * HMAC secret for login-captcha tokens.
 *
 * Derived from the deployment's token secret via HKDF, so rotating
 * `LOOMCRAFT_TOKEN_SECRET` also invalidates outstanding challenges — which is
 * the desired behaviour after a credential leak.
 */

const HKDF_SALT = "loomcraft/login-captcha/v1";
const HKDF_INFO = "login-captcha-hmac-secret";

let cached: string | null = null;

export function getCaptchaSecret(): string {
  if (cached) return cached;

  const tokenSecret =
    process.env.LOOMCRAFT_TOKEN_SECRET?.trim() || process.env.CHATCLAW_TOKEN_SECRET?.trim();

  if (!tokenSecret) {
    // No configured secret: fall back to a per-process random value. Challenges
    // issued before a restart then stop verifying, which is acceptable because
    // they only live for a few minutes.
    cached = crypto.randomBytes(32).toString("hex");
    return cached;
  }

  cached = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(tokenSecret, "utf8"),
      Buffer.from(HKDF_SALT, "utf8"),
      Buffer.from(HKDF_INFO, "utf8"),
      32,
    ),
  ).toString("hex");
  return cached;
}

/** Test-only: forget the cached derivation so env changes take effect. */
export function __resetCaptchaSecretForTests(): void {
  cached = null;
}

/** Constant-time comparison of two hex/base64 strings of arbitrary length. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
