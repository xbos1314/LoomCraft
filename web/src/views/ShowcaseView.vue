<template>
  <div class="showcase-page">
    <div class="card card-pad top-bar">
      <div>
        <h2 style="margin: 0 0 4px;">织机发现广场</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">发现并沉浸体验公开发布及获授权的小程序、小游戏、数据大屏、交互式演讲 PPT、3D 展厅与动态宣传视频，支持大屏扫码投屏</p>
      </div>
      <div class="filters">
        <button class="tab-btn" :class="{ active: kindFilter === '' }" @click="selectKind('')">
          <SvgIcon name="app-grid" :size="14" />
          <span>全部<template v-if="kindFilter === ''"> ({{ total }})</template></span>
        </button>
        <button class="tab-btn" :class="{ active: kindFilter === 'miniapp' }" @click="selectKind('miniapp')">
          <SvgIcon name="layers" :size="14" />
          <span>小程序</span>
        </button>
        <button class="tab-btn" :class="{ active: kindFilter === 'minigame' }" @click="selectKind('minigame')">
          <SvgIcon name="gamepad" :size="14" />
          <span>小游戏</span>
        </button>
        <button class="tab-btn" :class="{ active: kindFilter === 'dashboard' }" @click="selectKind('dashboard')">
          <SvgIcon name="monitor" :size="14" />
          <span>数据大屏</span>
        </button>
        <button class="tab-btn" :class="{ active: kindFilter === 'slides' }" @click="selectKind('slides')">
          <SvgIcon name="presentation" :size="14" />
          <span>演讲 PPT</span>
        </button>
        <button class="tab-btn" :class="{ active: kindFilter === 'scene3d' }" @click="selectKind('scene3d')">
          <SvgIcon name="box" :size="14" />
          <span>3D 展厅</span>
        </button>
        <button class="tab-btn" :class="{ active: kindFilter === 'promo' }" @click="selectKind('promo')">
          <SvgIcon name="film" :size="14" />
          <span>宣传视频</span>
        </button>
        <div class="search-box">
          <SvgIcon name="search" :size="14" class="search-ico" />
          <input v-model="keyword" class="input" style="width: 210px;" placeholder="搜索名称、分类或标签..." @keyup.enter="applySearch" />
        </div>
        <a
          class="btn btn-sm btn-primary"
          href="/plaza"
          target="_blank"
          rel="noopener noreferrer"
          title="打开免登录公开分发广场，访客可直接浏览体验所有公开作品"
        >
          <SvgIcon name="external" :size="13" />
          <span>公开分发广场</span>
        </a>
      </div>
    </div>

    <div class="card card-pad showcase-list-card">
      <div class="showcase-list-head">
        <span class="badge badge-indigo">
          <SvgIcon name="eye" :size="11" />
          <span>按浏览量由高到低排序</span>
        </span>
        <span style="font-size: 12px; color: var(--text-muted);">共 {{ total }} 个已发布作品</span>
      </div>

      <div ref="scrollBodyRef" class="showcase-scroll-body">
        <div v-if="loading && !items.length" class="empty-state" style="margin: auto;">
          <p>正在加载广场作品...</p>
        </div>
        <div v-else-if="!items.length" class="empty-state" style="margin: auto;">
          <div class="icon-box"><SvgIcon name="compass" :size="20" /></div>
          <h4>暂无已发布作品</h4>
          <p>前往「项目管理中心」创建小程序、小游戏或可视化大屏并点击发布，即可在此展示和扫码体验。</p>
        </div>

        <div v-else class="gallery-grid">
          <div v-for="item in items" :key="item.appId" class="card app-card">
            <div class="app-cover" :style="{ background: getPosterTheme(item).bg }">
              <template v-if="hasRealCover(item)">
                <img
                  :src="resolveCoverUrl(item)"
                  :alt="item.name"
                  class="poster-img"
                  loading="lazy"
                  @error="onCoverError(item)"
                />
                <div class="poster-scrim" aria-hidden="true"></div>
              </template>
              <template v-else>
                <!-- Fallback geometric SVG poster backdrop while real thumbnail is not yet captured -->
                <svg viewBox="0 0 360 150" class="poster-svg" preserveAspectRatio="xMidYMid slice" aria-hidden="true" v-html="getPosterTheme(item).svg"></svg>
                <div class="cover-emblem" :style="{ borderColor: getPosterTheme(item).accent }">
                  <SvgIcon :name="getPosterTheme(item).icon" :size="30" :stroke-width="1.75" />
                </div>
              </template>
              <div class="cover-badges">
                <span class="badge" :class="kindBadgeClass(item.kind)">
                  <SvgIcon :name="getProjectKindMeta(item.kind).icon" :size="11" />
                  <span>{{ getProjectKindMeta(item.kind).aiLabel }}</span>
                </span>
                <div style="display: flex; gap: 6px;">
                  <span v-if="item.category" class="badge poster-cat-badge">{{ item.category }}</span>
                  <span class="badge badge-green">v{{ item.publishedVersion || 1 }}</span>
                </div>
              </div>
              <!-- 新窗口打开：放封面右上角。原来挤在底部操作栏第 4 个位置，
                   卡片最窄（294px）时会被挤出边界、被 overflow:hidden 裁掉。 -->
              <a
                class="cover-open-btn"
                :href="item.publicUrl"
                target="_blank"
                rel="noopener noreferrer"
                title="新窗口打开"
              >
                <SvgIcon name="external" :size="14" />
              </a>
            </div>
            <div class="app-body">
              <h3>{{ item.name }}</h3>
              <p class="app-desc">{{ item.summary || item.description || '由织机智造智能体全栈构建' }}</p>
              <div class="app-meta">
                <span class="badge">
                  <SvgIcon :name="visibilityIcon(item.visibility)" :size="11" />
                  <span>{{ visibilityText(item.visibility) }}</span>
                </span>
                <span>{{ item.ownerName }}</span>
                <span class="inline-stat"><SvgIcon name="eye" :size="12" /> {{ item.viewCount }}</span>
              </div>
              <div class="app-actions">
                <button class="btn btn-sm" :class="item.kind === 'minigame' ? 'btn-game' : (item.kind === 'dashboard' || item.kind === 'slides') ? 'btn-success' : 'btn-primary'" style="flex: 1;" @click="openPlayer(item)">
                  <SvgIcon name="play" :size="13" />
                  <span>{{ playCtaLabel(item.kind) }}</span>
                </button>
                <button v-if="canRemix" class="btn btn-sm remix-btn" @click="openRemix(item)" title="复制一份独立项目到我的项目库并由智能体继续修改">
                  <SvgIcon name="copy" :size="13" />
                  <span>做同款</span>
                </button>
                <button class="btn btn-sm stage-btn" @click="openStage(item)" title="开启赛场大屏扫码互动投屏">
                  <SvgIcon name="radio" :size="13" />
                  <span>投屏</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Pagination Bar -->
      <div class="pagination-bar">
        <div class="pagination-info">
          <span v-if="total > 0">显示第 {{ rangeStart }} - {{ rangeEnd }} 项，共 {{ total }} 项</span>
          <span v-else>共 0 项</span>
          <label class="page-size-picker">
            <span>每页</span>
            <select v-model.number="pageSize" class="select page-size-select" @change="onPageSizeChange">
              <option :value="8">8 项</option>
              <option :value="12">12 项</option>
              <option :value="24">24 项</option>
            </select>
          </label>
        </div>

        <div class="pagination-controls">
          <button class="btn btn-sm" :disabled="loading || page <= 1" @click="goToPage(page - 1)">
            <SvgIcon name="chevron-left" :size="13" />
            <span>上一页</span>
          </button>

          <div class="page-numbers">
            <template v-for="(p, idx) in visiblePages" :key="`${p}-${idx}`">
              <span v-if="p === '...'" class="page-ellipsis">...</span>
              <button
                v-else
                class="btn btn-sm page-num-btn"
                :class="{ 'btn-primary': p === page }"
                :disabled="loading"
                @click="goToPage(p as number)"
              >
                {{ p }}
              </button>
            </template>
          </div>

          <button class="btn btn-sm" :disabled="loading || page >= totalPages" @click="goToPage(page + 1)">
            <span>下一页</span>
            <SvgIcon name="chevron-right" :size="13" />
          </button>

          <div v-if="totalPages > 1" class="page-jump">
            <span>跳至</span>
            <input
              v-model.number="jumpPage"
              type="number"
              min="1"
              :max="totalPages"
              class="input page-jump-input"
              @keyup.enter="submitJumpPage"
            />
            <button class="btn btn-sm" :disabled="loading" @click="submitJumpPage">前往</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Interactive Embed Player Modal -->
    <div v-if="activeItem" class="modal-mask" @click.self="closePlayer">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <span class="badge" :class="kindBadgeClass(activeItem.kind)">
              <SvgIcon :name="getProjectKindMeta(activeItem.kind).icon" :size="12" />
              <span>{{ getProjectKindMeta(activeItem.kind).aiLabel }}</span>
            </span>
            <h3 class="modal-title">{{ activeItem.name }}</h3>
            <span class="badge badge-green">v{{ activeItem.publishedVersion || 1 }}</span>
          </div>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <button class="btn btn-sm" :class="{ 'btn-primary': frameMode === 'mobile' }" @click="frameMode = 'mobile'">
              <SvgIcon name="smartphone" :size="13" />
              <span>手机视角</span>
            </button>
            <button class="btn btn-sm" :class="{ 'btn-primary': frameMode === 'desktop' }" @click="frameMode = 'desktop'">
              <SvgIcon name="monitor" :size="13" />
              <span>宽屏视角</span>
            </button>
            <button v-if="canRemix" class="btn btn-sm remix-btn" @click="openRemix(activeItem)">
              <SvgIcon name="copy" :size="13" />
              <span>做同款</span>
            </button>
            <button class="btn btn-sm" @click="switchToStage(activeItem)">
              <SvgIcon name="radio" :size="13" />
              <span>切换大屏投屏</span>
            </button>
            <button class="btn btn-sm" @click="copyShareLink(activeItem)">
              <SvgIcon name="link" :size="13" />
              <span>复制链接</span>
            </button>
            <button class="btn btn-sm btn-icon" @click="closePlayer">
              <SvgIcon name="x" :size="14" />
            </button>
          </div>
        </div>
        <div class="player-grid" :class="{ 'has-side': activeItem.kind === 'minigame' }">
          <div class="player-wrap">
            <iframe :src="activeItem.publicUrl" class="player-iframe" :class="frameMode"></iframe>
          </div>
          <div v-if="activeItem.kind === 'minigame'" class="card card-pad lb-side">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
              <div style="display: inline-flex; align-items: center; gap: 6px;">
                <SvgIcon name="trophy" :size="16" style="color: #fbbf24" />
                <strong>实时排行榜</strong>
              </div>
              <button class="btn btn-sm btn-icon" @click="loadLeaderboard(activeItem.appId)" title="刷新排行榜">
                <SvgIcon name="refresh" :size="13" />
              </button>
            </div>
            <div v-if="!leaderboard.length" style="font-size: 12.5px; color: var(--text-muted); text-align: center; padding: 24px 0;">
              暂无上榜记录，完成一局即可实时入榜
            </div>
            <div v-else class="lb-list">
              <div v-for="(row, idx) in leaderboard" :key="row.id || idx" class="lb-row">
                <span class="lb-rank" :class="idx < 3 ? 'top' : ''">#{{ idx + 1 }}</span>
                <span class="lb-name">{{ row.playerName }}</span>
                <strong class="lb-score">{{ row.score }}</strong>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Full-Viewport Stage Projection Theater Modal -->
    <div v-if="stageItem" class="stage-overlay">
      <div class="stage-shell">
        <div class="stage-top">
          <div class="stage-brand">
            <span class="live-pill">
              <span class="live-dot"></span>
              <span>LIVE 赛场互动投屏</span>
            </span>
            <span class="badge" :class="kindBadgeClass(stageItem.kind)">
              <SvgIcon :name="getProjectKindMeta(stageItem.kind).icon" :size="12" />
              <span>{{ getProjectKindMeta(stageItem.kind).aiLabel }}</span>
            </span>
            <h2>{{ stageItem.name }}</h2>
            <span class="badge badge-green">v{{ stageItem.publishedVersion || 1 }}</span>
          </div>
          <div class="stage-controls">
            <button class="btn btn-sm" :class="{ 'btn-primary': stageTab === 'qr' }" @click="stageTab = 'qr'">
              <SvgIcon name="qr-code" :size="14" />
              <span>扫码互动大屏</span>
            </button>
            <button class="btn btn-sm" :class="{ 'btn-primary': stageTab === 'play' }" @click="stageTab = 'play'">
              <SvgIcon name="play" :size="14" />
              <span>大屏直接试玩</span>
            </button>
            <button v-if="canRemix" class="btn btn-sm remix-btn" @click="openRemix(stageItem)">
              <SvgIcon name="copy" :size="14" />
              <span>做同款</span>
            </button>
            <button class="btn btn-sm" @click="closeStage">
              <SvgIcon name="minimize" :size="14" />
              <span>退出投屏</span>
            </button>
          </div>
        </div>

        <div class="stage-body">
          <!-- Left column: Giant QR or Live Embedded App -->
          <div class="stage-main">
            <template v-if="stageTab === 'qr'">
              <div class="stage-qr-hero" :style="{ background: getPosterTheme(stageItem).bg }">
                <svg viewBox="0 0 360 150" class="poster-svg stage-bg-svg" preserveAspectRatio="xMidYMid slice" aria-hidden="true" v-html="getPosterTheme(stageItem).svg"></svg>
                <div class="stage-qr-inner">
                  <div class="stage-qr-callout">
                    <span class="badge badge-cyan">
                      <SvgIcon name="smartphone" :size="12" />
                      <span>现场扫码 · 即扫即{{ stageItem.kind === 'minigame' ? '玩' : '用' }}</span>
                    </span>
                    <h3>拿出手机扫描右侧二维码</h3>
                    <p>{{ stageItem.summary || stageItem.description || '由织机智造 AI 智能体全栈生成并自动发布，无需下载安装，扫码即刻体验。' }}</p>
                    <div class="stage-meta-chips">
                      <span class="badge"><SvgIcon :name="visibilityIcon(stageItem.visibility)" :size="12" /> {{ visibilityText(stageItem.visibility) }}</span>
                      <span class="badge"><SvgIcon name="eye" :size="12" /> {{ stageItem.viewCount }} 次体验</span>
                      <span v-if="stageItem.category" class="badge">{{ stageItem.category }}</span>
                    </div>
                  </div>
                  <div class="stage-qr-box">
                    <QrCodeSvg
                      :url="buildPublicShareUrl(stageItem.publicUrl)"
                      :size="250"
                      caption="微信 / 浏览器扫码直达"
                      :show-url="true"
                    />
                  </div>
                </div>
              </div>
            </template>

            <div v-else class="stage-play-frame">
              <iframe :src="stageItem.publicUrl" class="stage-iframe"></iframe>
            </div>
          </div>

          <!-- Right column: Live Auto-Polling Leaderboard (MiniGame) or Stage Info Card (MiniApp) -->
          <div class="stage-side">
            <template v-if="stageItem.kind === 'minigame'">
              <div class="stage-lb-head">
                <div>
                  <div class="stage-lb-title">
                    <SvgIcon name="trophy" :size="18" style="color: #fbbf24" />
                    <h3>现场实时战绩榜</h3>
                  </div>
                  <div class="stage-lb-sub">每 3 秒自动同步玩家最新成绩</div>
                </div>
                <button class="btn btn-sm btn-icon" @click="loadLeaderboard(stageItem.appId)" title="立即刷新">
                  <SvgIcon name="refresh" :size="13" />
                </button>
              </div>

              <div v-if="!leaderboard.length" class="stage-lb-empty">
                <SvgIcon name="award" :size="36" />
                <p>虚位以待！现场观众扫码完成一局后，成绩将实时跃上大屏排行榜。</p>
              </div>

              <div v-else class="stage-lb-list">
                <div
                  v-for="(row, idx) in leaderboard.slice(0, 12)"
                  :key="row.id || idx"
                  class="stage-lb-row"
                  :class="idx === 0 ? 'gold' : idx === 1 ? 'silver' : idx === 2 ? 'bronze' : ''"
                >
                  <div class="stage-rank">
                    <SvgIcon v-if="idx < 3" name="award" :size="16" />
                    <span>{{ idx + 1 }}</span>
                  </div>
                  <div class="stage-player">{{ row.playerName }}</div>
                  <div class="stage-score">{{ row.score }}</div>
                </div>
              </div>
            </template>

            <template v-else>
              <div class="stage-lb-head">
                <div>
                  <div class="stage-lb-title">
                    <SvgIcon name="sparkles" :size="18" style="color: #818cf8" />
                    <h3>小程序现场交互指南</h3>
                  </div>
                  <div class="stage-lb-sub">织机智造 · 全栈独立隔离交付</div>
                </div>
              </div>
              <div class="stage-guide-steps">
                <div class="guide-step">
                  <span class="step-num">01</span>
                  <div>
                    <strong>手机扫码直达</strong>
                    <p>使用手机相机或微信扫描左侧离线矢量二维码，秒开独立运行的 H5/小程序。</p>
                  </div>
                </div>
                <div class="guide-step">
                  <span class="step-num">02</span>
                  <div>
                    <strong>RBAC 门禁与多租户隔离</strong>
                    <p>当前访问策略为「{{ visibilityText(stageItem.visibility) }}」，未授权访问自动拦截并支持在线申请权限。</p>
                  </div>
                </div>
                <div class="guide-step">
                  <span class="step-num">03</span>
                  <div>
                    <strong>前后端独立持久化</strong>
                    <p>每个小程序均挂载独立 <code>data/</code> 持久化目录与 API 路由前缀，支持不可变版本回滚。</p>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- Remix / Clone ("做同款") Modal -->
    <div v-if="remixTarget" class="modal-mask" @click.self="closeRemix">
      <div class="modal-box remix-modal">
        <div class="modal-head">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span class="badge" :class="kindBadgeClass(remixTarget.kind)">
              <SvgIcon :name="getProjectKindMeta(remixTarget.kind).icon" :size="12" />
              <span>{{ getProjectKindMeta(remixTarget.kind).aiLabel }}</span>
            </span>
            <h3 class="modal-title">复刻做同款</h3>
          </div>
          <button class="btn btn-sm btn-icon" :disabled="remixSubmitting" @click="closeRemix">
            <SvgIcon name="x" :size="14" />
          </button>
        </div>

        <div class="remix-source-card">
          <div class="remix-source-title">{{ remixTarget.name }}</div>
          <div class="remix-source-sub">
            原作者：{{ remixTarget.ownerName || '织机创作者' }} · 将在服务端完整复制一份全新独立项目到你的「项目管理中心」，前后端源码与运行数据完全隔离，随后自动交由你的智能体读取新项目 ID 继续改造。
          </div>
        </div>

        <div class="form-grid" style="margin-top: 14px;">
          <div class="field">
            <label>新项目名称</label>
            <input
              v-model="remixForm.name"
              class="input"
              maxlength="64"
              placeholder="如：我的定制版作品名称"
            />
          </div>

          <div class="remix-row-2">
            <div class="field">
              <label>接手开发的智能体（仅本人独立智能体）</label>
              <select v-model="remixForm.agent_id" class="select" @change="loadRemixModels(remixForm.agent_id)">
                <option v-if="!remixAgents.length" value="">自动使用我的默认智能体（织枢）</option>
                <option v-for="ag in remixAgents" :key="ag.id" :value="ag.id">
                  {{ ag.name || ag.id }}{{ ag.is_platform_builtin ? '（内置）' : '' }}
                </option>
              </select>
            </div>
            <div class="field">
              <label>使用模型</label>
              <select v-model="remixForm.model" class="select">
                <option value="">跟随智能体默认模型</option>
                <option v-for="m in remixModels" :key="m.model" :value="m.model">
                  {{ m.label || m.model }}
                </option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>二次创作修改要求（选填）</label>
            <textarea
              v-model="remixForm.prompt"
              class="textarea"
              rows="4"
              placeholder="留空：直接将复刻后的独立项目交由智能体读取，进入工坊后再随时对话修改；&#10;填写需求：如「把主题改成深海蓝配色，把标题与数据换成我们团队的 Q4 指标」，复刻完成后智能体立即动手修改并构建。"
            ></textarea>
          </div>
        </div>

        <div class="remix-modal-foot">
          <button class="btn" :disabled="remixSubmitting" @click="closeRemix">取消</button>
          <button class="btn btn-primary" :disabled="remixSubmitting" @click="submitRemix">
            <SvgIcon name="sparkles" :size="14" />
            <span>{{ remixSubmitting ? '正在复制项目并交给智能体...' : (remixForm.prompt.trim() ? '复刻并立即由智能体改造' : '复刻并进入智造工坊') }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 提交中遮罩：等服务端真正建好项目与会话再跳转，避免落到错误会话 -->
    <DispatchOverlay
      :show="remixSubmitting"
      title="正在复刻并创建会话"
      description="服务端正在复制项目源码、初始化独立数据目录并创建对应会话，完成后会自动跳转到 AI 智造工坊并接管该会话。"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api/client';
import {
  appendAuthTokenToUrl,
  buildPublicShareUrl,
  hasPerm,
  showToast,
} from '../stores/session';
import { getProjectKindMeta, isWideViewportKind } from '../utils/projectKinds';
import { rememberLastSession } from '../utils/session-storage';
import SvgIcon from '../components/SvgIcon.vue';
import DispatchOverlay from '../components/DispatchOverlay.vue';
import QrCodeSvg from '../components/QrCodeSvg.vue';

const emit = defineEmits<{
  (e: 'open-studio', payload: { agentId: string; model?: string; sessionId?: string }): void;
}>();

const canRemix = computed(() => hasPerm('project:create'));

const items = ref<any[]>([]);
const kindFilter = ref('');
const keyword = ref('');
const loading = ref(false);
const page = ref(1);
const pageSize = ref(12);
const total = ref(0);
const totalPages = ref(1);
const jumpPage = ref(1);
const scrollBodyRef = ref<HTMLElement | null>(null);

const rangeStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1));
const rangeEnd = computed(() => Math.min(page.value * pageSize.value, total.value));

