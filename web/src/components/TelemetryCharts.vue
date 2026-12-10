<template>
  <div class="telemetry-grid">
    <!-- Real-time CPU & Memory SVG Dual-Line Area Chart -->
    <div class="card chart-panel">
      <div class="chart-head">
        <div>
          <h3 class="chart-title">
            <SvgIcon name="activity" :size="16" />
            <span>算力与内存实时遥测曲线</span>
          </h3>
          <p class="chart-sub">服务宿主机每 5 秒自动采样 · 离线原生 SVG 渲染引擎</p>
        </div>
        <div class="legend-row">
          <span class="legend-item cpu">
            <i class="legend-dot"></i>
            <span>CPU {{ currentCpu }}%</span>
          </span>
          <span class="legend-item mem">
            <i class="legend-dot"></i>
            <span>内存 {{ currentMem }}%</span>
          </span>
        </div>
      </div>

      <div class="svg-chart-wrap">
        <svg viewBox="0 0 640 210" class="line-svg" preserveAspectRatio="none">
          <defs>
            <linearGradient id="cpuAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#6366f1" stop-opacity="0.38" />
              <stop offset="100%" stop-color="#6366f1" stop-opacity="0.02" />
            </linearGradient>
            <linearGradient id="memAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#06b6d4" stop-opacity="0.34" />
              <stop offset="100%" stop-color="#06b6d4" stop-opacity="0.02" />
            </linearGradient>
          </defs>

          <g v-for="tick in [0, 25, 50, 75, 100]" :key="tick">
            <line
              x1="36"
              :y1="yFor(tick)"
              x2="628"
              :y2="yFor(tick)"
              stroke="rgba(148,163,184,0.16)"
              stroke-dasharray="4 4"
            />
            <text x="6" :y="yFor(tick) + 4" fill="var(--text-muted)" font-size="10">{{ tick }}%</text>
          </g>

          <path v-if="memAreaPath" :d="memAreaPath" fill="url(#memAreaGrad)" />
          <path v-if="memLinePath" :d="memLinePath" fill="none" stroke="#06b6d4" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />

          <path v-if="cpuAreaPath" :d="cpuAreaPath" fill="url(#cpuAreaGrad)" />
          <path v-if="cpuLinePath" :d="cpuLinePath" fill="none" stroke="#6366f1" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" />

          <g v-if="lastPoint">
            <circle :cx="lastPoint.x" :cy="lastPoint.memY" r="4.2" fill="#06b6d4" stroke="#ffffff" stroke-width="1.6" />
            <circle :cx="lastPoint.x" :cy="lastPoint.cpuY" r="4.5" fill="#6366f1" stroke="#ffffff" stroke-width="1.6" />
          </g>
        </svg>

        <div class="chart-footer-meta">
          <span>采样点数：{{ series.length }}</span>
          <span>网关常驻内存 (RSS)：{{ gatewayRssMb }} MB</span>
          <span>宿主机核心：{{ cpuCores }} 核</span>
        </div>
      </div>
    </div>

    <!-- Asset Composition SVG Donut Panel -->
    <div class="card donut-panel">
      <div class="chart-head">
        <div>
          <h3 class="chart-title">
            <SvgIcon name="layers" :size="16" />
            <span>平台作品分布与治理态势</span>
          </h3>
          <p class="chart-sub">小程序 / 小游戏 / 大屏 / PPT / 3D / 视频全品类分布</p>
        </div>
      </div>

      <div class="donuts-body">
        <div class="donut-box">
          <svg viewBox="0 0 140 140" class="donut-svg">
            <circle cx="70" cy="70" r="52" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="16" />
            <circle
              cx="70"
              cy="70"
              r="52"
              fill="none"
              stroke="#6366f1"
              stroke-width="16"
              stroke-linecap="round"
              :stroke-dasharray="`${miniappArc} ${circumference}`"
              transform="rotate(-90 70 70)"
            />
            <circle
              cx="70"
              cy="70"
              r="52"
              fill="none"
              stroke="#06b6d4"
              stroke-width="16"
              stroke-linecap="round"
              :stroke-dasharray="`${minigameArc} ${circumference}`"
              :stroke-dashoffset="-miniappArc"
              transform="rotate(-90 70 70)"
            />
            <circle
              v-if="extendedArc > 0"
              cx="70"
              cy="70"
              r="52"
              fill="none"
              stroke="#10b981"
              stroke-width="16"
              stroke-linecap="round"
              :stroke-dasharray="`${extendedArc} ${circumference}`"
              :stroke-dashoffset="-(miniappArc + minigameArc)"
              transform="rotate(-90 70 70)"
            />
            <text x="70" y="66" text-anchor="middle" fill="var(--text-primary)" font-size="22" font-weight="800">{{ totalProjects }}</text>
            <text x="70" y="84" text-anchor="middle" fill="var(--text-muted)" font-size="10">作品总数</text>
          </svg>
          <div class="donut-legend">
            <div class="d-item">
              <span class="dot" style="background:#6366f1"></span>
              <span class="d-label">智造小程序</span>
              <strong>{{ miniappCount }}</strong>
            </div>
            <div class="d-item">
              <span class="dot" style="background:#06b6d4"></span>
              <span class="d-label">互动小游戏</span>
              <strong>{{ minigameCount }}</strong>
            </div>
            <div class="d-item">
              <span class="dot" style="background:#10b981"></span>
              <span class="d-label">大屏/PPT/3D/视频</span>
              <strong>{{ extendedCount }}</strong>
            </div>
          </div>
        </div>

        <div class="bars-box">
          <div class="bar-metric">
            <div class="bar-head">
              <span>线上已发布</span>
              <strong>{{ publishedCount }} / {{ totalProjects }}</strong>
            </div>
            <div class="bar-track">
              <div class="bar-fill emerald" :style="{ width: `${pct(publishedCount, totalProjects)}%` }"></div>
            </div>
          </div>

          <div class="bar-metric">
            <div class="bar-head">
              <span>待审核</span>
              <strong>{{ pendingReviewCount }}</strong>
            </div>
            <div class="bar-track">
              <div class="bar-fill amber" :style="{ width: `${pct(pendingReviewCount, totalProjects)}%` }"></div>
            </div>
          </div>

          <div class="bar-metric">
            <div class="bar-head">
              <span>草稿（未发布）</span>
              <strong>{{ draftCount }}</strong>
            </div>
            <div class="bar-track">
              <div class="bar-fill slate" :style="{ width: `${pct(draftCount, totalProjects)}%` }"></div>
            </div>
          </div>

          <div class="bar-metric">
            <div class="bar-head">
              <span>公开可见作品</span>
              <strong>{{ publicCount }}</strong>
            </div>
            <div class="bar-track">
              <div class="bar-fill cyan" :style="{ width: `${pct(publicCount, totalProjects)}%` }"></div>
            </div>
          </div>

          <div class="bar-metric">
            <div class="bar-head">
              <span>受控授权 / 私有</span>
              <strong>{{ restrictedCount }}</strong>
            </div>
            <div class="bar-track">
              <div class="bar-fill indigo" :style="{ width: `${pct(restrictedCount, totalProjects)}%` }"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import SvgIcon from './SvgIcon.vue';

