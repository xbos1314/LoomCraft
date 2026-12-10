<template>
  <div class="audit-page">
    <div class="card card-pad top-bar">
      <div>
        <div class="badge badge-cyan" style="margin-bottom: 8px;">
          <SvgIcon name="shield-alert" :size="12" />
          <span>平台治理留痕 · 全量操作审计与追溯</span>
        </div>
        <h2 style="margin: 0 0 4px;">审计日志</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">
          记录账号、角色、智能体、模型、项目、文档与工具调用的关键操作，支持按操作人、动作类别与时间范围检索
        </p>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <button class="btn" :disabled="loading" @click="load">
          <SvgIcon name="refresh" :size="14" />
          <span>刷新</span>
        </button>
      </div>
    </div>

    <div class="card audit-list-card">
      <div class="filter-bar">
        <div class="search-box">
          <SvgIcon name="search" :size="14" class="search-ico" />
          <input
            v-model="keyword"
            class="input"
            style="width: 260px;"
            placeholder="搜索操作人 / 动作 / 对象 ID / 详情..."
            @keyup.enter="applyFilters"
          />
        </div>

        <select v-model="category" class="select" style="width: 150px;" @change="onCategoryChange">
          <option value="">全部类别</option>
          <option v-for="c in categories" :key="c.value" :value="c.value">{{ c.label }}（{{ c.count }}）</option>
        </select>

        <select v-model="action" class="select" style="width: 190px;" @change="applyFilters">
          <option value="">全部动作</option>
          <option v-for="a in actionOptions" :key="a.action" :value="a.action">{{ actionLabel(a.action) }}（{{ a.count }}）</option>
        </select>

        <select v-model="rangeKey" class="select" style="width: 130px;" @change="applyFilters">
          <option value="all">全部时间</option>
          <option value="today">今天</option>
          <option value="7d">近 7 天</option>
          <option value="30d">近 30 天</option>
        </select>

        <button class="btn btn-sm btn-primary" :disabled="loading" @click="applyFilters">
          <SvgIcon name="search" :size="13" />
          <span>查询</span>
        </button>
        <button class="btn btn-sm" :disabled="loading" @click="resetFilters">
          <SvgIcon name="rotate-ccw" :size="13" />
          <span>重置</span>
        </button>
      </div>

      <div v-if="canManage && selectedIds.length > 0" class="batch-bar">
        <div class="batch-info">
          <SvgIcon name="check-circle" :size="14" />
          <span>已勾选 <strong>{{ selectedIds.length }}</strong> 条记录</span>
        </div>
        <div class="batch-actions">
          <button class="btn btn-sm" :disabled="deleting" @click="clearSelection">取消勾选</button>
          <button class="btn btn-sm btn-danger" :disabled="deleting" @click="removeSelected">
            <SvgIcon name="trash" :size="12" />
            <span>{{ deleting ? '删除中...' : `删除选中 (${selectedIds.length})` }}</span>
          </button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th v-if="canManage" style="width: 42px; text-align: center;">
                <input
                  type="checkbox"
                  class="row-checkbox"
                  :checked="allCurrentPageSelected"
                  :indeterminate.prop="someCurrentPageSelected"
                  :disabled="!items.length || deleting"
                  title="全选 / 取消全选当前页"
                  @change="toggleSelectAllCurrentPage"
                />
              </th>
              <th style="width: 168px;">时间</th>
              <th style="width: 180px;">操作人</th>
              <th style="width: 210px;">动作</th>
              <th>操作对象</th>
              <th style="width: 70px; text-align: right;">详情</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading && !items.length">
              <td :colspan="canManage ? 6 : 5" style="text-align: center; color: var(--text-muted); padding: 36px;">正在加载审计记录...</td>
            </tr>
            <tr v-else-if="!items.length">
              <td :colspan="canManage ? 6 : 5" style="text-align: center; color: var(--text-muted); padding: 40px;">
                <div>暂无符合条件的审计记录</div>
                <div style="font-size: 12px; margin-top: 6px;">换个关键词或把时间范围放宽试试。</div>
              </td>
            </tr>
            <template v-for="log in items" :key="log.id">
              <tr class="audit-row" :class="{ 'row-selected': isLogSelected(log.id) }" @click="toggleDetail(log.id)">
                <td v-if="canManage" style="text-align: center;" @click.stop>
                  <input
                    type="checkbox"
                    class="row-checkbox"
                    :checked="isLogSelected(log.id)"
                    :disabled="deleting"
                    @change="toggleSelectLog(log.id)"
                  />
                </td>
                <td class="mono-time">{{ formatTime(log.createdAt) }}</td>
                <td>
                  <div class="user-cell">
                    <div class="avatar-sm">{{ userInitial(log) }}</div>
                    <div style="min-width: 0;">
                      <div class="user-name">{{ log.username || '（未知账号）' }}</div>
                      <div class="user-id">{{ log.accountId || '-' }}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="badge" :class="actionBadgeClass(log.action)">{{ actionLabel(log.action) }}</span>
                  <div class="action-code">{{ log.action }}</div>
                </td>
                <td>
                  <div class="target-cell">
                    <span v-if="log.targetType" class="badge">{{ log.targetType }}</span>
                    <span class="target-id">{{ log.targetId || '—' }}</span>
                  </div>
                </td>
                <td style="text-align: right;">
                  <button class="btn btn-sm btn-icon" @click.stop="toggleDetail(log.id)" :title="expandedId === log.id ? '收起详情' : '展开详情'">
                    <SvgIcon :name="expandedId === log.id ? 'chevron-right' : 'chevron-left'" :size="12" />
                  </button>
                </td>
              </tr>
              <tr v-if="expandedId === log.id" class="detail-row">
                <td :colspan="canManage ? 6 : 5">
                  <div class="detail-box">
                    <div class="detail-head">
                      <span class="badge badge-indigo">记录 ID</span>
                      <code>{{ log.id }}</code>
                    </div>
                    <pre class="detail-json">{{ detailText(log) }}</pre>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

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
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api/client';
import { hasPerm, showToast } from '../stores/session';
import SvgIcon from '../components/SvgIcon.vue';