const visiblePages = computed<Array<number | '...'>>(() => {
  const tp = totalPages.value;
  const cur = page.value;
  if (tp <= 7) {
    return Array.from({ length: tp }, (_, i) => i + 1);
  }
  const list: Array<number | '...'> = [1];
  if (cur > 3) list.push('...');
  const start = Math.max(2, cur - 1);
  const end = Math.min(tp - 1, cur + 1);
  for (let i = start; i <= end; i += 1) {
    list.push(i);
  }
  if (cur < tp - 2) list.push('...');
  list.push(tp);
  return list;
});
const activeItem = ref<any>(null);
const stageItem = ref<any>(null);
const stageTab = ref<'qr' | 'play'>('qr');
const frameMode = ref<'mobile' | 'desktop'>('mobile');
const leaderboard = ref<any[]>([]);
const failedCovers = ref<Record<string, boolean>>({});
let lbPollTimer: number | null = null;
let coverRefreshTimer: number | null = null;
let coverRefreshAttempts = 0;

function hasRealCover(item: any): boolean {
  const url = String(item?.coverUrl || '').trim();
  if (!url) return false;
  return !failedCovers.value[url];
}

function resolveCoverUrl(item: any): string {
  const url = String(item?.coverUrl || '').trim();
  if (!url) return '';
  return item?.visibility === 'public' ? url : appendAuthTokenToUrl(url);
}

