<template>
  <div class="dash-page">
    <div class="hero-banner card">
      <div>
        <div class="badge badge-cyan" style="margin-bottom: 10px;">
          <SvgIcon name="sparkles" :size="12" />
          <span>织机智造 · 平台运行与创作态势指挥舱</span>
        </div>
        <h1 style="margin: 0 0 8px; font-size: 25px;">你好，{{ sessionStore.user?.nickname || sessionStore.user?.username }}</h1>
        <div class="banner-meta">
          <span>当前角色：</span>
          <span v-for="r in sessionStore.user?.roles || []" :key="r.id" class="badge badge-indigo">{{ r.name }}</span>
          <span class="ws-chip" :class="sessionStore.wsStatus">
            <span class="ws-dot"></span>
            <span>{{ sessionStore.wsStatus === 'connected' ? '服务实时已连接' : '正在连接服务...' }}</span>
          </span>
        </div>
      </div>
      <div class="banner-actions">
        <button class="btn btn-primary" @click="$emit('navigate', 'studio')">
          <SvgIcon name="zap" :size="15" />
          <span>进入 AI 智造工坊</span>
        </button>
        <button class="btn" @click="$emit('navigate', 'agents')">
          <SvgIcon name="bot" :size="15" />
          <span>智能体管理</span>
        </button>
        <button class="btn" @click="$emit('navigate', 'showcase')">
          <SvgIcon name="radio" :size="15" />
          <span>赛场大屏投屏</span>
        </button>
        <button class="btn" @click="toggleKeynote">
          <SvgIcon :name="sessionStore.keynoteMode ? 'minimize' : 'maximize'" :size="15" />
          <span>{{ sessionStore.keynoteMode ? '退出演示大屏' : '大屏演示模式' }}</span>
        </button>
        <button
          v-if="hasPerm('user:manage') && demoSeedEnabled"
          class="btn btn-success"
          :disabled="seedingDemo"
          @click="runSeedDemo"
          title="幂等初始化评委/创作者/审核员演示账号、5 篇全品类赛场演示文档（含 PPT/3D/视频方案）与游戏角色授权"
        >
          <SvgIcon name="award" :size="15" />
          <span>{{ seedingDemo ? '初始化中...' : '初始化赛场演示数据' }}</span>
        </button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="card kpi-card" @click="$emit('navigate', 'agents')">
        <div class="kpi-top">
          <span class="kpi-label">AI 智能体 / 自建</span>
          <div class="icon-box"><SvgIcon name="bot" :size="18" /></div>
        </div>
        <div class="kpi-val">{{ agentStats.total }} <span class="kpi-slash">/ {{ agentStats.mine }}</span></div>
        <div class="kpi-sub">独立工作区、SOUL 人设与模型路由</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'projects')">
        <div class="kpi-top">
          <span class="kpi-label">AI 小程序</span>
          <div class="icon-box"><SvgIcon name="layers" :size="18" /></div>
        </div>
        <div class="kpi-val">{{ stats.miniappCount }}</div>
        <div class="kpi-sub">全栈 Vue + Worker + SQLite</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'projects')">
        <div class="kpi-top">
          <span class="kpi-label">AI 小游戏</span>
          <div class="icon-box cyan"><SvgIcon name="gamepad" :size="18" /></div>
        </div>
        <div class="kpi-val" style="color: #38bdf8">{{ stats.minigameCount }}</div>
        <div class="kpi-sub">内置 LoomGame SDK 排行榜</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'projects')">
        <div class="kpi-top">
          <span class="kpi-label">多模态创意工坊</span>
          <div class="icon-box green"><SvgIcon name="presentation" :size="18" /></div>
        </div>
        <div class="kpi-val" style="color: #34d399">{{ multimediaCount }}</div>
        <div class="kpi-sub">PPT {{ stats.slidesCount || 0 }} · 3D {{ stats.scene3dCount || 0 }} · 视频 {{ stats.promoCount || 0 }}</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'projects')">
        <div class="kpi-top">
          <span class="kpi-label">已发布 / 待审核</span>
          <div class="icon-box green"><SvgIcon name="rocket" :size="18" /></div>
        </div>
        <div class="kpi-val" style="color: #34d399">{{ stats.publishedCount }} <span class="kpi-slash">/ {{ stats.pendingReviewCount }}</span></div>
        <div class="kpi-sub">草稿 {{ stats.draftCount }} · 已驳回 {{ stats.rejectedCount }} · 不可变快照与 RBAC 门禁保护</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'documents')">
        <div class="kpi-top">
          <span class="kpi-label">知识库云文档</span>
          <div class="icon-box amber"><SvgIcon name="book-open" :size="18" /></div>
        </div>
        <div class="kpi-val">{{ stats.documentsTotal }}</div>
        <div class="kpi-sub">支持 PRD 一键驱动 AI 生成</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'users')">
        <div class="kpi-top">
          <span class="kpi-label">活跃用户 / 角色</span>
          <div class="icon-box"><SvgIcon name="users" :size="18" /></div>
        </div>
        <div class="kpi-val">{{ stats.usersActive }} <span class="kpi-slash">/ {{ stats.rolesTotal }}</span></div>
        <div class="kpi-sub">实时长连接客户端：{{ stats.onlineClients }}</div>
      </div>
      <div class="card kpi-card" @click="$emit('navigate', 'showcase')">
        <div class="kpi-top">
          <span class="kpi-label">累计体验人次</span>
          <div class="icon-box rose"><SvgIcon name="eye" :size="18" /></div>
        </div>
        <div class="kpi-val" style="color: #a5b4fc">{{ stats.totalViews }}</div>
        <div class="kpi-sub">公开与角色授权访问总计</div>
      </div>
    </div>

    <!-- Real-time SVG Telemetry Curve & Asset Composition Donut -->
    <TelemetryCharts :sys-info="sysInfo" :stats="stats" :projects="allProjects" />

    <div class="two-col">
      <div class="card card-pad">
        <div class="sec-head">
          <div class="sec-title">
            <SvgIcon name="app-grid" :size="16" />
            <h3>最近智造项目</h3>
          </div>
          <button class="btn btn-sm" @click="$emit('navigate', 'projects')">
            <span>管理全部</span>
            <SvgIcon name="external" :size="13" />
          </button>
        </div>
        <div v-if="!recentProjects.length" class="empty-state">
          <div class="icon-box"><SvgIcon name="layers" :size="20" /></div>
          <h4>暂无智造项目</h4>
          <p>前往「项目管理」或「AI 智造工坊」，立即创建你的第一个小程序或小游戏。</p>
        </div>
        <div v-else class="proj-list">
          <div v-for="item in recentProjects" :key="item.appId" class="proj-row">
            <div class="proj-left">
              <div class="icon-box" :class="getProjectKindMeta(item.kind).iconBoxClass">
                <SvgIcon :name="getProjectKindMeta(item.kind).icon" :size="17" />
              </div>
              <div style="min-width: 0;">
                <div class="proj-title">
                  <strong>{{ item.name }}</strong>
                  <span class="badge" :class="item.kind === 'minigame' ? 'badge-cyan' : (item.kind === 'dashboard' || item.kind === 'slides') ? 'badge-green' : item.kind === 'promo' ? 'badge-rose' : item.kind === 'scene3d' ? 'badge-amber' : 'badge-indigo'">
                    {{ getProjectKindMeta(item.kind).shortLabel }}
                  </span>
                </div>
                <div class="proj-meta">
                  <span>{{ item.appId }}</span>
                  <span>v{{ item.publishedVersion || 0 }}</span>
                  <span class="inline-stat"><SvgIcon name="eye" :size="12" /> {{ item.viewCount }}</span>
                </div>
              </div>
            </div>
            <div class="proj-badges">
              <span class="badge" :class="publishBadgeClass(item.publishStatus)">{{ publishLabel(item.publishStatus) }}</span>
              <span class="badge">
                <SvgIcon :name="visibilityIcon(item.visibility)" :size="11" />
                {{ visibilityLabel(item.visibility) }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div class="side-stack">
        <div class="card card-pad">
          <div class="sec-head">
            <div class="sec-title">
              <SvgIcon name="server" :size="16" />
              <h3>宿主机资源与基础设施状态</h3>
            </div>
            <button class="btn btn-sm" @click="loadSystem">
              <SvgIcon name="refresh" :size="13" />
              <span>刷新</span>
            </button>
          </div>
          <div v-if="sysInfo" class="sys-bars">
            <div class="host-meta">
              <span class="badge"><SvgIcon name="server" :size="11" /> {{ hostName }}</span>
              <span class="badge"><SvgIcon name="cpu" :size="11" /> {{ logicalCores }} 核</span>
              <span class="badge badge-cyan">网关 RSS {{ gatewayRssMb }} MB</span>
            </div>
            <div class="service-pills">
              <div v-for="svc in serviceCards" :key="svc.key" class="svc-pill" :class="svc.stateClass">
                <span class="svc-dot"></span>
                <span class="svc-name">{{ svc.label }}</span>
                <span class="svc-status">{{ svc.statusText }}</span>
              </div>
            </div>
            <div class="bar-item">
              <div class="bar-top">
                <span class="bar-label"><SvgIcon name="cpu" :size="13" /> CPU 负载</span>
                <strong>{{ cpuPercent }}%</strong>
              </div>
              <div class="bar-track"><div class="bar-fill" :style="{ width: cpuPercent + '%' }"></div></div>
            </div>
            <div class="bar-item">
              <div class="bar-top">
                <span class="bar-label"><SvgIcon name="server" :size="13" /> 内存占用 ({{ memUsedGb }} / {{ memTotalGb }} GB)</span>
                <strong>{{ memPercent }}%</strong>
              </div>
              <div class="bar-track"><div class="bar-fill cyan" :style="{ width: memPercent + '%' }"></div></div>
            </div>
            <div class="bar-item">
              <div class="bar-top">
                <span class="bar-label"><SvgIcon name="hard-drive" :size="13" /> 磁盘使用</span>
                <strong>{{ diskPercent }}%</strong>
              </div>
              <div class="bar-track"><div class="bar-fill green" :style="{ width: diskPercent + '%' }"></div></div>
            </div>
          </div>
          <div v-else class="empty-tip">正在采集宿主机状态...</div>
        </div>

        <div class="card card-pad">
          <div class="sec-head">
            <div class="sec-title">
              <SvgIcon name="clock" :size="16" />
              <h3>最近治理审计日志</h3>
            </div>
            <button v-if="hasPerm('audit:view')" class="btn btn-sm" @click="$emit('navigate', 'audit')">
              <span>查看全部</span>
              <SvgIcon name="external" :size="13" />
            </button>
          </div>
          <div v-if="!recentAuditLogs.length" class="empty-tip">暂无审计记录</div>
          <div v-else class="audit-list">
            <div v-for="log in recentAuditLogs.slice(0, 6)" :key="log.id" class="audit-row">
              <span class="badge badge-indigo">{{ log.action }}</span>
              <span class="audit-user">{{ log.username || log.accountId }}</span>
              <span class="audit-time">{{ formatTime(log.createdAt) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api/client';
import { hasPerm, sessionStore, setKeynoteMode, showToast } from '../stores/session';
import { getProjectKindMeta } from '../utils/projectKinds';
import SvgIcon from '../components/SvgIcon.vue';
import TelemetryCharts from '../components/TelemetryCharts.vue';

defineEmits<{ (e: 'navigate', tab: string): void }>();

const stats = ref({
  usersTotal: 0,
  usersActive: 0,
  rolesTotal: 0,
  projectsTotal: 0,
  miniappCount: 0,
  minigameCount: 0,
  dashboardCount: 0,
  slidesCount: 0,
  scene3dCount: 0,
  promoCount: 0,
  publishedCount: 0,
  pendingReviewCount: 0,
  draftCount: 0,
  rejectedCount: 0,
  documentsTotal: 0,
  totalViews: 0,
  onlineClients: 0,
});
const multimediaCount = computed(
  () => (stats.value.slidesCount || 0) + (stats.value.scene3dCount || 0) + (stats.value.promoCount || 0),
);
const recentProjects = ref<any[]>([]);
const allProjects = ref<any[]>([]);
const recentAuditLogs = ref<any[]>([]);
const agentStats = ref({ total: 0, mine: 0, system: 0, publicCount: 0 });
const sysInfo = ref<any>(null);
const seedingDemo = ref(false);
const demoSeedEnabled = ref(false);
let sysTimer: number | null = null;

const hostName = computed(() => sysInfo.value?.system?.hostname || 'Local Host');
const logicalCores = computed(() => sysInfo.value?.system?.cpu?.logical_cores || '-');
const cpuPercent = computed(() => Math.min(100, Math.round(Number(sysInfo.value?.system?.cpu?.usage_percent ?? 0))));
const memPercent = computed(() => Math.min(100, Math.round(Number(sysInfo.value?.system?.memory?.usage_percent ?? 0))));
const memUsedGb = computed(() => (Number(sysInfo.value?.system?.memory?.used_bytes ?? 0) / 1024 ** 3).toFixed(1));
const memTotalGb = computed(() => (Number(sysInfo.value?.system?.memory?.total_bytes ?? 0) / 1024 ** 3).toFixed(1));
const diskPercent = computed(() => Math.min(100, Math.round(Number(sysInfo.value?.system?.disks?.[0]?.usage_percent ?? 0))));
const gatewayRssMb = computed(() => Math.round(Number(sysInfo.value?.gateway?.memory?.rss_bytes ?? 0) / 1024 ** 2));

const serviceCards = computed(() => {
  const svcs = sysInfo.value?.services || {};
  const entries = [
    { key: 'docker', label: 'Docker', raw: svcs.docker },
    { key: 'nginx', label: 'Nginx', raw: svcs.nginx },
    { key: 'frp', label: 'FRP 穿透', raw: svcs.frp },
  ];
  return entries.map((e) => {
    const running = Boolean(e.raw?.running || e.raw?.status === 'running' || e.raw?.active);
    const installed = e.raw?.installed !== false;
    return {
      key: e.key,
      label: e.label,
      stateClass: running ? 'up' : installed ? 'idle' : 'off',
      statusText: running ? '运行中' : installed ? '待机' : '未安装',
    };
  });
});

function publishLabel(status: string) {
  return ({ published: '已发布', pending_review: '待审核', rejected: '已驳回', unpublished: '草稿' } as Record<string, string>)[status] || status;
}
function publishBadgeClass(status: string) {
  if (status === 'published') return 'badge-green';
  if (status === 'pending_review') return 'badge-amber';
  if (status === 'rejected') return 'badge-rose';
  return '';
}
function visibilityLabel(v: string) {
  return ({ public: '公开', authorized: '角色授权', private: '私有', passcode: '口令' } as Record<string, string>)[v] || v;
}
function visibilityIcon(v: string) {
  return ({ public: 'globe', authorized: 'shield', private: 'lock', passcode: 'key' } as Record<string, string>)[v] || 'lock';
}
function formatTime(ts: number) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function toggleKeynote() {
  setKeynoteMode(!sessionStore.keynoteMode);
}

async function loadOverview() {
  try {
    const [data, projList, agRes] = await Promise.all([
      api.overview(),
      api.listProjects({ pageSize: 100 }).catch(() => ({ items: [] })),
      api.listManagedAgents().catch(() => ({ stats: { total: 0, mine: 0, system: 0, publicCount: 0 } })),
    ]);
    if (data?.stats) stats.value = data.stats;
    demoSeedEnabled.value = Boolean(data?.features?.demoSeedEnabled);
    recentProjects.value = data?.recentProjects || [];
    recentAuditLogs.value = data?.recentAuditLogs || [];
    allProjects.value = projList?.items || recentProjects.value;
    if (agRes?.stats) agentStats.value = agRes.stats;
  } catch {
    // ignore
  }
}

async function loadSystem() {
  try {
    sysInfo.value = await api.systemOverview();
  } catch {
    // keep previous sample if transient network hiccup
  }
}

async function runSeedDemo() {
  seedingDemo.value = true;
  try {
    const res = await api.seedDemo();
    const createdAcc = (res?.createdAccounts || res?.createdUsers || []).length;
    const createdDocs = (res?.createdDocuments || res?.createdDocs || []).length;
    const grants = res?.grantedProjectCount ?? res?.linkedAclCount ?? 0;
    showToast(
      `演示数据就绪：新增账号 ${createdAcc} 个（使用 .env 中配置的演示密码），演示文档 ${createdDocs} 篇，授权游戏 ${grants} 款`,
      'success',
    );
    await loadOverview();
  } catch (err: any) {
    showToast(err?.message || '初始化失败，请确认网关已重启至最新版本', 'error');
  } finally {
    seedingDemo.value = false;
  }
}

onMounted(async () => {
  await loadOverview();
  await loadSystem();
  sysTimer = window.setInterval(loadSystem, 5000);
});

onUnmounted(() => {
  if (sysTimer) {
    clearInterval(sysTimer);
    sysTimer = null;
  }
});
</script>

<style scoped>
.dash-page { display: flex; flex-direction: column; gap: 18px; }
.hero-banner { padding: 24px 28px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 18px; }
.banner-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; color: var(--text-secondary); }
.ws-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-secondary); margin-left: 4px; }
.ws-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--warning); }
.ws-chip.connected .ws-dot { background: var(--success); box-shadow: 0 0 8px var(--success); }
.banner-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 14px; }
.kpi-card { padding: 18px 20px; cursor: pointer; transition: transform 0.18s ease, border-color 0.18s ease; }
.kpi-card:hover { transform: translateY(-2px); border-color: var(--border-strong); }
.kpi-top { display: flex; justify-content: space-between; align-items: center; }
.kpi-label { font-size: 12.5px; color: var(--text-secondary); font-weight: 600; }
.kpi-val { font-size: 30px; font-weight: 800; margin: 10px 0 4px; letter-spacing: -0.02em; }
.kpi-slash { font-size: 16px; color: var(--text-muted); font-weight: 600; }
.kpi-sub { font-size: 11.5px; color: var(--text-muted); }
.two-col { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap: 18px; }
@media (max-width: 1024px) { .two-col { grid-template-columns: 1fr; } }
.sec-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
.sec-title { display: inline-flex; align-items: center; gap: 8px; color: var(--text-primary); }
.sec-head h3 { margin: 0; font-size: 15.5px; }
.proj-list { display: flex; flex-direction: column; gap: 10px; }
.proj-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 14px; border-radius: 12px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.proj-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.proj-title { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
.proj-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-muted); }
.inline-stat { display: inline-flex; align-items: center; gap: 4px; }
.proj-badges { display: flex; gap: 6px; flex-shrink: 0; }
.side-stack { display: flex; flex-direction: column; gap: 18px; }
.host-meta { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 4px; }
.service-pills { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 4px; }
.svc-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
}
.svc-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); flex-shrink: 0; }
.svc-pill.up .svc-dot { background: #10b981; box-shadow: 0 0 8px #10b981; }
.svc-pill.idle .svc-dot { background: #f59e0b; }
.svc-name { font-weight: 700; flex: 1; }
.svc-status { color: var(--text-muted); font-size: 11px; }
.sys-bars { display: flex; flex-direction: column; gap: 12px; }
.bar-top { display: flex; justify-content: space-between; font-size: 12.5px; margin-bottom: 6px; }
.bar-label { display: inline-flex; align-items: center; gap: 6px; color: var(--text-secondary); }
.bar-track { height: 8px; border-radius: 999px; background: var(--bg-elevated); overflow: hidden; }
.bar-fill { height: 100%; border-radius: 999px; background: var(--brand-grad); transition: width 0.35s ease; }
.bar-fill.cyan { background: linear-gradient(90deg, #06b6d4, #38bdf8); }
.bar-fill.green { background: linear-gradient(90deg, #10b981, #34d399); }
.audit-list { display: flex; flex-direction: column; gap: 8px; }
.audit-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; padding: 7px 0; border-bottom: 1px dashed var(--border-subtle); }
.audit-row:last-child { border-bottom: none; }
.audit-user { color: var(--text-secondary); flex: 1; }
.audit-time { color: var(--text-muted); font-size: 11.5px; }
.empty-tip { color: var(--text-muted); font-size: 13px; padding: 14px 0; text-align: center; }
</style>
