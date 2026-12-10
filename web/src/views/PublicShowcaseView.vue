<template>
  <div class="public-plaza mesh-bg">
    <!-- Top Store Header -->
    <header class="plaza-header">
      <div class="plaza-header-inner">
        <a class="plaza-brand" href="/plaza" @click.prevent="resetToHome">
          <BrandLogo :size="36" />
          <div class="plaza-brand-text">
            <div class="plaza-brand-title">
              <span>织机智造</span>
              <span class="badge badge-cyan plaza-pill">公开广场</span>
            </div>
            <div class="plaza-brand-sub">LoomCraft AI · 开放作品分发商店</div>
          </div>
        </a>

        <div class="plaza-header-actions">
          <button class="btn btn-sm" @click="toggleTheme" :title="sessionStore.theme === 'dark' ? '切换浅色主题' : '切换深色主题'">
            <SvgIcon :name="sessionStore.theme === 'dark' ? 'sun' : 'moon'" :size="14" />
            <span class="hide-xs">{{ sessionStore.theme === 'dark' ? '浅色主题' : '深色主题' }}</span>
          </button>
          <a class="btn btn-sm btn-primary" href="/web/" @click.prevent="$emit('enter-console')">
            <SvgIcon name="dashboard" :size="14" />
            <span>返回主站</span>
          </a>
        </div>
      </div>
    </header>

    <main class="plaza-main">
      <!-- Hero & Filter Bar -->
      <section class="card card-pad plaza-hero">
        <div class="plaza-hero-head">
          <div>
            <h1>织机发现广场</h1>
            <p>无需登录，直接浏览并打开体验公开发布的 AI 小程序、小游戏、数据大屏、交互式演讲 PPT、3D 展厅与动态宣传视频</p>
          </div>
          <div class="plaza-stat-pill">
            <SvgIcon name="compass" :size="14" />
            <span>共 <strong>{{ total }}</strong> 个公开作品</span>
          </div>
        </div>

        <div class="plaza-toolbar">
          <div class="plaza-tabs">
            <button class="tab-btn" :class="{ active: kindFilter === '' }" @click="selectKind('')">
              <SvgIcon name="app-grid" :size="14" />
              <span>全部</span>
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
          </div>

          <div class="plaza-search">
            <div class="search-box plaza-search-box">
              <SvgIcon name="search" :size="14" class="search-ico" />
              <input
                v-model="keyword"
                class="input"
                placeholder="搜索公开作品名称、分类或标签..."
                @keyup.enter="applySearch"
              />
            </div>
            <button class="btn btn-sm" :disabled="loading" @click="applySearch">搜索</button>
          </div>
        </div>
      </section>

      <!-- Storefront Gallery -->
      <section class="plaza-content">
        <div v-if="loading && !items.length" class="card empty-state plaza-empty">
          <p>正在加载公开作品...</p>
        </div>

        <div v-else-if="!items.length" class="card empty-state plaza-empty">
          <div class="icon-box"><SvgIcon name="compass" :size="20" /></div>
          <h4>暂无符合条件的公开作品</h4>
          <p>可以切换其他品类或清空搜索关键词，或者返回主站发布新的公开作品。</p>
          <button v-if="kindFilter || keyword" class="btn btn-sm" @click="resetToHome">查看全部公开作品</button>
        </div>

        <div v-else class="plaza-grid">
          <a
            v-for="item in items"
            :key="item.appId"
            class="card store-card"
            :href="item.publicUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <div class="store-cover" :style="{ background: getPosterTheme(item).bg }">
              <template v-if="hasRealCover(item)">
                <img
                  :src="item.coverUrl"
                  :alt="item.name"
                  class="store-cover-img"
                  loading="lazy"
                  @error="onCoverError(item)"
                />
                <div class="store-cover-scrim" aria-hidden="true"></div>
              </template>
              <template v-else>
                <svg
                  viewBox="0 0 360 150"
                  class="store-cover-svg"
                  preserveAspectRatio="xMidYMid slice"
                  aria-hidden="true"
                  v-html="getPosterTheme(item).svg"
                ></svg>
                <div class="store-cover-emblem" :style="{ borderColor: getPosterTheme(item).accent }">
                  <SvgIcon :name="getPosterTheme(item).icon" :size="28" :stroke-width="1.75" />
                </div>
              </template>
              <div class="store-cover-badges">
                <span class="badge" :class="kindBadgeClass(item.kind)">
                  <SvgIcon :name="getProjectKindMeta(item.kind).icon" :size="11" />
                  <span>{{ getProjectKindMeta(item.kind).aiLabel }}</span>
                </span>
                <div class="store-cover-right-badges">
                  <span v-if="item.category" class="badge store-cat-badge">{{ item.category }}</span>
                  <span class="badge badge-green">v{{ item.publishedVersion || 1 }}</span>
                </div>
              </div>
            </div>

            <div class="store-body">
              <h3 class="store-title" :title="item.name">{{ item.name }}</h3>
              <p class="store-desc">{{ item.summary || item.description || '由织机智造智能体全栈构建' }}</p>

              <div class="store-foot">
                <div class="store-meta">
                  <span class="store-owner">{{ item.ownerName || '织机创作者' }}</span>
                  <span class="store-views">
                    <SvgIcon name="eye" :size="12" />
                    <span>{{ item.viewCount || 0 }}</span>
                  </span>
                </div>
                <span
                  class="btn btn-sm store-cta"
                  :class="item.kind === 'minigame' ? 'btn-game' : (item.kind === 'dashboard' || item.kind === 'slides') ? 'btn-success' : 'btn-primary'"
                >
                  <SvgIcon name="external" :size="12" />
                  <span>{{ playCtaLabel(item.kind) }}</span>
                </span>
              </div>
            </div>
          </a>
        </div>

        <!-- Pagination Bar -->
        <div v-if="total > 0" class="card card-pad plaza-pagination">
          <div class="pagination-info">
            <span>显示第 {{ rangeStart }} - {{ rangeEnd }} 项，共 {{ total }} 项</span>
            <label class="page-size-picker">
              <span>每页</span>
              <select v-model.number="pageSize" class="select page-size-select" @change="onPageSizeChange">
                <option :value="12">12 项</option>
                <option :value="24">24 项</option>
                <option :value="36">36 项</option>
              </select>
            </label>
          </div>

          <div class="pagination-controls">
            <button class="btn btn-sm" :disabled="loading || page <= 1" @click="goToPage(page - 1)">
              <SvgIcon name="chevron-left" :size="13" />
              <span>上一页</span>
            </button>

            <div class="page-numbers">
              <template v-for="(entry, idx) in visiblePages" :key="`${entry}-${idx}`">
                <span v-if="entry === '...'" class="page-ellipsis">…</span>
                <button
                  v-else
                  class="btn btn-sm page-num-btn"
                  :class="{ 'btn-primary': entry === page }"
                  :disabled="loading"
                  @click="goToPage(entry as number)"
                >
                  {{ entry }}
                </button>
              </template>
            </div>

            <button class="btn btn-sm" :disabled="loading || page >= totalPages" @click="goToPage(page + 1)">
              <span>下一页</span>
              <SvgIcon name="chevron-right" :size="13" />
            </button>
          </div>
        </div>
      </section>
    </main>

    <footer class="plaza-footer">
      <span>织机智造 · LoomCraft AI Platform</span>
      <span class="plaza-footer-sep">·</span>
      <a href="/web/" @click.prevent="$emit('enter-console')">进入主站智造工坊</a>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api/client';