function onCoverError(item: any) {
  const url = String(item?.coverUrl || '').trim();
  if (!url) return;
  failedCovers.value = { ...failedCovers.value, [url]: true };
}

function clearCoverRefreshTimer() {
  if (coverRefreshTimer) {
    window.clearTimeout(coverRefreshTimer);
    coverRefreshTimer = null;
  }
}

// Remix ("做同款") state
const remixTarget = ref<any>(null);
const remixSubmitting = ref(false);
const remixAgents = ref<any[]>([]);
const remixModels = ref<any[]>([]);
const remixForm = ref({
  name: '',
  agent_id: '',
  model: '',
  prompt: '',
});

interface PosterTheme {
  bg: string;
  accent: string;
  icon: string;
  svg: string;
}

const POSTER_THEMES: Record<string, PosterTheme> = {
  动作射击: {
    bg: 'linear-gradient(135deg, #090d26 0%, #1e1b4b 52%, #083344 100%)',
    accent: 'rgba(34, 211, 238, 0.5)',
    icon: 'rocket',
    svg: '<circle cx="290" cy="40" r="68" fill="none" stroke="rgba(34,211,238,0.22)" stroke-width="1.5" stroke-dasharray="6 5"/><circle cx="290" cy="40" r="40" fill="rgba(56,189,248,0.12)"/><path d="M25 125 L120 70 L210 105 L335 30" fill="none" stroke="rgba(129,140,248,0.35)" stroke-width="2"/><polygon points="75,45 96,55 75,65 81,55" fill="rgba(34,211,238,0.55)"/><circle cx="55" cy="30" r="2" fill="#e0f2fe"/><circle cx="150" cy="24" r="2.2" fill="#a5b4fc"/><circle cx="220" cy="128" r="2" fill="#67e8f9"/>',
  },
  策略塔防: {
    bg: 'linear-gradient(135deg, #270b14 0%, #451a03 55%, #1e293b 100%)',
    accent: 'rgba(251, 191, 36, 0.5)',
    icon: 'shield',
    svg: '<g stroke="rgba(251,191,36,0.2)" fill="none" stroke-width="1.4"><polygon points="60,25 90,42 90,76 60,93 30,76 30,42"/><polygon points="120,59 150,76 150,110 120,127 90,110 90,76"/><polygon points="295,30 330,50 330,90 295,110 260,90 260,50"/></g><path d="M260 128 H340 V110 H328 V118 H314 V110 H300 V118 H286 V110 H272 V118 H260 Z" fill="rgba(245,158,11,0.22)"/>',
  },
  休闲益智: {
    bg: 'linear-gradient(135deg, #1e1038 0%, #4c1d95 50%, #831843 100%)',
    accent: 'rgba(244, 114, 182, 0.52)',
    icon: 'gamepad',
    svg: '<rect x="34" y="28" width="46" height="16" rx="4" fill="rgba(244,114,182,0.28)"/><rect x="88" y="28" width="46" height="16" rx="4" fill="rgba(56,189,248,0.28)"/><rect x="60" y="50" width="46" height="16" rx="4" fill="rgba(250,204,21,0.26)"/><path d="M90 132 Q190 35 305 110" fill="none" stroke="rgba(244,114,182,0.4)" stroke-width="2" stroke-dasharray="5 5"/><circle cx="298" cy="104" r="14" fill="rgba(244,114,182,0.32)" stroke="rgba(255,255,255,0.45)" stroke-width="1.5"/>',
  },
  效率工具: {
    bg: 'linear-gradient(135deg, #042f2e 0%, #0f3d3e 52%, #0f172a 100%)',
    accent: 'rgba(52, 211, 153, 0.48)',
    icon: 'zap',
    svg: '<g stroke="rgba(45,212,191,0.16)" stroke-width="1"><line x1="0" y1="40" x2="360" y2="40"/><line x1="0" y1="80" x2="360" y2="80"/><line x1="0" y1="120" x2="360" y2="120"/><line x1="90" y1="0" x2="90" y2="150"/><line x1="270" y1="0" x2="270" y2="150"/></g><rect x="252" y="84" width="16" height="44" rx="4" fill="rgba(52,211,153,0.3)"/><rect x="276" y="60" width="16" height="68" rx="4" fill="rgba(45,212,191,0.4)"/><rect x="300" y="38" width="16" height="90" rx="4" fill="rgba(16,185,129,0.52)"/>',
  },
  趣味测评: {
    bg: 'linear-gradient(135deg, #1e1b4b 0%, #3730a3 52%, #581c87 100%)',
    accent: 'rgba(167, 139, 250, 0.5)',
    icon: 'sparkles',
    svg: '<polygon points="295,22 338,65 295,122 252,65" fill="rgba(167,139,250,0.16)" stroke="rgba(196,181,253,0.4)" stroke-width="1.6"/><polygon points="295,42 322,68 295,102 268,68" fill="rgba(99,102,241,0.22)"/><circle cx="66" cy="94" r="46" fill="none" stroke="rgba(167,139,250,0.22)" stroke-width="1.5"/>',
  },
  生活记录: {
    bg: 'linear-gradient(135deg, #3b0724 0%, #831843 52%, #431407 100%)',
    accent: 'rgba(251, 113, 133, 0.5)',
    icon: 'book-open',
    svg: '<circle cx="82" cy="76" r="44" fill="rgba(251,113,133,0.18)"/><circle cx="122" cy="76" r="44" fill="rgba(253,186,116,0.14)"/><path d="M240 42 H330 M240 64 H316 M240 86 H324 M240 108 H296" stroke="rgba(254,205,211,0.32)" stroke-width="2.5" stroke-linecap="round"/>',
  },
  健康管理: {
    bg: 'linear-gradient(135deg, #052e16 0%, #065f46 52%, #0f172a 100%)',
    accent: 'rgba(74, 222, 128, 0.5)',
    icon: 'activity',
    svg: '<polyline points="12,86 78,86 98,42 120,116 142,64 158,86 238,86 258,48 278,108 296,86 348,86" fill="none" stroke="rgba(74,222,128,0.45)" stroke-width="2.4" stroke-linejoin="round"/><circle cx="290" cy="40" r="32" fill="rgba(16,185,129,0.14)"/>',
  },
  开发工具: {
    bg: 'linear-gradient(135deg, #020617 0%, #0f172a 55%, #1e3a8a 100%)',
    accent: 'rgba(56, 189, 248, 0.5)',
    icon: 'code',
    svg: '<rect x="24" y="24" width="124" height="88" rx="10" fill="rgba(15,23,42,0.55)" stroke="rgba(56,189,248,0.28)"/><line x1="40" y1="48" x2="96" y2="48" stroke="rgba(56,189,248,0.45)" stroke-width="3" stroke-linecap="round"/><line x1="40" y1="68" x2="124" y2="68" stroke="rgba(129,140,248,0.45)" stroke-width="3" stroke-linecap="round"/><line x1="40" y1="88" x2="82" y2="88" stroke="rgba(52,211,153,0.45)" stroke-width="3" stroke-linecap="round"/><path d="M274 44 L250 72 L274 100 M312 44 L336 72 L312 100" fill="none" stroke="rgba(56,189,248,0.34)" stroke-width="3" stroke-linecap="round"/>',
  },
  趣味工具: {
    bg: 'linear-gradient(135deg, #2e1065 0%, #7c2d12 52%, #1e1b4b 100%)',
    accent: 'rgba(251, 146, 60, 0.5)',
    icon: 'sparkles',
    svg: '<rect x="44" y="64" width="10" height="44" rx="5" fill="rgba(251,146,60,0.42)"/><rect x="64" y="42" width="10" height="66" rx="5" fill="rgba(244,114,182,0.44)"/><rect x="84" y="54" width="10" height="54" rx="5" fill="rgba(167,139,250,0.44)"/><rect x="104" y="34" width="10" height="74" rx="5" fill="rgba(56,189,248,0.42)"/><circle cx="290" cy="76" r="52" fill="none" stroke="rgba(251,146,60,0.28)" stroke-width="2" stroke-dasharray="8 6"/>',
  },
  演讲汇报: {
    bg: 'linear-gradient(135deg, #052e2b 0%, #0f4c5c 52%, #0f172a 100%)',
    accent: 'rgba(52, 211, 153, 0.55)',
    icon: 'presentation',
    svg: '<rect x="34" y="24" width="140" height="86" rx="10" fill="rgba(15,23,42,0.52)" stroke="rgba(52,211,153,0.35)"/><polyline points="54,88 84,60 112,74 152,42" fill="none" stroke="rgba(52,211,153,0.75)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><rect x="236" y="32" width="88" height="16" rx="6" fill="rgba(56,189,248,0.28)"/><rect x="236" y="58" width="68" height="10" rx="5" fill="rgba(148,163,184,0.24)"/><rect x="236" y="78" width="76" height="10" rx="5" fill="rgba(148,163,184,0.24)"/>',
  },
  '3D 展厅': {
    bg: 'linear-gradient(135deg, #0b1120 0%, #1d2b64 52%, #0c4a6e 100%)',
    accent: 'rgba(56, 189, 248, 0.58)',
    icon: 'box',
    svg: '<g fill="none" stroke="rgba(56,189,248,0.42)" stroke-width="1.8"><polygon points="285,22 332,48 332,102 285,128 238,102 238,48"/><line x1="285" y1="75" x2="285" y2="128"/><line x1="285" y1="75" x2="332" y2="48"/><line x1="285" y1="75" x2="238" y2="48"/></g><circle cx="88" cy="76" r="46" fill="none" stroke="rgba(129,140,248,0.28)" stroke-dasharray="5 5"/><circle cx="88" cy="76" r="18" fill="rgba(56,189,248,0.22)"/>',
  },
  宣传视频: {
    bg: 'linear-gradient(135deg, #2a0a1f 0%, #701a75 48%, #1e1b4b 100%)',
    accent: 'rgba(244, 114, 182, 0.6)',
    icon: 'film',
    svg: '<rect x="30" y="28" width="144" height="94" rx="12" fill="rgba(15,23,42,0.52)" stroke="rgba(244,114,182,0.45)"/><polygon points="92,56 126,75 92,94" fill="rgba(244,114,182,0.68)"/><line x1="220" y1="112" x2="336" y2="112" stroke="rgba(255,255,255,0.25)" stroke-width="4" stroke-linecap="round"/><line x1="220" y1="112" x2="294" y2="112" stroke="rgba(244,114,182,0.8)" stroke-width="4" stroke-linecap="round"/><circle cx="294" cy="112" r="6" fill="#f9a8d4"/>',
  },
};

