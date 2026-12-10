<template>
  <div class="slider-captcha">
    <div
      ref="stageEl"
      class="sc-stage"
      :class="{ 'is-dragging': dragging }"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <img
        v-if="background"
        class="sc-bg"
        :src="background"
        alt=""
        draggable="false"
      />
      <img
        v-if="pieceImage"
        class="sc-piece"
        :src="pieceImage"
        :style="pieceStyle"
        alt=""
        draggable="false"
        @pointerdown="onPiecePointerDown"
      />
    </div>

    <div
      ref="trackEl"
      class="sc-track"
      :class="{ 'is-dragging': dragging, 'is-placed': placed }"
      role="slider"
      tabindex="0"
      aria-label="拖动拼图块或下方滑块，把拼图块移入缺口"
      :aria-valuemin="0"
      :aria-valuemax="100"
      :aria-valuenow="Math.round(percent)"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKeyDown"
      @keyup="onKeyUp"
    >
      <div class="sc-fill" :style="{ width: `${offset + HANDLE_SIZE / 2}px` }"></div>
      <div class="sc-handle" :style="{ transform: `translateX(${offset}px)` }" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 5.5 15.5 12 9 18.5" />
        </svg>
      </div>
      <span v-if="hintText" class="sc-hint">{{ hintText }}</span>
    </div>

    <p v-if="failed" class="sc-fail">{{ failMessage }}</p>
    <button v-if="failed" type="button" class="sc-retry" @click="refresh">重新加载验证</button>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api/client';

/**
 * Self-hosted slider puzzle.
 *
 * The server sends two images — the background with its gap, and the piece —
 * and keeps the correct position in its own memory, handing back only a token
 * that names the challenge. This component moves the piece and reports where
 * the user dropped it. It never learns the answer, so a tampered client cannot
 * do better than a lucky guess inside the server's tolerance window.
 */

interface SliderChallenge {
  mode: 'slider';
  background: string;
  piece_image: string;
  piece_y: number;
  token: string;
  expires_at: number;
  width: number;
  height: number;
  piece: number;
  /** Transparent margin around the silhouette inside the piece image. */
  piece_pad: number;
  piece_image_width: number;
  piece_image_height: number;
  max_x: number;
  tolerance: number;
}

const emit = defineEmits<{ (e: 'change', payload: string): void }>();

const HANDLE_SIZE = 40;
/** Server-side floors, mirrored so we do not send a payload it will reject. */
const MIN_DURATION_MS = 60;
const MAX_SAMPLES = 120;

const trackEl = ref<HTMLElement | null>(null);
const stageEl = ref<HTMLElement | null>(null);

const background = ref('');
const pieceImage = ref('');
const loading = ref(true);
const failed = ref(false);
const failMessage = ref('');
const placed = ref(false);
const dragging = ref(false);
const percent = ref(0);

const challenge = ref<SliderChallenge | null>(null);

/** Usable handle travel in CSS pixels; 1 until the first layout pass. */
const travel = ref(1);
const offset = computed(() => (percent.value / 100) * travel.value);

/**
 * The piece is positioned in percentages of the stage, so it tracks the image
 * as the layout resizes without measuring anything.
 *
 * The image carries a transparent margin around the silhouette, so both offsets
 * shift back by that margin: `left` is where the image starts, not where the
 * gap starts.
 */
const pieceStyle = computed(() => {
  const current = challenge.value;
  if (!current) return { display: 'none' };
  const x = (percent.value / 100) * current.max_x;
  const pad = current.piece_pad;
  return {
    left: `${((x - pad) / current.width) * 100}%`,
    top: `${((current.piece_y - pad) / current.height) * 100}%`,
    height: `${(current.piece_image_height / current.height) * 100}%`,
  };
});

const hintText = computed(() => {
  if (loading.value) return '正在加载验证...';
  if (failed.value) return '';
  if (dragging.value) return '';
  if (placed.value) return '已放置，正在验证...';
  return '拖动拼图块或下方滑块，把它移入缺口';
});