const props = defineProps<{
  sysInfo: any;
  stats: any;
  projects?: any[];
}>();

interface SamplePoint {
  timestamp: number;
  cpu_percent: number;
  memory_percent: number;
  gateway_rss_bytes: number;
}

const series = computed<SamplePoint[]>(() => {
  const raw = Array.isArray(props.sysInfo?.history) ? props.sysInfo.history : [];
  if (raw.length >= 2) return raw.slice(-30);
  const cpu = Number(props.sysInfo?.system?.cpu?.usage_percent ?? 18);
  const mem = Number(props.sysInfo?.system?.memory?.usage_percent ?? 42);
  const rss = Number(props.sysInfo?.gateway?.memory?.rss_bytes ?? 0);
  const now = Date.now();
  return [
    { timestamp: now - 10000, cpu_percent: cpu, memory_percent: mem, gateway_rss_bytes: rss },
    { timestamp: now, cpu_percent: cpu, memory_percent: mem, gateway_rss_bytes: rss },
  ];
});

const currentCpu = computed(() => Math.round(Number(props.sysInfo?.system?.cpu?.usage_percent ?? series.value[series.value.length - 1]?.cpu_percent ?? 0)));
const currentMem = computed(() => Math.round(Number(props.sysInfo?.system?.memory?.usage_percent ?? series.value[series.value.length - 1]?.memory_percent ?? 0)));
const cpuCores = computed(() => props.sysInfo?.system?.cpu?.logical_cores ?? '-');
const gatewayRssMb = computed(() => {
  const bytes = Number(props.sysInfo?.gateway?.memory?.rss_bytes ?? 0);
  return bytes > 0 ? (bytes / (1024 * 1024)).toFixed(1) : '--';
});

const X_START = 40;
const X_END = 626;
const Y_TOP = 16;
const Y_BOTTOM = 192;

function yFor(percent: number): number {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  return Y_BOTTOM - (clamped / 100) * (Y_BOTTOM - Y_TOP);
}

const points = computed(() => {
  const arr = series.value;
  const span = Math.max(1, arr.length - 1);
  return arr.map((pt, idx) => ({
    x: X_START + (idx / span) * (X_END - X_START),
    cpuY: yFor(pt.cpu_percent),
    memY: yFor(pt.memory_percent),
  }));
});

const lastPoint = computed(() => (points.value.length ? points.value[points.value.length - 1] : null));