function kindBadgeClass(kind: unknown): string {
  const k = getProjectKindMeta(kind).kind;
  if (k === 'minigame') return 'badge-cyan';
  if (k === 'dashboard' || k === 'slides') return 'badge-green';
  if (k === 'promo') return 'badge-rose';
  if (k === 'scene3d') return 'badge-amber';
  return 'badge-indigo';
}

function playCtaLabel(kind: unknown): string {
  const k = getProjectKindMeta(kind).kind;
  if (k === 'minigame') return '立即开玩';
  if (k === 'dashboard') return '查看大屏';
  if (k === 'slides') return '开始演示';
  if (k === 'scene3d') return '进入 3D 展厅';
  if (k === 'promo') return '播放宣传片';
  return '立即使用';
}

function getPosterTheme(item: any): PosterTheme {
  const cat = String(item?.category || '').trim();
  if (cat && POSTER_THEMES[cat]) return POSTER_THEMES[cat];
  if (item?.kind === 'minigame') return POSTER_THEMES['动作射击'];
  if (item?.kind === 'slides') return POSTER_THEMES['演讲汇报'];
  if (item?.kind === 'scene3d') return POSTER_THEMES['3D 展厅'];
  if (item?.kind === 'promo') return POSTER_THEMES['宣传视频'];
  if (item?.kind === 'dashboard') return POSTER_THEMES['开发工具'];
  return POSTER_THEMES['效率工具'];
}

