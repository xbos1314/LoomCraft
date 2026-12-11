import crypto from "node:crypto";
import { createRequire } from "node:module";
import {
  getLoginCaptchaAttempts,
  getLoginCaptchaTtlSeconds,
  getLoginSliderTolerance,
  loadLoomCraftEnv,
} from "../config/env.js";
import { getCaptchaSecret, safeEqual } from "./captcha-secret.js";
import {
  chargeChallengeFailure,
  consumeNonce,
  dropChallenge,
  getChallenge,
  isNonceConsumed,
  rememberChallenge,
} from "./nonce-store.js";
import { logger } from "../util/logger.js";

loadLoomCraftEnv();

/**
 * Self-hosted slider captcha.
 *
 * The scene is drawn on the server and rasterised to PNG, then shipped as two
 * data URLs: the background with the gap cut out, and the puzzle piece. The
 * user drags the piece into the gap. No image assets, no third-party service.
 *
 * Security posture, stated plainly:
 * - The token carries the nonce and its expiry, never the answer. The target
 *   position lives in server memory (`nonce-store`) and is looked up by nonce,
 *   so reading the token — base64 is reversible, signing is not encryption —
 *   reveals nothing useful.
 * - The image is a raster, so the gap position is no longer a number in the
 *   markup: recovering it means decoding pixels and locating the hole, not
 *   matching `x="210"` with a regex. Rasterising is not encryption — the gap is
 *   still visible — it only removes the structure that made it readable.
 * - What it does buy: scripted credential stuffing without an image-decoding/CV
 *   pipeline fails, and each attempt costs a round trip that the failure
 *   throttle counts.
 * - The trajectory check is a speed bump for naive scripts, not a defence:
 *   every value in it is client-supplied and therefore forgeable.
 */

export const SLIDER_WIDTH = 320;
export const SLIDER_HEIGHT = 160;

/** Puzzle piece edge length, in viewBox units. */
const PIECE = 46;
/** Radius of the knob that makes the piece look like a puzzle tab. */
const KNOB = 9;
const RADIUS = 6;
const EDGE = 4;
/**
 * Transparent margin baked around the piece image, in viewBox units.
 *
 * The knob is centred on the piece's right edge, so its outer rim lands exactly
 * on the bounding box — and the outline is 2px wide. Rendering at exactly
 * `PIECE + KNOB` therefore clips the rim and makes the tab look sliced off. A
 * few units of slack keep the whole silhouette visible; the client subtracts
 * the same margin when it places the image, so alignment is unaffected.
 */
const PIECE_PAD = 4;
/** Furthest the piece can travel: it starts flush left and ends flush right. */
const MAX_X = SLIDER_WIDTH - PIECE - KNOB;

const PURPOSE = "login";
const KIND = "slider";
const TOKEN_VERSION = 1;
const MAX_PAYLOAD_BYTES = 8 * 1024;

/**
 * Trajectory floors. Deliberately lenient: a fast flick can produce very few
 * samples, and a false rejection blocks a real login. These only catch an
 * instant jump with no drag at all. The client applies the same two numbers so
 * it does not submit something that is guaranteed to fail.
 */
const MIN_POINTS = 3;
const MIN_DURATION_MS = 60;
const MAX_DURATION_MS = 30_000;
const MAX_STEP_PERCENT = 50;

const PALETTE = [
  "#1a365d",
  "#2b6cb0",
  "#2c7a7b",
  "#2f855a",
  "#975a16",
  "#c05621",
  "#9b2c2c",
  "#b83280",
  "#6b46c1",
  "#4a5568",
];

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Small deterministic PRNG so one seed reproduces the whole scene. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, list: readonly T[]): T {
  return list[Math.floor(rng() * list.length)]!;
}

/** Axis-aligned bounds, `[x0, y0, x1, y1]`, already accounting for rotation. */
type Bounds = readonly [number, number, number, number];