interface AuditActionStat {
  action: string;
  count: number;
}

/** 删除审计记录是独立的「清理」权限，持有 audit:view 只能看。 */
const canManage = computed(() => hasPerm('audit:manage'));

const items = ref<any[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const totalPages = ref(0);
const loading = ref(false);
const keyword = ref('');
const action = ref('');
const category = ref('');
const rangeKey = ref('7d');
const actions = ref<AuditActionStat[]>([]);
const jumpPage = ref(1);
const expandedId = ref('');
const selectedIds = ref<string[]>([]);
const deleting = ref(false);

/** 动作码 → 中文名。未收录的码原样展示，避免新动作变成空白。 */
const ACTION_LABELS: Record<string, string> = {
  'agent.clone': '克隆智能体',
  'agent.delete': '删除智能体',
  'document.ai_convert_word': 'AI 转 Word',
  'document.create': '新建文档',
  'document.export_word': '导出 Word',
  'document.share_update': '更新文档分享',
  'file.share_update': '更新文件分享',
  'model.create': '新增模型',
  'model.delete': '删除模型',
  'model.provider_create': '新增模型服务商',
  'model.provider_delete': '删除模型服务商',
  'model.provider_update': '编辑模型服务商',
  'model.update': '编辑模型',
  'model.update_defaults': '调整默认模型路由',
  'platform.audit_purge': '清理审计日志',
  'platform.seed_demo': '初始化演示数据',
  'project.create_ai': 'AI 创建项目',
  'project.create_template': '模板创建项目',
  'project.remix': '复刻做同款',
  'project.rollback': '回滚发布版本',
  'project.unpublish': '下架项目',
  'project.update_acl': '更新项目授权',
  'project.update_meta': '更新项目信息',
  'role.create': '新建角色',
  'role.delete': '删除角色',
  'role.update': '编辑角色',
  'role.update_members': '调整角色成员',
  'tool.denied_agent_identity': '工具拦截：智能体身份越权',
  'tool.denied_identity': '工具拦截：调用者身份无效',
  'tool.denied_ownership': '工具拦截：越权访问资源',
  'tool.denied_path': '工具拦截：路径越界',
  'tool.denied_permission': '工具拦截：缺少权限',
  'tool.denied_superadmin': '工具拦截：超级管理员限制',
  'user.create': '新建账号',
  'user.delete': '删除账号',
  'user.reset_password': '重置密码',
  'user.update': '编辑账号',
  build: '构建项目',
  read_file: '读取文件',
  edit_file: '修改文件',
  delete_file: '删除文件',
  list_files: '列出文件',
  batch_write_files: '批量写文件',
  'read_content': '读取内容',
};

function actionLabel(code: string): string {
  return ACTION_LABELS[code] || code;
}

function actionBadgeClass(code: string): string {
  if (code.startsWith('tool.denied')) return 'badge-rose';
  // 清理留痕比其他动作更敏感，单独用红色标出，避免被当成普通运维动作扫过去。
  if (code === 'platform.audit_purge') return 'badge-rose';
  if (code.startsWith('project.')) return 'badge-indigo';
  if (code.startsWith('model.')) return 'badge-cyan';
  if (code.startsWith('user.') || code.startsWith('role.')) return 'badge-amber';
  if (code.startsWith('document.') || code.startsWith('file.')) return 'badge-green';
  return '';
}

/** 类别 = 动作码第一段；由服务端返回的动作清单推导，不写死枚举。 */
const categories = computed(() => {
  const map = new Map<string, number>();
  for (const a of actions.value) {
    const seg = a.action.includes('.') ? a.action.split('.')[0] : a.action;
    map.set(seg, (map.get(seg) || 0) + a.count);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, label: categoryLabel(value), count }));
});

