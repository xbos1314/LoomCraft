<template>
  <div class="toast-stack">
    <div v-for="t in sessionStore.toasts" :key="t.id" class="toast-item" :class="t.type">
      <SvgIcon :name="t.type === 'success' ? 'check-circle' : t.type === 'error' ? 'x-circle' : 'sparkles'" :size="15" />
      <span>{{ t.text }}</span>
    </div>
  </div>

  <PublicShowcaseView v-if="isPublicPlaza" @enter-console="enterMainSite" />

  <div
    v-else-if="!sessionStore.user && (!sessionStore.authChecked || sessionStore.loadingUser)"
    class="boot-splash"
    aria-busy="true"
  >
    <div class="boot-spinner"></div>
  </div>

  <LoginView v-else-if="!sessionStore.user" @logged-in="onLoggedIn" />

  <div v-else class="app-shell mesh-bg" :class="{ 'keynote-shell': sessionStore.keynoteMode }">
    <div v-if="mobileNavOpen && !sessionStore.keynoteMode" class="sidebar-backdrop" @click="mobileNavOpen = false"></div>
    <aside v-if="!sessionStore.keynoteMode" class="sidebar" :class="{ 'mobile-open': mobileNavOpen }">
      <div class="brand-head">
        <BrandLogo :size="38" />
        <div>
          <div class="brand-name">织机智造</div>
          <div class="brand-sub">LoomCraft AI Platform</div>
        </div>
      </div>

      <nav class="nav-list">
        <div class="nav-group-label">创作与体验</div>
        <button class="nav-item" :class="{ active: activeNav === 'dashboard' }" @click="selectNav('dashboard')">
          <SvgIcon name="dashboard" :size="16" />
          <span>指挥驾驶舱</span>
        </button>
        <button class="nav-item" :class="{ active: activeNav === 'studio' }" @click="selectNav('studio')">
          <SvgIcon name="zap" :size="16" />
          <span>AI 智造工坊</span>
        </button>
        <button class="nav-item" :class="{ active: activeNav === 'agents' }" @click="selectNav('agents')">
          <SvgIcon name="bot" :size="16" />
          <span>智能体管理</span>
        </button>
        <button class="nav-item" :class="{ active: activeNav === 'showcase' }" @click="selectNav('showcase')">
          <SvgIcon name="compass" :size="16" />
          <span>发现广场</span>
        </button>

        <div class="nav-group-label">资产与治理</div>
        <button class="nav-item" :class="{ active: activeNav === 'projects' }" @click="selectNav('projects')">
          <SvgIcon name="layers" :size="16" />
          <span>项目管理中心</span>
        </button>
        <button class="nav-item" :class="{ active: activeNav === 'documents' }" @click="selectNav('documents')">
          <SvgIcon name="book-open" :size="16" />
          <span>文档知识库</span>
        </button>
        <button class="nav-item" :class="{ active: activeNav === 'files' }" @click="selectNav('files')">
          <SvgIcon name="folder" :size="16" />
          <span>云文件交付中心</span>
        </button>

        <template v-if="hasPerm('user:manage') || hasPerm('role:manage') || hasPerm('model:manage') || hasPerm('audit:view')">
          <div class="nav-group-label">系统与权限治理</div>
          <button v-if="hasPerm('model:manage')" class="nav-item" :class="{ active: activeNav === 'models' }" @click="selectNav('models')">
            <SvgIcon name="cpu" :size="16" />
            <span>模型管理</span>
          </button>
          <button v-if="hasPerm('user:manage')" class="nav-item" :class="{ active: activeNav === 'users' }" @click="selectNav('users')">
            <SvgIcon name="users" :size="16" />
            <span>用户管理</span>
          </button>
          <button v-if="hasPerm('role:manage')" class="nav-item" :class="{ active: activeNav === 'roles' }" @click="selectNav('roles')">
            <SvgIcon name="shield-check" :size="16" />
            <span>角色管理</span>
          </button>
          <button v-if="hasPerm('audit:view')" class="nav-item" :class="{ active: activeNav === 'audit' }" @click="selectNav('audit')">
            <SvgIcon name="file-text" :size="16" />
            <span>审计日志</span>
          </button>
        </template>
      </nav>

      <div class="sidebar-foot">
        <div class="user-pill">
          <div class="avatar">{{ (sessionStore.user?.nickname || sessionStore.user?.username || 'U').slice(0, 1).toUpperCase() }}</div>
          <div style="min-width: 0; flex: 1;">
            <div style="font-weight: 700; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
              {{ sessionStore.user?.nickname || sessionStore.user?.username }}
            </div>
            <div style="font-size: 11px; color: var(--text-muted);">
              {{ sessionStore.user?.roles?.[0]?.name || '成员' }}
            </div>
          </div>
        </div>
        <div style="display: flex; gap: 6px; margin-top: 10px;">
          <button class="btn btn-sm" style="flex: 1;" @click="toggleTheme">
            <SvgIcon :name="sessionStore.theme === 'dark' ? 'sun' : 'moon'" :size="13" />
            <span>{{ sessionStore.theme === 'dark' ? '浅色主题' : '深色主题' }}</span>
          </button>
          <button class="btn btn-sm btn-danger" @click="doLogout" title="退出登录">
            <SvgIcon name="logout" :size="13" />
          </button>
        </div>
      </div>
    </aside>

    <div class="content-shell">
      <header v-if="!sessionStore.keynoteMode" class="top-header">
        <div class="header-left">
          <button class="btn btn-sm btn-icon mobile-menu-btn" @click="mobileNavOpen = !mobileNavOpen" title="切换导航菜单">
            <SvgIcon name="app-grid" :size="15" />
          </button>
          <SvgIcon :name="currentMeta.icon" :size="17" class="header-ico" />
          <strong>{{ currentMeta.title }}</strong>
          <span class="header-sep">/</span>
          <span class="header-desc">{{ currentMeta.subtitle }}</span>
        </div>
        <div class="header-right">
          <button
            v-if="sessionStore.previousSession"
            class="btn btn-sm btn-success"
            @click="doRestoreAdmin"
            title="一键切回先前的管理员登录会话"
          >
            <SvgIcon name="rotate-ccw" :size="13" />
            <span>返回 {{ sessionStore.previousSession.displayName }}</span>
          </button>
          <button
            v-if="hasPerm('user:manage')"
            class="btn btn-sm header-role-btn"
            @click="showRoleSwitcher = true"
            title="在赛场快速切换评委/创作者/审核员视角体验 RBAC 门禁"
          >
            <SvgIcon name="arrow-left-right" :size="13" />
            <span class="header-btn-label">演示视角切换</span>
          </button>
          <button class="btn btn-sm header-keynote-btn" @click="setKeynoteMode(true)" title="隐藏侧边栏进入全屏大屏演示模式">
            <SvgIcon name="maximize" :size="13" />
            <span class="header-btn-label">大屏模式</span>
          </button>
          <span class="badge header-status-badge" :class="sessionStore.wsStatus === 'connected' ? 'badge-green' : 'badge-amber'">
            <SvgIcon name="activity" :size="11" />
            <span>{{ sessionStore.wsStatus === 'connected' ? '网关在线' : '连接中' }}</span>
          </span>
          <button v-if="activeNav !== 'studio'" class="btn btn-sm btn-primary header-create-btn" @click="selectNav('studio')">
            <SvgIcon name="plus" :size="13" />
            <span class="header-btn-label">快速智造</span>
          </button>
        </div>
      </header>

      <main class="main-area" :class="{ 'keynote-main': sessionStore.keynoteMode, 'studio-main': activeNav === 'studio' }">
        <Transition name="view-fade" mode="out-in">
          <DashboardView v-if="activeNav === 'dashboard'" key="dashboard" @navigate="selectNav($event)" />
          <StudioView
            v-else-if="activeNav === 'studio'"
            key="studio"
            :initial-agent-id="studioTargetAgentId"
            :initial-model="studioTargetModel"
            :initial-session-id="studioTargetSessionId"
            @session-change="onStudioSessionChange"
            @navigate="selectNav($event)"
          />
          <AgentsView v-else-if="activeNav === 'agents'" key="agents" @chat-agent="openStudioWithAgent" />
          <ShowcaseView v-else-if="activeNav === 'showcase'" key="showcase" @open-studio="openStudioWithTarget" />
          <ProjectsView v-else-if="activeNav === 'projects'" key="projects" @open-studio="openStudioWithTarget" />
          <DocumentsView
            v-else-if="activeNav === 'documents'"
            key="documents"
            @navigate="selectNav($event)"
            @open-studio="openStudioWithTarget"
          />
          <FilesView v-else-if="activeNav === 'files'" key="files" />
          <ModelsView v-else-if="activeNav === 'models'" key="models" />
          <UsersView v-else-if="activeNav === 'users'" key="users" />
          <RolesView v-else-if="activeNav === 'roles'" key="roles" />
          <AuditLogView v-else-if="activeNav === 'audit'" key="audit" />
        </Transition>
      </main>
    </div>

    <!-- Floating Keynote Mode Navigation Dock -->
    <div v-if="sessionStore.keynoteMode" class="keynote-dock">
      <button class="dock-btn" :class="{ active: activeNav === 'dashboard' }" @click="selectNav('dashboard')">
        <SvgIcon name="dashboard" :size="14" />
        <span>驾驶舱</span>
      </button>
      <button class="dock-btn" :class="{ active: activeNav === 'showcase' }" @click="selectNav('showcase')">
        <SvgIcon name="compass" :size="14" />
        <span>发现广场</span>
      </button>
      <button class="dock-btn" :class="{ active: activeNav === 'studio' }" @click="selectNav('studio')">
        <SvgIcon name="zap" :size="14" />
        <span>智造工坊</span>
      </button>
      <button class="dock-btn" :class="{ active: activeNav === 'agents' }" @click="selectNav('agents')">
        <SvgIcon name="bot" :size="14" />
        <span>智能体</span>
      </button>
      <button class="dock-btn" :class="{ active: activeNav === 'projects' }" @click="selectNav('projects')">
        <SvgIcon name="layers" :size="14" />
        <span>项目管理</span>
      </button>
      <button class="dock-btn" :class="{ active: activeNav === 'documents' }" @click="selectNav('documents')">
        <SvgIcon name="book-open" :size="14" />
        <span>文档知识库</span>
      </button>
      <button class="dock-btn" :class="{ active: activeNav === 'files' }" @click="selectNav('files')">
        <SvgIcon name="folder" :size="14" />
        <span>云文件交付中心</span>
      </button>
      <span class="dock-sep"></span>
      <button v-if="hasPerm('user:manage')" class="dock-btn" @click="showRoleSwitcher = true">
        <SvgIcon name="arrow-left-right" :size="14" />
        <span>视角切换</span>
      </button>
      <button class="dock-btn exit" @click="setKeynoteMode(false)">
        <SvgIcon name="minimize" :size="14" />
        <span>退出大屏</span>
      </button>
    </div>

    <!-- Demo Role Switcher Modal (Authenticates via standard /auth) -->
    <div v-if="showRoleSwitcher" class="modal-mask" @click.self="showRoleSwitcher = false">
      <div class="modal-box" style="max-width: 580px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="arrow-left-right" :size="18" />
            <span>赛场 RBAC 多角色视角切换</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showRoleSwitcher = false"><SvgIcon name="x" :size="14" /></button>
        </div>
        <p style="margin: 0 0 14px; font-size: 13px; color: var(--text-secondary); line-height: 1.6;">
          通过标准认证接口 <code>POST /auth</code> 一键切换演示账号，用于现场展示企业级 RBAC 权限矩阵、审核发布工作流与未授权 403 门禁拦截。
        </p>

        <div class="role-cards">
          <button
            v-for="preset in DEMO_PRESETS"
            :key="preset.username"
            class="role-card"
            :disabled="switchingRole"
            @click="switchPreset(preset)"
          >
            <div class="icon-box" :class="preset.color">
              <SvgIcon :name="preset.icon" :size="18" />
            </div>
            <div class="role-card-copy">
              <div class="role-card-top">
                <strong>{{ preset.title }}</strong>
                <span class="badge">{{ preset.username }}</span>
              </div>
              <div class="role-card-desc">{{ preset.desc }}</div>
            </div>
          </button>
        </div>

        <div v-if="sessionStore.previousSession" class="restore-banner">
          <span>当前处于演示切换状态，可随时免输密码恢复原会话：</span>
          <button class="btn btn-sm btn-success" @click="doRestoreAdmin">
            <SvgIcon name="rotate-ccw" :size="13" />
            <span>恢复 {{ sessionStore.previousSession.displayName }}</span>
          </button>
        </div>

        <div class="custom-switch-box">
          <div style="font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 8px;">或使用任意账号密码登录切换</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr auto; gap: 8px;">
            <input v-model="customSwitch.username" class="input" placeholder="用户名" />
            <input v-model="customSwitch.password" type="password" class="input" placeholder="密码" @keyup.enter="switchCustom" />
            <button class="btn btn-primary" :disabled="switchingRole" @click="switchCustom">切换</button>
          </div>
        </div>
      </div>
    </div>

    <AgentPetWidget v-if="!sessionStore.keynoteMode" @open-session="openStudioWithTarget" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  applyTheme,
  hasPerm,
  loadSessionProfile,
  logoutSession,
  restorePreviousSession,
  sessionStore,
  setKeynoteMode,
  showToast,
  switchToAccount,
} from './stores/session';
import BrandLogo from './components/BrandLogo.vue';
import SvgIcon from './components/SvgIcon.vue';
import LoginView from './views/LoginView.vue';
import PublicShowcaseView from './views/PublicShowcaseView.vue';
import DashboardView from './views/DashboardView.vue';
import StudioView from './views/StudioView.vue';
import AgentsView from './views/AgentsView.vue';
import ShowcaseView from './views/ShowcaseView.vue';
import ProjectsView from './views/ProjectsView.vue';
import DocumentsView from './views/DocumentsView.vue';
import FilesView from './views/FilesView.vue';
import ModelsView from './views/ModelsView.vue';
import UsersView from './views/UsersView.vue';
import RolesView from './views/RolesView.vue';
import AuditLogView from './views/AuditLogView.vue';
import AgentPetWidget from './components/AgentPetWidget.vue';