let pointerId: number | null = null;
let startClientX = 0;
let startPercent = 0;
let startedAt = 0;
let samples: Array<[number, number]> = [];
/** Element holding the pointer capture for the current drag, if any. */
let captureEl: HTMLElement | null = null;
/**
 * Pixels of horizontal travel that equal 100 percent for the current drag.
 * The track and the stage are different scales: the handle crosses the whole
 * bar, while the piece crosses only `max_x` of the picture.
 */
let dragTravel = 1;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

function measure(): void {
  const track = trackEl.value;
  if (!track) return;
  travel.value = Math.max(1, track.clientWidth - HANDLE_SIZE);
}

/**
 * Pointer travel, in CSS pixels, that takes the piece from 0 to 100 percent.
 * The picture is scaled to the stage width, so the piece covers `max_x / width`
 * of that rendered width.
 */
function pieceTravel(): number {
  const stage = stageEl.value;
  const current = challenge.value;
  if (!stage || !current || !stage.clientWidth) return 1;
  return (current.max_x / current.width) * stage.clientWidth;
}

function recordSample(nextPercent: number): void {
  const t = Math.round(performance.now() - startedAt);
  const last = samples[samples.length - 1];
  if (last && last[0] === t && Math.abs(last[1] - nextPercent) < 0.05) return;
  samples.push([t, round2(nextPercent)]);
  if (samples.length > MAX_SAMPLES) samples.shift();
}

/** Reset to the starting position without submitting anything. */
function cancel(): void {
  placed.value = false;
  percent.value = 0;
  emit('change', '');
}

/**
 * Build and emit the solution if this attempt is worth sending. Returns false
 * when the drag was too short or too sparse — the server applies the same
 * floors, so sending it would only produce a generic rejection.
 */
function buildSolution(): boolean {
  const current = challenge.value;
  if (!current || percent.value < 1) return false;
  const duration = Math.round(performance.now() - startedAt);
  if (duration < MIN_DURATION_MS || samples.length < 3) return false;
  const solution = {
    token: current.token,
    x: round2(percent.value),
    duration,
    points: samples,
  };
  placed.value = true;
  // Base64 of ASCII-only JSON; the server accepts either this or the object.
  emit('change', btoa(JSON.stringify(solution)));
  return true;
}

/**
 * Start a drag from either entry point. `travelPx` is how far the pointer must
 * move to take the piece from 0 to 100 percent, so the piece keeps up with the
 * cursor 1:1 no matter which surface the user grabbed.
 */
function beginDrag(event: PointerEvent, travelPx: number): void {
  if (loading.value || failed.value || !challenge.value) return;
  if (event.button !== undefined && event.button !== 0) return;
  event.preventDefault();
  // preventDefault suppresses the implicit focus, so take it explicitly and let
  // the user carry on with the arrow keys afterwards.
  trackEl.value?.focus();
  pointerId = event.pointerId;
  // Capture on the stage so moves keep arriving after the pointer leaves the
  // piece — which it does immediately, since the piece is what moves.
  captureEl = stageEl.value ?? (event.currentTarget as HTMLElement | null);
  captureEl?.setPointerCapture?.(event.pointerId);
  dragTravel = Math.max(1, travelPx);
  dragging.value = true;
  placed.value = false;
  startClientX = event.clientX;
  startPercent = percent.value;
  startedAt = performance.now();
  samples = [[0, round2(percent.value)]];
}

/** Dragging the handle: 100 percent spans the whole track. */
function onPointerDown(event: PointerEvent): void {
  measure();
  beginDrag(event, travel.value);
}

/** Dragging the piece itself: 100 percent spans the piece's own travel. */
function onPiecePointerDown(event: PointerEvent): void {
  beginDrag(event, pieceTravel());
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value || pointerId !== event.pointerId) return;
  const next = clamp(startPercent + ((event.clientX - startClientX) / dragTravel) * 100, 0, 100);
  percent.value = next;
  recordSample(next);
}

