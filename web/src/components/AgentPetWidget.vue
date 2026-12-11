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
      expanded,
    }"
    :style="dockStyle"
  >
    <div v-if="expanded && !isDragging" class="pet-popover card">
      <div class="pet-pop-head">
        <div class="pet-pop-title">
          <SvgIcon name="bot" :size="15" />
          <strong>织灵 · 实时会话</strong>
        </div>
        <span class="badge" :class="runningCount ? 'badge-cyan' : 'badge-green'">
          {{ runningCount ? `${runningCount} 个执行中` : '在线待命' }}
        </span>
      </div>

      <div v-if="panelItems.length" class="pet-list">
        <button
          v-for="item in panelItems"
          :key="item.key"
          type="button"
          class="pet-row"
          :title="`进入智造工坊并接管「${item.title}」`"
          @click="openSession(item)"
        >
          <span class="pet-row-dot" :class="{ live: item.running }"></span>
          <span class="pet-row-body">
            <span class="pet-row-top">
              <strong class="pet-row-agent">{{ item.agentName }}</strong>
              <span class="pet-row-state" :class="{ live: item.running }">{{ item.timeLabel }}</span>
            </span>
            <span class="pet-row-title">{{ item.title }}</span>
            <span class="pet-row-detail" :class="{ live: item.running }">{{ item.detail }}</span>
          </span>
          <SvgIcon name="chevron-right" :size="13" class="pet-row-go" />
        </button>
      </div>
      <div v-else-if="panelLoading" class="pet-idle">正在读取最近会话…</div>
      <div v-else class="pet-idle">暂无进行中或最近的会话，可在智造工坊发起一次创作。</div>

      <div class="pet-pop-tip">点击会话直达工坊并接管 · 拖动圆形按钮可换位置</div>
    </div>

    <div v-if="isBusy && !expanded && !isDragging" class="pet-bubble" :title="bubbleText">
      <span class="pet-bubble-text">{{ bubbleText }}</span>
    </div>

    <button
      ref="orbRef"
      type="button"
      class="pet-orb"
      :class="{ active: isBusy, opened: expanded }"
      :title="`${statusText}（点击查看会话，按住可拖动）`"
      @pointerdown="onPointerDown"
      @click="onOrbClick"
    >
      <SvgIcon :name="isBusy ? 'zap' : 'sparkles'" :size="20" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, sessionList } from '../api/client';
import { sessionStore } from '../stores/session';
import SvgIcon from './SvgIcon.vue';

const emit = defineEmits<{
  (e: 'open-session', payload: { agentId: string; sessionId: string }): void;
}>();

const STORAGE_KEY = 'loomcraft_pet_dock_pos_v1';
const EDGE_MARGIN = 10;
const VERTICAL_MARGIN = 14;
const DRAG_THRESHOLD = 5;
const ORB_SIZE = 54;
const PANEL_LIMIT = 3;
const PANEL_REFRESH_MS = 15000;

const dockRef = ref<HTMLElement | null>(null);
const orbRef = ref<HTMLElement | null>(null);
const expanded = ref(false);
const isDragging = ref(false);
const dockSide = ref<'left' | 'right'>('right');
const posX = ref(0);
const posY = ref(0);
const initialized = ref(false);

const recentSessions = ref<any[]>([]);
const agentNames = ref<Record<string, string>>({});
const panelLoading = ref(false);

let activePointerId: number | null = null;
let pointerStartX = 0;
let pointerStartY = 0;
let originX = 0;
let originY = 0;
let movedDuringDrag = false;
let suppressNextClick = false;
let panelTimer: number | null = null;
let panelRequestSeq = 0;

const activities = computed(() => sessionStore.activeActivities.filter((a) => a.status === 'running'));
const runningCount = computed(() => activities.value.length);
const isBusy = computed(() => runningCount.value > 0);

const statusText = computed(() => {
  if (runningCount.value === 1) return activities.value[0].label || '智能体执行中';
  if (runningCount.value > 1) return `${runningCount.value} 个会话执行中`;
  return sessionStore.wsStatus === 'connected' ? '织灵在线' : '织灵待命';
});

/** Bubble reports the live step, or how many conversations are running at once. */
const bubbleText = computed(() => {
  if (runningCount.value === 0) return '';
  if (runningCount.value === 1) return activities.value[0].label || '正在处理任务';
  return `${runningCount.value} 个会话执行中`;
});