interface Shape {
  markup: string;
  bounds: Bounds;
}

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Rotated ellipse bounds. */
function ellipseBounds(cx: number, cy: number, rx: number, ry: number, angle: number): Bounds {
  const t = toRadians(angle);
  const halfWidth = Math.sqrt((rx * Math.cos(t)) ** 2 + (ry * Math.sin(t)) ** 2);
  const halfHeight = Math.sqrt((rx * Math.sin(t)) ** 2 + (ry * Math.cos(t)) ** 2);
  return [cx - halfWidth, cy - halfHeight, cx + halfWidth, cy + halfHeight];
}

/**
 * Rotated rectangle bounds, given its centre.
 *
 * Every rectangle in the scene is emitted with `rotate(angle cx cy)`, i.e. about
 * its own centre. That has to match this function exactly: if the markup
 * rotated about a corner while the bounds assumed the centre, a rectangle could
 * be kept for the piece image and then land entirely outside the gap — which
 * makes the rasteriser abort the process (see `intersectsGap`).
 */
function rectBounds(cx: number, cy: number, width: number, height: number, angle: number): Bounds {
  const t = toRadians(angle);
  const halfWidth = (width / 2) * Math.abs(Math.cos(t)) + (height / 2) * Math.abs(Math.sin(t));
  const halfHeight = (width / 2) * Math.abs(Math.sin(t)) + (height / 2) * Math.abs(Math.cos(t));
  return [cx - halfWidth, cy - halfHeight, cx + halfWidth, cy + halfHeight];
}

/**
 * Procedural background. Overlapping translucent shapes guarantee local
 * contrast everywhere, which is what makes the piece matchable at all — a flat
 * region would turn the puzzle into a coin flip.
 */
function buildScene(rng: () => number): { base: string; shapes: Shape[] } {
  const base = `<rect width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}" fill="${pick(rng, PALETTE)}"/>`;
  const shapes: Shape[] = [];

  for (let i = 0; i < 11; i += 1) {
    const cx = round1(rng() * SLIDER_WIDTH);
    const cy = round1(rng() * SLIDER_HEIGHT);
    const rx = round1(20 + rng() * 70);
    const ry = round1(14 + rng() * 48);
    const opacity = round2(0.28 + rng() * 0.5);
    const angle = Math.round(rng() * 180);
    const fill = pick(rng, PALETTE);
    shapes.push({
      markup: `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" opacity="${opacity}" transform="rotate(${angle} ${cx} ${cy})"/>`,
      bounds: ellipseBounds(cx, cy, rx, ry, angle),
    });
  }

  for (let i = 0; i < 6; i += 1) {
    const cx = round1(rng() * SLIDER_WIDTH);
    const cy = round1(rng() * SLIDER_HEIGHT);
    const width = round1(30 + rng() * 120);
    const height = round1(2 + rng() * 9);
    const opacity = round2(0.35 + rng() * 0.4);
    const angle = Math.round(rng() * 180);
    const fill = pick(rng, PALETTE);
    shapes.push({
      markup: `<rect x="${round1(cx - width / 2)}" y="${round1(cy - height / 2)}" width="${width}" height="${height}" fill="${fill}" opacity="${opacity}" transform="rotate(${angle} ${cx} ${cy})"/>`,
      bounds: rectBounds(cx, cy, width, height, angle),
    });
  }

  for (let i = 0; i < 5; i += 1) {
    const points = [0, 1, 2].map(
      () => [round1(rng() * SLIDER_WIDTH), round1(rng() * SLIDER_HEIGHT)] as const,
    );
    const xs = points.map((point) => point[0]);
    const ys = points.map((point) => point[1]);
    const strokeWidth = round1(1 + rng() * 3);
    const stroke = pick(rng, PALETTE);
    shapes.push({
      markup: `<polyline points="${points.map((point) => point.join(",")).join(" ")}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" opacity="0.45"/>`,
      bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    });
  }

  return { base, shapes };
}