function visibilityText(v: string) {
  return ({ public: '公开访问', authorized: '角色授权', private: '私有', passcode: '口令访问' } as Record<string, string>)[v] || v;
}
function visibilityIcon(v: string) {
  return ({ public: 'globe', authorized: 'shield', private: 'lock', passcode: 'key' } as Record<string, string>)[v] || 'lock';
}

async function load() {
  loading.value = true;
  coverRefreshAttempts = 0;
  clearCoverRefreshTimer();
  try {
    const res = await api.showcase({
      kind: kindFilter.value,
      keyword: keyword.value.trim(),
      page: page.value,
      page_size: pageSize.value,
    });
    const rawItems = Array.isArray(res?.items) ? [...res.items] : [];
    const hasServerPagination = typeof res?.totalPages === 'number';
    if (hasServerPagination) {
      items.value = rawItems;
      total.value = typeof res.total === 'number' ? res.total : rawItems.length;
      totalPages.value = Math.max(1, Number(res.totalPages || 1));
      if (typeof res.page === 'number' && res.page >= 1) {
        page.value = res.page;
      }
    } else {
      // Graceful fallback sort & pagination if gateway has not restarted yet
      rawItems.sort((a, b) => {
        const diff = (b.viewCount || 0) - (a.viewCount || 0);
        if (diff !== 0) return diff;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      total.value = rawItems.length;
      totalPages.value = Math.max(1, Math.ceil(total.value / pageSize.value));
      page.value = Math.min(page.value, totalPages.value);
      const start = (page.value - 1) * pageSize.value;
      items.value = rawItems.slice(start, start + pageSize.value);
    }
    jumpPage.value = page.value;
    if (scrollBodyRef.value) {
      scrollBodyRef.value.scrollTop = 0;
    }
    scheduleCoverBackfillRefresh();
  } catch (err: any) {
    showToast(err?.message || '加载失败', 'error');
  } finally {
    loading.value = false;
  }
}

function scheduleCoverBackfillRefresh() {
  clearCoverRefreshTimer();
  const hasMissing = items.value.some((it) => !it?.coverUrl);
  if (!hasMissing || coverRefreshAttempts >= 4) return;
  coverRefreshAttempts += 1;
  coverRefreshTimer = window.setTimeout(async () => {
    coverRefreshTimer = null;
    try {
      const res = await api.showcase({
        kind: kindFilter.value,
        keyword: keyword.value.trim(),
        page: page.value,
        page_size: pageSize.value,
      });
      const fresh = Array.isArray(res?.items) ? res.items : [];
      const coverMap = new Map(fresh.map((it: any) => [it.appId, it.coverUrl || '']));
      let updated = false;
      for (const cur of items.value) {
        const nextCover = coverMap.get(cur.appId);
        if (nextCover && nextCover !== cur.coverUrl) {
          cur.coverUrl = nextCover;
          updated = true;
        }
      }
      if (updated || items.value.some((it) => !it?.coverUrl)) {
        scheduleCoverBackfillRefresh();
      }
    } catch {
      // ignore background refresh error
    }
  }, 4500);
}

function selectKind(next: string) {
  kindFilter.value = next;
  page.value = 1;
  load();
}

function applySearch() {
  page.value = 1;
  load();
}

function goToPage(target: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(target || 1)));
  if (clamped === page.value && items.value.length > 0) return;
  page.value = clamped;
  load();
}

