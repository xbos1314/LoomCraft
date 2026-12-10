<template>
  <section
    ref="panelRef"
    class="trace-panel"
    :class="{ 'is-live': live, 'is-open': expanded, 'has-error': errorCount > 0 }"
  >
    <!-- ── collapsed summary header (always visible) ─────────────────────── -->
    <div
      class="trace-head"
      role="button"
      tabindex="0"
      :aria-expanded="expanded ? 'true' : 'false'"
      @click="toggleExpanded"
      @keydown.enter.prevent="toggleExpanded"
      @keydown.space.prevent="toggleExpanded"
    >
      <span v-if="live" class="trace-pulse" aria-hidden="true"></span>
      <span v-else class="trace-head__icon" :class="statusTone">
        <SvgIcon :name="statusIcon" :size="13" />
      </span>

      <span class="trace-head__text">
        <span class="trace-head__title">{{ headline }}</span>
        <span class="trace-head__meta">
          <span v-if="metaLine">{{ metaLine }}</span>
          <span v-if="live && elapsedLabel" class="trace-head__clock">
            <SvgIcon name="clock" :size="11" />
            <span>{{ elapsedLabel }}</span>
          </span>
        </span>
      </span>

      <span v-if="errorCount > 0" class="trace-badge trace-badge--error">含 {{ errorCount }} 次失败</span>
      <span v-else-if="truncated" class="trace-badge trace-badge--muted">详情已精简</span>

      <span class="trace-head__chevron" :class="{ 'is-open': expanded }">
        <SvgIcon name="chevron-right" :size="13" />
      </span>
    </div>

    <!-- ── expanded timeline ─────────────────────────────────────────────── -->
    <div v-if="expanded" class="trace-body">
      <div v-for="step in steps" :key="step.step" class="trace-step">
        <div class="trace-step__head">
          <span class="trace-step__badge">步骤 {{ step.step }}</span>
          <span v-if="step.thinkingDurationMs" class="trace-step__hint">
            思考 {{ formatDuration(step.thinkingDurationMs) }}
          </span>
        </div>

        <!-- thinking block -->
        <div v-if="step.thinking" class="trace-think">
          <div class="trace-think__head">
            <SvgIcon name="sparkles" :size="12" class="trace-think__ico" />
            <span class="trace-think__label">思考过程</span>
            <span class="trace-think__meta">{{ formatChars(step.thinking.length) }} 字</span>
            <button
              v-if="!live && step.thinking.length > 120"
              type="button"
              class="trace-link"
              @click.stop="toggleThinking(step.step)"
            >
              {{ isThinkingOpen(step.step) ? '收起' : '展开全部思考' }}
            </button>
          </div>
          <div
            class="trace-think__body"
            :class="{ 'is-clamped': !live && !isThinkingOpen(step.step) }"
          >
            <pre class="trace-pre trace-pre--think">{{ step.thinking }}</pre>
          </div>
        </div>

        <!-- tool cards -->
        <ul v-if="step.toolCalls.length" class="trace-tools">
          <li
            v-for="call in step.toolCalls"
            :key="call.id"
            class="trace-tool"
            :class="[`is-${call.status}`, { 'is-open': isToolOpen(call.id) }]"
          >
            <div
              class="trace-tool__row"
              role="button"
              tabindex="0"
              :aria-expanded="isToolOpen(call.id) ? 'true' : 'false'"
              @click="toggleTool(call.id)"
              @keydown.enter.prevent="toggleTool(call.id)"
              @keydown.space.prevent="toggleTool(call.id)"
            >
              <span class="trace-tool__icon" :data-cat="category(call)">
                <SvgIcon :name="categoryIcon(category(call))" :size="12" />
              </span>
              <span class="trace-tool__title">{{ call.presentation?.title || call.toolName }}</span>
              <code v-if="primaryTarget(call)" class="trace-chip" :title="primaryTarget(call)">{{ primaryTarget(call) }}</code>

              <span v-if="diffStat(call)" class="trace-diffstat">
                <span class="is-add">+{{ diffStat(call)!.added }}</span>
                <span class="is-del">-{{ diffStat(call)!.removed }}</span>
              </span>
              <span v-else-if="fileCount(call) > 1" class="trace-tool__count">{{ fileCount(call) }} 个文件</span>

              <span class="trace-tool__status">
                <SvgIcon v-if="call.status === 'running'" name="refresh" :size="12" class="trace-spin" />
                <SvgIcon v-else-if="call.status === 'error'" name="x" :size="12" class="trace-status--error" />
                <SvgIcon v-else name="check" :size="12" class="trace-status--ok" />
                <span v-if="call.durationMs !== undefined && call.status !== 'running'" class="trace-tool__ms">
                  {{ formatDuration(call.durationMs) }}
                </span>
              </span>
              <span class="trace-tool__chevron" :class="{ 'is-open': isToolOpen(call.id) }">
                <SvgIcon name="chevron-right" :size="12" />
              </span>
            </div>

            <div v-if="isToolOpen(call.id)" class="trace-tool__detail">
              <p v-if="call.presentation?.resultSummary" class="trace-tool__summary" :class="{ 'is-error': call.isError }">
                {{ call.presentation.resultSummary }}
              </p>

              <!-- red/green diff for edit_file -->
              <div v-if="diffFor(call.id)" class="trace-diff">
                <div class="trace-diff__col">
                  <div class="trace-diff__title">修改前</div>
                  <div class="trace-diff__body">
                    <div v-for="(line, idx) in diffFor(call.id)!.old" :key="`o${idx}`" class="trace-diff__line is-del">
                      <span class="trace-diff__sign">-</span><span class="trace-diff__text">{{ line }}</span>
                    </div>
                  </div>
                </div>
                <div class="trace-diff__col">
                  <div class="trace-diff__title">修改后</div>
                  <div class="trace-diff__body">
                    <div v-for="(line, idx) in diffFor(call.id)!.new" :key="`n${idx}`" class="trace-diff__line is-add">
                      <span class="trace-diff__sign">+</span><span class="trace-diff__text">{{ line }}</span>
                    </div>
                  </div>
                </div>
              </div>

              <!-- batch file list -->
              <div v-if="fileCount(call) > 1" class="trace-files">
                <div class="trace-detail__label">涉及文件</div>
                <ul class="trace-files__list">
                  <li v-for="(file, idx) in call.presentation!.files" :key="`f${idx}`" class="trace-files__item">
                    <span class="trace-files__op" :data-op="file.op">{{ fileOpLabel(file.op) }}</span>
                    <code class="trace-files__path" :title="file.path">{{ file.path }}</code>
                    <span v-if="fileSummaryText(file)" class="trace-files__stat">{{ fileSummaryText(file) }}</span>
                  </li>
                </ul>
              </div>

              <details v-if="call.presentation?.argsPreview" class="trace-detail">
                <summary class="trace-detail__summary">输入参数</summary>
                <pre class="trace-pre">{{ call.presentation.argsPreview }}</pre>
              </details>

              <details v-if="call.presentation?.resultPreview" class="trace-detail" :open="Boolean(call.isError)">
                <summary class="trace-detail__summary" :class="{ 'is-error': call.isError }">
                  {{ call.isError ? '错误详情' : '执行结果' }}
                </summary>
                <pre class="trace-pre" :class="{ 'is-error': call.isError }">{{ call.presentation.resultPreview }}</pre>
              </details>

              <p v-if="!hasDetail(call)" class="trace-detail__empty">该步骤无更多可展开明细</p>
            </div>
          </li>
        </ul>
      </div>

      <p v-if="!steps.length" class="trace-empty">正在准备执行…</p>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * ExecutionTracePanel — renders one turn's thinking / tool calls / file writes.
 *
 * Design constraints from the spec (§6.1) that must not regress:
 *  - Zero `v-html`: every trace/thinking/diff/tool-output string is rendered via
 *    text interpolation, so a tool that echoes `<script>` can never execute.
 *  - One component serves both the live (streaming) card and the stored history
 *    bubble, so the two states look identical.
 *  - Category colours come from CSS attribute selectors driven by `data-cat`,
 *    which keeps light/dark theming in one place.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import SvgIcon from './SvgIcon.vue';