/** The cut-out, in scene coordinates. Shared by both images. */
function gapMarkup(targetX: number, pieceY: number): string {
  return `<rect x="${targetX}" y="${pieceY}" width="${PIECE}" height="${PIECE}" rx="${RADIUS}"/><circle cx="${targetX + PIECE}" cy="${pieceY + PIECE / 2}" r="${KNOB}"/>`;
}

/**
 * Does a shape reach into the cut-out?
 *
 * The piece image is clipped to the gap, and the rasteriser (`@resvg/resvg-js`
 * 2.6.2) panics — an uncatchable abort of the whole process — when a clipped
 * group contains a shape whose bounds do not intersect the clip region at all.
 * Culling those shapes first is therefore a correctness requirement, not an
 * optimisation. The bounds above are exact for the shapes we emit, so this test
 * agrees with what the rasteriser computes.
 */
function intersectsGap(bounds: Bounds, targetX: number, pieceY: number): boolean {
  return (
    bounds[2] > targetX &&
    bounds[0] < targetX + PIECE + KNOB &&
    bounds[3] > pieceY &&
    bounds[1] < pieceY + PIECE
  );
}

/**
 * The scene as paint for a single `<g>`.
 *
 * With a rasteriser available this is one canvas-sized `<image>`; without one it
 * is the shapes themselves. The image form exists for a specific reason: the
 * rasteriser aborts the whole process when a clipped group holds a shape whose
 * real geometry misses the clip region, and our scene always has such shapes.
 * A single image covering the canvas can never miss, so it is safe inside a
 * clip group — which is exactly where the piece needs its scene painted.
 */
function sceneBody(
  base: string,
  shapes: Shape[],
  sceneUrl: string | null,
  cull?: (shape: Shape) => boolean,
): string {
  if (sceneUrl) {
    return `<image href="${sceneUrl}" x="0" y="0" width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}"/>`;
  }
  const kept = cull ? shapes.filter(cull) : shapes;
  return `${base}${kept.map((shape) => shape.markup).join("")}`;
}

function buildBackgroundSvg(
  body: string,
  targetX: number,
  pieceY: number,
): string {
  const gap = gapMarkup(targetX, pieceY);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLIDER_WIDTH} ${SLIDER_HEIGHT}" width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}">
<defs><clipPath id="slider-gap">${gap}</clipPath></defs>
${body}
<g clip-path="url(#slider-gap)"><rect x="${targetX - 2}" y="${pieceY - 2}" width="${PIECE + KNOB + 4}" height="${PIECE + 4}" fill="#000" opacity="0.3"/></g>
<g clip-path="url(#slider-gap)" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="1.5">${gap}</g>
</svg>`;
}

/**
 * The piece is the same scene seen through the gap, cropped to a window that
 * starts `PIECE_PAD` outside it, so every coordinate stays positive and nothing
 * has to be transformed.
 *
 * The scene is painted *inside* the clip group. That is what gives the piece its
 * silhouette: leave the scene outside and the image is just a rectangle with an
 * outline drawn on it — the corners either side of the knob stay opaque instead
 * of being transparent.
 */
function buildPieceSvg(body: string, targetX: number, pieceY: number): string {
  const gap = gapMarkup(targetX, pieceY);
  const width = PIECE + KNOB + PIECE_PAD * 2;
  const height = PIECE + PIECE_PAD * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${targetX - PIECE_PAD} ${pieceY - PIECE_PAD} ${width} ${height}" width="${width}" height="${height}">
<defs><clipPath id="slider-gap">${gap}</clipPath></defs>
<g clip-path="url(#slider-gap)">${body}</g>
<g clip-path="url(#slider-gap)" fill="none" stroke="#fff" stroke-opacity="0.9" stroke-width="2">${gap}</g>
</svg>`;
}