const actionOptions = computed(() => {
  if (!category.value) return actions.value;
  return actions.value.filter((a) => {
    const seg = a.action.includes('.') ? a.action.split('.')[0] : a.action;
    return seg === category.value;
  });
});

function categoryLabel(seg: string): string {
  return (
    {
      user: '账号',
      role: '角色权限',
      agent: '智能体',
      model: '模型服务',
      project: '项目管理',
      document: '文档',
      file: '云文件',
      platform: '平台运维',
      tool: '工具安全拦截',
      build: '构建',
    } as Record<string, string>
  )[seg] || seg;
}

function onCategoryChange() {
  // 类别变化后，若已选动作不属于该类别则清空，避免出现「类别 A + 动作 B」的空结果。
  if (action.value && !actionOptions.value.some((a) => a.action === action.value)) {
    action.value = '';
  }
  applyFilters();
}

const rangeStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1));
const rangeEnd = computed(() => Math.min(page.value * pageSize.value, total.value));

/* ---------------- 勾选与批量删除 ---------------- */

const allCurrentPageSelected = computed(() => {
  if (!items.value.length) return false;
  const sel = new Set(selectedIds.value);
  return items.value.every((it) => sel.has(String(it.id)));
});

const someCurrentPageSelected = computed(() => {
  if (!items.value.length || allCurrentPageSelected.value) return false;
  const sel = new Set(selectedIds.value);
  return items.value.some((it) => sel.has(String(it.id)));
});

function isLogSelected(id: string): boolean {
  return selectedIds.value.includes(String(id));
}

function toggleSelectLog(id: string) {
  const key = String(id);
  const idx = selectedIds.value.indexOf(key);
  if (idx >= 0) selectedIds.value.splice(idx, 1);
  else selectedIds.value.push(key);
}

function toggleSelectAllCurrentPage() {
  const pageIds = items.value.map((it) => String(it.id));
  if (allCurrentPageSelected.value) {
    const drop = new Set(pageIds);
    selectedIds.value = selectedIds.value.filter((id) => !drop.has(id));
  } else {
    selectedIds.value = Array.from(new Set([...selectedIds.value, ...pageIds]));
  }
}

function clearSelection() {
  selectedIds.value = [];
}

async function removeSelected() {
  const ids = [...selectedIds.value];
  if (!ids.length || deleting.value) return;
  const ok = confirm(
    `确定删除已勾选的 ${ids.length} 条审计记录？\n\n` +
      '删除为物理删除、不可恢复。本次清理会写入一条「清理审计日志」留痕，' +
      '该留痕受保护，不会被再次删除。',
  );
  if (!ok) return;

  deleting.value = true;
  try {
    const res = await api.batchDeleteAuditLogs(ids);
    const deleted = Array.isArray(res?.deleted) ? res.deleted.map((id) => String(id)) : [];
    const protectedCount = Number(res?.protectedCount || 0);
    const deletedSet = new Set(deleted);

    // 已删除的从选择里摘掉；受保护/已不存在的保留，避免用户以为它们被删了。
    selectedIds.value = selectedIds.value.filter((id) => !deletedSet.has(id));

    if (deleted.length === 0) {
      showToast(
        protectedCount > 0
          ? '所选记录是「清理审计日志」留痕，受保护不可删除'
          : '所选记录已不存在，可能已被其他人删除',
        'error',
      );
      await load();
      return;
    }

    if (protectedCount > 0) {
      showToast(`已删除 ${deleted.length} 条，${protectedCount} 条清理留痕受保护未删除`, 'info');
    } else {
      showToast(`已删除 ${deleted.length} 条审计记录`, 'success');
    }
    if (!res?.traced) {
      showToast('删除已完成，但清理留痕写入失败，请检查服务日志', 'error');
    }

    // 当前页被删空且不在首页时回退一页，避免停在空白页。
    const remainingOnPage = items.value.filter((it) => !deletedSet.has(String(it.id))).length;
    if (remainingOnPage === 0 && page.value > 1) page.value -= 1;
    expandedId.value = '';
    await load();
  } catch (err: any) {
    showToast(err?.message || '批量删除失败', 'error');
  } finally {
    deleting.value = false;
  }
}

const visiblePages = computed<Array<number | '...'>>(() => {
  const tp = totalPages.value;
  const cur = page.value;
  if (tp <= 7) return Array.from({ length: tp }, (_, i) => i + 1);
  const list: Array<number | '...'> = [1];
  if (cur > 3) list.push('...');
  const start = Math.max(2, cur - 1);
  const end = Math.min(tp - 1, cur + 1);
  for (let i = start; i <= end; i += 1) list.push(i);
  if (cur < tp - 2) list.push('...');
  list.push(tp);
  return list;
});

