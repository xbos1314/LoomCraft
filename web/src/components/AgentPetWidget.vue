<template>
  <div
    ref="dockRef"
    class="pet-dock"
    :class="{
      active: isBusy,
      dragging: isDragging,
      'dock-left': dockSide === 'left',
      'dock-right': dockSide === 'right',
      'pop-below': popBelow,
    }"
    :style="dockStyle"
  >
    <div v-if="expanded && !isDragging" class="pet-popover card">
      <div class="pet-pop-head">
        <div class="pet-pop-title">
          <SvgIcon name="bot" :size="16" />
          <strong>织灵 · 智能体实时伴侣</strong>
        </div>
        <span class="badge" :class="isBusy ? 'badge-cyan' : 'badge-green'">
          {{ isBusy ? '协同智造中' : '在线待命' }}
        </span>
      </div>
      <div v-if="activities.length" class="pet-list">
        <div v-for="act in activities" :key="act.agent_id" class="pet-act">
          <span class="dot"></span>
          <div style="min-width: 0;">
            <div class="pet-act-title">{{ act.agent_id }}</div>
            <div class="pet-act-label">{{ act.label }}</div>
          </div>
        </div>
      </div>
      <div v-else class="pet-idle">
        当前所有 AI 智能体均处于就绪态，随时可在智造工坊发起小程序或小游戏创作任务。
      </div>
      <div class="pet-pop-tip">按住按钮可拖动至任意高度，松手自动贴边</div>
    </div>

    <button
      ref="orbRef"
      type="button"
      class="pet-orb"
      :title="`${statusText}（可拖动移动并自动贴边，点击查看状态）`"
      @pointerdown="onPointerDown"
      @click="onOrbClick"
    >
      <span class="orb-icon" :class="{ pulse: isBusy }">
        <SvgIcon :name="isBusy ? 'zap' : 'sparkles'" :size="15" />
      </span>
      <span class="pet-caption">{{ statusText }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { sessionStore } from '../stores/session';
import SvgIcon from './SvgIcon.vue';

const STORAGE_KEY = 'loomcraft_pet_dock_pos_v1';
const EDGE_MARGIN = 10;
const VERTICAL_MARGIN = 14;
const DRAG_THRESHOLD = 5;

const dockRef = ref<HTMLElement | null>(null);
const orbRef = ref<HTMLElement | null>(null);
const expanded = ref(false);
const isDragging = ref(false);
const dockSide = ref<'left' | 'right'>('right');
const posX = ref(0);
const posY = ref(0);
const initialized = ref(false);

let activePointerId: number | null = null;
let pointerStartX = 0;
let pointerStartY = 0;
let originX = 0;
let originY = 0;
let movedDuringDrag = false;
let suppressNextClick = false;

const activities = computed(() => sessionStore.activeActivities);
const isBusy = computed(() => activities.value.length > 0);
const statusText = computed(() => {
  if (activities.value.length > 0) {
    return activities.value[0].label || '智能体执行中';
  }
  return sessionStore.wsStatus === 'connected' ? '织灵在线' : '织灵待命';
});

const popBelow = computed(() => {
  if (typeof window === 'undefined') return false;
  return posY.value < window.innerHeight * 0.42;
});

const dockStyle = computed(() => {
  if (!initialized.value) {
    return { right: '14px', bottom: '18px' };
  }
  return {
    left: `${Math.round(posX.value)}px`,
    top: `${Math.round(posY.value)}px`,
  };
});

function getOrbSize() {
  const rect = orbRef.value?.getBoundingClientRect();
  return {
    w: rect && rect.width > 0 ? rect.width : 124,
    h: rect && rect.height > 0 ? rect.height : 46,
  };
}

function clampY(y: number, h: number): number {
  const maxY = Math.max(VERTICAL_MARGIN, window.innerHeight - h - VERTICAL_MARGIN);
  return Math.min(maxY, Math.max(VERTICAL_MARGIN, y));
}

function clampX(x: number, w: number): number {
  const maxX = Math.max(EDGE_MARGIN, window.innerWidth - w - EDGE_MARGIN);
  return Math.min(maxX, Math.max(EDGE_MARGIN, x));
}

function snapToEdge(side?: 'left' | 'right', save = true) {
  const { w, h } = getOrbSize();
  const targetSide = side || (posX.value + w / 2 < window.innerWidth / 2 ? 'left' : 'right');
  dockSide.value = targetSide;
  posX.value = targetSide === 'left' ? EDGE_MARGIN : Math.max(EDGE_MARGIN, window.innerWidth - w - EDGE_MARGIN);
  posY.value = clampY(posY.value, h);
  if (save) {
    const availH = Math.max(1, window.innerHeight - h - VERTICAL_MARGIN * 2);
    const yRatio = Math.max(0, Math.min(1, (posY.value - VERTICAL_MARGIN) / availH));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ side: targetSide, yRatio }));
    } catch {
      // ignore storage errors
    }
  }
}