function onPointerUp(event: PointerEvent): void {
  if (!dragging.value || pointerId !== event.pointerId) return;
  dragging.value = false;
  pointerId = null;
  captureEl?.releasePointerCapture?.(event.pointerId);
  captureEl = null;
  recordSample(percent.value);
  if (!buildSolution()) cancel();
}

function onKeyDown(event: KeyboardEvent): void {
  if (loading.value || failed.value || !challenge.value) return;
  const step = event.shiftKey ? 5 : 1;
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
    event.preventDefault();
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
    event.preventDefault();
  } else {
    return;
  }
  if (!samples.length) {
    startedAt = performance.now();
    samples = [[0, round2(percent.value)]];
  }
  const delta = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? step : -step;
  percent.value = clamp(percent.value + delta, 0, 100);
  recordSample(percent.value);
  placed.value = false;
  emit('change', '');
}

function onKeyUp(event: KeyboardEvent): void {
  if (!event.key.startsWith('Arrow')) return;
  if (samples.length < 3) {
    // Too few steps to describe a drag yet: keep the position, wait for more.
    placed.value = false;
    emit('change', '');
    return;
  }
  buildSolution();
}

async function refresh(): Promise<void> {
  loading.value = true;
  failed.value = false;
  failMessage.value = '';
  placed.value = false;
  dragging.value = false;
  pointerId = null;
  captureEl = null;
  percent.value = 0;
  samples = [];
  emit('change', '');
  try {
    const res = await api.captchaChallenge();
    challenge.value = res;
    background.value = res.background;
    pieceImage.value = res.piece_image;
    measure();
  } catch (err: any) {
    failed.value = true;
    background.value = '';
    pieceImage.value = '';
    challenge.value = null;
    // A 429 is not a broken widget: retrying immediately just fails again, so
    // say how long to wait instead of inviting another click.
    failMessage.value =
      err?.status === 429
        ? `请求过于频繁，请 ${err.retryAfter ?? 30} 秒后再试`
        : '验证加载失败，请重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  measure();
  void refresh();
});

defineExpose({ refresh });
</script>

<style scoped>
.slider-captcha {
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: none;
}

.sc-stage {
  position: relative;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  overflow: hidden;
  background: var(--bg-hover);
  line-height: 0;
  touch-action: none;
}

.sc-bg {
  display: block;
  width: 100%;
  height: auto;
}

.sc-piece {
  position: absolute;
  width: auto;
  touch-action: none;
  cursor: grab;
  filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.45));
}

.sc-stage.is-dragging {
  cursor: grabbing;
}

.sc-stage.is-dragging .sc-piece {
  cursor: grabbing;
}

.sc-track {
  position: relative;
  height: 40px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-hover);
  overflow: hidden;
  touch-action: none;
  cursor: grab;
  outline: none;
}

.sc-track:focus-visible {
  border-color: var(--brand-1);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.18);
}

.sc-track.is-dragging {
  cursor: grabbing;
}

.sc-fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--brand-1);
  opacity: 0.16;
  transition: width 0.12s ease;
}

.sc-track.is-dragging .sc-fill {
  transition: none;
}

.sc-handle {
  position: absolute;
  top: 0;
  left: 0;
  width: 40px;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  transition: transform 0.12s ease;
}

.sc-track.is-dragging .sc-handle {
  transition: none;
  color: var(--brand-1);
  border-color: var(--brand-1);
}

.sc-track.is-placed .sc-handle {
  color: var(--brand-1);
  border-color: var(--brand-1);
}

.sc-hint {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-left: 44px;
  font-size: 12.5px;
  color: var(--text-muted);
  pointer-events: none;
}

.sc-fail {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12.5px;
}

.sc-retry {
  align-self: flex-start;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--brand-1);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
</style>