import { applyTheme, sessionStore, showToast } from '../stores/session';
import { getProjectKindMeta } from '../utils/projectKinds';
import { getPosterTheme, kindBadgeClass, playCtaLabel } from '../utils/posterThemes';
import BrandLogo from '../components/BrandLogo.vue';
import SvgIcon from '../components/SvgIcon.vue';

defineEmits<{
  (e: 'enter-console'): void;
}>();

const items = ref<any[]>([]);
const kindFilter = ref('');
const keyword = ref('');
const loading = ref(false);
const page = ref(1);
const pageSize = ref(12);
const total = ref(0);
const totalPages = ref(1);
const failedCovers = ref<Record<string, boolean>>({});
let coverRefreshTimer: number | null = null;
let coverRefreshAttempts = 0;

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

function hasRealCover(item: any): boolean {
  const url = String(item?.coverUrl || '').trim();
  if (!url) return false;
  return !failedCovers.value[url];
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

function toggleTheme() {
  applyTheme(sessionStore.theme === 'dark' ? 'light' : 'dark');
}

async function load() {
  loading.value = true;
  coverRefreshAttempts = 0;
  clearCoverRefreshTimer();
  try {
    const res = await api.showcase({
      public_only: 1,
      kind: kindFilter.value,
      keyword: keyword.value.trim(),
      page: page.value,
      page_size: pageSize.value,
    });
    const rawItems = Array.isArray(res?.items) ? res.items : [];
    // Client-side guard to guarantee only public items are shown even before gateway reload
    const publicItems = rawItems.filter((it: any) => !it?.visibility || it.visibility === 'public');
    items.value = publicItems;
    total.value = typeof res?.total === 'number' ? res.total : publicItems.length;
    totalPages.value = Math.max(1, Number(res?.totalPages || Math.ceil(total.value / pageSize.value) || 1));
    if (typeof res?.page === 'number' && res.page >= 1) {
      page.value = res.page;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    scheduleCoverBackfillRefresh();
  } catch (err: any) {
    showToast(err?.message || '加载公开广场失败', 'error');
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
        public_only: 1,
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
      // ignore silent refresh failure
    }
  }, 4500);
}