const ROUTE_BASE = '/web';
const VALID_ROUTES = [
  'dashboard',
  'studio',
  'agents',
  'showcase',
  'projects',
  'documents',
  'files',
  'models',
  'users',
  'roles',
  'audit',
] as const;
type RouteKey = (typeof VALID_ROUTES)[number];

function isValidRoute(value: string): value is RouteKey {
  return (VALID_ROUTES as readonly string[]).includes(value);
}

function parseRouteFromLocation(): { nav: RouteKey; agentId: string; model: string } {
  const pathname = window.location.pathname || '/';
  let seg = '';
  if (pathname === ROUTE_BASE || pathname === `${ROUTE_BASE}/`) {
    seg = '';
  } else if (pathname.startsWith(`${ROUTE_BASE}/`)) {
    seg = pathname.slice(ROUTE_BASE.length + 1).split('/')[0] || '';
  } else {
    seg = pathname.replace(/^\/+/, '').split('/')[0] || '';
  }
  if (!seg && window.location.hash.startsWith('#/')) {
    seg = window.location.hash.slice(2).split(/[/?#]/)[0] || '';
  }
  const nav: RouteKey = isValidRoute(seg) ? seg : 'dashboard';
  const params = new URLSearchParams(window.location.search || '');
  const agentId = nav === 'studio' ? (params.get('agent') || '').trim() : '';
  const model = nav === 'studio' ? (params.get('model') || '').trim() : '';
  return { nav, agentId, model };
}

function buildRouteUrl(nav: RouteKey, query?: { agent?: string; model?: string }): string {
  const basePath = `${ROUTE_BASE}/${nav}`;
  if (nav !== 'studio' || (!query?.agent && !query?.model)) {
    return basePath;
  }
  const qs = new URLSearchParams();
  if (query.agent) qs.set('agent', query.agent);
  if (query.model) qs.set('model', query.model);
  const str = qs.toString();
  return str ? `${basePath}?${str}` : basePath;
}

function isPublicPlazaLocation(): boolean {
  const pathname = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
  if (pathname === '/plaza' || pathname === `${ROUTE_BASE}/plaza`) return true;
  if (window.location.hash === '#/plaza' || window.location.hash.startsWith('#/plaza?')) return true;
  return false;
}

const initialRoute = parseRouteFromLocation();
const isPublicPlaza = ref(isPublicPlazaLocation());
const activeNav = ref<RouteKey>(initialRoute.nav);
const mobileNavOpen = ref(false);
const studioTargetAgentId = ref(initialRoute.agentId);
const studioTargetModel = ref(initialRoute.model);
/**
 * 从广场「做同款」或项目管理「新建」跳转时，携带服务端返回的 session_id。
 * 工坊据此精准接管该会话，不依赖 localStorage 的「上次会话」猜测。
 */
const studioTargetSessionId = ref('');
const showRoleSwitcher = ref(false);

function updateDocumentTitle(nav: RouteKey) {
  const meta = NAV_META[nav] || NAV_META.dashboard;
  document.title = `${meta.title} · 织机智造`;
}

function syncBrowserUrl(
  nav: RouteKey,
  options: { replace?: boolean; query?: { agent?: string; model?: string } } = {},
) {
  const targetUrl = buildRouteUrl(nav, options.query);
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (currentUrl !== targetUrl) {
    if (options.replace) {
      window.history.replaceState({ nav }, '', targetUrl);
    } else {
      window.history.pushState({ nav }, '', targetUrl);
    }
  }
  updateDocumentTitle(nav);
}

function selectNav(tab: string, options: { replace?: boolean } = {}) {
  const nextNav: RouteKey = isValidRoute(tab) ? tab : 'dashboard';
  activeNav.value = nextNav;
  mobileNavOpen.value = false;
  // 离开工坊就作废尚未消费的交接，避免下次从侧栏回到工坊时被拉回旧会话。
  if (nextNav !== 'studio') studioTargetSessionId.value = '';
  syncBrowserUrl(nextNav, {
    replace: options.replace,
    query:
      nextNav === 'studio'
        ? { agent: studioTargetAgentId.value || undefined, model: studioTargetModel.value || undefined }
        : undefined,
  });
}

function openStudioWithAgent(agentId: string) {
  studioTargetAgentId.value = agentId;
  studioTargetModel.value = '';
  studioTargetSessionId.value = '';
  selectNav('studio');
}

function openStudioWithTarget(payload: { agentId: string; model?: string; sessionId?: string }) {
  studioTargetAgentId.value = payload.agentId || '';
  studioTargetModel.value = payload.model || '';
  studioTargetSessionId.value = payload.sessionId || '';
  selectNav('studio');
}

function onStudioSessionChange(payload: { agentId: string; model?: string; sessionId?: string }) {
  studioTargetAgentId.value = payload.agentId || '';
  studioTargetModel.value = payload.model || '';
  // 只有工坊确实落到某条会话上，才撤销这次一次性交接。
  // 切模型/切智能体途中会先 emit 一次 sessionId 为空的中间态事件，
  // 若在这里无条件清空，工坊随后读到的 initialSessionId 已是空值，
  // 「做同款」就只会回落到上次会话（复刻会话明明建好了却切不过去）。
  if (String(payload.sessionId || '').trim()) {
    studioTargetSessionId.value = '';
  }
  if (activeNav.value === 'studio') {
    syncBrowserUrl('studio', {
      replace: true,
      query: {
        agent: studioTargetAgentId.value || undefined,
        model: studioTargetModel.value || undefined,
      },
    });
  }
}

async function enterMainSite() {
  isPublicPlaza.value = false;
  activeNav.value = 'dashboard';
  window.history.pushState({ nav: 'dashboard' }, '', `${ROUTE_BASE}/dashboard`);
  updateDocumentTitle('dashboard');
  if (!sessionStore.user) {
    const ok = await loadSessionProfile();
    if (ok) {
      ensureNavAllowed('dashboard');
    }
  } else {
    ensureNavAllowed('dashboard');
  }
}

function handlePopState() {
  if (isPublicPlazaLocation()) {
    isPublicPlaza.value = true;
    document.title = '织机发现广场 · 公开体验商店';
    return;
  }
  const wasPublicPlaza = isPublicPlaza.value;
  isPublicPlaza.value = false;
  const parsed = parseRouteFromLocation();
  activeNav.value = parsed.nav;
  if (parsed.nav === 'studio') {
    studioTargetAgentId.value = parsed.agentId;
    studioTargetModel.value = parsed.model;
  }
  mobileNavOpen.value = false;
  if (wasPublicPlaza && !sessionStore.user && !sessionStore.authChecked) {
    void loadSessionProfile().then((ok) => {
      if (ok) ensureNavAllowed();
    });
    return;
  }
  if (sessionStore.user) {
    ensureNavAllowed();
  }
  updateDocumentTitle(activeNav.value);
}
const switchingRole = ref(false);
const customSwitch = ref({ username: '', password: '' });

const DEMO_PRESETS = [
  {
    username: 'judge_demo',
    title: '评委体验视角',
    desc: '可体验公开作品与获授权的小游戏、查阅演示 PRD，访问私有作品触发 403 门禁',
    icon: 'award',
    color: 'cyan',
    landing: 'showcase',
  },
  {
    username: 'creator_demo',
    title: '创作者视角',
    desc: '可调用 AI 智造工坊创建小程序/小游戏并提交发布审核，无权管理企业用户角色',
    icon: 'zap',
    color: '',
    landing: 'studio',
  },
  {
    username: 'reviewer_demo',
    title: '内容审核员视角',
    desc: '拥有「待审发布队列」权限，可审核通过、驳回或版本回滚项目发布快照',
    icon: 'shield-check',
    color: 'green',
    landing: 'projects',
  },
];

const NAV_META: Record<string, { title: string; subtitle: string; icon: string }> = {
  dashboard: { title: '指挥驾驶舱', subtitle: '平台运行态势与核心指标', icon: 'dashboard' },
  studio: { title: 'AI 智造工坊', subtitle: 'AI 智能体对话与实时沙箱预览', icon: 'zap' },
  agents: { title: '智能体管理中心', subtitle: '创建、定制人设与编排专属 AI 智能体', icon: 'bot' },
  showcase: { title: '织机发现广场', subtitle: '体验已发布的小程序、小游戏、数据大屏、演讲 PPT、3D 展厅与宣传视频', icon: 'compass' },
  projects: { title: '项目管理中心', subtitle: '六大品类 AI 作品工坊、发布审核与角色授权', icon: 'layers' },
  documents: { title: '文档知识库', subtitle: 'Markdown 协同编辑、一键转 Word 与文档驱动 AI 智造', icon: 'book-open' },
  files: { title: '云文件交付中心', subtitle: '统一管理多模态交付文件与云端资产，支持在线播放预览与扫码分发', icon: 'folder' },
  models: { title: '模型管理中心', subtitle: '模型服务商、API 密钥、默认主备路由与连通性探测', icon: 'cpu' },
  users: { title: '用户管理', subtitle: '成员账号、多角色绑定与智能体白名单', icon: 'users' },
  roles: { title: '角色管理', subtitle: 'RBAC 权限矩阵与资源授权反查', icon: 'shield-check' },
  audit: { title: '审计日志', subtitle: '平台治理留痕检索与操作追溯', icon: 'file-text' },
};

const currentMeta = computed(() => NAV_META[activeNav.value] || NAV_META.dashboard);

function toggleTheme() {
  applyTheme(sessionStore.theme === 'dark' ? 'light' : 'dark');
}

async function doLogout() {
  setKeynoteMode(false);
  await logoutSession();
  selectNav('dashboard', { replace: true });
}

function onLoggedIn() {
  ensureNavAllowed();
}

watch(
  () => sessionStore.user,
  (user, prev) => {
    if (user && !prev) {
      ensureNavAllowed();
    }
  },
);

function ensureNavAllowed(preferred?: string) {
  let target: RouteKey = preferred && isValidRoute(preferred) ? preferred : activeNav.value;
  if (target === 'models' && !hasPerm('model:manage')) target = 'dashboard';
  if (target === 'users' && !hasPerm('user:manage')) target = 'dashboard';
  if (target === 'roles' && !hasPerm('role:manage')) target = 'dashboard';
  if (target === 'audit' && !hasPerm('audit:view')) target = 'dashboard';
  activeNav.value = target;
  syncBrowserUrl(target, {
    replace: true,
    query:
      target === 'studio'
        ? { agent: studioTargetAgentId.value || undefined, model: studioTargetModel.value || undefined }
        : undefined,
  });
}

async function switchPreset(preset: (typeof DEMO_PRESETS)[number]) {
  const presetPassword = String((import.meta as any).env?.VITE_DEMO_PASSWORD || '').trim();
  if (!presetPassword) {
    customSwitch.value.username = preset.username;
    showToast(`已填入演示账号 ${preset.username}，请在下方输入密码切换`, 'info');
    return;
  }
  switchingRole.value = true;
  try {
    await switchToAccount(preset.username, presetPassword, true);
    showRoleSwitcher.value = false;
    ensureNavAllowed(preset.landing);
    showToast(`已切换至「${preset.title}」(${preset.username})`, 'success');
  } catch (err: any) {
    showToast(err?.message || '切换失败，请确认已初始化演示账号且密码正确', 'error');
  } finally {
    switchingRole.value = false;
  }
}

async function switchCustom() {
  if (!customSwitch.value.username.trim() || !customSwitch.value.password) {
    showToast('请输入用户名和密码', 'error');
    return;
  }
  switchingRole.value = true;
  try {
    await switchToAccount(customSwitch.value.username.trim(), customSwitch.value.password, true);
    customSwitch.value = { username: '', password: '' };
    showRoleSwitcher.value = false;
    ensureNavAllowed('dashboard');
    showToast(`已切换账号：${sessionStore.user?.nickname || sessionStore.user?.username}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '账号或密码错误', 'error');
  } finally {
    switchingRole.value = false;
  }
}

async function doRestoreAdmin() {
  const ok = await restorePreviousSession();
  if (ok) {
    showRoleSwitcher.value = false;
    selectNav('dashboard', { replace: true });
    showToast(`已恢复管理员会话：${sessionStore.user?.nickname || sessionStore.user?.username}`, 'success');
  } else {
    showToast('原会话已过期，请重新登录', 'error');
  }
}

function handleGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (showRoleSwitcher.value) {
      showRoleSwitcher.value = false;
    } else if (sessionStore.keynoteMode) {
      setKeynoteMode(false);
    } else if (mobileNavOpen.value) {
      mobileNavOpen.value = false;
    }
  }
}

function handleFullscreenChange() {
  if (!document.fullscreenElement && sessionStore.keynoteMode) {
    sessionStore.keynoteMode = false;
  }
}

onMounted(async () => {
  window.addEventListener('popstate', handlePopState);
  window.addEventListener('keydown', handleGlobalKeydown);
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  if (isPublicPlaza.value) {
    document.title = '织机发现广场 · 公开体验商店';
    return;
  }
  updateDocumentTitle(activeNav.value);
  const ok = await loadSessionProfile();
  if (ok) {
    ensureNavAllowed();
  }
});

onUnmounted(() => {
  window.removeEventListener('popstate', handlePopState);
  window.removeEventListener('keydown', handleGlobalKeydown);
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
});
</script>

<style scoped>
.boot-splash {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: grid;
  place-items: center;
  background: var(--bg-app);
}
.boot-spinner {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 2.5px solid rgba(148, 163, 184, 0.2);
  border-top-color: var(--brand-1);
  animation: boot-spin 0.75s linear infinite;
}
@keyframes boot-spin {
  to { transform: rotate(360deg); }
}
.app-shell {
  display: flex;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
}
.sidebar {
  width: 248px;
  height: 100%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  padding: 18px 14px;
  background: var(--bg-surface);
  border-right: 1px solid var(--border-subtle);
  backdrop-filter: blur(20px);
  overflow: hidden;
}
.brand-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 8px 16px;
  border-bottom: 1px solid var(--border-subtle);
  margin-bottom: 10px;
}
.brand-name { font-size: 16.5px; font-weight: 800; letter-spacing: 0.02em; }
.brand-sub { font-size: 11px; color: var(--text-muted); }
.nav-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding-right: 2px;
  padding-bottom: 8px;
}
.nav-group-label { font-size: 11px; font-weight: 700; color: var(--text-muted); padding: 12px 10px 4px; text-transform: uppercase; letter-spacing: 0.06em; }
.nav-item {
  width: 100%;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: all 0.16s ease;
}
.nav-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.nav-item.active { background: var(--brand-grad); color: #fff; box-shadow: var(--shadow-glow); }
.sidebar-foot { flex-shrink: 0; padding-top: 14px; border-top: 1px solid var(--border-subtle); }
.user-pill { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 12px; background: var(--bg-elevated); }
.avatar { width: 34px; height: 34px; border-radius: 10px; background: var(--brand-grad); color: #fff; font-weight: 800; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.content-shell {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.top-header {
  flex-shrink: 0;
  height: 58px;
  padding: 0 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  backdrop-filter: blur(18px);
}
.header-left { display: flex; align-items: center; gap: 8px; font-size: 14px; min-width: 0; white-space: nowrap; overflow: hidden; }
.header-left strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.header-ico { color: var(--brand-1); flex-shrink: 0; }
.header-sep { color: var(--text-muted); flex-shrink: 0; }
.header-desc { color: var(--text-secondary); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: nowrap; }
.main-area {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 20px 26px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.main-area.keynote-main { padding: 20px 28px 80px; }
.main-area.studio-main { padding: 0; overflow: hidden; }
/* 大屏模式下工坊是全出血布局，需单独留出底部空间避让悬浮导航胶囊 */
.main-area.studio-main.keynote-main {
  padding: 0 0 80px;
  overflow: hidden;
}

/* Keynote Mode Floating Dock */
.keynote-dock {
  position: fixed;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 900;
  max-width: calc(100vw - 24px);
  overflow-x: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  border: 1px solid rgba(129, 140, 248, 0.36);
  box-shadow: 0 18px 44px rgba(2, 6, 23, 0.6);
  backdrop-filter: blur(14px);
}
.dock-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 13px;
  border-radius: 999px;
  border: none;
  background: transparent;
  color: #cbd5e1;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: all 0.16s ease;
}
.dock-btn:hover { background: rgba(255, 255, 255, 0.08); color: #ffffff; }
.dock-btn.active { background: var(--brand-grad); color: #ffffff; }
.dock-btn.exit { background: rgba(244, 63, 94, 0.18); color: #fda4af; }
.dock-sep { width: 1px; height: 18px; background: rgba(148, 163, 184, 0.28); margin: 0 2px; }

/* Demo Role Switcher Modal */
.role-cards { display: flex; flex-direction: column; gap: 10px; }
.role-card {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 14px;
  border-radius: 13px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: all 0.18s ease;
}
.role-card:hover { border-color: var(--border-strong); background: var(--bg-hover); transform: translateY(-1px); }
.role-card-copy { flex: 1; min-width: 0; }
.role-card-top { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
.role-card-desc { font-size: 12px; color: var(--text-secondary); line-height: 1.5; }
.restore-banner {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(16, 185, 129, 0.12);
  border: 1px solid rgba(16, 185, 129, 0.34);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12.5px;
  flex-wrap: wrap;
}
.custom-switch-box {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
}
.mobile-menu-btn { display: none; }
.sidebar-backdrop { display: none; }
@media (max-width: 980px) {
  .mobile-menu-btn { display: inline-flex; }
  .sidebar-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 880;
    background: rgba(2, 6, 23, 0.56);
    backdrop-filter: blur(4px);
  }
  .sidebar {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 900;
    transform: translateX(-100%);
    transition: transform 0.22s ease;
  }
  .sidebar.mobile-open {
    transform: translateX(0);
  }
  .top-header { height: 52px; padding: 0 12px; gap: 8px; }
  .main-area { padding: 14px; }
  .main-area.studio-main { padding: 0; }
  .header-sep, .header-desc, .header-keynote-btn { display: none; }
  .header-right { gap: 6px; }
}
@media (max-width: 640px) {
  .header-role-btn .header-btn-label { display: none; }
  .header-status-badge { display: none; }
}
</style>