function rangeBounds(): { startTime?: number; endTime?: number } {
  const now = Date.now();
  if (rangeKey.value === 'today') {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return { startTime: d.getTime(), endTime: now };
  }
  if (rangeKey.value === '7d') return { startTime: now - 7 * 24 * 60 * 60 * 1000, endTime: now };
  if (rangeKey.value === '30d') return { startTime: now - 30 * 24 * 60 * 60 * 1000, endTime: now };
  return {};
}

async function load() {
  loading.value = true;
  try {
    const bounds = rangeBounds();
    const res = await api.auditLogs({
      page: page.value,
      pageSize: pageSize.value,
      keyword: keyword.value.trim() || undefined,
      action: action.value || undefined,
      actionPrefix: !action.value && category.value ? category.value : undefined,
      startTime: bounds.startTime,
      endTime: bounds.endTime,
    });
    items.value = res?.items || [];
    total.value = Number(res?.total || 0);
    totalPages.value = Number(res?.totalPages || 0);
    // 动作清单以服务端为准；记录被删空时也要跟着清空，否则筛选下拉会残留死选项。
    if (Array.isArray(res?.actions)) actions.value = res.actions;
    if (page.value > 1 && totalPages.value > 0 && page.value > totalPages.value) {
      page.value = totalPages.value;
      loading.value = false;
      await load();
    }
  } catch (err: any) {
    showToast(err?.message || '加载审计日志失败', 'error');
  } finally {
    loading.value = false;
  }
}

function applyFilters() {
  page.value = 1;
  expandedId.value = '';
  // 换筛选条件等于换了一个结果集，旧的勾选必须清空，否则会删到用户当前看不见的记录。
  clearSelection();
  void load();
}

function resetFilters() {
  keyword.value = '';
  action.value = '';
  category.value = '';
  rangeKey.value = '7d';
  applyFilters();
}

function goToPage(target: number) {
  const tp = Math.max(1, totalPages.value);
  const next = Math.min(Math.max(1, target), tp);
  if (next === page.value) return;
  page.value = next;
  expandedId.value = '';
  void load();
}

function onPageSizeChange() {
  page.value = 1;
  void load();
}

function submitJumpPage() {
  const target = Number(jumpPage.value);
  if (!Number.isFinite(target)) return;
  goToPage(Math.floor(target));
}

function toggleDetail(id: string) {
  expandedId.value = expandedId.value === id ? '' : id;
}

function userInitial(log: any): string {
  const name = String(log?.username || log?.accountId || '?');
  return name.slice(0, 1).toUpperCase();
}

function detailText(log: any): string {
  try {
    const json = JSON.stringify(log?.detail || {}, null, 2);
    if (json === '{}') return '（无附加详情）';
    return json.length > 4000 ? `${json.slice(0, 4000)}\n…（已截断）` : json;
  } catch {
    return '（详情无法解析）';
  }
}

function formatTime(ts: number) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

onMounted(() => {
  void load();
});
</script>

<style scoped>
.audit-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: 100%;
  min-height: 0;
}
.top-bar {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.audit-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 16px 18px;
}
.audit-list-card .filter-bar,
.audit-list-card .pagination-bar {
  flex-shrink: 0;
}
.audit-list-card .table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin-top: 14px;
}
.audit-list-card .data-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bg-surface-solid);
}
.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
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
  flex-shrink: 0;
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
.mono-time {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.user-cell {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.avatar-sm {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11.5px;
  font-weight: 800;
  color: #eef2ff;
  background: var(--brand-grad);
  flex-shrink: 0;
}
.user-name {
  font-weight: 700;
  font-size: 12.8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-id {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.action-code {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 4px;
  font-family: var(--font-mono, ui-monospace, monospace);
}
.target-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.target-id {
  font-size: 12px;
  color: var(--text-secondary);
  word-break: break-all;
}
.audit-row {
  cursor: pointer;
}
.detail-row td {
  background: var(--bg-elevated);
}
.detail-box {
  padding: 10px 4px 12px;
}
.detail-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}
.detail-head code {
  font-size: 11.5px;
  color: var(--text-muted);
}
.detail-json {
  margin: 0;
  max-height: 260px;
  overflow: auto;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--bg-surface-solid);
  border: 1px solid var(--border-subtle);
  font-size: 11.8px;
  line-height: 1.6;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}
.pagination-bar {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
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
  font-size: 12px;
  color: var(--text-secondary);
}
.page-jump-input {
  width: 58px;
  text-align: center;
}
@media (max-width: 900px) {
  .filter-bar .input,
  .filter-bar .select {
    width: 100% !important;
  }
}
</style>
