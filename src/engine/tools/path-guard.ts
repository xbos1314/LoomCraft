import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Path sandbox primitives (doc 04 §2.2 PathSandboxGate).
 *
 * Everything the agent can read/write goes through here: lexical normalisation
 * rejects `..` escapes, and `realpath` resolution blocks symlink escapes into the
 * host filesystem (e.g. a project symlink pointing at `~/.loomcraft/.env`).
 */

export class PathSandboxError extends Error {
  readonly code = 'PATH_DENIED';
  constructor(message: string) {
    super(message);
    this.name = 'PathSandboxError';
  }
}

export interface AssertPathOptions {
  /** Allow the leaf to not exist yet (write/create operations). */
  allowMissingLeaf?: boolean;
}

function normalizeRoots(allowedRoots: readonly string[]): string[] {
  return allowedRoots
    .filter((root) => Boolean(root && root.trim()))
    .map((root) => path.resolve(root));
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function realpathOfNearest(p: string): string {
  let current = path.resolve(p);
  const suffix: string[] = [];
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = fs.realpathSync(current);
      return suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return suffix.length > 0 ? path.join(current, ...suffix.reverse()) : current;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
  return path.resolve(p);
}

export function assertPathWithin(
  targetPath: string,
  allowedRoots: readonly string[],
  options: AssertPathOptions = {},
): string {
  const raw = String(targetPath ?? '');
  if (!raw.trim()) throw new PathSandboxError('路径不能为空');
  if (raw.includes('\0')) throw new PathSandboxError('路径包含非法空字节');
  if (raw.includes('..')) throw new PathSandboxError('路径包含非法上跳（..）');

  const roots = normalizeRoots(allowedRoots);
  if (roots.length === 0) throw new PathSandboxError('未配置允许访问的根目录');

  const absolute = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(roots[0], raw);
  const lexicalOk = roots.some((root) => isInside(root, absolute));
  if (!lexicalOk) {
    throw new PathSandboxError(`路径越界：${raw}`);
  }

  if (!options.allowMissingLeaf && !fs.existsSync(absolute)) {
    throw new PathSandboxError(`路径不存在：${raw}`);
  }

  const realTarget = realpathOfNearest(absolute);
  const realRoots = roots.map((root) => {
    try {
      return fs.realpathSync(root);
    } catch {
      return root;
    }
  });
  if (!realRoots.some((root) => isInside(root, realTarget))) {
    throw new PathSandboxError(`路径越界（软链逃逸）：${raw}`);
  }

  return absolute;
}

const PRIVATE_IPV4_PATTERNS = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

export function isPrivateHost(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  if (/^::ffff:/i.test(host)) return isPrivateHost(host.replace(/^::ffff:/i, ''));
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return PRIVATE_IPV4_PATTERNS.some((pattern) => pattern.test(host));
  }
  return false;
}

/**
 * SSRF guard for `web_fetch`: only http(s), no credentials in the URL, no
 * private/loopback/link-local targets.
 */
export function assertPublicHttpUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new PathSandboxError('非法的 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PathSandboxError(`不支持的协议：${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new PathSandboxError('URL 不允许携带认证信息');
  }
  if (isPrivateHost(url.hostname)) {
    throw new PathSandboxError(`禁止访问内网地址：${url.hostname}`);
  }
  return url;
}

/**
 * Async DNS-aware SSRF guard: resolves A/AAAA records and rejects any domain
 * pointing to private/loopback/link-local addresses (blocks DNS rebinding / nip.io).
 */
export async function assertPublicHttpUrlResolved(rawUrl: string): Promise<URL> {
  const url = assertPublicHttpUrl(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Numeric IP literals were already validated synchronously by assertPublicHttpUrl.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    return url;
  }
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new PathSandboxError(`域名解析失败：${host}`);
  }
  if (!records || records.length === 0) {
    throw new PathSandboxError(`域名未返回有效地址：${host}`);
  }
  for (const record of records) {
    if (isPrivateHost(record.address)) {
      throw new PathSandboxError(`禁止访问解析到内网地址的域名：${host} (${record.address})`);
    }
  }
  return url;
}
