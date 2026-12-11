import { inflateSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getLoginCaptchaAttempts } from '../config/env.js';
import { __resetNonceStoreForTests, dropChallenge, getChallenge } from './nonce-store.js';
import {
  issueSliderChallenge,
  verifySliderCaptcha,
  describeSliderCaptcha,
  SLIDER_HEIGHT,
  SLIDER_WIDTH,
  type SliderChallenge,
} from './slider-captcha.js';

interface TokenPayload {
  v: number;
  p: string;
  k: string;
  n: string;
  e: number;
}

/** The token is public; this only decodes the metadata it is meant to carry. */
function readPayload(token: string): TokenPayload {
  const [payloadB64] = token.split('.');
  return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
}

/** The answer is server-side only, so tests look it up the way the verifier does. */
function targetOf(token: string): number {
  const entry = getChallenge(readPayload(token).n);
  if (!entry) throw new Error('challenge is not pending');
  return entry.x;
}

function encode(solution: unknown): string {
  return Buffer.from(JSON.stringify(solution), 'utf8').toString('base64');
}

const PNG_PREFIX = 'data:image/png;base64,';
const SVG_PREFIX = 'data:image/svg+xml;base64,';

/** Reads the IHDR dimensions; returns null when the image is the SVG fallback. */
function readPng(dataUrl: string): { width: number; height: number; bytes: Buffer } | null {
  if (!dataUrl.startsWith(PNG_PREFIX)) return null;
  const bytes = Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64');
  if (bytes.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('not a PNG payload');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes };
}

/**
 * Minimal 8-bit RGBA PNG decoder, enough to read alpha values.
 *
 * The rasteriser emits colour type 6 without interlacing, so this only has to
 * undo the five standard scanline filters.
 */
function decodeRgba(bytes: Buffer): { width: number; height: number; alphaAt(x: number, y: number): number } {
  let offset = 8;
  let width = 0;
  let height = 0;
  const chunks: Buffer[] = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      expect(data[8]).toBe(8); // bit depth
      expect(data[9]).toBe(6); // RGBA
    } else if (type === 'IDAT') {
      chunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(chunks));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const line = raw.subarray(cursor, cursor + stride);
    cursor += stride;
    const row = out.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? row[x - bpp]! : 0;
      const up = previous ? previous[x]! : 0;
      const upLeft = previous && x >= bpp ? previous[x - bpp]! : 0;
      let value = line[x]!;
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      row[x] = value & 0xff;
    }
  }

  return {
    width,
    height,
    alphaAt(x: number, y: number): number {
      return out[(y * width + x) * 4 + 3]!;
    },
  };
}

/** A drag that satisfies every floor, ending exactly on `x`. */
function drag(x: number, overrides: Record<string, unknown> = {}) {
  return {
    x,
    duration: 400,
    points: [
      [0, 0],
      [120, x * 0.4],
      [260, x * 0.85],
      [400, x],
    ],
    ...overrides,
  };
}

function solutionFor(challenge: SliderChallenge, overrides: Record<string, unknown> = {}) {
  const target = typeof overrides.x === 'number' ? overrides.x : targetOf(challenge.token);
  return encode({ token: challenge.token, ...drag(target, overrides) });
}

beforeAll(() => {
  process.env.LOOMCRAFT_CAPTCHA_TTL_SECONDS = '300';
});

afterEach(() => {
  __resetNonceStoreForTests();
});