type TraceCategory =
  | 'read' | 'write' | 'edit' | 'delete' | 'search' | 'build'
  | 'command' | 'web' | 'media' | 'memory' | 'other';

interface TraceFileChange {
  path: string;
  op: 'read' | 'write' | 'edit' | 'delete' | 'list';
  lineRange?: string;
  addedLines?: number;
  removedLines?: number;
  bytes?: number;
}

interface TracePresentation {
  category?: TraceCategory;
  title?: string;
  target?: string;
  action?: string;
  files?: TraceFileChange[];
  diff?: { path: string; oldText: string; newText: string };
  argsPreview?: string;
  resultSummary?: string;
  resultPreview?: string;
}

interface TraceToolCall {
  id: string;
  step: number;
  toolName: string;
  status: 'running' | 'success' | 'error';
  durationMs?: number;
  isError?: boolean;
  presentation?: TracePresentation;
}

interface TraceStep {
  step: number;
  thinking?: string;
  thinkingDurationMs?: number;
  toolCalls: TraceToolCall[];
}

interface TraceLike {
  turnId?: string;
  status?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  steps?: TraceStep[];
  truncated?: boolean;
  summary?: {
    stepCount?: number;
    toolCallCount?: number;
    errorCount?: number;
    thinkingChars?: number;
    filesRead?: number;
    filesWritten?: number;
  };
}

