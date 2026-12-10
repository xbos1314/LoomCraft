import net from "node:net";

/**
 * IP address parsing, used to normalise client addresses before they become
 * throttle map keys.
 *
 * Addresses are folded into a BigInt so IPv4 and IPv6 share one shape. IPv4
 * mapped IPv6 (`::ffff:127.0.0.1`) is normalised down to IPv4: a dual-stack
 * listener reports peers that way, and without folding, one client would end up
 * in two different throttle buckets.
 */

export interface ParsedIp {
  family: 4 | 6;
  value: bigint;
}

function ipv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function ipv6ToBigInt(input: string): bigint | null {
  let ip = input.trim();
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (!ip) return null;

  // Fold a trailing dotted-quad into two hex groups so the rest of the parser
  // only ever deals with 16-bit groups.
  if (ip.includes(".")) {
    const lastColon = ip.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = ipv4ToBigInt(ip.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = (v4 >> 16n).toString(16);
    const lo = (v4 & 0xffffn).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parseGroups = (part: string): string[] | null => {
    if (part === "") return [];
    const groups = part.split(":");
    for (const group of groups) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    }
    return groups;
  };

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  let groups: string[];
  if (halves.length === 2) {
    const head = parseGroups(halves[0]!);
    const tail = parseGroups(halves[1]!);
    if (!head || !tail) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  } else {
    const all = parseGroups(ip);
    if (!all || all.length !== 8) return null;
    groups = all;
  }

  let value = 0n;
  for (const group of groups) value = (value << 16n) | BigInt(parseInt(group, 16));
  return value;
}

/** Parse an address, normalising IPv4-mapped IPv6 to plain IPv4. */
export function parseIp(input: string): ParsedIp | null {
  if (typeof input !== "string") return null;
  let ip = input.trim();
  if (!ip) return null;
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);

  const family = net.isIP(ip);
  if (family === 4) {
    const value = ipv4ToBigInt(ip);
    return value === null ? null : { family: 4, value };
  }
  if (family === 6) {
    const value = ipv6ToBigInt(ip);
    if (value === null) return null;
    // ::ffff:a.b.c.d lives in the v4-mapped block; treat it as IPv4.
    if (value >> 32n === 0xffffn) return { family: 4, value: value & 0xffffffffn };
    return { family: 6, value };
  }
  return null;
}