describe('slider captcha challenge', () => {
  it('renders the scene as a background image plus a piece image', () => {
    const challenge = issueSliderChallenge();
    expect(challenge.mode).toBe('slider');
    expect(challenge.width).toBe(SLIDER_WIDTH);
    expect(challenge.height).toBe(SLIDER_HEIGHT);
    expect(challenge.token.split('.')).toHaveLength(2);

    const background = readPng(challenge.background);
    const piece = readPng(challenge.piece_image);
    if (!background || !piece) {
      // No prebuilt rasteriser for this platform: the fallback is inline SVG.
      expect(challenge.background.startsWith(SVG_PREFIX)).toBe(true);
      expect(challenge.piece_image.startsWith(SVG_PREFIX)).toBe(true);
      return;
    }

    expect(background.width).toBe(SLIDER_WIDTH);
    expect(background.height).toBe(SLIDER_HEIGHT);
    // The piece carries the knob on its right edge, so it is wider than tall,
    // and both sides keep a transparent margin so the outline is not clipped.
    expect(piece.width).toBe(challenge.piece_image_width);
    expect(piece.height).toBe(challenge.piece_image_height);
    expect(piece.width).toBe(challenge.piece + 9 + challenge.piece_pad * 2);
    expect(piece.height).toBe(challenge.piece + challenge.piece_pad * 2);
  });

  it('cuts the piece to its silhouette instead of painting a rectangle', () => {
    const challenge = issueSliderChallenge();
    const piece = readPng(challenge.piece_image);
    if (!piece) return; // SVG fallback: nothing to sample.

    const image = decodeRgba(piece.bytes);
    const pad = challenge.piece_pad;
    // Just right of the square, just inside the top and bottom margins: those
    // are the corners beside the knob, and they have to be see-through. When the
    // scene is painted outside the clip group they come back fully opaque.
    const edgeX = image.width - pad - 1;
    const topY = pad;
    const bottomY = image.height - pad - 1;
    expect(image.alphaAt(edgeX, topY)).toBe(0);
    expect(image.alphaAt(edgeX, bottomY)).toBe(0);
    // Sanity check: the body of the piece is opaque, so the sample above is
    // actually distinguishing something.
    expect(image.alphaAt(Math.floor(image.width / 2), Math.floor(image.height / 2))).toBe(255);
  });

  it('keeps the gap geometry out of the raster payload', () => {
    const challenge = issueSliderChallenge();
    if (!readPng(challenge.background)) return;
    // A raster has no markup to parse: no clip path, no coordinate attribute.
    const decoded = Buffer.from(challenge.background.slice(PNG_PREFIX.length), 'base64').toString(
      'latin1',
    );
    expect(decoded).not.toContain('clipPath');
    expect(decoded).not.toContain('x="');
    expect(decoded).not.toContain('<rect');
  });

  it('places the piece inside the scene vertically', () => {
    for (let i = 0; i < 20; i += 1) {
      const challenge = issueSliderChallenge();
      expect(challenge.piece_y).toBeGreaterThanOrEqual(0);
      expect(challenge.piece_y + challenge.piece).toBeLessThanOrEqual(SLIDER_HEIGHT);
    }
  });

  it('survives repeated issuance without the rasteriser aborting', () => {
    // Regression guard: the rasteriser aborts the whole process when a clipped
    // shape falls entirely outside the gap, so culling has to stay correct.
    for (let i = 0; i < 60; i += 1) {
      const challenge = issueSliderChallenge();
      expect(challenge.background.length).toBeGreaterThan(200);
      expect(challenge.piece_image.length).toBeGreaterThan(200);
    }
  });

  it('keeps the answer out of the token', () => {
    const challenge = issueSliderChallenge();
    const payload = readPayload(challenge.token);
    expect(Object.keys(payload).sort()).toEqual(['e', 'k', 'n', 'p', 'v']);
    // Nothing in the token is a percentage that matches the real target.
    const target = targetOf(challenge.token);
    const numbers = Object.values(payload).filter((value) => typeof value === 'number');
    expect(numbers).not.toContain(target);
    // And the raw bytes do not leak it either.
    const decoded = Buffer.from(challenge.token.split('.')[0]!, 'base64url').toString('utf8');
    expect(decoded).not.toContain('"x"');
  });

  it('keeps the gap inside the draggable range', () => {
    for (let i = 0; i < 40; i += 1) {
      const challenge = issueSliderChallenge();
      const target = targetOf(challenge.token);
      expect(target).toBeGreaterThan(0);
      expect(target).toBeLessThan(100);
      // The piece must never start on top of the gap.
      expect((target / 100) * challenge.max_x).toBeGreaterThan(challenge.piece);
    }
  });

  it('scopes the token to login and to the slider kind', () => {
    const payload = readPayload(issueSliderChallenge().token);
    expect(payload.p).toBe('login');
    expect(payload.k).toBe('slider');
  });

  it('reports the same geometry as the challenge it issues', () => {
    const described = describeSliderCaptcha();
    expect(described.mode).toBe('slider');
    expect(described.max_x).toBe(SLIDER_WIDTH - described.piece - 9);
    expect(described.tolerance).toBeGreaterThan(0);
  });
});

