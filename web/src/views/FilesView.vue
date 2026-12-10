<template>
  <div class="files-page">
    <div class="card card-pad top-bar">
      <div>
        <div class="badge badge-cyan" style="margin-bottom: 8px;">
          <SvgIcon name="folder" :size="12" />
          <span>多模态云文件交付 · 在线播放预览与扫码分发中心</span>
        </div>
        <h2 style="margin: 0 0 4px;">云文件交付中心</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">
          集中管理 Word 文档、宣传视频、高清海报与云端上传文件，支持在线预览播放、一键开启公开/口令分享并生成离线扫码二维码
        </p>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <input ref="fileInputRef" type="file" style="display: none;" @change="onFilePicked" />
        <button class="btn btn-primary" :disabled="uploading" @click="triggerUpload">
          <SvgIcon name="upload" :size="14" />
          <span>{{ uploading ? '上传中...' : '上传本地文件' }}</span>
        </button>
        <button class="btn" :class="{ 'btn-primary': showDomainBar }" @click="showDomainBar = !showDomainBar">
          <SvgIcon name="globe" :size="14" />
          <span>扫码域名</span>
        </button>
        <button class="btn" @click="load">
          <SvgIcon name="refresh" :size="14" />
          <span>刷新</span>
        </button>
      </div>
    </div>

    <!-- Optional Public Domain Config for QR Codes -->
    <div v-if="showDomainBar" class="card domain-bar">
      <div class="domain-label">
        <SvgIcon name="qr-code" :size="15" />
        <span>扫码分享公网基址：</span>
      </div>
      <input
        v-model="domainDraft"
        class="input"
        style="flex: 1; min-width: 220px;"
        placeholder="留空默认当前地址，可填写公网/FRP 域名，如 https://demo.example.com"
        @keyup.enter="saveDomain"
      />
      <button class="btn btn-sm btn-primary" @click="saveDomain">应用</button>
      <button class="btn btn-sm" @click="resetDomain">恢复默认</button>
    </div>

    <div class="stat-strip">
      <div class="card stat-card" @click="selectCategory('all')">
        <div class="stat-top">
          <span>全部云文件</span>
          <div class="icon-box green"><SvgIcon name="folder" :size="16" /></div>
        </div>
        <div class="stat-num">{{ stats.total }}</div>
      </div>
      <div class="card stat-card">
        <div class="stat-top">
          <span>已开启扫码分享</span>
          <div class="icon-box cyan"><SvgIcon name="qr-code" :size="16" /></div>
        </div>
        <div class="stat-num" style="color: #38bdf8">{{ stats.sharedCount }}</div>
      </div>
      <div class="card stat-card" @click="selectCategory('word')">
        <div class="stat-top">
          <span>Word 交付件 (.docx)</span>
          <div class="icon-box"><SvgIcon name="file-text" :size="16" /></div>
        </div>
        <div class="stat-num" style="color: #818cf8">{{ stats.wordCount }}</div>
      </div>
      <div class="card stat-card">
        <div class="stat-top">
          <span>累计云端占用</span>
          <div class="icon-box amber"><SvgIcon name="hard-drive" :size="16" /></div>
        </div>
        <div class="stat-num">{{ formatBytes(stats.totalBytes) }}</div>
      </div>
    </div>

    <div class="card card-pad files-list-card">
      <div class="filter-bar">
        <div class="tabs" style="margin-bottom: 0; border-bottom: none; padding-bottom: 0;">
          <button class="tab-btn" :class="{ active: category === 'all' }" @click="selectCategory('all')">
            <SvgIcon name="folder" :size="14" />
            <span>全部云文件 ({{ stats.total }})</span>
          </button>
          <button class="tab-btn" :class="{ active: category === 'word' }" @click="selectCategory('word')">
            <SvgIcon name="file-text" :size="14" />
            <span>Word 交付件 ({{ stats.wordCount }})</span>
          </button>
          <button class="tab-btn" :class="{ active: category === 'doc' }" @click="selectCategory('doc')">
            <SvgIcon name="book-open" :size="14" />
            <span>文档与表格</span>
          </button>
          <button class="tab-btn" :class="{ active: category === 'media' }" @click="selectCategory('media')">
            <SvgIcon name="play" :size="14" />
            <span>音视频与图片</span>
          </button>
        </div>
        <div class="search-box">
          <SvgIcon name="search" :size="14" class="search-ico" />
          <input v-model="keyword" class="input" style="width: 230px;" placeholder="搜索文件名或来源智能体..." @keyup.enter="applySearch" />
        </div>
      </div>

      <!-- Batch Selection Action Bar -->
      <div v-if="selectedFileIds.length > 0" class="batch-bar">
        <div class="batch-info">
          <SvgIcon name="check-circle" :size="14" />
          <span>已勾选 <strong>{{ selectedFileIds.length }}</strong> 个文件</span>
        </div>
        <div class="batch-actions">
          <button class="btn btn-sm" :disabled="batchDeleting" @click="clearSelection">取消勾选</button>
          <button class="btn btn-sm btn-danger" :disabled="batchDeleting" @click="batchRemoveSelected">
            <SvgIcon name="trash" :size="12" />
            <span>{{ batchDeleting ? '批量删除中...' : `批量删除 (${selectedFileIds.length})` }}</span>
          </button>
        </div>
      </div>

      <div class="table-wrap" style="margin-top: 14px;">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width: 42px; text-align: center;">
                <input
                  type="checkbox"
                  class="row-checkbox"
                  :checked="allCurrentPageSelected"
                  :indeterminate.prop="someCurrentPageSelected"
                  :disabled="!items.length || batchDeleting"
                  title="全选 / 取消全选当前页"
                  @change="toggleSelectAllCurrentPage"
                />
              </th>
              <th>文件名称 / 格式</th>
              <th>大小 / 归档时间</th>
              <th>分享与扫码状态</th>
              <th>扫码下载次数</th>
              <th style="text-align: right;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading && !items.length">
              <td colspan="6" style="text-align: center; color: var(--text-muted); padding: 36px;">正在加载云文件库...</td>
            </tr>
            <tr v-else-if="!items.length">
              <td colspan="6" style="text-align: center; color: var(--text-muted); padding: 40px;">
                <div>暂无符合条件的文件</div>
                <div style="font-size: 12px; margin-top: 6px;">可在「文档知识库」点击「转 Word → 转换并归档至云文件库」，或通过 AI 润色转换自动上传至此。</div>
              </td>
            </tr>
            <tr
              v-for="item in items"
              :key="item.fileId"
              :class="{ 'row-selected': isFileSelected(item.fileId) }"
            >
              <td style="text-align: center;">
                <input
                  type="checkbox"
                  class="row-checkbox"
                  :checked="isFileSelected(item.fileId)"
                  :disabled="batchDeleting"
                  @change="toggleSelectFile(item.fileId)"
                />
              </td>
              <td>
                <div class="file-name-cell">
                  <div class="icon-box" :class="item.isWord ? '' : item.category === 'media' ? 'amber' : 'cyan'">
                    <SvgIcon :name="item.isWord ? 'file-text' : detectPreviewKind(item) === 'video' ? 'film' : detectPreviewKind(item) === 'audio' ? 'play' : 'folder'" :size="16" />
                  </div>
                  <div style="min-width: 0;">
                    <div class="file-title">{{ item.fileName }}</div>
                    <div class="file-sub">
                      <span class="badge" :class="item.isWord ? 'badge-indigo' : ''">{{ item.ext }}</span>
                      <span v-if="item.agentId">来源：{{ item.agentId }}</span>
                    </div>
                  </div>
                </div>
              </td>
              <td style="font-size: 12.5px; color: var(--text-secondary);">
                <div><strong>{{ formatBytes(item.fileSize) }}</strong></div>
                <div style="font-size: 11.5px; color: var(--text-muted);">{{ formatTime(item.createdAt) }}</div>
              </td>
              <td>
                <span class="badge" :class="shareBadgeClass(item.share.visibility)">
                  <SvgIcon :name="shareIcon(item.share.visibility)" :size="11" />
                  <span>{{ shareLabel(item.share.visibility) }}</span>
                </span>
              </td>
              <td>
                <span class="inline-stat" style="font-weight: 700;">
                  <SvgIcon name="download" :size="13" />
                  <span>{{ item.share.downloadCount || 0 }}</span>
                </span>
              </td>
              <td style="text-align: right; white-space: nowrap;">
                <button
                  v-if="canPreviewItem(item)"
                  class="btn btn-sm"
                  style="margin-right: 6px;"
                  @click="openPreviewModal(item)"
                >
                  <SvgIcon :name="detectPreviewKind(item) === 'video' || detectPreviewKind(item) === 'audio' ? 'play' : 'eye'" :size="12" />
                  <span>{{ detectPreviewKind(item) === 'video' || detectPreviewKind(item) === 'audio' ? '在线播放' : '在线预览' }}</span>
                </button>
                <button class="btn btn-sm btn-primary" @click="openShareModal(item)">
                  <SvgIcon name="qr-code" :size="12" />
                  <span>分享 / 扫码</span>
                </button>
                <button class="btn btn-sm" style="margin-left: 6px;" @click="downloadItem(item)">
                  <SvgIcon name="download" :size="12" />
                  <span>下载</span>
                </button>
                <button
                  v-if="item.share.shareUrl"
                  class="btn btn-sm"
                  style="margin-left: 6px;"
                  @click="copyShareUrl(item.share.shareUrl)"
                  title="复制公开分享链接"
                >
                  <SvgIcon name="link" :size="12" />
                </button>
                <button class="btn btn-sm btn-danger btn-icon" style="margin-left: 6px;" @click="removeFile(item)" title="删除文件">
                  <SvgIcon name="trash" :size="12" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Pagination Bar -->
      <div class="pagination-bar">
        <div class="pagination-info">
          <span v-if="total > 0">显示第 {{ rangeStart }} - {{ rangeEnd }} 条，共 {{ total }} 条</span>
          <span v-else>共 0 条</span>
          <label class="page-size-picker">
            <span>每页</span>
            <select v-model.number="pageSize" class="select page-size-select" @change="onPageSizeChange">
              <option :value="10">10 条</option>
              <option :value="20">20 条</option>
              <option :value="50">50 条</option>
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

    <!-- Online Word / File Preview Modal -->
    <div v-if="previewTarget" class="modal-mask" @click.self="closePreviewModal">
      <div class="modal-box preview-modal-box">
        <div class="modal-head preview-modal-head">
          <div style="min-width: 0; display: flex; align-items: center; gap: 10px;">
            <div class="icon-box" style="width: 34px; height: 34px; border-radius: 10px;">
              <SvgIcon name="file-text" :size="16" />
            </div>
            <div style="min-width: 0;">
              <h3 class="modal-title" style="margin: 0; font-size: 15px;">
                <span class="preview-title-ellipsis">{{ previewTarget.fileName }}</span>
              </h3>
              <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
                <span>{{ previewTarget.ext }} · {{ formatBytes(previewTarget.fileSize) }}</span>
                <span v-if="previewKind === 'docx'"> · 本地开源 docx-preview 在线排版预览</span>
              </div>
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <div v-if="previewKind === 'docx'" class="preview-zoom-bar">
              <button class="btn btn-sm" @click="adjustPreviewZoom(-0.1)" title="缩小">-</button>
              <span class="preview-zoom-text">{{ Math.round(previewZoom * 100) }}%</span>
              <button class="btn btn-sm" @click="adjustPreviewZoom(0.1)" title="放大">+</button>
              <button class="btn btn-sm" @click="previewZoom = 1" title="重置比例">1:1</button>
            </div>
            <button class="btn btn-sm btn-primary" @click="downloadItem(previewTarget)">
              <SvgIcon name="download" :size="13" />
              <span>下载原件</span>
            </button>
            <button class="btn btn-sm btn-icon" @click="closePreviewModal" title="关闭预览">
              <SvgIcon name="x" :size="14" />
            </button>
          </div>
        </div>

        <div class="preview-modal-body">
          <div v-if="previewLoading" class="preview-state-box">
            <div class="preview-spinner"></div>
            <strong>正在解析并渲染文档...</strong>
            <span>采用本地开源 docx-preview 引擎直接呈现 Word 页面排版</span>
          </div>
          <div v-else-if="previewError" class="preview-state-box">
            <strong style="color: #fda4af;">在线预览失败</strong>
            <span>{{ previewError }}</span>
            <button class="btn btn-primary" style="margin-top: 8px;" @click="downloadItem(previewTarget)">
              <SvgIcon name="download" :size="14" />
              <span>直接下载原件</span>
            </button>
          </div>
          <div v-show="!previewLoading && !previewError && previewKind === 'docx'" class="docx-canvas-wrap">
            <div
              ref="previewStageRef"
              class="docx-stage"
              :style="{ transform: `scale(${previewZoom})`, transformOrigin: 'top center' }"
            ></div>
          </div>
          <iframe
            v-if="!previewLoading && !previewError && previewKind === 'pdf' && previewObjectUrl"
            :src="previewObjectUrl"
            class="preview-pdf-frame"
          ></iframe>
          <div
            v-if="!previewLoading && !previewError && previewKind === 'image' && previewObjectUrl"
            class="preview-img-wrap"
          >
            <img :src="previewObjectUrl" :alt="previewTarget.fileName" />
          </div>
          <div
            v-if="!previewLoading && !previewError && previewKind === 'video' && previewStreamUrl"
            class="preview-video-wrap"
          >
            <video :src="previewStreamUrl" controls autoplay playsinline class="preview-video-player"></video>
          </div>
          <div
            v-if="!previewLoading && !previewError && previewKind === 'audio' && previewStreamUrl"
            class="preview-audio-wrap"
          >
            <audio :src="previewStreamUrl" controls autoplay class="preview-audio-player"></audio>
          </div>
        </div>
      </div>
    </div>

    <!-- QR Share & Access Control Modal -->
    <div v-if="shareTarget" class="modal-mask" @click.self="shareTarget = null">
      <div class="modal-box modal-wide" style="max-width: 780px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="qr-code" :size="18" />
            <span>交付分享与扫码下载 · {{ shareTarget.fileName }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="shareTarget = null"><SvgIcon name="x" :size="14" /></button>
        </div>

        <div class="share-grid">
          <div class="form-grid">
            <div class="field">
              <label>访问与下载策略</label>
              <select v-model="shareForm.visibility" class="select">
                <option value="private">仅自己私有（关闭外部分享链接）</option>
                <option value="public">公开扫码预览与下载（免登录在线预览并下载）</option>
                <option value="passcode">口令保护预览与下载（输入分享口令后预览与下载）</option>
              </select>
            </div>

            <div v-if="shareForm.visibility === 'passcode'" class="field">
              <label>设置访问口令（4-32 位{{ shareTarget.share.hasPasscode ? '，留空保持原口令' : '' }}）</label>
              <input v-model="shareForm.passcode" class="input" placeholder="如：loom2026" />
            </div>

            <div class="share-meta-box">
              <div><strong>文件大小：</strong>{{ formatBytes(shareTarget.fileSize) }}</div>
              <div><strong>累计扫码下载：</strong>{{ shareTarget.share.downloadCount || 0 }} 次</div>
              <div v-if="shareTarget.share.shareUrl">
                <strong>分享落地页：</strong>
                <a :href="shareTarget.share.shareUrl" target="_blank" style="color: #38bdf8;">在新窗口预览落地页</a>
              </div>
            </div>

            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              <button class="btn btn-primary" :disabled="savingShare" @click="saveShareSettings">
                <SvgIcon name="check" :size="14" />
                <span>{{ savingShare ? '保存中...' : '保存并生效' }}</span>
              </button>
              <button
                v-if="canPreviewItem(shareTarget)"
                class="btn"
                @click="openPreviewModal(shareTarget)"
              >
                <SvgIcon :name="detectPreviewKind(shareTarget) === 'video' || detectPreviewKind(shareTarget) === 'audio' ? 'play' : 'eye'" :size="13" />
                <span>{{ detectPreviewKind(shareTarget) === 'video' || detectPreviewKind(shareTarget) === 'audio' ? '在线播放' : '在线预览' }}</span>
              </button>
              <button
                v-if="shareTarget.share.shareUrl"
                class="btn"
                @click="copyShareUrl(shareTarget.share.shareUrl)"
              >
                <SvgIcon name="copy" :size="13" />
                <span>复制分享链接</span>
              </button>
              <button
                v-if="shareTarget.share.directDownloadUrl"
                class="btn"
                @click="copyShareUrl(shareTarget.share.directDownloadUrl)"
              >
                <SvgIcon name="download" :size="13" />
                <span>复制直链</span>
              </button>
            </div>
          </div>

          <div class="share-qr-col">
            <template v-if="shareTarget.share.visibility !== 'private' && shareTarget.share.shareUrl">
              <QrCodeSvg
                :url="buildPublicShareUrl(shareTarget.share.shareUrl)"
                :size="210"
                :caption="shareTarget.share.visibility === 'passcode' ? '扫码输入口令在线播放 / 预览或下载' : (detectPreviewKind(shareTarget) === 'video' ? '手机扫码直接播放或下载视频' : '手机扫码在线预览或下载')"
                :show-url="true"
              />
            </template>
            <div v-else class="qr-locked-box">
              <div class="icon-box" style="width: 48px; height: 48px; border-radius: 14px;">
                <SvgIcon name="lock" :size="22" />
              </div>
              <strong>当前处于私有状态</strong>
              <p>在左侧选择「公开扫码下载」或「口令保护下载」并保存，即可生成离线高清二维码与可分享落地页。</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { renderAsync } from 'docx-preview';
import { api } from '../api/client';
import {
  buildPublicShareUrl,
  ensureDownloadToken,
  resolveMediaUrl,
  sessionStore,
  setPublicShareOrigin,
  showToast,
} from '../stores/session';
import SvgIcon from '../components/SvgIcon.vue';
import QrCodeSvg from '../components/QrCodeSvg.vue';

const loading = ref(false);
const uploading = ref(false);
const savingShare = ref(false);
const category = ref<'word' | 'all' | 'doc' | 'media'>('all');
const keyword = ref('');
const items = ref<any[]>([]);
const stats = ref({ total: 0, wordCount: 0, sharedCount: 0, totalBytes: 0 });
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);
const totalPages = ref(1);
const jumpPage = ref(1);
const selectedFileIds = ref<string[]>([]);
const batchDeleting = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

