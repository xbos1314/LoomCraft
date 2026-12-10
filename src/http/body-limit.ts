import type { IncomingMessage } from "node:http";

import { HttpError } from "./http-error.js";

/**
 * Caps for request bodies.
 *
 * Every handler used to concatenate chunks without a ceiling, so a single
 * request could grow the heap until the process died. The limits are per
 * purpose rather than global because the upload paths legitimately carry
 * megabytes: a 20 MiB file arrives as base64 inside JSON, which is ~27 MiB of
 * text.
 */

/** Plain JSON APIs. No legitimate payload in this app comes close. */
export const DEFAULT_BODY_LIMIT = 1024 * 1024;

/** Uploads: 20 MiB file → ~27 MiB of base64 text, plus multipart overhead. */
export const UPLOAD_BODY_LIMIT = 32 * 1024 * 1024;

/** User-authored miniprogram APIs proxy arbitrary bodies through this server. */
export const PROXY_BODY_LIMIT = 8 * 1024 * 1024;

function tooLarge(limit: number): HttpError {
  const shown = limit >= 1024 * 1024 ? `${Math.round(limit / (1024 * 1024))} MB` : `${Math.round(limit / 1024)} KB`;
  return new HttpError(413, `Request body too large (limit ${shown})`);
}

/**
 * Read the whole request body into a buffer, refusing anything above `limit`.
 *
 * Two checks are needed, not one:
 *
 * - A declared `Content-Length` above the cap is rejected before a single byte
 *   is read, so an announced 10 GB body costs nothing.
 * - The running total is checked too, because a chunked request carries no
 *   `Content-Length` at all. Buffered chunks are dropped the moment the cap is
 *   crossed, so a hostile body never lands in memory.
 *
 * On rejection the remaining body is drained rather than destroyed: the caller
 * still has to write the 413 back over the same socket.
 */
export async function readBody(
  req: IncomingMessage,
  limit: number = DEFAULT_BODY_LIMIT,
): Promise<Buffer> {
  // A stream without headers is treated as chunked: the running total still
  // guards it. (Test doubles and some proxies hand us exactly that.)
  const declared = Number(req.headers?.["content-length"] ?? NaN);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    throw tooLarge(limit);
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const cleanup = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      // Discard the rest instead of buffering it; the socket stays usable so
      // the 413 response can still be written.
      req.resume();
      reject(err);
    };

    function onData(chunk: Buffer | string): void {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      size += buf.length;
      if (size > limit) {
        fail(tooLarge(limit));
        return;
      }
      chunks.push(buf);
    }

    function onEnd(): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    }

    function onError(err: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    }

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}