interface Rasteriser {
  png(svg: string, width: number): string;
}

let rasteriser: Rasteriser | null | undefined;

/**
 * Load the optional rasteriser once.
 *
 * `@resvg/resvg-js` ships prebuilt binaries for the platforms it supports; on
 * anything else the dependency simply will not resolve, and the captcha falls
 * back to inline SVG. That fallback is weaker (the gap is readable again) but
 * still functional, which is the right trade for a self-hosted install that
 * cannot build native code.
 */
function getRasteriser(): Rasteriser | null {
  if (rasteriser !== undefined) return rasteriser;
  try {
    const require = createRequire(import.meta.url);
    const { Resvg } = require("@resvg/resvg-js") as {
      Resvg: new (
        svg: string,
        options: Record<string, unknown>,
      ) => { render(): { asPng(): Uint8Array } };
    };
    rasteriser = {
      png(svg: string, width: number): string {
        const png = new Resvg(svg, {
          fitTo: { mode: "width", value: width },
          // Without this every render scans the system font database and costs
          // ~150ms. The scene contains no text, so there is nothing to load.
          font: { loadSystemFonts: false },
          background: "rgba(0,0,0,0)",
        })
          .render()
          .asPng();
        return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
      },
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      `Slider captcha rasteriser unavailable (${reason}); serving inline SVG. ` +
        "Install @resvg/resvg-js for the stronger image format.",
    );
    rasteriser = null;
  }
  return rasteriser;
}

function encodeImage(svg: string, width: number): string {
  const engine = getRasteriser();
  if (engine) return engine.png(svg, width);
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

/**
 * Render the bare scene once, so both images share the exact same pixels.
 *
 * Returns null when no rasteriser is available; the caller then falls back to
 * inline shapes, which is also the only path where culling is merely an
 * optimisation rather than a way to stay alive.
 */
function rasteriseScene(base: string, shapes: Shape[]): string | null {
  const engine = getRasteriser();
  if (!engine) return null;
  return engine.png(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLIDER_WIDTH} ${SLIDER_HEIGHT}" width="${SLIDER_WIDTH}" height="${SLIDER_HEIGHT}">${base}${shapes.map((shape) => shape.markup).join("")}</svg>`,
    SLIDER_WIDTH,
  );
}

interface SliderTokenPayload {
  /** Token format version. */
  v: number;
  /** Purpose scope: a challenge minted for anything else must not unlock login. */
  p: string;
  /** Challenge kind, so a token minted for anything else cannot be presented here. */
  k: string;
  /** Single-use nonce; also the key for the server-side answer. */
  n: string;
  /** Expiry, in epoch seconds. */
  e: number;
}

function signTokenPayload(payloadB64: string): string {
  return crypto.createHmac("sha256", getCaptchaSecret()).update(payloadB64).digest("hex");
}

export interface SliderChallenge {
  mode: "slider";
  /** Background with the gap, as a data URL. Render with `<img>`. */
  background: string;
  /** The puzzle piece alone, as a data URL with a transparent surround. */
  piece_image: string;
  /** Vertical offset of the piece, in viewBox units. */
  piece_y: number;
  token: string;
  expires_at: number;
  width: number;
  height: number;
  /** Edge length of the puzzle piece, in viewBox units. */
  piece: number;
  /** Transparent margin around the silhouette inside `piece_image`, in viewBox units. */
  piece_pad: number;
  /** Size of `piece_image` in viewBox units, margin included. */
  piece_image_width: number;
  piece_image_height: number;
  /** Furthest the piece can travel, i.e. the denominator for `x`. */
  max_x: number;
  /** Accepted horizontal error, in percent of the track. */
  tolerance: number;
}

export function describeSliderCaptcha(): Omit<
  SliderChallenge,
  "background" | "piece_image" | "piece_y" | "token" | "expires_at"