const props = withDefaults(
  defineProps<{
    trace: TraceLike;
    /** true = turn still running, false = already persisted history. */
    live?: boolean;
    defaultExpanded?: boolean;
  }>(),
  { live: false, defaultExpanded: undefined },
);

const panelRef = ref<HTMLElement | null>(null);
const userToggled = ref(false);
const expanded = ref(props.defaultExpanded ?? props.live);
const openTools = ref<Record<string, boolean>>({});
const openThinking = ref<Record<string, boolean>>({});
const now = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | null = null;

const steps = computed<TraceStep[]>(() => (Array.isArray(props.trace?.steps) ? props.trace.steps : []));
const errorCount = computed(() => {
  const summaryErrors = props.trace?.summary?.errorCount;
  if (typeof summaryErrors === 'number') return summaryErrors;
  return steps.value.reduce(
    (sum, step) => sum + step.toolCalls.filter((call) => call.status === 'error' || call.isError).length,
    0,
  );
});
const truncated = computed(() => Boolean(props.trace?.truncated));
const allCalls = computed<TraceToolCall[]>(() => steps.value.flatMap((step) => step.toolCalls));

const runningCall = computed<TraceToolCall | null>(
  () => allCalls.value.filter((call) => call.status === 'running').slice(-1)[0] || null,
);

function category(call: TraceToolCall): TraceCategory {
  return call.presentation?.category || 'other';
}

const CATEGORY_ICON: Record<TraceCategory, string> = {
  read: 'eye',
  write: 'save',
  edit: 'edit',
  delete: 'trash',
  search: 'search',
  build: 'hammer',
  command: 'code',
  web: 'globe',
  media: 'radio',
  memory: 'database',
  other: 'zap',
};

function categoryIcon(cat: TraceCategory): string {
  return CATEGORY_ICON[cat] || 'zap';
}

const CATEGORY_LABEL: Record<TraceCategory, string> = {
  read: '读',
  write: '写',
  edit: '改',
  delete: '删',
  search: '搜索',
  build: '构建',
  command: '命令',
  web: '网页',
  media: '媒体',
  memory: '记忆',
  other: '其他',
};