function onPageSizeChange() {
  page.value = 1;
  load();
}

function submitJumpPage() {
  goToPage(jumpPage.value);
}

async function loadLeaderboard(appId: string) {
  try {
    const res = await api.gameLeaderboard(appId, 15);
    leaderboard.value = res.items || [];
  } catch {
    leaderboard.value = [];
  }
}

function stopLbPolling() {
  if (lbPollTimer) {
    clearInterval(lbPollTimer);
    lbPollTimer = null;
  }
}

function startLbPolling(appId: string) {
  stopLbPolling();
  loadLeaderboard(appId);
  lbPollTimer = window.setInterval(() => {
    loadLeaderboard(appId);
  }, 3000);
}

function openPlayer(item: any) {
  stageItem.value = null;
  activeItem.value = item;
  frameMode.value = isWideViewportKind(item.kind) ? 'desktop' : 'mobile';
  leaderboard.value = [];
  if (item.kind === 'minigame') {
    startLbPolling(item.appId);
  } else {
    stopLbPolling();
  }
}

function closePlayer() {
  activeItem.value = null;
  stopLbPolling();
}

function openStage(item: any) {
  activeItem.value = null;
  stageItem.value = item;
  stageTab.value = 'qr';
  leaderboard.value = [];
  if (item.kind === 'minigame') {
    startLbPolling(item.appId);
  } else {
    stopLbPolling();
  }
}

function switchToStage(item: any) {
  openStage(item);
}

function closeStage() {
  stageItem.value = null;
  stopLbPolling();
}

async function loadRemixModels(agentId: string) {
  if (!agentId) {
    remixModels.value = [];
    remixForm.value.model = '';
    return;
  }
  try {
    const res = await api.agentModels(agentId);
    remixModels.value = Array.isArray(res?.models) ? res.models : [];
    const current = res?.current || '';
    remixForm.value.model = remixModels.value.some((m) => m.model === current) ? current : '';
  } catch {
    remixModels.value = [];
    remixForm.value.model = '';
  }
}