interface PanelItem {
  key: string;
  agentId: string;
  sessionId: string;
  agentName: string;
  title: string;
  detail: string;
  running: boolean;
  timeLabel: string;
}

const panelItems = computed<PanelItem[]>(() => {
  const items: PanelItem[] = [];
  const seen = new Set<string>();
  const byKey = new Map<string, any>(
    recentSessions.value.map((s) => [`${s.agent_id}::${s.id}`, s]),
  );

  // Running conversations come first: that is what the orb is reporting.
  for (const act of activities.value) {
    const sessionId = String(act.session_id || '');
    const key = `${act.agent_id}::${sessionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const session = sessionId ? byKey.get(key) : null;
    items.push({
      key,
      agentId: act.agent_id,
      sessionId,
      agentName: agentNameOf(act.agent_id),
      title: String(session?.title || (sessionId ? '进行中的会话' : '新的对话')),
      detail: act.label || '正在处理任务',
      running: true,
      timeLabel: '执行中',
    });
  }

  // Then the most recently touched conversations, so the panel is useful when idle.
  for (const session of recentSessions.value) {
    const key = `${session.agent_id}::${session.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      key,
      agentId: String(session.agent_id || ''),
      sessionId: String(session.id || ''),
      agentName: agentNameOf(String(session.agent_id || '')),
      title: String(session.title || '未命名会话'),
      detail: previewText(session),
      running: false,
      timeLabel: relativeTime(session.last_message_at || session.updated_at),
    });
  }

  return items.slice(0, PANEL_LIMIT);
});

function agentNameOf(agentId: string): string {
  return agentNames.value[agentId] || agentId || '智能体';
}

function previewText(session: any): string {
  const preview = plainText(session.preview);
  if (!preview) {
    return Number(session.message_count || 0) > 0 ? '暂无更多内容' : '尚无对话内容';
  }
  // `inbound` is the human, `outbound` is the agent's reply.
  return String(session.last_direction || '') === 'inbound' ? `你：${preview}` : preview;
}

/** Markdown leftovers (`**bold**`, `` `code` ``, links) read as noise in a one-line preview. */
function plainText(raw: unknown): string {
  return String(raw || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 56);
}

function relativeTime(raw: unknown): string {
  let ms = Number(raw || 0);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1e12) ms *= 1000;
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function loadPanelData() {
  const seq = ++panelRequestSeq;
  panelLoading.value = true;
  try {
    const needAgents = Object.keys(agentNames.value).length === 0;
    const [sessionRes, agentRes] = await Promise.all([
      api.sessions('', 'active').catch(() => null),
      needAgents ? api.agents().catch(() => null) : Promise.resolve(null),
    ]);
    if (seq !== panelRequestSeq) return;
    if (sessionRes) recentSessions.value = sessionList(sessionRes);
    const agents = Array.isArray((agentRes as any)?.agents) ? (agentRes as any).agents : null;
    if (agents) {
      const map: Record<string, string> = {};
      for (const agent of agents) {
        const id = String(agent?.id || '');
        if (id) map[id] = String(agent?.name || id);
      }
      agentNames.value = map;
    }
  } finally {
    if (seq === panelRequestSeq) panelLoading.value = false;
  }
}

function startPanelRefresh() {
  stopPanelRefresh();
  panelTimer = window.setInterval(() => {
    if (expanded.value && !isDragging.value) void loadPanelData();
  }, PANEL_REFRESH_MS);
}

function stopPanelRefresh() {
  if (panelTimer !== null) {
    window.clearInterval(panelTimer);
    panelTimer = null;
  }
}

function openSession(item: PanelItem) {
  if (!item.agentId) return;
  expanded.value = false;
  emit('open-session', { agentId: item.agentId, sessionId: item.sessionId });
}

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
    w: rect && rect.width > 0 ? rect.width : ORB_SIZE,
    h: rect && rect.height > 0 ? rect.height : ORB_SIZE,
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

watch(expanded, (open) => {
  if (open) {
    void loadPanelData();
    startPanelRefresh();
  } else {
    stopPanelRefresh();
  }
});