const showDomainBar = ref(false);
const domainDraft = ref(sessionStore.publicShareOrigin || '');

const shareTarget = ref<any>(null);
const shareForm = ref<{ visibility: 'private' | 'public' | 'passcode'; passcode: string }>({
  visibility: 'public',
  passcode: '',
});

const previewTarget = ref<any>(null);
const previewStageRef = ref<HTMLElement | null>(null);
const previewLoading = ref(false);
const previewError = ref('');
const previewZoom = ref(1);
const previewKind = ref<'docx' | 'pdf' | 'image' | 'video' | 'audio' | 'none'>('none');
const previewObjectUrl = ref('');
const previewStreamUrl = ref('');

const rangeStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1));
const rangeEnd = computed(() => Math.min(page.value * pageSize.value, total.value));

const allCurrentPageSelected = computed(() => {
  if (!items.value.length) return false;
  const sel = new Set(selectedFileIds.value);
  return items.value.every((it) => sel.has(it.fileId));
});

const someCurrentPageSelected = computed(() => {
  if (!items.value.length || allCurrentPageSelected.value) return false;
  const sel = new Set(selectedFileIds.value);
  return items.value.some((it) => sel.has(it.fileId));
});

function isFileSelected(fileId: string): boolean {
  return selectedFileIds.value.includes(fileId);
}

