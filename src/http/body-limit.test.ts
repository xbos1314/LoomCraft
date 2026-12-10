import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import type http from 'node:http';

import { DEFAULT_BODY_LIMIT, UPLOAD_BODY_LIMIT, readBody } from './body-limit.js';
import { HttpError } from './http-error.js';

/** Minimal stand-in for an `IncomingMessage`: only what `readBody` touches. */
function fakeRequest(
  chunks: Array<string | Buffer>,
  headers: Record<string, string> = {},
): http.IncomingMessage {
  const stream = Readable.from(
    chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))),
  ) as unknown as http.IncomingMessage;
  Object.defineProperty(stream, 'headers', { value: headers, configurable: true });
  return stream;
}

async function capture(promise: Promise<unknown>): Promise<{ error?: HttpError }> {
  try {
    await promise;
    return {};
  } catch (err) {
    return { error: err as HttpError };
  }
}

describe('readBody', () => {
  it('returns the bytes of a body that fits', async () => {
    const body = await readBody(fakeRequest(['{"a":1}']));
    expect(body.toString('utf8')).toBe('{"a":1}');
  });

  it('returns an empty buffer for an empty body', async () => {
    const body = await readBody(fakeRequest([]));
    expect(body.length).toBe(0);
  });

  it('accepts a body exactly at the limit', async () => {
    const body = await readBody(fakeRequest(['x'.repeat(16)]), 16);
    expect(body.length).toBe(16);
  });

  it('rejects with 413 once the running total crosses the limit', async () => {
    const { error } = await capture(readBody(fakeRequest(['x'.repeat(10), 'x'.repeat(10)]), 16));
    expect(error).toBeInstanceOf(HttpError);
    expect(error?.statusCode).toBe(413);
  });

  it('rejects a declared Content-Length above the limit without reading it', async () => {
    const { error } = await capture(
      readBody(fakeRequest(['tiny'], { 'content-length': String(10 * 1024 * 1024) }), 16),
    );
    expect(error?.statusCode).toBe(413);
  });

  it('counts bytes, not characters, so multi-byte bodies cannot slip through', async () => {
    // 4 bytes per emoji in UTF-8: 5 of them is 20 bytes, over a 16-byte cap.
    const { error } = await capture(readBody(fakeRequest(['😀'.repeat(5)]), 16));
    expect(error?.statusCode).toBe(413);
  });

  it('defaults to a 1 MiB cap and allows more only when asked', async () => {
    expect(DEFAULT_BODY_LIMIT).toBe(1024 * 1024);
    expect(UPLOAD_BODY_LIMIT).toBeGreaterThan(DEFAULT_BODY_LIMIT);

    const overDefault = Buffer.alloc(DEFAULT_BODY_LIMIT + 1, 0x61);
    expect((await capture(readBody(fakeRequest([overDefault])))).error?.statusCode).toBe(413);

    const accepted = await readBody(fakeRequest([overDefault]), UPLOAD_BODY_LIMIT);
    expect(accepted.length).toBe(DEFAULT_BODY_LIMIT + 1);
  });
});
