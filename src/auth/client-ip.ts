import { parseIp } from "./ip.js";

/**
 * Resolve the client address used for login throttling.
 *
 * Behind a proxy the socket peer is the proxy itself, so every public client
 * would share one throttle bucket. The forwarded headers fix that, but only if
 * they cannot be chosen by the caller:
 *
 * - `X-Real-IP` is written with `proxy_set_header`, which *overwrites* whatever
 *   the client sent. It is the trustworthy one, so it wins.
 * - `X-Forwarded-For` is append-only under the common
 *   `$proxy_add_x_forwarded_for` setting, so the **left-most** entry is
 *   client-supplied. The right-most entry is the peer the proxy itself saw.
 *
 * Anything that does not parse as an IP is rejected rather than used as a map
 * key: a garbage header must not become a free, unbounded throttle bucket.
 */

export interface ClientIpInput {
  /** `req.socket.remoteAddress` — always present, always the real peer. */
  socketIp: string;
  realIp?: string | string[];
  forwardedFor?: string | string[];
  trustProxy: boolean;
}

function firstValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Return a canonical form, or null when the input is not an IP address. */
export function normalizeClientIp(raw: string): string | null {
  const trimmed = raw.trim();
  // Also caps the length of a hostile header before it becomes a map key.
  if (!trimmed || trimmed.length > 64) return null;
  const parsed = parseIp(trimmed);
  if (!parsed) return null;

  if (parsed.family === 4) {
    const value = parsed.value;
    return [24n, 16n, 8n, 0n].map((shift) => Number((value >> shift) & 0xffn)).join(".");
  }
  // Keep the textual form, minus any zone id, in a stable case.
  return trimmed.split("%")[0]!.toLowerCase();
}

export function resolveClientIp(input: ClientIpInput): string {
  const socketIp = input.socketIp || "unknown";
  if (!input.trustProxy) return socketIp;

  const realIp = firstValue(input.realIp);
  if (realIp) {
    const normalized = normalizeClientIp(realIp);
    if (normalized) return normalized;
  }

  const forwardedFor = firstValue(input.forwardedFor);
  if (forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((hop) => hop.trim())
      .filter(Boolean);
    const rightmost = hops[hops.length - 1];
    if (rightmost) {
      const normalized = normalizeClientIp(rightmost);
      if (normalized) return normalized;
    }
  }

  // Header missing or malformed: the socket peer is still a real address, and
  // falling back to it keeps the throttle working (just coarser).
  return socketIp;
}