describe('slider captcha verification', () => {
  it('accepts a drag that lands on the gap', () => {
    const challenge = issueSliderChallenge();
    expect(verifySliderCaptcha(solutionFor(challenge))).toEqual({ ok: true });
  });

  it('accepts the solution as an object, not only as base64', () => {
    const challenge = issueSliderChallenge();
    expect(verifySliderCaptcha({ token: challenge.token, ...drag(targetOf(challenge.token)) })).toEqual({
      ok: true,
    });
  });

  it('accepts an error inside the tolerance window', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    expect(verifySliderCaptcha(solutionFor(challenge, { x: target + challenge.tolerance * 0.8 }))).toEqual({
      ok: true,
    });
  });

  it('rejects an error outside the tolerance window', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    expect(verifySliderCaptcha(solutionFor(challenge, { x: target + challenge.tolerance + 2 }))).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('rejects a replayed solution', () => {
    const challenge = issueSliderChallenge();
    const solution = solutionFor(challenge);
    expect(verifySliderCaptcha(solution)).toEqual({ ok: true });
    expect(verifySliderCaptcha(solution)).toEqual({ ok: false, reason: 'replayed' });
  });

  it('rejects an expired challenge', () => {
    // Issued before its own TTL window, so the entry is stale on arrival and the
    // submitted position is never even looked at.
    const challenge = issueSliderChallenge(Date.now() - 400_000);
    expect(verifySliderCaptcha(encode({ token: challenge.token, ...drag(50) }))).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('rejects a challenge the server no longer remembers', () => {
    const challenge = issueSliderChallenge();
    const solution = solutionFor(challenge);
    // Simulates a restart or a sweep between issuing and submitting.
    dropChallenge(readPayload(challenge.token).n);
    expect(verifySliderCaptcha(solution)).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects a token whose payload was rewritten', () => {
    const challenge = issueSliderChallenge();
    const payload = readPayload(challenge.token);
    const [payloadB64, signature] = challenge.token.split('.') as [string, string];
    // Extend the lifetime, keep the original signature.
    const forged = Buffer.from(JSON.stringify({ ...payload, e: payload.e + 3600 }), 'utf8').toString(
      'base64url',
    );
    const solution = encode({ token: `${forged}.${signature}`, ...drag(targetOf(challenge.token)) });
    expect(verifySliderCaptcha(solution)).toEqual({ ok: false, reason: 'invalid' });
    // Sanity: the untouched token still has the original payload.
    expect(payloadB64).not.toBe(forged);
  });

  it('rejects a token minted for another kind', () => {
    const challenge = issueSliderChallenge();
    const [payloadB64, signature] = challenge.token.split('.') as [string, string];
    const payload = readPayload(challenge.token);
    const other = Buffer.from(JSON.stringify({ ...payload, k: 'other' }), 'utf8').toString('base64url');
    expect(verifySliderCaptcha(encode({ token: `${other}.${signature}`, ...drag(targetOf(challenge.token)) }))).toEqual(
      { ok: false, reason: 'invalid' },
    );
    expect(payloadB64).not.toBe(other);
  });

  it('rejects a missing or malformed solution', () => {
    expect(verifySliderCaptcha(undefined)).toEqual({ ok: false, reason: 'missing' });
    expect(verifySliderCaptcha('')).toEqual({ ok: false, reason: 'missing' });
    expect(verifySliderCaptcha('not-base64-json')).toEqual({ ok: false, reason: 'malformed' });
    expect(verifySliderCaptcha({ x: 50 })).toEqual({ ok: false, reason: 'malformed' });
    expect(verifySliderCaptcha({ token: 'only-one-part', ...drag(50) })).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('rejects a teleport with no intermediate samples', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    expect(
      verifySliderCaptcha(encode({ token: challenge.token, ...drag(target, { points: [[0, 0], [400, target]] }) })),
    ).toEqual({ ok: false, reason: 'trajectory' });
  });

  it('rejects an instant drag', () => {
    const challenge = issueSliderChallenge();
    expect(verifySliderCaptcha(solutionFor(challenge, { duration: 5 }))).toEqual({
      ok: false,
      reason: 'trajectory',
    });
  });

  it('rejects a drag whose last sample contradicts the submitted position', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    const points = [
      [0, 0],
      [200, target * 0.5],
      [400, target * 0.2],
    ];
    expect(verifySliderCaptcha(encode({ token: challenge.token, ...drag(target, { points }) }))).toEqual({
      ok: false,
      reason: 'trajectory',
    });
  });

  it('does not consume the nonce when the position is wrong', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    expect(verifySliderCaptcha(solutionFor(challenge, { x: target + 30 }))).toEqual({
      ok: false,
      reason: 'invalid',
    });
    // A near-miss must not burn the challenge: the user gets to try again.
    expect(verifySliderCaptcha(solutionFor(challenge))).toEqual({ ok: true });
  });

  it('burns the challenge once the wrong-position budget runs out', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    // Well outside the tolerance window, and still inside the track.
    const wrong = target > 50 ? target - 10 : target + 10;
    const budget = getLoginCaptchaAttempts();

    for (let i = 0; i < budget - 1; i += 1) {
      expect(verifySliderCaptcha(solutionFor(challenge, { x: wrong }))).toEqual({
        ok: false,
        reason: 'invalid',
      });
    }
    // The last guess spends the challenge rather than inviting another try.
    expect(verifySliderCaptcha(solutionFor(challenge, { x: wrong }))).toEqual({
      ok: false,
      reason: 'expired',
    });
    // A swept token is worth nothing: the real answer no longer works either.
    // (Built by hand — `solutionFor` looks the answer up, and it is gone now.)
    expect(verifySliderCaptcha(encode({ token: challenge.token, ...drag(target) }))).toEqual({
      ok: false,
      reason: 'replayed',
    });
  });

  it('burns the challenge when the position matched but the drag did not', () => {
    const challenge = issueSliderChallenge();
    const target = targetOf(challenge.token);
    expect(
      verifySliderCaptcha(encode({ token: challenge.token, ...drag(target, { duration: 5 }) })),
    ).toEqual({ ok: false, reason: 'trajectory' });
    // `trajectory` implies the position was right, so the challenge must not be
    // reusable — otherwise the error itself tells a script it guessed correctly.
    expect(verifySliderCaptcha(encode({ token: challenge.token, ...drag(target) }))).toEqual({
      ok: false,
      reason: 'replayed',
    });
  });
});
