<template>
  <div class="users-page">
    <div class="card card-pad top-bar">
      <div>
        <h2 style="margin: 0 0 4px;">用户管理</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">管理平台成员账号、多角色分配、智能体访问白名单与账号状态</p>
      </div>
      <button class="btn btn-primary" @click="openCreate">
        <SvgIcon name="user-plus" :size="15" />
        <span>新建用户</span>
      </button>
    </div>

    <div class="card card-pad users-list-card">
      <div class="filter-bar">
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <div class="search-box">
            <SvgIcon name="search" :size="14" class="search-ico" />
            <input v-model="keyword" class="input" style="width: 220px;" placeholder="搜索用户名 / 昵称 / 部门..." @keyup.enter="handleSearch" />
          </div>
          <select v-model="roleFilter" class="select" style="width: 170px;" @change="handleSearch">
            <option value="">全部角色</option>
            <option v-for="r in roles" :key="r.id" :value="r.id">{{ r.name }}</option>
          </select>
          <select v-model="statusFilter" class="select" style="width: 130px;" @change="handleSearch">
            <option value="">全部状态</option>
            <option value="active">启用</option>
            <option value="disabled">已禁用</option>
          </select>
          <button class="btn" :disabled="loading" @click="handleSearch">查询</button>
        </div>
        <span class="badge"><SvgIcon name="users" :size="11" /> 共 {{ total }} 名用户</span>
      </div>

      <div class="table-wrap" style="margin-top: 14px;">
        <table class="data-table">
          <thead>
            <tr>
              <th>用户 / 部门</th>
              <th>绑定角色</th>
              <th>专属智能体</th>
              <th>项目数 / 配额</th>
              <th>状态</th>
              <th>最近登录</th>
              <th style="text-align: right;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading && !users.length">
              <td colspan="7" class="empty-cell">正在加载用户数据...</td>
            </tr>
            <tr v-else-if="!users.length">
              <td colspan="7" class="empty-cell">暂无符合条件的用户</td>
            </tr>
            <tr v-for="u in users" :key="u.accountId">
              <td>
                <div style="font-weight: 700;">{{ u.nickname || u.username }} <span style="font-weight: 400; color: var(--text-muted);">@{{ u.username }}</span></div>
                <div style="font-size: 11.5px; color: var(--text-muted);">{{ u.department || '未设置部门' }} · {{ u.email || '未填邮箱' }}</div>
              </td>
              <td>
                <div style="display: flex; flex-wrap: wrap; gap: 4px;">
                  <span v-for="r in u.roles" :key="r.id" class="badge" :class="r.code === 'super_admin' ? 'badge-rose' : 'badge-indigo'">
                    <SvgIcon name="shield" :size="10" />
                    <span>{{ r.name }}</span>
                  </span>
                </div>
              </td>
              <td>
                <span class="badge badge-cyan" :title="u.builtInAgentId ? `平台内置主助手：${u.builtInAgentId}` : '独立工作空间与记忆隔离'">
                  <SvgIcon name="bot" :size="10" />
                  <span>{{ u.ownedAgentCount || 0 }} 个独立智能体</span>
                </span>
              </td>
              <td>{{ u.projectCount }} / {{ u.maxProjects }}</td>
              <td>
                <span class="badge" :class="u.status === 'active' ? 'badge-green' : 'badge-rose'">
                  {{ u.status === 'active' ? '启用' : '已禁用' }}
                </span>
              </td>
              <td style="font-size: 12px; color: var(--text-muted);">{{ u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('zh-CN') : '从未登录' }}</td>
              <td style="text-align: right; white-space: nowrap;">
                <button class="btn btn-sm" @click="openEdit(u)">
                  <SvgIcon name="edit" :size="12" />
                  <span>编辑</span>
                </button>
                <button class="btn btn-sm" style="margin-left: 6px;" @click="resetPwd(u)">
                  <SvgIcon name="key" :size="12" />
                  <span>重置密码</span>
                </button>
                <button
                  v-if="u.accountId !== sessionStore.user?.accountId"
                  class="btn btn-sm btn-danger"
                  style="margin-left: 6px;"
                  @click="removeUser(u)"
                >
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
            <template v-for="(item, idx) in visiblePages" :key="`${item}-${idx}`">
              <span v-if="item === '...'" class="page-ellipsis">...</span>
              <button
                v-else
                class="btn btn-sm page-num-btn"
                :class="{ 'btn-primary': item === page }"
                :disabled="loading"
                @click="goToPage(item as number)"
              >
                {{ item }}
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
              v-model="jumpPage"
              class="input page-jump-input"
              type="number"
              min="1"
              :max="totalPages"
              :placeholder="String(page)"
              @keyup.enter="handleJump"
            />
            <span>页</span>
            <button class="btn btn-sm" :disabled="loading" @click="handleJump">确定</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Create / Edit User Modal -->
    <div v-if="showModal" class="modal-mask" @click.self="showModal = false">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="user-plus" :size="17" />
            <span>{{ editingUser ? `编辑用户：${editingUser.username}` : '新建平台用户' }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showModal = false"><SvgIcon name="x" :size="14" /></button>
        </div>
        <div class="form-grid">
          <div class="form-row-2" v-if="!editingUser">
            <div class="field"><label>用户名 *</label><input v-model="form.username" class="input" autocomplete="off" placeholder="如：judge01" /></div>
            <div class="field"><label>初始密码 *</label><input v-model="form.password" class="input" type="password" autocomplete="new-password" placeholder="至少 4 位" /></div>
          </div>
          <div class="form-row-2">
            <div class="field"><label>昵称</label><input v-model="form.nickname" class="input" placeholder="显示名称" /></div>
            <div class="field"><label>部门 / 组别</label><input v-model="form.department" class="input" placeholder="如：研发部 / 评审组" /></div>
          </div>
          <div class="form-row-2">
            <div class="field"><label>邮箱</label><input v-model="form.email" class="input" placeholder="user@loomcraft.ai" /></div>
            <div class="field">
              <label>账号状态</label>
              <select v-model="form.status" class="select">
                <option value="active">启用</option>
                <option value="disabled">禁用</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>分配角色（多选）</label>
            <div class="check-wrap">
              <label v-for="r in roles" :key="r.id" class="check-chip">
                <input type="checkbox" :value="r.id" v-model="form.role_ids" />
                <span>{{ r.name }}</span>
              </label>
            </div>
          </div>

          <div v-if="!editingUser" class="agent-init-hint">
            <SvgIcon name="zap" :size="14" />
            <span>创建账号时系统将自动为其初始化 1 个独立工作空间与记忆隔离的内置中枢「织枢」（内置平台规则，受保护不可修改）；后续也可从模板广场克隆更多专属智能体。</span>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 8px;">
            <button class="btn" @click="showModal = false">取消</button>
            <button class="btn btn-primary" @click="submitForm">
              <SvgIcon name="save" :size="14" />
              <span>保存</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api/client';
import { sessionStore, showToast } from '../stores/session';
import SvgIcon from '../components/SvgIcon.vue';

const users = ref<any[]>([]);
const roles = ref<any[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(10);
const totalPages = ref(1);
const loading = ref(false);
const jumpPage = ref('');
const keyword = ref('');
const roleFilter = ref('');
const statusFilter = ref('');

const showModal = ref(false);
const editingUser = ref<any>(null);
const form = ref({
  username: '',
  password: '',
  nickname: '',
  department: '',
  email: '',
  status: 'active',
  role_ids: ['role_member'] as string[],
});

const rangeStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1));
const rangeEnd = computed(() => Math.min(total.value, page.value * pageSize.value));