/** "读 2 · 改 2 · 构建 1" — the reader's fastest summary of what happened. */
const categoryBreakdown = computed(() => {
  const counts = new Map<TraceCategory, number>();
  for (const call of allCalls.value) {
    const cat = category(call);
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cat, count]) => `${CATEGORY_LABEL[cat]} ${count}`)
    .join(' · ');
});

const headline = computed(() => {
  if (props.live) {
    const running = runningCall.value;
    if (running) {
      const title = running.presentation?.title || running.toolName;
      const target = running.presentation?.target ? ` ${running.presentation.target}` : '';
      return `正在${title}${target}`;
    }
    if (steps.value.some((step) => step.thinking)) return '正在思考';
    return '正在输出回复';
  }
  return props.trace?.status === 'running' ? '执行中' : '思考与工具调用';
});

const statusTone = computed(() => {
  if (props.trace?.status === 'failed' || props.trace?.status === 'max_tokens') return 'is-error';
  if (props.trace?.status === 'aborted') return 'is-warn';
  return 'is-ok';
});

const statusIcon = computed(() => {
  const tone = statusTone.value;
  if (tone === 'is-error') return 'x-circle';
  if (tone === 'is-warn') return 'alert-triangle';
  return 'check-circle';
});

const metaLine = computed(() => {
  if (props.live) {
    const parts: string[] = [];
    if (steps.value.length) parts.push(`步骤 ${steps.value.length}`);
    if (allCalls.value.length) parts.push(`${allCalls.value.length} 次工具调用`);
    return parts.join(' · ');
  }
  const summary = props.trace?.summary;
  const thinkingChars = summary?.thinkingChars ?? 0;
  const parts: string[] = [];
  if (thinkingChars > 0) parts.push(`思考 ${formatChars(thinkingChars)} 字`);
  const toolCount = summary?.toolCallCount ?? allCalls.value.length;
  if (toolCount > 0) {
    const detail = categoryBreakdown.value ? `（${categoryBreakdown.value}）` : '';
    parts.push(`调用 ${toolCount} 次工具${detail}`);
  }
  if (!parts.length) parts.push('无工具调用');
  const duration = props.trace?.durationMs;
  if (typeof duration === 'number' && duration > 0) parts.push(formatDuration(duration));
  return parts.join(' · ');
});

const elapsedLabel = computed(() => {
  if (!props.live) return '';
  const startedAt = props.trace?.startedAt;
  if (!startedAt) return '';
  const elapsed = Math.max(0, (now.value || Date.now()) - startedAt);
  return formatDuration(elapsed);
});

