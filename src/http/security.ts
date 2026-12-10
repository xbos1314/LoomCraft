import type { IncomingMessage, ServerResponse } from "node:http";

import { isHttpsRequired, isTrustProxyEnabled } from "../config/env.js";

/**
 * Transport-level decisions: is this request already confidential, and what
 * must the response say about it.
 *
 * Everything here reads the **socket peer**, not the throttle's client IP. The
 * distinction matters: behind a proxy, `X-Real-IP` is the real client and would
 * make every remote caller look local, while a forged header would let anyone
 * claim loopback and skip the HTTPS requirement.
 */

/** Loopback in all the spellings Node reports: `127.0.0.1`, `::1`, `::ffff:127.0.0.1`. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const value = address.toLowerCase();
  if (value === "::1" || value === "localhost") return true;
  const ipv4 = value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ipv4);
}

/**
 * True when TLS actually terminated for this request — here or at a proxy we
 * trust.
 *
 * Deliberately narrower than `isSecureRequest`: loopback does not count. A
 * cookie marked `Secure` on plain `http://localhost` is accepted by Chrome but
 * not uniformly by every browser, and there is no transport to protect, so the
 * flag would only ever cost something.
 *
 * `X-Forwarded-Proto` is honoured only with `LOOMCRAFT_TRUST_PROXY=1`. Forging
 * it without that flag buys nothing anyway — the caller would still have to
 * produce an envelope this server can open.
 */
export function isTransportSecure(req: IncomingMessage): boolean {
  const socket = req.socket as { encrypted?: boolean } | undefined;
  if (socket?.encrypted) return true;
  if (isTrustProxyEnabled()) {
    const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (proto === "https") return true;
  }
  return false;
}

/**
 * True when this request is confidential enough to run the credential envelope:
 * real TLS, or the same machine (where there is no network to sniff).
 */
export function isSecureRequest(req: IncomingMessage): boolean {
  return isTransportSecure(req) || isLoopbackAddress(req.socket?.remoteAddress);
}

/**
 * Whether a login over this connection must be refused for lack of TLS.
 *
 * Loopback is exempt: local development runs on plain HTTP and there is no
 * network to protect.
 */
export function isPlaintextLoginRejected(req: IncomingMessage): boolean {
  if (!isHttpsRequired()) return false;
  if (isLoopbackAddress(req.socket?.remoteAddress)) return false;
  return !isTransportSecure(req);
}

/**
 * Headers that are safe to set on every response.
 *
 * HSTS is only meaningful over TLS and is skipped on loopback so a developer's
 * browser is never pinned to a scheme the dev server does not serve.
 * `includeSubDomains` is deliberately omitted: this runs on self-hosted domains
 * where sibling hosts are not ours to pin.
 *
 * CSP is not set here. It needs `style-src 'unsafe-inline'` for Vue's runtime
 * style injection and would need `script-src 'unsafe-inline'` under Vite's dev
 * server, so it belongs in its own change with a report-only soak first.
 */
export function applySecurityHeaders(res: ServerResponse, req: IncomingMessage): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (isTransportSecure(req)) {
    res.setHeader("Strict-Transport-Security", "max-age=15552000");
  }
}

/**
 * The session cookie.
 *
 * `Secure` follows the request rather than the environment: a deployment can be
 * reached over both schemes during a migration, and a cookie minted on plain
 * HTTP must not be marked `Secure` or the browser drops it, while one minted
 * over TLS must be, or it leaks through any later plaintext request.
 */
export function buildAuthCookie(token: string, secure: boolean, maxAgeSeconds = 604800): string {
  const parts = [
    `loomcraft_auth_token=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearedAuthCookie(secure: boolean): string {
  const parts = ["loomcraft_auth_token=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