onMounted(async () => {
  await nextTick();
  restorePosition();
  window.addEventListener('resize', onWindowResize);
  document.addEventListener('pointerdown', onDocumentPointerDown);
  // Warm the cache so the bubble can name the conversation it reports.
  void loadPanelData();
});

watch(statusText, async () => {
  if (!initialized.value || isDragging.value) return;
  await nextTick();
  snapToEdge(dockSide.value, false);
});

onBeforeUnmount(() => {
  stopPanelRefresh();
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

/* ── Expanded conversation panel ─────────────────────────────── */
.pet-popover {
  position: absolute;
  width: min(312px, calc(100vw - 24px));
  padding: 14px;
  font-size: 12.5px;
  bottom: calc(100% + 12px);
  z-index: 801;
}
.pet-dock.pop-below .pet-popover {
  bottom: auto;
  top: calc(100% + 12px);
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
.pet-list { display: flex; flex-direction: column; gap: 6px; }
.pet-row {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 10px;
  border-radius: 11px;
  border: 1px solid transparent;
  background: var(--bg-elevated);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
}
.pet-row:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  transform: translateY(-1px);
}
.pet-row-dot {
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--text-muted);
  flex-shrink: 0;
}
.pet-row-dot.live {
  background: var(--brand-2);
  box-shadow: 0 0 9px var(--brand-2);
  animation: petDot 1.4s infinite ease-in-out;
}
.pet-row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pet-row-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.pet-row-agent {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pet-row-state { font-size: 10.5px; color: var(--text-muted); flex-shrink: 0; }
.pet-row-state.live { color: var(--brand-2); font-weight: 700; }
.pet-row-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pet-row-detail {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.pet-row-detail.live { color: var(--brand-2); }
.pet-row-go { margin-top: 4px; color: var(--text-muted); flex-shrink: 0; }
.pet-row:hover .pet-row-go { color: var(--brand-1); }
.pet-idle { color: var(--text-secondary); line-height: 1.55; }
.pet-pop-tip {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11px;
  color: var(--text-muted);
}

/* ── Status bubble (above the orb, hugging its edge) ─────────── */
.pet-bubble {
  position: absolute;
  bottom: calc(100% + 9px);
  max-width: 224px;
  padding: 6px 11px;
  border-radius: 12px;
  background: var(--bg-surface-solid);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-card);
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  z-index: 799;
  animation: petBubbleIn 0.18s ease-out;
}
.pet-dock.dock-left .pet-bubble {
  left: 0;
  border-bottom-left-radius: 4px;
}
.pet-dock.dock-right .pet-bubble {
  right: 0;
  border-bottom-right-radius: 4px;
}
.pet-bubble-text { display: block; overflow: hidden; text-overflow: ellipsis; }
@keyframes petBubbleIn {
  from { opacity: 0; transform: translateY(4px) scale(0.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

/* ── Collapsed orb: a single circle ──────────────────────────── */
.pet-orb {
  position: relative;
  width: 54px;
  height: 54px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-solid);
  color: var(--text-secondary);
  box-shadow: var(--shadow-glow);
  cursor: grab;
  touch-action: none;
  transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
}
.pet-orb::before {
  content: '';
  position: absolute;
  inset: -5px;
  border-radius: 50%;
  border: 1.5px solid rgba(99, 102, 241, 0.5);
  opacity: 0;
  pointer-events: none;
}
.pet-dock.active .pet-orb::before {
  opacity: 1;
  animation: petRing 1.9s infinite ease-out;
}
.pet-dock.dragging .pet-orb {
  cursor: grabbing;
  transform: scale(1.05);
  box-shadow: 0 14px 32px rgba(99, 102, 241, 0.35);
}
.pet-dock:not(.dragging) .pet-orb:hover { transform: translateY(-2px); }
.pet-dock.active .pet-orb {
  background: var(--brand-grad);
  color: #fff;
  border-color: transparent;
  box-shadow: 0 12px 30px rgba(99, 102, 241, 0.46);
}
.pet-orb.opened { box-shadow: 0 0 0 2px var(--bg-app), 0 0 0 4px var(--border-strong); }
@keyframes petRing {
  0% { transform: scale(0.94); opacity: 0.85; }
  70% { transform: scale(1.2); opacity: 0; }
  100% { transform: scale(1.2); opacity: 0; }
}
@keyframes petDot {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
</style>