function formatDuration(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function formatChars(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

function primaryTarget(call: TraceToolCall): string {
  return call.presentation?.target || '';
}

function fileCount(call: TraceToolCall): number {
  return call.presentation?.files?.length || 0;
}

function diffStat(call: TraceToolCall): { added: number; removed: number } | null {
  const file = call.presentation?.files?.[0];
  if (!file) return null;
  const added = file.addedLines;
  const removed = file.removedLines;
  if (typeof added !== 'number' && typeof removed !== 'number') return null;
  if (category(call) !== 'edit' && category(call) !== 'write') return null;
  return { added: added ?? 0, removed: removed ?? 0 };
}

function fileOpLabel(op: TraceFileChange['op']): string {
  switch (op) {
    case 'read': return '读';
    case 'write': return '写';
    case 'edit': return '改';
    case 'delete': return '删';
    default: return '列';
  }
}

function fileSummaryText(file: TraceFileChange): string {
  const parts: string[] = [];
  if (file.lineRange) parts.push(file.lineRange);
  if (typeof file.addedLines === 'number') parts.push(`${file.addedLines} 行`);
  if (typeof file.removedLines === 'number' && file.removedLines > 0) parts.push(`-${file.removedLines}`);
  if (typeof file.bytes === 'number' && file.bytes > 0) parts.push(`${file.bytes} B`);
  return parts.join(' · ');
}

/** Diff lines are pre-split once per call (bounded) to keep the template cheap. */
const diffCache = computed<Record<string, { old: string[]; new: string[] }>>(() => {
  const out: Record<string, { old: string[]; new: string[] }> = {};
  for (const call of allCalls.value) {
    const diff = call.presentation?.diff;
    if (!diff) continue;
    out[call.id] = {
      old: splitLines(diff.oldText),
      new: splitLines(diff.newText),
    };
  }
  return out;
});

function splitLines(text: string | undefined): string[] {
  const lines = String(text ?? '').split(/\r?\n/);
  return lines.length > 400 ? [...lines.slice(0, 399), '…（已截断）'] : lines;
}

function diffFor(id: string): { old: string[]; new: string[] } | null {
  return diffCache.value[id] || null;
}

function hasDetail(call: TraceToolCall): boolean {
  return Boolean(
    call.presentation?.diff ||
      fileCount(call) > 1 ||
      call.presentation?.argsPreview ||
      call.presentation?.resultPreview,
  );
}

function toggleExpanded(): void {
  userToggled.value = true;
  expanded.value = !expanded.value;
}

function toggleTool(id: string): void {
  openTools.value = { ...openTools.value, [id]: !openTools.value[id] };
}

function isToolOpen(id: string): boolean {
  return Boolean(openTools.value[id]);
}

function toggleThinking(step: number): void {
  openThinking.value = { ...openThinking.value, [step]: !openThinking.value[step] };
}

function isThinkingOpen(step: number): boolean {
  return Boolean(openThinking.value[step]);
}

/** Live card scrolls its thinking block to the newest text. */
const thinkingSignature = computed(() => steps.value.map((step) => (step.thinking ? step.thinking.length : 0)).join('|'));

function scrollThinkingToEnd(): void {
  const host = panelRef.value;
  if (!host) return;
  const bodies = host.querySelectorAll<HTMLElement>('.trace-think__body');
  const last = bodies[bodies.length - 1];
  if (last) last.scrollTop = last.scrollHeight;
}

// Live → expanded; finished → collapsed, unless the reader already chose.
watch(
  () => props.live,
  (value) => {
    if (!userToggled.value) expanded.value = value;
  },
);
watch(
  () => props.trace?.turnId,
  () => {
    userToggled.value = false;
    expanded.value = props.defaultExpanded ?? props.live;
  },
);
watch(thinkingSignature, () => {
  if (!props.live) return;
  void nextTick(() => scrollThinkingToEnd());
});

if (props.live) {
  clockTimer = setInterval(() => {
    now.value = Date.now();
  }, 1000);
  watch(
    () => props.live,
    (value) => {
      if (!value && clockTimer) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
    },
    { immediate: true },
  );
}

onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = null;
});
</script>

<style scoped>
.trace-panel {
  margin: 8px 0 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  background: color-mix(in srgb, var(--bg-elevated) 82%, transparent);
  overflow: hidden;
  font-size: 12.5px;
  color: var(--text-primary);
}
.trace-panel.is-live {
  border-color: var(--border-strong);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--brand-1) 22%, transparent);
}
.trace-panel.has-error { border-color: color-mix(in srgb, var(--danger) 45%, var(--border-subtle)); }

.trace-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  cursor: pointer;
  user-select: none;
  transition: background 0.16s ease;
}
.trace-head:hover { background: var(--bg-hover); }
.trace-head__icon {
  width: 19px;
  height: 19px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--success) 16%, transparent);
  color: var(--success);
}
.trace-head__icon.is-error { background: color-mix(in srgb, var(--danger) 16%, transparent); color: var(--danger); }
.trace-head__icon.is-warn { background: color-mix(in srgb, var(--warning) 18%, transparent); color: var(--warning); }

.trace-pulse {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  margin-left: 5px;
  border-radius: 999px;
  background: var(--brand-2);
  box-shadow: 0 0 0 0 color-mix(in srgb, var(--brand-2) 60%, transparent);
  animation: trace-pulse 1.4s ease-out infinite;
}
@keyframes trace-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--brand-2) 55%, transparent); }
  70% { box-shadow: 0 0 0 7px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}