function selectKind(next: string) {
  kindFilter.value = next;
  page.value = 1;
  void load();
}

function applySearch() {
  page.value = 1;
  void load();
}

function resetToHome() {
  kindFilter.value = '';
  keyword.value = '';
  page.value = 1;
  void load();
}

function goToPage(target: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(target || 1)));
  if (clamped === page.value && items.value.length > 0) return;
  page.value = clamped;
  void load();
}

function onPageSizeChange() {
  page.value = 1;
  void load();
}

onMounted(() => {
  document.title = '织机发现广场 · 公开体验商店';
  void load();
});

onUnmounted(clearCoverRefreshTimer);
</script>

<style scoped>
.public-plaza {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}
.plaza-header {
  position: sticky;
  top: 0;
  z-index: 40;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  backdrop-filter: blur(20px);
}
.plaza-header-inner {
  max-width: 1320px;
  margin: 0 auto;
  padding: 12px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.plaza-brand {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  text-decoration: none;
  color: var(--text-primary);
  min-width: 0;
}
.plaza-brand-text {
  min-width: 0;
}
.plaza-brand-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.01em;
}
.plaza-pill {
  font-size: 10.5px;
  padding: 2px 8px;
}
.plaza-brand-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.plaza-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.plaza-main {
  flex: 1;
  width: 100%;
  max-width: 1320px;
  margin: 0 auto;
  padding: 22px 24px 36px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.plaza-hero {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.plaza-hero-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}
.plaza-hero-head h1 {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.02em;
}
.plaza-hero-head p {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}
.plaza-stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 14px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.plaza-stat-pill strong {
  color: var(--text-primary);
  font-weight: 800;
}

.plaza-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.plaza-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  overflow-x: auto;
  max-width: 100%;
  scrollbar-width: none;
  padding-bottom: 2px;
}
.plaza-tabs::-webkit-scrollbar {
  display: none;
}
.plaza-search {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.plaza-search-box {
  width: 260px;
}

.plaza-content {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.plaza-empty {
  padding: 56px 24px;
}

.plaza-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(296px, 1fr));
  gap: 18px;
}
.store-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  text-decoration: none;
  color: inherit;
  cursor: pointer;
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.22s ease, box-shadow 0.22s ease;
}
.store-card:hover {
  transform: translateY(-4px);
  border-color: var(--border-strong);
  box-shadow: 0 22px 48px rgba(2, 6, 23, 0.36);
}
.store-cover {
  height: 164px;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-bottom: 1px solid var(--border-subtle);
}
.store-cover-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top center;
  display: block;
  transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1);
}
.store-card:hover .store-cover-img {
  transform: scale(1.045);
}
.store-cover-scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    rgba(2, 6, 23, 0.54) 0%,
    rgba(2, 6, 23, 0.08) 44%,
    rgba(2, 6, 23, 0.04) 72%,
    rgba(2, 6, 23, 0.36) 100%
  );
}
.store-cover-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.store-cover-emblem {
  position: relative;
  z-index: 1;
  width: 58px;
  height: 58px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #f8fafc;
  background: rgba(15, 23, 42, 0.56);
  border: 1.5px solid rgba(255, 255, 255, 0.22);
  backdrop-filter: blur(10px);
  box-shadow: 0 12px 26px rgba(2, 6, 23, 0.42);
}
.store-cover-badges {
  position: absolute;
  z-index: 2;
  top: 10px;
  left: 10px;
  right: 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.store-cover-right-badges {
  display: flex;
  align-items: center;
  gap: 6px;
}
.store-cat-badge {
  background: rgba(15, 23, 42, 0.68);
  color: #e2e8f0;
  border-color: rgba(255, 255, 255, 0.16);
}

.store-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 10px;
}
.store-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.38;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.store-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.58;
  flex: 1;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.store-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.store-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-muted);
  min-width: 0;
}
.store-owner {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 110px;
}
.store-views {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.store-cta {
  flex-shrink: 0;
  pointer-events: none;
}

.plaza-pagination {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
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
  width: 86px;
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

.plaza-footer {
  padding: 18px 24px 28px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
}
.plaza-footer a {
  color: var(--brand-2);
  text-decoration: none;
  font-weight: 600;
}
.plaza-footer a:hover {
  text-decoration: underline;
}

@media (max-width: 720px) {
  .plaza-header-inner {
    padding: 10px 14px;
  }
  .plaza-brand-sub {
    display: none;
  }
  .hide-xs {
    display: none;
  }
  .plaza-main {
    padding: 14px 14px 28px;
  }
  .plaza-hero-head h1 {
    font-size: 20px;
  }
  .plaza-search {
    width: 100%;
  }
  .plaza-search-box {
    flex: 1;
    width: auto;
  }
  .plaza-grid {
    grid-template-columns: 1fr;
  }
}
</style>