const visiblePages = computed<(number | '...')[]>(() => {
  const totalP = Math.max(1, totalPages.value);
  const curr = page.value;
  if (totalP <= 7) {
    return Array.from({ length: totalP }, (_, i) => i + 1);
  }
  const items: (number | '...')[] = [1];
  const start = Math.max(2, curr - 1);
  const end = Math.min(totalP - 1, curr + 1);
  if (start > 2) items.push('...');
  for (let p = start; p <= end; p++) items.push(p);
  if (end < totalP - 1) items.push('...');
  items.push(totalP);
  return items;
});

async function load() {
  loading.value = true;
  try {
    const res = await api.listUsers({
      keyword: keyword.value.trim(),
      role_id: roleFilter.value,
      status: statusFilter.value,
      page: page.value,
      page_size: pageSize.value,
    });
    users.value = res.items || [];
    total.value = Number(res.total || 0);
    totalPages.value = Math.max(1, Number(res.totalPages || Math.ceil(total.value / pageSize.value) || 1));
    if (page.value > totalPages.value) {
      page.value = totalPages.value;
    }
  } catch (err: any) {
    showToast(err?.message || '加载用户失败', 'error');
  } finally {
    loading.value = false;
  }
}

function handleSearch() {
  page.value = 1;
  void load();
}

