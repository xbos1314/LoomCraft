<template>
  <div class="roles-page">
    <div class="card card-pad top-bar">
      <div>
        <h2 style="margin: 0 0 4px;">角色管理（RBAC 权限治理）</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">配置平台角色、功能权限矩阵与可用大模型白名单，并反查角色获授权的小程序、小游戏和云文档</p>
      </div>
      <button class="btn btn-primary" @click="openCreate">
        <SvgIcon name="plus" :size="15" />
        <span>新建自定义角色</span>
      </button>
    </div>

    <div class="role-grid">
      <div v-for="r in roles" :key="r.id" class="card card-pad role-card">
        <div class="role-top">
          <div style="display: flex; align-items: center; gap: 10px;">
            <div class="icon-box" :class="r.code === 'super_admin' ? 'rose' : r.isSystem ? '' : 'cyan'">
              <SvgIcon name="shield-check" :size="18" />
            </div>
            <div>
              <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 3px;">
                <strong style="font-size: 15.5px;">{{ r.name }}</strong>
                <span class="badge" :class="r.isSystem ? 'badge-indigo' : 'badge-cyan'">{{ r.isSystem ? '内置' : '自定义' }}</span>
              </div>
              <div style="font-size: 12px; color: var(--text-muted); font-family: monospace;">{{ r.code }}</div>
            </div>
          </div>
          <span class="badge" :class="r.status === 'active' ? 'badge-green' : 'badge-rose'">{{ r.status === 'active' ? '启用' : '停用' }}</span>
        </div>

        <p class="role-desc">{{ r.description || '暂无角色说明' }}</p>

        <div class="role-stats">
          <div class="stat-pill"><SvgIcon name="users" :size="12" /> 成员 <strong>{{ r.memberCount }}</strong></div>
          <div class="stat-pill"><SvgIcon name="layers" :size="12" /> 授权项目 <strong>{{ r.authorizedProjectCount }}</strong></div>
          <div class="stat-pill"><SvgIcon name="book-open" :size="12" /> 授权文档 <strong>{{ r.authorizedDocumentCount }}</strong></div>
        </div>

        <div class="perm-tags">
          <span v-if="r.permissions.includes('*')" class="badge badge-rose">拥有全部系统权限 (*)</span>
          <template v-else>
            <span v-for="p in r.permissions.slice(0, 6)" :key="p" class="badge">{{ permName(p) }}</span>
            <span v-if="r.permissions.length > 6" class="badge">+{{ r.permissions.length - 6 }} 项</span>
          </template>
        </div>

        <div class="model-tags">
          <span class="model-tags-label">
            <SvgIcon name="cpu" :size="11" />
            <span>可用模型：</span>
          </span>
          <span v-if="r.code === 'super_admin' || !r.allowedModels?.length" class="badge badge-green">全部模型（不限制）</span>
          <template v-else>
            <span v-for="m in r.allowedModels.slice(0, 4)" :key="m" class="badge badge-cyan" :title="m">
              {{ shortModelName(m) }}
            </span>
            <span v-if="r.allowedModels.length > 4" class="badge">+{{ r.allowedModels.length - 4 }}</span>
          </template>
        </div>

        <div class="role-actions">
          <button class="btn btn-sm btn-primary" @click="openEdit(r)">
            <SvgIcon name="settings" :size="12" />
            <span>配置权限</span>
          </button>
          <button class="btn btn-sm" @click="openResources(r)">
            <SvgIcon name="users" :size="12" />
            <span>成员与授权反查</span>
          </button>
          <button v-if="!r.isSystem" class="btn btn-sm btn-danger btn-icon" @click="removeRole(r)" title="删除角色">
            <SvgIcon name="trash" :size="12" />
          </button>
        </div>
      </div>
    </div>

    <!-- Create/Edit Role Modal -->
    <div v-if="showEdit" class="modal-mask" @click.self="showEdit = false">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="shield-check" :size="17" />
            <span>{{ editingRole ? `配置角色：${editingRole.name}` : '新建自定义角色' }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showEdit = false"><SvgIcon name="x" :size="14" /></button>
        </div>
        <div class="form-grid">
          <div class="form-row-2">
            <div class="field">
              <label>角色编码 *</label>
              <input v-model="form.code" class="input" :disabled="!!editingRole" placeholder="如：market_team" />
            </div>
            <div class="field">
              <label>角色名称 *</label>
              <input v-model="form.name" class="input" placeholder="如：市场营销组" />
            </div>
          </div>
          <div class="field">
            <label>角色说明</label>
            <input v-model="form.description" class="input" placeholder="描述该角色的职责与访问边界" />
          </div>

          <div class="field" v-if="editingRole?.code !== 'super_admin'">
            <label>功能权限矩阵</label>
            <div class="perm-groups">
              <div v-for="(defs, group) in groupedPerms" :key="group" class="perm-group">
                <div class="group-title">{{ group }}</div>
                <div class="group-items">
                  <label v-for="d in defs" :key="d.code" class="perm-check" :title="d.description">
                    <input type="checkbox" :value="d.code" v-model="form.permissions" />
                    <span>{{ d.name }}</span>
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div class="field" v-if="editingRole?.code !== 'super_admin'">
            <div class="model-field-head">
              <label style="margin: 0;">允许使用的模型（不勾选则默认不限制，可使用平台全部已启用模型）</label>
              <div style="display: flex; gap: 6px;">
                <button type="button" class="btn btn-sm" @click="selectAllModels">全选</button>
                <button type="button" class="btn btn-sm" @click="form.allowed_models = []">清空（不限制）</button>
              </div>
            </div>
            <div v-if="availableModels.length" class="model-check-grid">
              <label v-for="m in availableModels" :key="m.fullId" class="check-chip model-check-chip" :title="m.fullId">
                <input type="checkbox" :value="m.fullId" v-model="form.allowed_models" />
                <SvgIcon name="cpu" :size="12" />
                <span>{{ m.name || m.fullId }}</span>
                <span class="model-prov-tag">{{ m.providerId }}</span>
              </label>
            </div>
            <div v-else style="font-size: 12px; color: var(--text-muted);">暂无已配置的模型，请先前往「模型管理」添加模型服务商。</div>
          </div>

          <div v-else class="super-admin-note">
            <SvgIcon name="shield-check" :size="14" />
            <span>超级管理员默认拥有全部系统权限与全部大模型使用权限，不可受限。</span>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px;">
            <button class="btn" @click="showEdit = false">取消</button>
            <button class="btn btn-primary" @click="submitRole">
              <SvgIcon name="save" :size="14" />
              <span>保存角色配置</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Role Members & Authorized Resources Modal -->
    <div v-if="resourceDrawer" class="modal-mask" @click.self="resourceDrawer = null">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="shield-check" :size="17" />
            <span>角色全景视图：{{ resourceDrawer.role.name }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="resourceDrawer = null"><SvgIcon name="x" :size="14" /></button>
        </div>

        <div class="form-grid">
          <div class="card card-pad" style="background: var(--bg-elevated);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <strong>角色成员管理（勾选成员后点击保存）</strong>
              <button class="btn btn-sm btn-primary" @click="saveRoleMembers">
                <SvgIcon name="save" :size="13" />
                <span>保存成员变更</span>
              </button>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 8px;">
              <label v-for="u in allUsers" :key="u.accountId" class="check-chip">
                <input type="checkbox" :value="u.accountId" v-model="selectedMemberIds" />
                <span>{{ u.nickname || u.username }} (@{{ u.username }})</span>
              </label>
            </div>
          </div>

          <div class="form-row-2">
            <div class="card card-pad" style="background: var(--bg-elevated);">
              <h4 style="margin: 0 0 10px;">获授权的小程序 / 小游戏 ({{ resourceDrawer.projects.length }})</h4>
              <div v-if="!resourceDrawer.projects.length" style="font-size: 12.5px; color: var(--text-muted);">暂未授权任何项目</div>
              <div v-for="p in resourceDrawer.projects" :key="p.appId" class="res-row">
                <span class="res-label">
                  <SvgIcon :name="p.kind === 'minigame' ? 'gamepad' : 'layers'" :size="13" />
                  <span>{{ p.name }}</span>
                </span>
                <span class="badge badge-indigo">{{ p.accessLevel }}</span>
              </div>
            </div>
            <div class="card card-pad" style="background: var(--bg-elevated);">
              <h4 style="margin: 0 0 10px;">获授权的云文档 ({{ resourceDrawer.documents.length }})</h4>
              <div v-if="!resourceDrawer.documents.length" style="font-size: 12.5px; color: var(--text-muted);">暂未授权任何文档</div>
              <div v-for="d in resourceDrawer.documents" :key="d.id" class="res-row">
                <span class="res-label">
                  <SvgIcon name="file-text" :size="13" />
                  <span>{{ d.fileName }}</span>
                </span>
                <span class="badge badge-cyan">{{ d.accessLevel }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api/client';
import { showToast } from '../stores/session';
import SvgIcon from '../components/SvgIcon.vue';

const roles = ref<any[]>([]);
const permissionCatalog = ref<any[]>([]);
const availableModels = ref<any[]>([]);
const allUsers = ref<any[]>([]);

const showEdit = ref(false);
const editingRole = ref<any>(null);
const form = ref({
  code: '',
  name: '',
  description: '',
  permissions: [] as string[],
  allowed_models: [] as string[],
});

const resourceDrawer = ref<any>(null);
const selectedMemberIds = ref<string[]>([]);

const groupedPerms = computed(() => {
  const map: Record<string, any[]> = {};
  for (const p of permissionCatalog.value) {
    if (!map[p.group]) map[p.group] = [];
    map[p.group].push(p);
  }
  return map;
});

function permName(code: string) {
  return permissionCatalog.value.find((p) => p.code === code)?.name || code;
}

function shortModelName(fullId: string) {
  if (!fullId) return '';
  return fullId.includes('/') ? fullId.split('/').slice(1).join('/') : fullId;
}

function selectAllModels() {
  form.value.allowed_models = availableModels.value.map((m) => m.fullId);
}

async function load() {
  try {
    const res = await api.listRoles();
    roles.value = res.items || [];
    permissionCatalog.value = res.permissionCatalog || [];
    availableModels.value = res.availableModels || [];
  } catch (err: any) {
    showToast(err?.message || '加载角色失败', 'error');
  }
}

function openCreate() {
  editingRole.value = null;
  form.value = {
    code: '',
    name: '',
    description: '',
    permissions: ['dashboard:view', 'project:use', 'agent:chat'],
    allowed_models: [],
  };
  showEdit.value = true;
}

function openEdit(r: any) {
  editingRole.value = r;
  form.value = {
    code: r.code,
    name: r.name,
    description: r.description || '',
    permissions: [...(r.permissions || [])],
    allowed_models: [...(r.allowedModels || [])],
  };
  showEdit.value = true;
}

async function submitRole() {
  try {
    if (editingRole.value) {
      await api.updateRole(editingRole.value.id, {
        name: form.value.name,
        description: form.value.description,
        permissions: form.value.permissions,
        allowed_models: form.value.allowed_models,
      });
      showToast('角色权限与模型授权已更新', 'success');
    } else {
      await api.createRole(form.value);
      showToast('自定义角色已创建', 'success');
    }
    showEdit.value = false;
    await load();
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'error');
  }
}

async function removeRole(r: any) {
  if (!confirm(`确定删除角色「${r.name}」？`)) return;
  try {
    await api.deleteRole(r.id);
    showToast('角色已删除', 'success');
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

async function openResources(r: any) {
  try {
    const [res, dir] = await Promise.all([api.roleResources(r.id), api.directoryUsers()]);
    resourceDrawer.value = res;
    allUsers.value = dir.items || [];
    selectedMemberIds.value = (res.members || []).map((m: any) => m.accountId);
  } catch (err: any) {
    showToast(err?.message || '读取角色资源失败', 'error');
  }
}

async function saveRoleMembers() {
  if (!resourceDrawer.value) return;
  try {
    await api.updateRoleMembers(resourceDrawer.value.role.id, selectedMemberIds.value);
    showToast('角色成员已更新', 'success');
    await load();
    await openResources(resourceDrawer.value.role);
  } catch (err: any) {
    showToast(err?.message || '保存成员失败', 'error');
  }
}

onMounted(load);
</script>

<style scoped>
.roles-page { display: flex; flex-direction: column; gap: 16px; }
.top-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.role-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 16px; }
.role-card { display: flex; flex-direction: column; gap: 12px; }
.role-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.role-desc { margin: 0; font-size: 12.5px; color: var(--text-secondary); line-height: 1.5; min-height: 36px; }
.role-stats { display: flex; gap: 8px; flex-wrap: wrap; }
.stat-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 5px 10px; border-radius: 8px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); color: var(--text-secondary); }
.stat-pill strong { color: var(--text-primary); }
.perm-tags { display: flex; flex-wrap: wrap; gap: 5px; flex: 1; align-content: flex-start; }
.model-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding-top: 8px; border-top: 1px dashed var(--border-subtle); }
.model-tags-label { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--text-muted); font-weight: 600; }
.model-field-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
.model-check-grid { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px; border-radius: 12px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.model-check-chip { background: var(--bg-surface); }
.model-prov-tag { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; background: var(--bg-elevated); color: var(--text-muted); }
.super-admin-note { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 10px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); font-size: 12.5px; color: var(--text-secondary); }
.role-actions { display: flex; gap: 8px; margin-top: 4px; }
.perm-groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
.perm-group { padding: 12px; border-radius: 12px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.group-title { font-size: 12px; font-weight: 700; color: var(--brand-2); margin-bottom: 8px; }
.group-items { display: flex; flex-direction: column; gap: 6px; }
.perm-check { display: flex; align-items: center; gap: 6px; font-size: 12.5px; cursor: pointer; }
.check-chip { display: inline-flex; align-items: center; gap: 6px; padding: 7px 10px; border-radius: 9px; background: var(--bg-surface); border: 1px solid var(--border-subtle); font-size: 12.5px; cursor: pointer; }
.res-row { display: flex; justify-content: space-between; align-items: center; padding: 7px 0; border-bottom: 1px dashed var(--border-subtle); font-size: 13px; }
.res-row:last-child { border-bottom: none; }
.res-label { display: inline-flex; align-items: center; gap: 6px; }
</style>