function toggleSelectFile(fileId: string) {
  const idx = selectedFileIds.value.indexOf(fileId);
  if (idx >= 0) {
    selectedFileIds.value.splice(idx, 1);
  } else {
    selectedFileIds.value.push(fileId);
  }
}

function toggleSelectAllCurrentPage() {
  const pageIds = items.value.map((it) => it.fileId);
  if (allCurrentPageSelected.value) {
    const removeSet = new Set(pageIds);
    selectedFileIds.value = selectedFileIds.value.filter((id) => !removeSet.has(id));
  } else {
    const merged = new Set(selectedFileIds.value);
    for (const id of pageIds) merged.add(id);
    selectedFileIds.value = Array.from(merged);
  }
}

function clearSelection() {
  selectedFileIds.value = [];
}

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

function detectPreviewKind(item: any): 'docx' | 'pdf' | 'image' | 'video' | 'audio' | 'none' {
  const name = String(item?.fileName || '').toLowerCase();
  const mime = String(item?.contentType || '').toLowerCase();
  if (name.endsWith('.docx') || mime.includes('wordprocessingml.document')) return 'docx';
  if (name.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/.test(name)) return 'image';
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/.test(name)) return 'video';
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac)$/.test(name)) return 'audio';
  return 'none';
}

function canPreviewItem(item: any): boolean {
  return detectPreviewKind(item) !== 'none';
}