async function openRemix(item: any) {
  if (!item?.appId) return;
  remixTarget.value = item;
  remixForm.value = {
    name: `${item.name}（同款）`.slice(0, 64),
    agent_id: '',
    model: '',
    prompt: '',
  };
  try {
    const res = await api.agents();
    const list = Array.isArray(res?.agents) ? res.agents : [];
    remixAgents.value = list;
    const preferred =
      list.find((a: any) => a.is_platform_builtin) ||
      list.find((a: any) => a.id === 'nova') ||
      list[0];
    if (preferred?.id) {
      remixForm.value.agent_id = preferred.id;
      await loadRemixModels(preferred.id);
    }
  } catch {
    remixAgents.value = [];
  }
}

function closeRemix() {
  if (remixSubmitting.value) return;
  remixTarget.value = null;
}

async function submitRemix() {
  if (!remixTarget.value?.appId || remixSubmitting.value) return;
  remixSubmitting.value = true;
  try {
    const res = await api.remixProject(remixTarget.value.appId, {
      name: remixForm.value.name.trim() || undefined,
      agent_id: remixForm.value.agent_id || undefined,
      model: remixForm.value.model || undefined,
      prompt: remixForm.value.prompt.trim() || undefined,
    });
    const newAppId = res?.app_id || res?.project?.appId || '';
    const targetAgentId = res?.agent_id || remixForm.value.agent_id || '';
    const targetModel = res?.model || remixForm.value.model || undefined;
    // 服务端会随响应返回它实际写入的会话；带着它跳转，工坊才能精准接管，
    // 否则工坊只能猜「该智能体的上次会话」，新会话尚未进入列表时会落空。
    const targetSessionId = String(res?.session_id || '').trim();
    // 与项目管理「新建」保持一致：把这台会话记成该智能体的「上次会话」，
    // 即便跳转途中的中间态事件丢掉了 sessionId，工坊也有兜底落点。
    if (targetAgentId && targetSessionId) rememberLastSession(targetAgentId, targetSessionId);
    showToast(
      `已独立复刻项目（${newAppId}），正在进入智造工坊由智能体接手修改`,
      'success',
    );
    remixTarget.value = null;
    activeItem.value = null;
    stageItem.value = null;
    stopLbPolling();
    emit('open-studio', { agentId: targetAgentId, model: targetModel, sessionId: targetSessionId });
  } catch (err: any) {
    showToast(err?.message || '复刻失败，请稍后重试', 'error');
  } finally {
    remixSubmitting.value = false;
  }
}

async function copyShareLink(item: any) {
  const full = buildPublicShareUrl(item.publicUrl);
  try {
    await navigator.clipboard.writeText(full);
    showToast(`已复制访问链接：${full}`, 'success');
  } catch {
    showToast(full, 'info');
  }
}

onMounted(load);
onUnmounted(() => {
  stopLbPolling();
  clearCoverRefreshTimer();
});
</script>