.trace-head__text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.trace-head__title {
  font-weight: 600;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trace-head__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trace-head__clock { display: inline-flex; align-items: center; gap: 3px; color: var(--text-muted); }

.trace-badge {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.trace-badge--error {
  background: color-mix(in srgb, var(--danger) 16%, transparent);
  color: var(--danger);
}
.trace-badge--muted {
  background: var(--bg-hover);
  color: var(--text-muted);
}

.trace-head__chevron { flex-shrink: 0; color: var(--text-muted); transition: transform 0.16s ease; display: inline-flex; }
.trace-head__chevron.is-open { transform: rotate(90deg); }

.trace-body {
  border-top: 1px solid var(--border-subtle);
  padding: 9px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.trace-step { display: flex; flex-direction: column; gap: 6px; }
.trace-step__head { display: flex; align-items: center; gap: 8px; }
.trace-step__badge {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}
.trace-step__hint { font-size: 10.5px; color: var(--text-muted); }

.trace-think {
  border-left: 2px solid color-mix(in srgb, var(--brand-1) 55%, transparent);
  border-radius: 0 8px 8px 0;
  background: color-mix(in srgb, var(--brand-1) 7%, transparent);
  padding: 6px 9px;
}
.trace-think__head { display: flex; align-items: center; gap: 6px; color: var(--text-secondary); }
.trace-think__ico { color: var(--brand-1); flex-shrink: 0; }
.trace-think__label { font-size: 11.5px; font-weight: 600; }
.trace-think__meta { font-size: 10.5px; color: var(--text-muted); }
.trace-link {
  margin-left: auto;
  border: none;
  background: none;
  padding: 0;
  color: var(--brand-2);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
.trace-link:hover { text-decoration: underline; }

.trace-think__body {
  margin-top: 4px;
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.trace-think__body.is-clamped {
  max-height: 62px;
  overflow: hidden;
  mask-image: linear-gradient(180deg, #000 62%, transparent 100%);
}

.trace-pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 11.5px;
  line-height: 1.62;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-primary);
}
.trace-pre--think { color: var(--text-secondary); }

.trace-tools { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.trace-tool {
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-surface-solid);
  overflow: hidden;
}
.trace-tool.is-error { border-color: color-mix(in srgb, var(--danger) 42%, var(--border-subtle)); }
.trace-tool__row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  cursor: pointer;
  user-select: none;
}
.trace-tool__row:hover { background: var(--bg-hover); }

.trace-tool__icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--text-muted) 16%, transparent);
  color: var(--text-secondary);
}
/* Category colours (spec §6.1), theme-safe via color-mix. */
.trace-tool__icon[data-cat='read'] { background: color-mix(in srgb, #38bdf8 20%, transparent); color: #0ea5e9; }
.trace-tool__icon[data-cat='memory'] { background: color-mix(in srgb, #38bdf8 20%, transparent); color: #0ea5e9; }
.trace-tool__icon[data-cat='write'] { background: color-mix(in srgb, #a78bfa 22%, transparent); color: #8b5cf6; }
.trace-tool__icon[data-cat='edit'] { background: color-mix(in srgb, #f59e0b 22%, transparent); color: #d97706; }
.trace-tool__icon[data-cat='delete'] { background: color-mix(in srgb, #f43f5e 20%, transparent); color: #e11d48; }
.trace-tool__icon[data-cat='build'] { background: color-mix(in srgb, #10b981 22%, transparent); color: #059669; }
.trace-tool__icon[data-cat='command'] { background: color-mix(in srgb, #94a3b8 24%, transparent); color: #64748b; }
.trace-tool__icon[data-cat='search'],
.trace-tool__icon[data-cat='web'],
.trace-tool__icon[data-cat='media'] { background: color-mix(in srgb, #22d3ee 22%, transparent); color: #0891b2; }

.trace-tool__title { font-weight: 600; font-size: 12px; flex-shrink: 0; }
.trace-chip {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--bg-hover);
  color: var(--text-secondary);
  max-width: 46%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trace-diffstat { display: inline-flex; gap: 5px; font-size: 10.5px; font-weight: 700; }
.trace-diffstat .is-add { color: var(--success); }
.trace-diffstat .is-del { color: var(--danger); }
.trace-tool__count { font-size: 10.5px; color: var(--text-muted); }

.trace-tool__status {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font-size: 10.5px;
  color: var(--text-muted);
}
.trace-status--ok { color: var(--success); }
.trace-status--error { color: var(--danger); }
.trace-spin { color: var(--brand-2); animation: trace-spin 0.9s linear infinite; }
@keyframes trace-spin { to { transform: rotate(360deg); } }
.trace-tool__chevron { color: var(--text-muted); display: inline-flex; transition: transform 0.16s ease; flex-shrink: 0; }
.trace-tool__chevron.is-open { transform: rotate(90deg); }

.trace-tool__detail {
  border-top: 1px dashed var(--border-subtle);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: color-mix(in srgb, var(--bg-elevated) 60%, transparent);
}
.trace-tool__summary { margin: 0; font-size: 11.5px; color: var(--text-secondary); }
.trace-tool__summary.is-error { color: var(--danger); }

.trace-diff { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
@media (max-width: 720px) { .trace-diff { grid-template-columns: 1fr; } }
.trace-diff__title { font-size: 10.5px; font-weight: 600; color: var(--text-muted); margin-bottom: 3px; }
.trace-diff__body {
  max-height: 280px;
  overflow: auto;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface-solid);
  padding: 4px 0;
}
.trace-diff__line {
  display: flex;
  gap: 6px;
  padding: 0 7px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.trace-diff__line.is-del { background: color-mix(in srgb, var(--danger) 12%, transparent); }
.trace-diff__line.is-add { background: color-mix(in srgb, var(--success) 13%, transparent); }
.trace-diff__sign { flex-shrink: 0; opacity: 0.7; }
.trace-diff__line.is-del .trace-diff__sign { color: var(--danger); }
.trace-diff__line.is-add .trace-diff__sign { color: var(--success); }
.trace-diff__text { min-width: 0; }

.trace-files { display: flex; flex-direction: column; gap: 4px; }
.trace-detail__label { font-size: 10.5px; font-weight: 600; color: var(--text-muted); }
.trace-files__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.trace-files__item { display: flex; align-items: center; gap: 6px; min-width: 0; }
.trace-files__op {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}
.trace-files__op[data-op='write'] { background: color-mix(in srgb, #a78bfa 20%, transparent); color: #8b5cf6; }
.trace-files__op[data-op='edit'] { background: color-mix(in srgb, #f59e0b 20%, transparent); color: #d97706; }
.trace-files__op[data-op='delete'] { background: color-mix(in srgb, #f43f5e 18%, transparent); color: #e11d48; }
.trace-files__path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trace-files__stat { margin-left: auto; font-size: 10.5px; color: var(--text-muted); flex-shrink: 0; }

.trace-detail { border-radius: 7px; }
.trace-detail__summary {
  cursor: pointer;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary);
  padding: 2px 0;
}
.trace-detail__summary.is-error { color: var(--danger); }
.trace-detail .trace-pre {
  margin-top: 4px;
  max-height: 260px;
  overflow: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--bg-surface-solid);
  padding: 6px 8px;
  color: var(--text-secondary);
}
.trace-detail .trace-pre.is-error {
  border-color: color-mix(in srgb, var(--danger) 40%, var(--border-subtle));
  background: color-mix(in srgb, var(--danger) 6%, var(--bg-surface-solid));
}
.trace-detail__empty { margin: 0; font-size: 11px; color: var(--text-muted); }
.trace-empty { margin: 0; font-size: 11.5px; color: var(--text-muted); }
</style>