> {
  return {
    mode: "slider",
    width: SLIDER_WIDTH,
    height: SLIDER_HEIGHT,
    piece: PIECE,
    piece_pad: PIECE_PAD,
    piece_image_width: PIECE + KNOB + PIECE_PAD * 2,
    piece_image_height: PIECE + PIECE_PAD * 2,
    max_x: MAX_X,
    tolerance: getLoginSliderTolerance(),
  };
}

export function issueSliderChallenge(now = Date.now()): SliderChallenge {
  const seed = crypto.randomInt(0, 0x1_0000_0000);
  const layoutRng = mulberry32(seed);

  // Keep the gap away from both ends so the drag is always a real drag.
  const minX = Math.round(MAX_X * 0.28);
  const maxX = Math.round(MAX_X * 0.94);
  const targetX = minX + Math.floor(layoutRng() * (maxX - minX + 1));
  const pieceY = EDGE + Math.floor(layoutRng() * (SLIDER_HEIGHT - PIECE - EDGE * 2 + 1));

  // Replaying the same seed gives both images the same scene.
  const { base, shapes } = buildScene(mulberry32(seed));

  const expiresAt = Math.floor(now / 1000) + getLoginCaptchaTtlSeconds();
  const nonce = crypto.randomBytes(16).toString("hex");
  const targetPercent = round2((targetX / MAX_X) * 100);

  const payload: SliderTokenPayload = {
    v: TOKEN_VERSION,
    p: PURPOSE,
    k: KIND,
    n: nonce,
    e: expiresAt,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const token = `${payloadB64}.${signTokenPayload(payloadB64)}`;

  // The answer stays here; the token only carries the nonce that indexes it.
  rememberChallenge(nonce, targetPercent, expiresAt * 1000, now);

  const sceneUrl = rasteriseScene(base, shapes);
  const backgroundBody = sceneBody(base, shapes, sceneUrl);
  const pieceBody = sceneBody(base, shapes, sceneUrl, (shape) =>
    intersectsGap(shape.bounds, targetX, pieceY),
  );

  return {
    mode: "slider",
    background: encodeImage(buildBackgroundSvg(backgroundBody, targetX, pieceY), SLIDER_WIDTH),
    piece_image: encodeImage(
      buildPieceSvg(pieceBody, targetX, pieceY),
      PIECE + KNOB + PIECE_PAD * 2,
    ),
    piece_y: pieceY,
    token,
    expires_at: expiresAt,
    width: SLIDER_WIDTH,
    height: SLIDER_HEIGHT,
    piece: PIECE,
    piece_pad: PIECE_PAD,
    piece_image_width: PIECE + KNOB + PIECE_PAD * 2,
    piece_image_height: PIECE + PIECE_PAD * 2,
    max_x: MAX_X,
    tolerance: getLoginSliderTolerance(),
  };
}

export type SliderFailure =
  | "missing"
  | "malformed"
  | "expired"
  | "replayed"
  | "invalid"
  | "trajectory";

export type SliderResult = { ok: true } | { ok: false; reason: SliderFailure };

export interface SliderSolution {
  token?: unknown;
  x?: unknown;
  duration?: unknown;
  points?: unknown;
}

function decodeSolution(raw: unknown): SliderSolution | null {
  if (raw && typeof raw === "object") return raw as SliderSolution;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PAYLOAD_BYTES) return null;
  try {
    const json = Buffer.from(trimmed, "base64").toString("utf8");
    if (json.length > MAX_PAYLOAD_BYTES) return null;
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as SliderSolution) : null;
  } catch {
    return null;
  }
}

/**
 * A drag must consist of several samples over a human-plausible interval, and
 * must not teleport across the track. Lenient by design — see MIN_POINTS.
 */