function onPageSizeChange() {
  page.value = 1;
  void load();
}

function goToPage(target: number) {
  const next = Math.min(Math.max(1, target), Math.max(1, totalPages.value));
  if (next === page.value) return;
  page.value = next;
  void load();
}

function handleJump() {
  const num = parseInt(String(jumpPage.value || ''), 10);
  if (Number.isNaN(num)) return;
  jumpPage.value = '';
  goToPage(num);
}

function openCreate() {
  editingUser.value = null;
  form.value = {
    username: '',
    password: '',
    nickname: '',
    department: '',
    email: '',
    status: 'active',
    role_ids: ['role_creator'],
  };
  showModal.value = true;
}

function openEdit(u: any) {
  editingUser.value = u;
  form.value = {
    username: u.username,
    password: '',
    nickname: u.nickname || u.username,
    department: u.department || '',
    email: u.email || '',
    status: u.status || 'active',
    role_ids: [...(u.roleIds || [])],
  };
  showModal.value = true;
}

async function submitForm() {
  try {
    if (editingUser.value) {
      await api.updateUser(editingUser.value.accountId, {
        nickname: form.value.nickname,
        department: form.value.department,
        email: form.value.email,
        status: form.value.status,
        role_ids: form.value.role_ids,
      });
      showToast('用户信息与角色已更新', 'success');
    } else {
      await api.createUser(form.value);
      showToast('新用户已创建，并已自动初始化独立专属内置主助手', 'success');
      page.value = 1;
    }
    showModal.value = false;
    await load();
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'error');
  }
}

async function resetPwd(u: any) {
  const pwd = prompt(`请输入用户「${u.username}」的新密码（至少 4 位）：`);
  if (!pwd) return;
  try {
    await api.resetUserPassword(u.accountId, pwd);
    showToast('密码已重置', 'success');
  } catch (err: any) {
    showToast(err?.message || '重置失败', 'error');
  }
}

async function removeUser(u: any) {
  if (
    !confirm(
      `确定彻底删除用户「${u.nickname || u.username}」(@${u.username})？\n将同步彻底清理该用户的全部专属智能体与独立工作区、创建的项目、云文档、云文件及会话记录，且不可恢复！`,
    )
  ) {
    return;
  }
  try {
    const res = await api.deleteUser(u.accountId);
    const detailParts = [
      res?.deletedAgentIds?.length ? `${res.deletedAgentIds.length} 个智能体` : '',
      res?.deletedProjects ? `${res.deletedProjects} 个项目` : '',
      res?.deletedDocuments ? `${res.deletedDocuments} 份云文档` : '',
      res?.deletedFiles ? `${res.deletedFiles} 个云文件` : '',
    ].filter(Boolean);
    showToast(
      detailParts.length ? `用户已彻底删除（同步清理：${detailParts.join('、')}）` : '用户及相关数据已彻底删除',
      'success',
    );
    if (users.value.length <= 1 && page.value > 1) {
      page.value -= 1;
    }
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

onMounted(async () => {
  const rolesRes = await api.listRoles().catch(() => ({ items: [] }));
  roles.value = rolesRes.items || [];
  await load();
});
</script>

<style scoped>
.users-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100dvh - 102px);
  min-height: 520px;
  overflow: hidden;
}
.agent-init-hint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(56, 189, 248, 0.1);
  border: 1px solid rgba(56, 189, 248, 0.28);
  color: #7dd3fc;
  font-size: 12px;
  line-height: 1.55;
}
.top-bar, .filter-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.top-bar { flex-shrink: 0; }
.users-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.users-list-card .filter-bar,
.users-list-card .pagination-bar {
  flex-shrink: 0;
}
.users-list-card .table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.users-list-card .data-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--bg-surface-solid);
}
@media (max-width: 900px) {
  .users-page {
    height: auto;
    min-height: 0;
    overflow: visible;
  }
  .users-list-card {
    overflow: visible;
  }
  .users-list-card .table-wrap {
    overflow-x: auto;
    overflow-y: visible;
  }
}
.check-wrap { display: flex; flex-wrap: wrap; gap: 8px; }
.check-chip { display: inline-flex; align-items: center; gap: 6px; padding: 7px 11px; border-radius: 10px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); font-size: 12.5px; cursor: pointer; }
.empty-cell { text-align: center; padding: 34px 16px; color: var(--text-muted); font-size: 13px; }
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
</style>