function shareLabel(v: string) {
  return ({ public: '公开预览 / 下载', passcode: '口令预览 / 下载', private: '仅自己私有' } as Record<string, string>)[v] || '私有';
}

function formatBytes(bytes: number) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ts: number) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function shareIcon(v: string) {
  return ({ public: 'globe', passcode: 'key', private: 'lock' } as Record<string, string>)[v] || 'lock';
}

function shareBadgeClass(v: string) {
  if (v === 'public') return 'badge-green';
  if (v === 'passcode') return 'badge-amber';
  return '';
}

function saveDomain() {
  const val = domainDraft.value.trim();
  if (val && !/^https?:\/\//i.test(val)) {
    showToast('公网域名请以 http:// 或 https:// 开头', 'error');
    return;
  }
  setPublicShareOrigin(val);
  showToast(val ? `已切换扫码公网域名为：${val}` : '已恢复当前访问地址', 'success');
}

function resetDomain() {
  domainDraft.value = '';
  setPublicShareOrigin('');
  showToast('已恢复默认域名', 'info');
}

async function load() {
  loading.value = true;
  try {
    const res = await api.listManagedFiles({
      category: category.value,
      keyword: keyword.value.trim(),
      page: page.value,
      page_size: pageSize.value,
    });
    items.value = res.items || [];
    if (res.stats) stats.value = res.stats;
    total.value = typeof res.total === 'number' ? res.total : items.value.length;
    totalPages.value = Math.max(1, Number(res.totalPages || Math.ceil(total.value / pageSize.value) || 1));
    if (typeof res.page === 'number' && res.page >= 1) {
      page.value = res.page;
    }
    jumpPage.value = page.value;
  } catch (err: any) {
    showToast(err?.message || '加载云文件库失败，请确认网关已重启至最新版本', 'error');
  } finally {
    loading.value = false;
  }
}

