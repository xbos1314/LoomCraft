import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import zlib from "node:zlib";

/**
 * Static file responses with ETag, conditional requests and pre-compression.
 *
 * Why this exists: the SPA bundle is ~822 KB uncompressed. Sending it on every
 * navigation, and re-sending it after a reload because no validator was set, was
 * the single largest cost in page load. Compression is prepared once per file
 * (12 ms brotli + 16 ms gzip for the main bundle) and reused, which also removes
 * the per-request `readFileSync` of the whole bundle from the event loop.
 *
 * `Cache-Control` is decided by the caller, because it depends on whether the
 * file name carries a content hash. See `cacheControlForWebAsset`.
 */

export type ContentEncoding = "br" | "gzip" | "identity";

export interface StaticAsset {
  buf: Buffer;
  etag: string;
  lastModified: string;
  gzip?: Buffer;
  br?: Buffer;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  asset: StaticAsset;
}

const cache = new Map<string, CacheEntry>();

/** Text-ish types where compression pays for itself. Images are already packed. */
const COMPRESSIBLE = /\.(?:js|mjs|cjs|css|json|map|svg|txt|xml|wasm|html)$/i;

/** Below this size the gzip/brotli framing overhead outweighs the saving. */
const MIN_COMPRESS_BYTES = 1024;

function buildEtag(buf: Buffer): string {
  // Content hash rather than size+mtime: a deploy that preserves timestamps
  // (`rsync -t`, `cp -p`) would otherwise keep serving the stale validator.
  return `"${crypto.createHash("sha1").update(buf).digest("base64url").slice(0, 16)}"`;
}

/**
 * Read a file once and keep its raw + compressed forms in memory.
 *
 * Re-reads only when mtime or size changes, so a rebuild during development is
 * picked up without restarting the server.
 */
export function loadStaticAsset(filePath: string, transform?: (raw: Buffer) => Buffer): StaticAsset {
  const stat = fs.statSync(filePath);
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size && !transform) {
    return hit.asset;
  }

  const raw = fs.readFileSync(filePath);
  const buf = transform ? transform(raw) : raw;
  const asset: StaticAsset = {
    buf,
    etag: buildEtag(buf),
    lastModified: new Date(stat.mtimeMs).toUTCString(),
  };
  if (!transform && COMPRESSIBLE.test(filePath) && buf.length >= MIN_COMPRESS_BYTES) {
    asset.gzip = zlib.gzipSync(buf, { level: 6 });
    // Quality 5 measures 12 ms and beats gzip -6 in size; quality 11 takes 877 ms
    // for 25 KB less, which is not worth stalling the first request for.
    asset.br = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
  }
  // A transformed asset (the SPA shell with injected keys) depends on runtime
  // state, so it must not be cached under the file path.
  if (!transform) cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, asset });
  return asset;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value.join(",");
  return value;
}

function parseAcceptEncoding(header: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!header) return out;
  for (const part of header.split(",")) {
    const [nameRaw, ...params] = part.trim().split(";");
    const name = nameRaw.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.split("=").map((s) => s.trim());
      if (key?.toLowerCase() === "q") {
        const parsed = Number.parseFloat(value ?? "");
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    out.set(name, q);
  }
  return out;
}

export function negotiateEncoding(header: string | undefined, asset: StaticAsset): ContentEncoding {
  const accepted = parseAcceptEncoding(header);
  const weight = (name: string): number => {
    const explicit = accepted.get(name);
    if (explicit !== undefined) return explicit;
    const wildcard = accepted.get("*");
    return wildcard ?? 0;
  };
  const brQ = asset.br ? weight("br") : 0;
  const gzipQ = asset.gzip ? weight("gzip") : 0;
  if (brQ > 0 && brQ >= gzipQ) return "br";
  if (gzipQ > 0) return "gzip";
  return "identity";
}

export function isNotModified(req: http.IncomingMessage, asset: StaticAsset): boolean {
  const ifNoneMatch = headerValue(req.headers["if-none-match"]);
  if (ifNoneMatch) {
    // Weak comparison is correct here: we only care whether the representation
    // is semantically the same, and we never emit weak validators ourselves.
    return ifNoneMatch.split(",").some((token) => {
      const trimmed = token.trim();
      return trimmed === asset.etag || trimmed === `W/${asset.etag}`;
    });
  }
  const ifModifiedSince = headerValue(req.headers["if-modified-since"]);
  if (ifModifiedSince) {
    const since = Date.parse(ifModifiedSince);
    if (Number.isFinite(since)) {
      // HTTP dates have second resolution, so compare truncated to seconds.
      return Math.floor(Date.parse(asset.lastModified) / 1000) * 1000 <= since;
    }
  }
  return false;
}

export interface SendAssetOptions {
  contentType: string;
  cacheControl: string;
  /** Run before hashing, e.g. injecting the SPA shell. Skips caching and compression. */
  transform?: (raw: Buffer) => Buffer;
}

/**
 * Write a static file with validators. Returns false when the file is missing,
 * leaving status-code selection to the caller.
 */
export function sendStaticAsset(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  options: SendAssetOptions,
): boolean {
  let asset: StaticAsset;
  try {
    asset = loadStaticAsset(filePath, options.transform);
  } catch {
    return false;
  }

  const encoding = negotiateEncoding(headerValue(req.headers["accept-encoding"]), asset);
  const payload = encoding === "br" ? asset.br! : encoding === "gzip" ? asset.gzip! : asset.buf;

  const validators: http.OutgoingHttpHeaders = {
    ETag: asset.etag,
    "Cache-Control": options.cacheControl,
    "Last-Modified": asset.lastModified,
  };

  if (isNotModified(req, asset)) {
    // 304 must not carry a body or a Content-Length; validators stay so the
    // client can refresh its stored metadata.
    res.writeHead(304, validators);
    res.end();
    return true;
  }

  const headers: http.OutgoingHttpHeaders = {
    ...validators,
    "Content-Type": options.contentType,
    "Content-Length": payload.length,
  };
  if (encoding !== "identity") {
    headers["Content-Encoding"] = encoding;
    // Without Vary a shared cache can hand a compressed body to a client that
    // cannot decode it.
    headers.Vary = "Accept-Encoding";
  }
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : payload);
  return true;
}

/**
 * Cache policy for the web console.
 *
 * `/assets/*` names carry a content hash from the Vite build, so the file behind
 * a URL can never change and `immutable` lets the browser skip even the
 * revalidation. `/vendor/*` files are copied verbatim without a hash, so they get
 * a short TTL and rely on the ETag to invalidate.
 */
export function cacheControlForWebAsset(relativePath: string): string {
  if (relativePath.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (relativePath.startsWith("/vendor/")) return "public, max-age=604800";
  return "public, max-age=3600";
}