function trajectoryLooksReal(points: unknown, duration: unknown, finalX: number): boolean {
  if (!Array.isArray(points) || points.length < MIN_POINTS) return false;
  if (typeof duration !== "number" || !Number.isFinite(duration)) return false;
  if (duration < MIN_DURATION_MS || duration > MAX_DURATION_MS) return false;

  let previous = 0;
  let largestStep = 0;
  for (const sample of points) {
    if (!Array.isArray(sample) || sample.length !== 2) return false;
    const [t, x] = sample as [unknown, unknown];
    if (typeof t !== "number" || typeof x !== "number") return false;
    if (!Number.isFinite(t) || !Number.isFinite(x)) return false;
    if (x < -1 || x > 101) return false;
    largestStep = Math.max(largestStep, Math.abs(x - previous));
    previous = x;
  }

  if (largestStep > MAX_STEP_PERCENT) return false;
  // The submitted position has to agree with the drag it claims to describe.
  return Math.abs(previous - finalX) <= 0.5;
}

/**
 * Verify a submitted slider solution.
 *
 * A pass consumes the nonce immediately, before the password is compared, so
 * one solve cannot be replayed across many guesses. A wrong position is charged
 * against the challenge instead: without that, the token would be a free oracle
 * — the answer stays on the server, but nothing would stop a client from
 * sweeping the whole track on a single challenge. Once the budget runs out the
 * challenge is spent, so the client has to fetch a new one.
 */
export function verifySliderCaptcha(raw: unknown, now = Date.now()): SliderResult {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: false, reason: "missing" };
  }

  const solution = decodeSolution(raw);
  if (!solution) return { ok: false, reason: "malformed" };

  if (typeof solution.token !== "string") return { ok: false, reason: "malformed" };
  const parts = solution.token.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  const [payloadB64, signature] = parts as [string, string];
  if (!payloadB64 || !signature) return { ok: false, reason: "malformed" };

  // Signature first: nothing inside the payload can be trusted until it checks out.
  if (!safeEqual(signature, signTokenPayload(payloadB64))) {
    return { ok: false, reason: "invalid" };
  }

  let payload: SliderTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as SliderTokenPayload;
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (payload.v !== TOKEN_VERSION || payload.p !== PURPOSE || payload.k !== KIND) {
    return { ok: false, reason: "invalid" };
  }
  if (typeof payload.n !== "string" || typeof payload.e !== "number") {
    return { ok: false, reason: "malformed" };
  }

  if (payload.e * 1000 <= now) return { ok: false, reason: "expired" };
  if (isNonceConsumed(payload.n)) return { ok: false, reason: "replayed" };

  // The answer is not in the token, so an unknown nonce means the challenge is
  // gone: swept, aged out, or lost to a restart. Either way the client has to
  // fetch a new one, which is exactly what `expired` tells it to do.
  const challenge = getChallenge(payload.n, now);
  if (!challenge) return { ok: false, reason: "expired" };

  if (typeof solution.x !== "number" || !Number.isFinite(solution.x)) {
    return { ok: false, reason: "malformed" };
  }
  if (Math.abs(solution.x - challenge.x) > getLoginSliderTolerance()) {
    const left = chargeChallengeFailure(payload.n, getLoginCaptchaAttempts(), now);
    // Out of budget: the challenge is spent, so tell the client to start over
    // rather than let it keep guessing.
    return { ok: false, reason: left > 0 ? "invalid" : "expired" };
  }

  if (!trajectoryLooksReal(solution.points, solution.duration, solution.x)) {
    logger.warn(
      `Login slider rejected a drag that did not look human (x=${round2(solution.x)} target=${challenge.x})`,
    );
    // The position already matched, so this challenge is worth nothing either
    // way — burn it. Otherwise `trajectory` would confirm a correct guess and
    // hand a script the answer for free.
    dropChallenge(payload.n);
    consumeNonce(payload.n, payload.e * 1000, now);
    return { ok: false, reason: "trajectory" };
  }

  dropChallenge(payload.n);
  consumeNonce(payload.n, payload.e * 1000, now);
  return { ok: true };
}