function selectCategory(next: 'word' | 'all' | 'doc' | 'media') {
  category.value = next;
  page.value = 1;
  selectedFileIds.value = [];
  load();
}

function applySearch() {
  page.value = 1;
  selectedFileIds.value = [];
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

function revokePreviewObjectUrl() {
  if (previewObjectUrl.value) {
    URL.revokeObjectURL(previewObjectUrl.value);
    previewObjectUrl.value = '';
  }
}

function closePreviewModal() {
  revokePreviewObjectUrl();
  previewStreamUrl.value = '';
  previewTarget.value = null;
  previewError.value = '';
  previewLoading.value = false;
  previewKind.value = 'none';
  previewZoom.value = 1;
}

function adjustPreviewZoom(delta: number) {
  previewZoom.value = Math.max(0.5, Math.min(1.6, +(previewZoom.value + delta).toFixed(2)));
}

async function openPreviewModal(item: any) {
  const kind = detectPreviewKind(item);
  if (kind === 'none') {
    showToast('该格式暂不支持在线预览，请直接下载查看', 'info');
    return;
  }
  revokePreviewObjectUrl();
  previewStreamUrl.value = '';
  previewTarget.value = item;
  previewKind.value = kind;
  previewZoom.value = 1;
  previewError.value = '';
  previewLoading.value = true;

  try {
    if (kind === 'video' || kind === 'audio') {
      await ensureDownloadToken();
      if (previewTarget.value?.fileId !== item.fileId) return;
      previewStreamUrl.value = resolveMediaUrl(item.fileUrl);
      previewLoading.value = false;
      return;
    }

    const buffer = await api.fetchProtectedFileArrayBuffer(item.fileUrl);
    if (previewTarget.value?.fileId !== item.fileId) return;

    if (kind === 'docx') {
      previewLoading.value = false;
      await nextTick();
      const stage = previewStageRef.value;
      if (!stage) throw new Error('预览画布初始化失败');
      stage.innerHTML = '';
      await renderAsync(buffer, stage, undefined, {
        className: 'loom-docx',
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        ignoreLastRenderedPageBreak: true,
        trimXmlDeclaration: true,
        useBase64URL: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
      });
    } else {
      const mime = item.contentType || (kind === 'pdf' ? 'application/pdf' : 'image/png');
      const blob = new Blob([buffer], { type: mime });
      previewObjectUrl.value = URL.createObjectURL(blob);
      previewLoading.value = false;
    }
  } catch (err: any) {
    previewLoading.value = false;
    previewError.value = err?.message || '无法解析当前文档，请直接下载原件查看';
  }
}

function triggerUpload() {
  fileInputRef.value?.click();
}

async function onFilePicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  if (file.size > 20 * 1024 * 1024) {
    showToast('单文件大小请控制在 20MB 以内', 'error');
    return;
  }
  uploading.value = true;
  try {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('读取本地文件失败'));
      reader.readAsDataURL(file);
    });
    await api.uploadFileBase64({
      file_name: file.name,
      content_type: file.type || 'application/octet-stream',
      data: base64,
    });
    showToast(`已上传文件：${file.name}`, 'success');
    page.value = 1;
    await load();
  } catch (err: any) {
    showToast(err?.message || '上传失败', 'error');
  } finally {
    uploading.value = false;
  }
}