const cpuLinePath = computed(() =>
  points.value.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.cpuY.toFixed(1)}`).join(' '),
);
const memLinePath = computed(() =>
  points.value.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.memY.toFixed(1)}`).join(' '),
);

const cpuAreaPath = computed(() => {
  if (!points.value.length) return '';
  const first = points.value[0];
  const last = points.value[points.value.length - 1];
  return `${cpuLinePath.value} L${last.x.toFixed(1)},${Y_BOTTOM} L${first.x.toFixed(1)},${Y_BOTTOM} Z`;
});

const memAreaPath = computed(() => {
  if (!points.value.length) return '';
  const first = points.value[0];
  const last = points.value[points.value.length - 1];
  return `${memLinePath.value} L${last.x.toFixed(1)},${Y_BOTTOM} L${first.x.toFixed(1)},${Y_BOTTOM} Z`;
});

const miniappCount = computed(() => Number(props.stats?.miniappCount ?? 0));
const minigameCount = computed(() => Number(props.stats?.minigameCount ?? 0));
const totalProjects = computed(() => Number(props.stats?.projectsTotal ?? miniappCount.value + minigameCount.value));
const extendedCount = computed(() => Math.max(0, totalProjects.value - miniappCount.value - minigameCount.value));
const publishedCount = computed(() => Number(props.stats?.publishedCount ?? 0));
const pendingReviewCount = computed(() => {
  if (Number.isFinite(props.stats?.pendingReviewCount)) return Number(props.stats.pendingReviewCount);
  if (Array.isArray(props.projects) && props.projects.length) {
    return props.projects.filter((p) => p.publishStatus === 'pending_review').length;
  }
  return 0;
});
const draftCount = computed(() => {
  if (Number.isFinite(props.stats?.draftCount)) return Number(props.stats.draftCount);
  if (Array.isArray(props.projects) && props.projects.length) {
    return props.projects.filter((p) => !p.publishStatus || p.publishStatus === 'unpublished').length;
  }
  return 0;
});

const publicCount = computed(() => {
  if (Array.isArray(props.projects) && props.projects.length) {
    return props.projects.filter((p) => p.visibility === 'public').length;
  }
  return Math.max(0, publishedCount.value);
});
const restrictedCount = computed(() => {
  if (Array.isArray(props.projects) && props.projects.length) {
    return props.projects.filter((p) => p.visibility !== 'public').length;
  }
  return Math.max(0, totalProjects.value - publicCount.value);
});

const circumference = 2 * Math.PI * 52;
const miniappArc = computed(() => (totalProjects.value ? (miniappCount.value / totalProjects.value) * circumference : 0));
const minigameArc = computed(() => (totalProjects.value ? (minigameCount.value / totalProjects.value) * circumference : 0));
const extendedArc = computed(() => (totalProjects.value ? (extendedCount.value / totalProjects.value) * circumference : 0));

function pct(part: number, total: number): number {
  if (!total) return 0;
  if (part === 0) return 0;
  return Math.max(6, Math.min(100, Math.round((part / total) * 100)));
}
</script>

<style scoped>
.telemetry-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 18px;
}
.chart-panel,
.donut-panel {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.chart-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.chart-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.chart-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}
.legend-row {
  display: flex;
  gap: 10px;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.legend-item.cpu .legend-dot {
  background: #6366f1;
}
.legend-item.mem .legend-dot {
  background: #06b6d4;
}
.svg-chart-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.line-svg {
  width: 100%;
  height: 196px;
  display: block;
}
.chart-footer-meta {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
}
.donuts-body {
  display: grid;
  grid-template-columns: 150px 1fr;
  gap: 18px;
  align-items: center;
  flex: 1;
}
.donut-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.donut-svg {
  width: 136px;
  height: 136px;
}
.donut-legend {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.d-item {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
}
.d-item .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.d-label {
  flex: 1;
  color: var(--text-secondary);
}
.bars-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.bar-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  margin-bottom: 5px;
  color: var(--text-secondary);
}
.bar-head strong {
  color: var(--text-primary);
}
.bar-track {
  height: 7px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.35s ease;
}
.bar-fill.emerald {
  background: linear-gradient(90deg, #10b981, #34d399);
}
.bar-fill.amber {
  background: linear-gradient(90deg, #f59e0b, #fbbf24);
}
.bar-fill.cyan {
  background: linear-gradient(90deg, #06b6d4, #22d3ee);
}
.bar-fill.indigo {
  background: linear-gradient(90deg, #6366f1, #8b5cf6);
}
.bar-fill.slate {
  background: linear-gradient(90deg, #64748b, #94a3b8);
}
@media (max-width: 1024px) {
  .telemetry-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 600px) {
  .donuts-body {
    grid-template-columns: 1fr;
  }
}
</style>