function restorePosition() {
  const { w, h } = getOrbSize();
  let savedSide: 'left' | 'right' = 'right';
  let savedRatio = 0.92;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.side === 'left' || parsed?.side === 'right') savedSide = parsed.side;
      if (typeof parsed?.yRatio === 'number' && Number.isFinite(parsed.yRatio)) {
        savedRatio = Math.max(0, Math.min(1, parsed.yRatio));
      }
    }
  } catch {
    // ignore
  }
  const availH = Math.max(0, window.innerHeight - h - VERTICAL_MARGIN * 2);
  posY.value = clampY(VERTICAL_MARGIN + availH * savedRatio, h);
  dockSide.value = savedSide;
  posX.value = savedSide === 'left' ? EDGE_MARGIN : Math.max(EDGE_MARGIN, window.innerWidth - w - EDGE_MARGIN);
  initialized.value = true;
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  if (!initialized.value) restorePosition();
  activePointerId = e.pointerId;
  pointerStartX = e.clientX;
  pointerStartY = e.clientY;
  originX = posX.value;
  originY = posY.value;
  movedDuringDrag = false;
  try {
    (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
  } catch {
    // ignore
  }
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
}

function onPointerMove(e: PointerEvent) {
  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  const dx = e.clientX - pointerStartX;
  const dy = e.clientY - pointerStartY;
  if (!movedDuringDrag && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
    movedDuringDrag = true;
    isDragging.value = true;
    expanded.value = false;
  }
  if (!movedDuringDrag) return;
  const { w, h } = getOrbSize();
  posX.value = clampX(originX + dx, w);
  posY.value = clampY(originY + dy, h);
}

function onPointerUp(e: PointerEvent) {
  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerUp);
  activePointerId = null;

  if (movedDuringDrag) {
    isDragging.value = false;
    suppressNextClick = true;
    snapToEdge(undefined, true);
    window.setTimeout(() => {
      suppressNextClick = false;
    }, 60);
  }
}

function onOrbClick() {
  if (suppressNextClick) return;
  expanded.value = !expanded.value;
}

function onWindowResize() {
  if (!initialized.value) return;
  snapToEdge(dockSide.value, false);
}

function onDocumentPointerDown(e: PointerEvent) {
  if (!expanded.value) return;
  const target = e.target as Node | null;
  if (dockRef.value && target && !dockRef.value.contains(target)) {
    expanded.value = false;
  }
}

onMounted(async () => {
  await nextTick();
  restorePosition();
  window.addEventListener('resize', onWindowResize);
  document.addEventListener('pointerdown', onDocumentPointerDown);
});

watch(statusText, async () => {
  if (!initialized.value || isDragging.value) return;
  await nextTick();
  snapToEdge(dockSide.value, false);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize);
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerUp);
});
</script>

<style scoped>
.pet-dock {
  position: fixed;
  z-index: 800;
  transition: left 0.28s cubic-bezier(0.22, 1, 0.36, 1), top 0.28s cubic-bezier(0.22, 1, 0.36, 1);
  user-select: none;
  -webkit-user-select: none;
}
.pet-dock.dragging {
  transition: none;
}
.pet-popover {
  position: absolute;
  width: min(296px, calc(100vw - 24px));
  padding: 15px;
  font-size: 12.5px;
  bottom: calc(100% + 10px);
  z-index: 801;
}
.pet-dock.pop-below .pet-popover {
  bottom: auto;
  top: calc(100% + 10px);
}
.pet-dock.dock-right .pet-popover {
  right: 0;
  left: auto;
}
.pet-dock.dock-left .pet-popover {
  left: 0;
  right: auto;
}
.pet-pop-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 8px; }
.pet-pop-title { display: inline-flex; align-items: center; gap: 6px; color: var(--text-primary); }
.pet-list { display: flex; flex-direction: column; gap: 8px; }
.pet-act { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 10px; background: var(--bg-elevated); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--brand-2); box-shadow: 0 0 10px var(--brand-2); flex-shrink: 0; }
.pet-act-title { font-weight: 700; font-size: 12px; }
.pet-act-label { color: var(--text-secondary); font-size: 11.5px; }
.pet-idle { color: var(--text-secondary); line-height: 1.55; }
.pet-pop-tip {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11px;
  color: var(--text-muted);
}
.pet-orb {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px 8px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-solid);
  color: var(--text-primary);
  box-shadow: var(--shadow-glow);
  cursor: grab;
  touch-action: none;
  white-space: nowrap;
  transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}
.pet-dock.dragging .pet-orb {
  cursor: grabbing;
  transform: scale(1.04);
  box-shadow: 0 14px 32px rgba(99, 102, 241, 0.35);
}
.pet-dock:not(.dragging) .pet-orb:hover {
  transform: translateY(-2px);
}
.pet-dock.active .pet-orb {
  background: var(--brand-grad);
  color: #fff;
  border-color: transparent;
}
.orb-icon {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(99, 102, 241, 0.16);
  color: #818cf8;
  flex-shrink: 0;
}
.pet-dock.active .orb-icon { background: rgba(255, 255, 255, 0.2); color: #fff; }
.orb-icon.pulse { animation: petPulse 1.5s infinite ease-in-out; }
.pet-caption { font-size: 12.5px; font-weight: 700; }
@keyframes petPulse {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.12); }
}
</style>