async function downloadItem(item: any) {
  try {
    await api.downloadProtectedFile(item.fileUrl, item.fileName);
    showToast(`开始下载：${item.fileName}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '下载失败', 'error');
  }
}

function openShareModal(item: any) {
  shareTarget.value = item;
  shareForm.value = {
    visibility: item.share?.visibility || 'public',
    passcode: '',
  };
}

async function saveShareSettings() {
  if (!shareTarget.value) return;
  savingShare.value = true;
  try {
    const res = await api.updateFileShare(shareTarget.value.fileId, {
      visibility: shareForm.value.visibility,
      passcode: shareForm.value.passcode.trim() || undefined,
    });
    if (res?.share) {
      shareTarget.value.share = res.share;
    }
    shareForm.value.passcode = '';
    showToast(
      shareForm.value.visibility === 'private' ? '已关闭公开分享' : '分享链接与扫码二维码已生效',
      'success',
    );
    await load();
  } catch (err: any) {
    showToast(err?.message || '更新分享失败', 'error');
  } finally {
    savingShare.value = false;
  }
}

async function copyShareUrl(relativeUrl: string) {
  const full = buildPublicShareUrl(relativeUrl);
  try {
    await navigator.clipboard.writeText(full);
    showToast(`已复制链接：${full}`, 'success');
  } catch {
    showToast(full, 'info');
  }
}

async function removeFile(item: any) {
  if (!confirm(`确定删除文件「${item.fileName}」及其分享链接？`)) return;
  try {
    await api.deleteManagedFile(item.fileId);
    selectedFileIds.value = selectedFileIds.value.filter((id) => id !== item.fileId);
    showToast('文件已删除', 'success');
    if (items.value.length <= 1 && page.value > 1) {
      page.value -= 1;
    }
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

async function batchRemoveSelected() {
  const ids = [...selectedFileIds.value];
  if (!ids.length) return;
  if (!confirm(`确定批量删除已勾选的 ${ids.length} 个文件及其分享链接？删除后不可恢复。`)) return;
  batchDeleting.value = true;
  try {
    const res = await api.batchDeleteManagedFiles(ids);
    const deletedCount = Array.isArray(res?.deleted) ? res.deleted.length : 0;
    const failedCount = Array.isArray(res?.failed) ? res.failed.length : 0;
    const deletedSet = new Set(res?.deleted || []);
    selectedFileIds.value = selectedFileIds.value.filter((id) => !deletedSet.has(id));

    if (deletedCount > 0 && failedCount === 0) {
      showToast(`已批量删除 ${deletedCount} 个文件`, 'success');
    } else if (deletedCount > 0 && failedCount > 0) {
      showToast(`已删除 ${deletedCount} 个文件，${failedCount} 个删除失败`, 'info');
    } else {
      showToast('批量删除失败，请稍后重试', 'error');
    }

    const remainingOnPage = items.value.filter((it) => !deletedSet.has(it.fileId)).length;
    if (remainingOnPage === 0 && page.value > 1) {
      page.value -= 1;
    }
    await load();
  } catch (err: any) {
    showToast(err?.message || '批量删除失败', 'error');
  } finally {
    batchDeleting.value = false;
  }
}

onMounted(load);
onBeforeUnmount(revokePreviewObjectUrl);
</script>

<style scoped>
.files-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100dvh - 102px);
  min-height: 520px;
  overflow: hidden;
}
.top-bar, .filter-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.top-bar, .domain-bar, .stat-strip { flex-shrink: 0; }
.files-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.files-list-card .filter-bar,
.files-list-card .batch-bar,
.files-list-card .pagination-bar {
  flex-shrink: 0;
}
.files-list-card .table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.files-list-card .data-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--bg-surface-solid);
}
@media (max-width: 900px) {
  .files-page {
    height: auto;
    min-height: 0;
    overflow: visible;
  }
  .files-list-card {
    overflow: visible;
  }
  .files-list-card .table-wrap {
    overflow-x: auto;
    overflow-y: visible;
  }
}
.domain-bar { padding: 12px 16px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.domain-label { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--text-secondary); }
.stat-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 12px; }
.stat-card { padding: 16px 18px; cursor: pointer; transition: transform 0.16s ease, border-color 0.16s ease; }
.stat-card:hover { transform: translateY(-2px); border-color: var(--border-strong); }
.stat-top { display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; color: var(--text-secondary); font-weight: 600; }
.stat-num { font-size: 26px; font-weight: 800; margin-top: 8px; }
.file-name-cell { display: flex; align-items: center; gap: 12px; min-width: 0; }
.file-title { font-weight: 700; word-break: break-all; }
.file-sub { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-size: 11.5px; color: var(--text-muted); }
.inline-stat { display: inline-flex; align-items: center; gap: 5px; }
.share-grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 22px; align-items: center; }
@media (max-width: 720px) { .share-grid { grid-template-columns: 1fr; } }
.share-meta-box {
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.share-qr-col { display: flex; justify-content: center; align-items: center; }
.qr-locked-box {
  padding: 28px 20px;
  border-radius: 16px;
  background: var(--bg-elevated);
  border: 1px dashed var(--border-strong);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.qr-locked-box p { margin: 0; font-size: 12.5px; color: var(--text-secondary); line-height: 1.6; }
.batch-bar {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(99, 102, 241, 0.12);
  border: 1px solid rgba(129, 140, 248, 0.34);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.batch-info {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-primary);
}
.batch-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.row-checkbox {
  width: 16px;
  height: 16px;
  accent-color: #6366f1;
  cursor: pointer;
  vertical-align: middle;
}
tr.row-selected td {
  background: rgba(99, 102, 241, 0.08);
}
.pagination-bar {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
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
.preview-modal-box {
  width: min(1120px, 94vw);
  max-width: 94vw;
  height: min(88vh, 920px);
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}
.preview-modal-head {
  padding: 14px 18px;
  margin-bottom: 0;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
  flex-wrap: wrap;
  gap: 10px;
}
.preview-title-ellipsis {
  display: inline-block;
  max-width: min(440px, 60vw);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preview-zoom-bar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.preview-zoom-text {
  min-width: 44px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.preview-modal-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: #0f172a;
  display: flex;
  flex-direction: column;
}
.preview-state-box {
  margin: auto;
  padding: 40px 24px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  color: #cbd5e1;
  font-size: 13px;
}
.preview-spinner {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 3px solid rgba(148, 163, 184, 0.25);
  border-top-color: #38bdf8;
  animation: preview-spin 0.85s linear infinite;
}
@keyframes preview-spin {
  to { transform: rotate(360deg); }
}
.docx-canvas-wrap {
  width: 100%;
  padding: 20px 14px 40px;
  display: flex;
  justify-content: center;
}
.docx-stage {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  transition: transform 0.14s ease;
}
.docx-stage :deep(.loom-docx-wrapper) {
  background: transparent !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
}
.docx-stage :deep(section.loom-docx) {
  box-shadow: 0 18px 48px rgba(2, 6, 23, 0.55) !important;
  border-radius: 6px;
  margin-bottom: 0 !important;
  color: #111827;
}
.preview-pdf-frame {
  width: 100%;
  flex: 1;
  border: none;
  background: #1e293b;
}
.preview-img-wrap {
  margin: auto;
  padding: 20px;
}
.preview-img-wrap img {
  max-width: 100%;
  max-height: 74vh;
  border-radius: 10px;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
}
.preview-video-wrap {
  margin: auto;
  width: 100%;
  padding: 20px;
  display: flex;
  justify-content: center;
  align-items: center;
}
.preview-video-player {
  width: 100%;
  max-width: 960px;
  max-height: 74vh;
  border-radius: 12px;
  background: #000;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
  outline: none;
}
.preview-audio-wrap {
  margin: auto;
  width: 100%;
  max-width: 520px;
  padding: 32px 20px;
}
.preview-audio-player {
  width: 100%;
}
</style>