<style scoped>
.showcase-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100dvh - 102px);
  min-height: 520px;
  overflow: hidden;
}
.top-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px; flex-shrink: 0; }
.filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.showcase-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.showcase-list-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  flex-shrink: 0;
}
.showcase-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding-right: 4px;
}
.pagination-bar {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  flex-shrink: 0;
}
.pagination-info {
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 12.5px;
  color: var(--text-secondary);
  flex-wrap: wrap;
}
.page-size-picker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.page-size-select {
  width: 84px;
  padding: 5px 8px;
  font-size: 12px;
}
.pagination-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.page-numbers {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.page-num-btn {
  min-width: 32px;
  padding: 6px 8px;
}
.page-ellipsis {
  padding: 0 4px;
  font-size: 12px;
  color: var(--text-muted);
}
.page-jump {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}
.page-jump-input {
  width: 58px;
  padding: 5px 8px;
  font-size: 12px;
  text-align: center;
}
@media (max-width: 900px) {
  .showcase-page {
    height: auto;
    min-height: 0;
    overflow: visible;
  }
  .showcase-list-card,
  .showcase-scroll-body {
    overflow: visible;
  }
}
.gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(294px, 1fr)); gap: 16px; }
.app-card { overflow: hidden; display: flex; flex-direction: column; transition: transform 0.2s ease, border-color 0.2s ease; }
.app-card:hover { transform: translateY(-3px); border-color: var(--border-strong); }
.app-cover {
  height: 152px;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-bottom: 1px solid var(--border-subtle);
}
.poster-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top center;
  display: block;
  transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1);
}
.app-card:hover .poster-img {
  transform: scale(1.04);
}
.poster-scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    rgba(2, 6, 23, 0.56) 0%,
    rgba(2, 6, 23, 0.1) 42%,
    rgba(2, 6, 23, 0.04) 72%,
    rgba(2, 6, 23, 0.38) 100%
  );
}
.poster-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.cover-emblem {
  position: relative;
  z-index: 1;
  width: 62px;
  height: 62px;
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #f8fafc;
  background: rgba(15, 23, 42, 0.56);
  border: 1.5px solid rgba(255, 255, 255, 0.22);
  backdrop-filter: blur(10px);
  box-shadow: 0 12px 26px rgba(2, 6, 23, 0.42);
}
.cover-badges {
  position: absolute;
  z-index: 2;
  top: 10px;
  left: 10px;
  /* 右侧留出 46px 给封面右上角的「新窗口打开」按钮，避免徽章压在按钮上 */
  right: 46px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-width: 0;
}
.poster-cat-badge {
  background: rgba(15, 23, 42, 0.65);
  color: #e2e8f0;
  border-color: rgba(255, 255, 255, 0.16);
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 封面右上角「新窗口打开」：独立于底部操作栏，卡片再窄也不会被挤出边界 */
.cover-open-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #e2e8f0;
  background: rgba(15, 23, 42, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.18);
  backdrop-filter: blur(8px);
  opacity: 0.92;
  transition: opacity 0.18s ease, background 0.18s ease, transform 0.18s ease;
}
.cover-open-btn:hover {
  opacity: 1;
  background: rgba(15, 23, 42, 0.82);
  transform: translateY(-1px);
}
.cover-open-btn:focus-visible {
  opacity: 1;
  outline: 2px solid var(--brand-1, #6366f1);
  outline-offset: 2px;
}
.app-body { padding: 16px; display: flex; flex-direction: column; flex: 1; gap: 10px; }
.app-body h3 {
  margin: 0;
  font-size: 16px;
  line-height: 1.38;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.app-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  /* 描述最多显示 3 行，超出以省略号截断；min-height 保证 1-3 行的卡片高度一致 */
  flex: 0 0 auto;
  min-height: calc(1.55em * 3);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.app-meta { margin-top: auto; display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--text-muted); gap: 6px; flex-wrap: wrap; }
.inline-stat { display: inline-flex; align-items: center; gap: 4px; }
/* 底部操作栏：主按钮吃掉剩余空间并可收缩，次要按钮不收缩。
   之前四个按钮 nowrap 且都不收缩，卡片最窄时最后一个会被挤出卡片、被裁掉。 */
.app-actions { display: flex; gap: 6px; margin-top: 4px; min-width: 0; }
.app-actions > .btn { min-width: 0; }
.app-actions > .btn-sm { padding: 6px 9px; }
.app-actions > .btn > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app-actions > .btn > svg { flex: 0 0 auto; }
.app-actions > .btn:not(:first-child) { flex: 0 0 auto; }
.stage-btn {
  border-color: rgba(6, 182, 212, 0.34);
  color: #38bdf8;
}
[data-theme='light'] .stage-btn {
  color: #0284c7;
}
.player-grid { display: grid; grid-template-columns: 1fr; gap: 14px; }
.player-grid.has-side { grid-template-columns: 1fr 260px; }
@media (max-width: 900px) { .player-grid.has-side { grid-template-columns: 1fr; } }
.player-wrap { display: flex; justify-content: center; background: #020617; border-radius: 14px; padding: 14px; border: 1px solid var(--border-subtle); }
.player-iframe { border: none; border-radius: 14px; background: #fff; transition: all 0.2s ease; }
.player-iframe.mobile { width: 390px; height: 640px; max-width: 100%; }
.player-iframe.desktop { width: 100%; height: 640px; }
.lb-side { background: var(--bg-elevated); display: flex; flex-direction: column; }
.lb-list { display: flex; flex-direction: column; gap: 6px; }
.lb-row { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px; background: var(--bg-surface); font-size: 13px; }
.lb-rank { font-weight: 800; width: 28px; color: var(--text-muted); }
.lb-rank.top { color: #fbbf24; }
.lb-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lb-score { color: #38bdf8; }

/* Stage Projection Theater */
.stage-overlay {
  position: fixed;
  inset: 0;
  z-index: 1500;
  background: radial-gradient(circle at 12% 10%, rgba(99, 102, 241, 0.24), transparent 48%),
    radial-gradient(circle at 88% 85%, rgba(6, 182, 212, 0.22), transparent 52%),
    #030712;
  color: #f8fafc;
  display: flex;
  padding: 20px;
}
.stage-shell {
  width: 100%;
  max-width: 1440px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.stage-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 14px 20px;
  border-radius: 16px;
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.2);
}
.stage-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.stage-brand h2 {
  margin: 0;
  font-size: 20px;
}
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(244, 63, 94, 0.16);
  border: 1px solid rgba(244, 63, 94, 0.45);
  color: #fda4af;
  font-size: 12px;
  font-weight: 700;
}
.live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #f43f5e;
  box-shadow: 0 0 10px #f43f5e;
  animation: pulse 1.6s infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}
.stage-controls {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.stage-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1.45fr 1fr;
  gap: 18px;
}
.stage-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}
.stage-qr-hero {
  flex: 1;
  position: relative;
  border-radius: 22px;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.22);
  display: flex;
  align-items: center;
  padding: 36px;
}
.stage-bg-svg {
  opacity: 0.85;
}
.stage-qr-inner {
  position: relative;
  z-index: 1;
  width: 100%;
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 28px;
  align-items: center;
}
.stage-qr-callout h3 {
  margin: 14px 0 10px;
  font-size: 28px;
  line-height: 1.25;
}
.stage-qr-callout p {
  margin: 0 0 18px;
  color: #cbd5e1;
  font-size: 14.5px;
  line-height: 1.7;
}
.stage-meta-chips {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.stage-qr-box {
  padding: 18px;
  border-radius: 22px;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(12px);
}
.stage-play-frame {
  flex: 1;
  border-radius: 20px;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: #020617;
}
.stage-iframe {
  width: 100%;
  height: 100%;
  border: none;
  background: #ffffff;
}
.stage-side {
  border-radius: 22px;
  background: rgba(15, 23, 42, 0.84);
  border: 1px solid rgba(148, 163, 184, 0.2);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  overflow-y: auto;
}
.stage-lb-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}
.stage-lb-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.stage-lb-title h3 {
  margin: 0;
  font-size: 18px;
}
.stage-lb-sub {
  font-size: 12px;
  color: #94a3b8;
  margin-top: 4px;
}
.stage-lb-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 12px;
  color: #94a3b8;
  padding: 28px;
}
.stage-lb-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.stage-lb-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
  border-radius: 12px;
  background: rgba(30, 41, 59, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.14);
}
.stage-lb-row.gold {
  background: linear-gradient(90deg, rgba(245, 158, 11, 0.22), rgba(30, 41, 59, 0.72));
  border-color: rgba(251, 191, 36, 0.46);
}
.stage-lb-row.silver {
  background: linear-gradient(90deg, rgba(148, 163, 184, 0.2), rgba(30, 41, 59, 0.72));
  border-color: rgba(203, 213, 225, 0.4);
}
.stage-lb-row.bronze {
  background: linear-gradient(90deg, rgba(217, 119, 6, 0.2), rgba(30, 41, 59, 0.72));
  border-color: rgba(251, 146, 60, 0.36);
}
.stage-rank {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 40px;
  font-weight: 800;
  color: #94a3b8;
}
.stage-lb-row.gold .stage-rank { color: #fbbf24; }
.stage-lb-row.silver .stage-rank { color: #e2e8f0; }
.stage-lb-row.bronze .stage-rank { color: #fb923c; }
.stage-player {
  flex: 1;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stage-score {
  font-size: 18px;
  font-weight: 800;
  color: #38bdf8;
}
.stage-guide-steps {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.guide-step {
  display: flex;
  gap: 12px;
  padding: 14px;
  border-radius: 14px;
  background: rgba(30, 41, 59, 0.58);
  border: 1px solid rgba(148, 163, 184, 0.14);
}
.step-num {
  width: 30px;
  height: 30px;
  border-radius: 10px;
  background: var(--brand-grad);
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 800;
  flex-shrink: 0;
}
.guide-step strong {
  display: block;
  margin-bottom: 4px;
  font-size: 14px;
}
.guide-step p {
  margin: 0;
  font-size: 12.5px;
  color: #cbd5e1;
  line-height: 1.6;
}
@media (max-width: 1080px) {
  .stage-body { grid-template-columns: 1fr; }
  .stage-qr-inner { grid-template-columns: 1fr; justify-items: center; text-align: center; }
  .stage-meta-chips { justify-content: center; }
}
.remix-btn {
  border-color: rgba(56, 189, 248, 0.42);
  background: rgba(14, 165, 233, 0.14);
  color: #7dd3fc;
}
.remix-btn:hover {
  border-color: rgba(56, 189, 248, 0.72);
  background: rgba(14, 165, 233, 0.24);
  color: #e0f2fe;
}
.remix-modal {
  max-width: 580px;
}
.remix-source-card {
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.remix-source-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 4px;
}
.remix-source-sub {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}
.remix-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.remix-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}
@media (max-width: 640px) {
  .remix-row-2 { grid-template-columns: 1fr; }
}
</style>
