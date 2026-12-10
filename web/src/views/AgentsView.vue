<template>
  <div class="agents-page">
    <div class="card card-pad top-bar">
      <div>
        <div class="badge badge-indigo" style="margin-bottom: 8px;">
          <SvgIcon name="bot" :size="12" />
          <span>原生多智能体编排与人设工作台</span>
        </div>
        <h2 style="margin: 0 0 4px;">智能体模板广场与编排中心</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">
          每个账号拥有独立隔离的工作空间与记忆：平台内置及他人公开的智能体均作为模板，点击「克隆为我的智能体」即可剔除原记忆、一键生成您专属的独立副本
        </p>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <button class="btn" @click="load">
          <SvgIcon name="refresh" :size="14" />
          <span>刷新</span>
        </button>
        <button v-if="canCreate" class="btn btn-primary" @click="openCreateModal()">
          <SvgIcon name="plus" :size="14" />
          <span>新建专属智能体</span>
        </button>
      </div>
    </div>

    <div class="stat-strip">
      <div class="card stat-card" @click="switchScope('mine')">
        <div class="stat-top">
          <span>我的独立智能体</span>
          <div class="icon-box cyan"><SvgIcon name="sparkles" :size="16" /></div>
        </div>
        <div class="stat-num" style="color: #38bdf8">{{ stats.mine }}</div>
      </div>
      <div class="card stat-card" @click="switchScope('plaza')">
        <div class="stat-top">
          <span>可克隆模板广场</span>
          <div class="icon-box green"><SvgIcon name="globe" :size="16" /></div>
        </div>
        <div class="stat-num" style="color: #34d399">{{ stats.plazaCount }}</div>
      </div>
      <div class="card stat-card" @click="switchScope('plaza')">
        <div class="stat-top">
          <span>官方推荐模板</span>
          <div class="icon-box"><SvgIcon name="award" :size="16" /></div>
        </div>
        <div class="stat-num">{{ stats.featuredCount }}</div>
      </div>
      <div v-if="canReview" class="card stat-card" @click="switchScope('pending_review')">
        <div class="stat-top">
          <span>待审核公开模板</span>
          <div class="icon-box amber"><SvgIcon name="shield-check" :size="16" /></div>
        </div>
        <div class="stat-num" :style="{ color: stats.pendingReviewCount > 0 ? '#f59e0b' : 'inherit' }">{{ stats.pendingReviewCount }}</div>
      </div>
      <div v-else class="card stat-card" @click="switchScope('all')">
        <div class="stat-top">
          <span>全部可见智能体</span>
          <div class="icon-box amber"><SvgIcon name="bot" :size="16" /></div>
        </div>
        <div class="stat-num">{{ stats.total }}</div>
      </div>
    </div>

    <div class="card card-pad agents-list-card">
      <div class="filter-bar">
        <div class="tabs" style="margin-bottom: 0; border-bottom: none; padding-bottom: 0;">
          <button class="tab-btn" :class="{ active: scope === 'mine' }" @click="switchScope('mine')">
            <SvgIcon name="sparkles" :size="14" />
            <span>我的智能体 ({{ stats.mine }})</span>
          </button>
          <button class="tab-btn" :class="{ active: scope === 'plaza' }" @click="switchScope('plaza')">
            <SvgIcon name="globe" :size="14" />
            <span>模板广场 ({{ stats.plazaCount }})</span>
          </button>
          <button v-if="canReview" class="tab-btn" :class="{ active: scope === 'pending_review' }" @click="switchScope('pending_review')">
            <SvgIcon name="shield-check" :size="14" />
            <span>待审核模板</span>
            <span v-if="stats.pendingReviewCount > 0" class="pending-count-pill">{{ stats.pendingReviewCount }}</span>
          </button>
          <button class="tab-btn" :class="{ active: scope === 'all' }" @click="switchScope('all')">
            <SvgIcon name="app-grid" :size="14" />
            <span>全部 ({{ stats.total }})</span>
          </button>
        </div>
        <div class="search-box">
          <SvgIcon name="search" :size="14" class="search-ico" />
          <input v-model="keyword" class="input" style="width: 240px;" placeholder="搜索名称、ID、分类或标签..." @keyup.enter="onSearch" />
        </div>
      </div>

      <div class="agents-scroll-body">
        <div v-if="loading" class="empty-state">
          <p>正在加载智能体配置...</p>
        </div>
        <div v-else-if="!items.length" class="empty-state">
          <div class="icon-box"><SvgIcon name="bot" :size="20" /></div>
          <h4>暂无符合条件的智能体</h4>
          <p v-if="canCreate">点击右上角「新建专属智能体」，从模板快速打造您的专属 AI 助手。</p>
        </div>

        <div v-else class="agent-grid">
        <div v-for="ag in items" :key="ag.id" class="agent-card">
          <div class="agent-head">
            <div class="icon-box agent-emblem" :class="ag.avatarColor === 'indigo' ? '' : ag.avatarColor">
              <SvgIcon :name="ag.avatarIcon || 'bot'" :size="22" />
            </div>
            <div class="agent-title-box">
              <div class="agent-name-row">
                <h3>{{ ag.name }}</h3>
                <span v-if="ag.isPlatformBuiltin && ag.isMine" class="badge badge-indigo">内置主助手</span>
                <span v-else-if="ag.sourceAgentId && ag.isMine" class="badge badge-cyan">模板克隆</span>
                <span v-else-if="ag.isMine" class="badge badge-cyan">自建</span>
                <span v-else-if="ag.visibility === 'public'" class="badge badge-green">公开模板</span>
                <span v-else class="badge">他人自建</span>
                <span v-if="ag.isLocked" class="badge" title="平台内置初始化智能体，规则受保护不可修改">受保护</span>
                <span v-if="ag.isFeatured" class="badge badge-amber">官方推荐</span>
                <span v-if="ag.reviewStatus === 'pending_review'" class="badge badge-amber">公开待审核</span>
                <span v-else-if="ag.reviewStatus === 'rejected' && ag.canManage" class="badge badge-rose">审核未通过</span>
              </div>
              <div class="agent-id-line">
                <code>{{ ag.id }}</code>
                <span>·</span>
                <span>{{ ag.category || '通用助手' }}</span>
              </div>
            </div>
          </div>

          <p class="agent-desc">{{ ag.description || '独立工作区智能体，可定制人设与工具能力。' }}</p>

          <div class="agent-badges">
            <span class="badge" title="默认推理模型">
              <SvgIcon name="cpu" :size="11" />
              <span>{{ ag.model || defaultModel || '默认模型' }}</span>
            </span>
            <span class="badge" :class="visibilityBadgeClass(ag.visibility)">
              <SvgIcon :name="visibilityIcon(ag.visibility)" :size="11" />
              <span>{{ visibilityLabel(ag.visibility) }}</span>
            </span>
            <span class="badge">思考: {{ ag.thinkingDefault || 'medium' }}</span>
          </div>

          <div v-if="ag.tags?.length" class="agent-tags">
            <span v-for="tag in ag.tags" :key="tag" class="tag-pill">{{ tag }}</span>
          </div>

          <div v-if="ag.reviewStatus === 'rejected' && ag.reviewNote && (ag.canManage || canReview)" class="review-note-bar">
            审核说明：{{ ag.reviewNote }}
          </div>

          <!-- Reviewer / Governance Quick Actions -->
          <div v-if="canReview && (ag.reviewStatus === 'pending_review' || ag.visibility === 'public' || ag.isSystem)" class="gov-actions-bar">
            <template v-if="ag.reviewStatus === 'pending_review'">
              <button class="btn btn-sm btn-primary" :disabled="actingId === ag.id" @click="handleReview(ag, 'approve')">
                <SvgIcon name="check" :size="12" />
                <span>通过公开上架</span>
              </button>
              <button class="btn btn-sm btn-danger" :disabled="actingId === ag.id" @click="handleReview(ag, 'reject')">
                <SvgIcon name="x" :size="12" />
                <span>驳回申请</span>
              </button>
            </template>
            <template v-else>
              <button
                class="btn btn-sm"
                :class="{ 'btn-featured-active': ag.isFeatured }"
                :disabled="actingId === ag.id"
                @click="handleToggleFeatured(ag)"
              >
                <SvgIcon name="award" :size="12" />
                <span>{{ ag.isFeatured ? '取消官方推荐' : '设为官方推荐' }}</span>
              </button>
              <button
                v-if="!ag.isSystem && ag.visibility === 'public'"
                class="btn btn-sm btn-danger"
                :disabled="actingId === ag.id"
                @click="handleReview(ag, 'takedown')"
              >
                <SvgIcon name="lock" :size="12" />
                <span>下架转私有</span>
              </button>
            </template>
          </div>

          <div class="agent-foot">
            <span class="owner-text">归属：{{ ag.ownerName }}</span>
            <div class="agent-actions">
              <template v-if="ag.canRun">
                <button class="btn btn-sm btn-primary" @click="$emit('chat-agent', ag.id)">
                  <SvgIcon name="send" :size="12" />
                  <span>立即对话</span>
                </button>
                <button class="btn btn-sm" @click="openDetailModal(ag.id)">
                  <SvgIcon :name="ag.canManage ? 'settings' : 'eye'" :size="12" />
                  <span>{{ ag.canManage ? '管理人设' : '查看规则' }}</span>
                </button>
              </template>
              <template v-else>
                <button
                  class="btn btn-sm btn-primary"
                  :disabled="actingId === ag.id"
                  @click="handleCloneTemplate(ag)"
                  title="复制该模板人设与规则（不含原作者记忆），在您账号下创建全新独立工作区智能体"
                >
                  <SvgIcon name="plus" :size="12" />
                  <span>{{ actingId === ag.id ? '克隆中...' : '克隆为我的智能体' }}</span>
                </button>
                <button class="btn btn-sm" @click="openDetailModal(ag.id)">
                  <SvgIcon name="eye" :size="12" />
                  <span>预览人设</span>
                </button>
              </template>
            </div>
          </div>
        </div>
        </div>
      </div>

      <!-- Pagination Bar (always pinned to bottom like UsersView / FilesView) -->
      <div class="pagination-bar">
        <div class="pagination-info">
          <span v-if="total > 0">显示第 {{ rangeStart }} - {{ rangeEnd }} 条，共 {{ total }} 条</span>
          <span v-else>共 0 条</span>
          <label class="page-size-picker">
            <span>每页</span>
            <select v-model.number="pageSize" class="select page-size-select" @change="onPageSizeChange">
              <option :value="12">12 条</option>
              <option :value="24">24 条</option>
              <option :value="48">48 条</option>
            </select>
          </label>
        </div>
        <div class="pagination-controls">
          <button class="btn btn-sm" :disabled="loading || page <= 1" @click="goToPage(page - 1)">
            <SvgIcon name="chevron-left" :size="13" />
            <span>上一页</span>
          </button>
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
          <button class="btn btn-sm" :disabled="loading || page >= totalPages" @click="goToPage(page + 1)">
            <span>下一页</span>
            <SvgIcon name="chevron-right" :size="13" />
          </button>
        </div>
      </div>
    </div>

    <!-- Create Agent Modal -->
    <div v-if="showCreate" class="modal-mask" @click.self="showCreate = false">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="plus" :size="18" />
            <span>新建专属 AI 智能体</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showCreate = false"><SvgIcon name="x" :size="14" /></button>
        </div>

        <!-- Template Quick Presets -->
        <div class="template-strip">
          <div class="template-label">快捷人设模板（点击一键填充）：</div>
          <div class="template-list">
            <button
              v-for="tpl in templates"
              :key="tpl.id"
              type="button"
              class="template-chip"
              :class="{ active: selectedTemplateId === tpl.id }"
              @click="applyTemplate(tpl)"
            >
              <SvgIcon :name="tpl.avatarIcon" :size="13" />
              <span>{{ tpl.name }}</span>
            </button>
          </div>
        </div>

        <div class="form-grid">
          <div class="form-row-2">
            <div class="field">
              <label>智能体名称 *</label>
              <input v-model="createForm.name" class="input" placeholder="如：星云架构师 / 专属答辩教练" />
            </div>
            <div class="field">
              <label>智能体 ID（选填，留空自动生成）</label>
              <input v-model="createForm.id" class="input" placeholder="如：nebula-architect（小写字母/数字/连字符）" />
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>默认推理模型</label>
              <select v-model="createForm.model" class="select">
                <option value="">跟随平台默认模型 ({{ defaultModel || '系统默认' }})</option>
                <option v-for="m in models" :key="m.model" :value="m.model">{{ m.displayName }}</option>
              </select>
            </div>
            <div class="field">
              <label>默认思考深度 (Thinking)</label>
              <select v-model="createForm.thinking_default" class="select">
                <option value="off">off（极速直出）</option>
                <option value="low">low（轻量推理）</option>
                <option value="medium">medium（均衡推荐）</option>
                <option value="high">high（深度规划）</option>
              </select>
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>分类</label>
              <input v-model="createForm.category" class="input" placeholder="如：代码工程 / 游戏创作 / 产品策划" />
            </div>
            <div class="field">
              <label>标签（逗号分隔）</label>
              <input v-model="createForm.tagsText" class="input" placeholder="如：Vue 3, 架构设计, 路演" />
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>矢量图标</label>
              <div class="picker-row">
                <button
                  v-for="ico in ICON_CHOICES"
                  :key="ico"
                  type="button"
                  class="picker-btn"
                  :class="{ active: createForm.avatar_icon === ico }"
                  @click="createForm.avatar_icon = ico"
                >
                  <SvgIcon :name="ico" :size="15" />
                </button>
              </div>
            </div>
            <div class="field">
              <label>主题配色</label>
              <div class="picker-row">
                <button
                  v-for="col in COLOR_CHOICES"
                  :key="col.key"
                  type="button"
                  class="color-dot-btn"
                  :class="{ active: createForm.avatar_color === col.key }"
                  :style="{ background: col.hex }"
                  :title="col.label"
                  @click="createForm.avatar_color = col.key"
                ></button>
              </div>
            </div>
          </div>

          <div class="field">
            <label>智能体简介</label>
            <input v-model="createForm.description" class="input" placeholder="一句话介绍该智能体擅长的能力与适用场景..." />
          </div>

          <div class="field">
            <label>模板共享策略</label>
            <select v-model="createForm.visibility" class="select">
              <option value="private">仅自己私有（不上模板广场）</option>
              <option value="public">{{ canReview ? '公开为广场模板（全平台可克隆，管理员直通）' : '申请公开为广场模板（需管理员审核通过后上架）' }}</option>
            </select>
            <div v-if="createForm.visibility === 'public' && !canReview" class="field-hint-amber">
              公开共享需经管理员审核通过后才会向全平台展示，审核通过前仅自己可见；他人克隆时仅复制人设与规则，不会泄露您的记忆。
            </div>
          </div>

          <div class="field">
            <label>人设与系统提示词 (SOUL.md)</label>
            <textarea
              v-model="createForm.soul_content"
              class="textarea mono-area"
              style="min-height: 145px;"
              placeholder="定义该智能体的身份、专业边界、输出格式与对话风格（将实时写入独立工作区 SOUL.md）..."
            ></textarea>
          </div>

          <div class="field">
            <label>工作区协作规约 (AGENTS.md，选填)</label>
            <textarea
              v-model="createForm.agents_md_content"
              class="textarea mono-area"
              style="min-height: 85px;"
              placeholder="可选：为该智能体补充工作区工具使用规范、代码约束或工作流指令..."
            ></textarea>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 4px;">
            <button class="btn" @click="showCreate = false">取消</button>
            <button class="btn btn-primary" :disabled="submitting" @click="submitCreate">
              <SvgIcon name="check" :size="14" />
              <span>{{ submitting ? '正在注册工作区...' : '立即创建并启用' }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Detail & Edit Modal -->
    <div v-if="detail" class="modal-mask" @click.self="detail = null">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <div class="icon-box" :class="editForm.avatar_color === 'indigo' ? '' : editForm.avatar_color">
              <SvgIcon :name="editForm.avatar_icon || 'bot'" :size="18" />
            </div>
            <div>
              <h3 class="modal-title">{{ detail.agent.name }}</h3>
              <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
                <code>{{ detail.agent.id }}</code>
                <template v-if="detail.agent.workspace"> · 工作区：<code>{{ detail.agent.workspace }}</code></template>
                <template v-else> · 模板来源：{{ detail.agent.ownerName }}</template>
              </div>
            </div>
          </div>
          <div style="display: flex; gap: 8px;">
            <button class="btn btn-sm btn-primary" @click="chatFromDetail">
              <SvgIcon :name="detail.agent.canRun ? 'send' : 'plus'" :size="13" />
              <span>{{ detail.agent.canRun ? '进入对话' : '克隆为我的智能体' }}</span>
            </button>
            <button class="btn btn-sm btn-icon" @click="detail = null"><SvgIcon name="x" :size="14" /></button>
          </div>
        </div>

        <div class="tabs">
          <button class="tab-btn" :class="{ active: detailTab === 'basic' }" @click="detailTab = 'basic'">
            <SvgIcon name="settings" :size="14" />
            <span>基础配置与模型</span>
          </button>
          <button class="tab-btn" :class="{ active: detailTab === 'persona' }" @click="detailTab = 'persona'">
            <SvgIcon name="file-text" :size="14" />
            <span>人设与规约 (SOUL / AGENTS)</span>
          </button>
          <button class="tab-btn" :class="{ active: detailTab === 'access' }" @click="detailTab = 'access'">
            <SvgIcon name="shield-check" :size="14" />
            <span>共享权限与管理</span>
          </button>
        </div>

        <!-- Tab 1: Basic & Model -->
        <div v-if="detailTab === 'basic'" class="form-grid">
          <div class="form-row-2">
            <div class="field">
              <label>智能体名称</label>
              <input v-model="editForm.name" class="input" :disabled="!detail.agent.canManage" />
            </div>
            <div class="field">
              <label>分类</label>
              <input v-model="editForm.category" class="input" :disabled="!detail.agent.canManage" />
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>绑定推理模型</label>
              <select v-model="editForm.model" class="select" :disabled="!detail.agent.canManage">
                <option value="">跟随平台默认模型</option>
                <option v-for="m in detailModels" :key="m.model" :value="m.model">{{ m.displayName }}</option>
              </select>
            </div>
            <div class="field">
              <label>默认思考深度</label>
              <select v-model="editForm.thinking_default" class="select" :disabled="!detail.agent.canManage">
                <option value="off">off</option>
                <option value="minimal">minimal</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>智能体简介</label>
            <input v-model="editForm.description" class="input" :disabled="!detail.agent.canManage" />
          </div>

          <div class="field">
            <label>标签（逗号分隔）</label>
            <input v-model="editForm.tagsText" class="input" :disabled="!detail.agent.canManage" />
          </div>

          <div v-if="detail.agent.canManage" class="form-row-2">
            <div class="field">
              <label>矢量图标</label>
              <div class="picker-row">
                <button
                  v-for="ico in ICON_CHOICES"
                  :key="ico"
                  type="button"
                  class="picker-btn"
                  :class="{ active: editForm.avatar_icon === ico }"
                  @click="editForm.avatar_icon = ico"
                >
                  <SvgIcon :name="ico" :size="15" />
                </button>
              </div>
            </div>
            <div class="field">
              <label>主题配色</label>
              <div class="picker-row">
                <button
                  v-for="col in COLOR_CHOICES"
                  :key="col.key"
                  type="button"
                  class="color-dot-btn"
                  :class="{ active: editForm.avatar_color === col.key }"
                  :style="{ background: col.hex }"
                  @click="editForm.avatar_color = col.key"
                ></button>
              </div>
            </div>
          </div>
        </div>

        <!-- Tab 2: Workspace Persona Files -->
        <div v-if="detailTab === 'persona'" class="form-grid">
          <div v-if="detail.workspaceFiles?.length" class="ws-files-row">
            <span style="font-size: 12px; color: var(--text-muted);">工作区已检测规约文档：</span>
            <span v-for="f in detail.workspaceFiles" :key="f" class="badge">{{ f }}</span>
          </div>
          <div class="field">
            <label>SOUL.md（核心人设、能力边界与风格定义）</label>
            <textarea
              v-model="editForm.soul_content"
              class="textarea mono-area"
              style="min-height: 200px;"
              :disabled="!detail.agent.canManage"
            ></textarea>
          </div>
          <div class="field">
            <label>AGENTS.md（工作区协作指南与工程约束）</label>
            <textarea
              v-model="editForm.agents_md_content"
              class="textarea mono-area"
              style="min-height: 150px;"
              :disabled="!detail.agent.canManage"
            ></textarea>
          </div>
        </div>

        <!-- Tab 3: Visibility & Danger Zone -->
        <div v-if="detailTab === 'access'" class="form-grid">
          <div class="field">
            <label>模板共享策略</label>
            <select v-model="editForm.visibility" class="select" :disabled="!detail.agent.canManage">
              <option value="private">仅自己私有（不上模板广场）</option>
              <option value="public">{{ canReview ? '公开为广场模板（全平台可克隆，管理员直通）' : '申请公开为广场模板（需管理员审核通过后上架）' }}</option>
            </select>
            <div v-if="editForm.visibility === 'public' && !canReview && detail.agent.visibility !== 'public'" class="field-hint-amber" style="margin-top: 8px;">
              保存后将提交公开共享审核，管理员审批通过前保持私有状态不变。
            </div>
          </div>

          <div v-if="detail.agent.isLocked && !detail.agent.canManage" class="field-hint-amber">
            该智能体为平台初始化的专属内置主助手，包含平台核心能力介绍与工程安全规则，受系统保护不允许修改或删除；如需定制专属人设，可新建智能体或前往模板广场克隆。
          </div>

          <div v-if="detail.agent.canManage && detail.agent.canDelete" class="danger-box">
            <div>
              <strong>删除此智能体</strong>
              <p>
                删除后将从智能体路由列表中移除，并同时彻底清理该自建智能体的独立工作区目录与记忆文件（不可恢复）。
              </p>
            </div>
            <button
              class="btn btn-danger"
              :disabled="detail.agent.isDefault || submitting"
              @click="confirmDelete"
            >
              <SvgIcon name="trash" :size="14" />
              <span>删除智能体</span>
            </button>
          </div>
        </div>

        <div v-if="detail.agent.canManage" style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; border-top: 1px solid var(--border-subtle); padding-top: 14px;">
          <button class="btn" @click="detail = null">关闭</button>
          <button class="btn btn-primary" :disabled="submitting" @click="saveDetail">
            <SvgIcon name="save" :size="14" />
            <span>{{ submitting ? '保存中...' : '保存配置' }}</span>
          </button>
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

const emit = defineEmits<{ (e: 'chat-agent', agentId: string): void }>();

const ICON_CHOICES = ['bot', 'zap', 'sparkles', 'layers', 'gamepad', 'book-open', 'shield-check', 'award', 'code'];
const COLOR_CHOICES = [
  { key: 'indigo', label: '靛蓝', hex: '#6366f1' },
  { key: 'cyan', label: '青蓝', hex: '#06b6d4' },
  { key: 'green', label: '翠绿', hex: '#10b981' },
  { key: 'amber', label: '琥珀', hex: '#f59e0b' },
  { key: 'rose', label: '玫红', hex: '#f43f5e' },
];

const loading = ref(false);
const submitting = ref(false);
const actingId = ref('');
const items = ref<any[]>([]);
const stats = ref({ total: 0, mine: 0, system: 0, publicCount: 0, plazaCount: 0, studioCount: 0, featuredCount: 0, pendingReviewCount: 0 });
const models = ref<any[]>([]);
const defaultModel = ref('');
const templates = ref<any[]>([]);
const canCreate = ref(false);
const canReview = ref(false);
const allRoles = ref<any[]>([]);

const scope = ref<'mine' | 'plaza' | 'pending_review' | 'all'>('mine');
const keyword = ref('');
const page = ref(1);
const pageSize = ref(12);
const total = ref(0);
const totalPages = ref(1);

const rangeStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1));
const rangeEnd = computed(() => Math.min(total.value, page.value * pageSize.value));
const visiblePages = computed<(number | '...')[]>(() => {
  const tp = totalPages.value;
  const cur = page.value;
  if (tp <= 7) return Array.from({ length: tp }, (_, i) => i + 1);
  const out: (number | '...')[] = [1];
  if (cur > 3) out.push('...');
  for (let i = Math.max(2, cur - 1); i <= Math.min(tp - 1, cur + 1); i++) out.push(i);
  if (cur < tp - 2) out.push('...');
  out.push(tp);
  return out;
});

function switchScope(next: 'mine' | 'plaza' | 'pending_review' | 'all') {
  scope.value = next;
  page.value = 1;
  void load();
}

function onSearch() {
  page.value = 1;
  void load();
}

function goToPage(target: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, target));
  if (clamped === page.value) return;
  page.value = clamped;
  void load();
}

function onPageSizeChange() {
  page.value = 1;
  void load();
}

const showCreate = ref(false);
const selectedTemplateId = ref('');
const createForm = ref({
  id: '',
  name: '',
  model: '',
  thinking_default: 'medium',
  category: '通用助手',
  description: '',
  tagsText: '',
  visibility: 'private',
  allowed_role_ids: [] as string[],
  avatar_icon: 'bot',
  avatar_color: 'indigo',
  soul_content: '',
  agents_md_content: '',
});

const detail = ref<any>(null);
const detailTab = ref<'basic' | 'persona' | 'access'>('basic');
const editForm = ref({
  name: '',
  model: '',
  thinking_default: 'medium',
  category: '',
  description: '',
  tagsText: '',
  visibility: 'public',
  allowed_role_ids: [] as string[],
  avatar_icon: 'bot',
  avatar_color: 'indigo',
  soul_content: '',
  agents_md_content: '',
});

const detailModels = computed(() => (detail.value?.models?.length ? detail.value.models : models.value));

function visibilityLabel(v: string) {
  return v === 'public' ? '公开模板' : '仅自己私有';
}
function visibilityIcon(v: string) {
  return v === 'public' ? 'globe' : 'lock';
}
function visibilityBadgeClass(v: string) {
  return v === 'public' ? 'badge-green' : '';
}

async function load() {
  loading.value = true;
  try {
    const res = await api.listManagedAgents({
      scope: scope.value,
      keyword: keyword.value,
      page: String(page.value),
      page_size: String(pageSize.value),
    });
    items.value = res.items || [];
    total.value = typeof res.total === 'number' ? res.total : items.value.length;
    totalPages.value = typeof res.totalPages === 'number' ? Math.max(1, res.totalPages) : 1;
    if (typeof res.page === 'number') page.value = res.page;
    if (res.stats) stats.value = res.stats;
    models.value = res.models || [];
    defaultModel.value = res.defaultModel || '';
    templates.value = res.templates || [];
    canCreate.value = Boolean(res.canCreate);
    canReview.value = Boolean(res.canReview);
  } catch (err: any) {
    showToast(err?.message || '加载智能体列表失败', 'error');
  } finally {
    loading.value = false;
  }
}

async function loadRolesIfNeeded() {
  if (allRoles.value.length) return;
  try {
    const res = await api.listRoles();
    allRoles.value = res.items || [];
  } catch {
    allRoles.value = [];
  }
}

async function openCreateModal() {
  await loadRolesIfNeeded();
  selectedTemplateId.value = '';
  createForm.value = {
    id: '',
    name: '',
    model: defaultModel.value || '',
    thinking_default: 'medium',
    category: '通用助手',
    description: '',
    tagsText: '',
    visibility: 'private',
    allowed_role_ids: [],
    avatar_icon: 'bot',
    avatar_color: 'indigo',
    soul_content: '',
    agents_md_content: '',
  };
  showCreate.value = true;
}

function applyTemplate(tpl: any) {
  selectedTemplateId.value = tpl.id;
  createForm.value.name = tpl.name;
  createForm.value.category = tpl.category;
  createForm.value.description = tpl.description;
  createForm.value.tagsText = (tpl.tags || []).join(', ');
  createForm.value.avatar_icon = tpl.avatarIcon || 'bot';
  createForm.value.avatar_color = tpl.avatarColor || 'indigo';
  createForm.value.thinking_default = tpl.thinkingDefault || 'medium';
  createForm.value.soul_content = tpl.soulTemplate || '';
  createForm.value.agents_md_content = tpl.agentsTemplate || '';
}

async function submitCreate() {
  if (!createForm.value.name.trim()) {
    showToast('请填写智能体名称', 'error');
    return;
  }
  submitting.value = true;
  try {
    const res = await api.createManagedAgent({
      id: createForm.value.id.trim() || undefined,
      name: createForm.value.name.trim(),
      model: createForm.value.model,
      thinking_default: createForm.value.thinking_default,
      category: createForm.value.category.trim(),
      description: createForm.value.description.trim(),
      tags: createForm.value.tagsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      visibility: createForm.value.visibility,
      allowed_role_ids: createForm.value.allowed_role_ids,
      avatar_icon: createForm.value.avatar_icon,
      avatar_color: createForm.value.avatar_color,
      soul_content: createForm.value.soul_content,
      agents_md_content: createForm.value.agents_md_content,
    });
    showCreate.value = false;
    if (res?.pendingReviewSubmitted) {
      showToast(`智能体「${res?.agent?.name || createForm.value.name}」已创建，公开共享申请已提交管理员审核`, 'info');
    } else {
      showToast(`智能体「${res?.agent?.name || createForm.value.name}」已创建并写入独立工作区`, 'success');
    }
    await load();
  } catch (err: any) {
    showToast(err?.message || '创建失败', 'error');
  } finally {
    submitting.value = false;
  }
}

async function openDetailModal(agentId: string) {
  await loadRolesIfNeeded();
  try {
    const res = await api.getManagedAgent(agentId);
    detail.value = res;
    detailTab.value = 'basic';
    const ag = res.agent;
    editForm.value = {
      name: ag.name || '',
      model: ag.model || '',
      thinking_default: ag.thinkingDefault || 'medium',
      category: ag.category || '',
      description: ag.description || '',
      tagsText: (ag.tags || []).join(', '),
      visibility: ag.visibility === 'public' ? 'public' : 'private',
      allowed_role_ids: Array.isArray(ag.allowedRoleIds) ? [...ag.allowedRoleIds] : [],
      avatar_icon: ag.avatarIcon || 'bot',
      avatar_color: ag.avatarColor || 'indigo',
      soul_content: res.soulContent || '',
      agents_md_content: res.agentsMdContent || '',
    };
  } catch (err: any) {
    showToast(err?.message || '读取智能体配置失败', 'error');
  }
}

async function saveDetail() {
  if (!detail.value) return;
  submitting.value = true;
  try {
    const res = await api.updateManagedAgent(detail.value.agent.id, {
      name: editForm.value.name.trim(),
      model: editForm.value.model,
      thinking_default: editForm.value.thinking_default,
      category: editForm.value.category.trim(),
      description: editForm.value.description.trim(),
      tags: editForm.value.tagsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      visibility: editForm.value.visibility,
      allowed_role_ids: editForm.value.allowed_role_ids,
      avatar_icon: editForm.value.avatar_icon,
      avatar_color: editForm.value.avatar_color,
      soul_content: editForm.value.soul_content,
      agents_md_content: editForm.value.agents_md_content,
    });
    if (res?.pendingReviewSubmitted) {
      showToast('配置已保存，公开共享申请已提交管理员审核（通过前保持原可见范围）', 'info');
    } else {
      showToast('智能体配置与人设已保存生效', 'success');
    }
    await openDetailModal(detail.value.agent.id);
    await load();
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'error');
  } finally {
    submitting.value = false;
  }
}

async function confirmDelete() {
  if (!detail.value) return;
  const ag = detail.value.agent;
  if (!confirm(`确定删除智能体「${ag.name}」(${ag.id})？\n将同步彻底清理其独立工作区与记忆目录，且不可恢复。`)) return;
  submitting.value = true;
  try {
    await api.deleteManagedAgent(ag.id);
    showToast(`智能体「${ag.name}」及独立工作区已彻底删除`, 'success');
    detail.value = null;
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  } finally {
    submitting.value = false;
  }
}

async function handleCloneTemplate(ag: any) {
  const customName = window.prompt(`基于模板「${ag.name}」创建您的独立智能体（将自动排除原记忆，仅复制人设与规则）。\n请输入新智能体名称：`, ag.name);
  if (customName === null) return;
  actingId.value = ag.id;
  try {
    const res = await api.cloneManagedAgent(ag.id, customName.trim() || ag.name);
    const created = res?.agent;
    showToast(`已成功克隆为您的专属智能体「${created?.name || ag.name}」（独立工作区，零记忆串扰）`, 'success');
    scope.value = 'mine';
    await load();
    if (created?.id && window.confirm(`「${created.name}」已就绪，是否立即进入 AI 智造工坊开始对话？`)) {
      emit('chat-agent', created.id);
    }
  } catch (err: any) {
    showToast(err?.message || '克隆智能体模板失败', 'error');
  } finally {
    actingId.value = '';
  }
}

async function handleReview(ag: any, decision: 'approve' | 'reject' | 'takedown') {
  let note = '';
  if (decision === 'reject') {
    const input = window.prompt(`请输入驳回「${ag.name}」公开共享申请的原因（选填）：`, '');
    if (input === null) return;
    note = input.trim();
  } else if (decision === 'takedown') {
    const input = window.prompt(`确定将「${ag.name}」下架并收回私有？可填写下架说明（选填）：`, '');
    if (input === null) return;
    note = input.trim();
  }
  actingId.value = ag.id;
  try {
    await api.reviewManagedAgent(ag.id, decision, note);
    const msg =
      decision === 'approve'
        ? `已审核通过，「${ag.name}」现已上架公开广场`
        : decision === 'reject'
          ? `已驳回「${ag.name}」的公开共享申请`
          : `已将「${ag.name}」下架并转回私有`;
    showToast(msg, 'success');
    await load();
  } catch (err: any) {
    showToast(err?.message || '审核操作失败', 'error');
  } finally {
    actingId.value = '';
  }
}

async function handleToggleFeatured(ag: any) {
  actingId.value = ag.id;
  try {
    const res = await api.setAgentFeatured(ag.id, !ag.isFeatured);
    showToast(res.featured ? `已将「${ag.name}」设为官方推荐（将默认出现在全员工坊）` : `已取消「${ag.name}」的官方推荐`, 'success');
    await load();
  } catch (err: any) {
    showToast(err?.message || '设置官方推荐失败', 'error');
  } finally {
    actingId.value = '';
  }
}

function chatFromDetail() {
  if (!detail.value) return;
  const ag = detail.value.agent;
  if (!ag.canRun) {
    detail.value = null;
    void handleCloneTemplate(ag);
    return;
  }
  detail.value = null;
  emit('chat-agent', ag.id);
}

onMounted(load);
</script>

<style scoped>
.agents-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100dvh - 102px);
  min-height: 520px;
  overflow: hidden;
}
.top-bar, .filter-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.top-bar, .stat-strip { flex-shrink: 0; }
.agents-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.agents-list-card .filter-bar,
.agents-list-card .pagination-bar {
  flex-shrink: 0;
}
.agents-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}
@media (max-width: 900px) {
  .agents-page {
    height: auto;
    min-height: 0;
    overflow: visible;
  }
  .agents-list-card {
    overflow: visible;
  }
  .agents-scroll-body {
    overflow: visible;
  }
}
.stat-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 12px; }
.stat-card { padding: 16px 18px; cursor: pointer; transition: transform 0.16s ease, border-color 0.16s ease; }
.stat-card:hover { transform: translateY(-2px); border-color: var(--border-strong); }
.pending-count-pill { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: #f59e0b; color: #0b1020; font-size: 11px; font-weight: 800; margin-left: 4px; }
.badge-rose { background: rgba(244, 63, 94, 0.14); color: #fb7185; border-color: rgba(244, 63, 94, 0.35); }
.review-note-bar { padding: 7px 10px; border-radius: 8px; background: rgba(244, 63, 94, 0.08); border: 1px solid rgba(244, 63, 94, 0.25); color: #fda4af; font-size: 12px; line-height: 1.5; }
.gov-actions-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 8px; border-top: 1px dashed var(--border-subtle); }
.btn-featured-active { border-color: rgba(245, 158, 11, 0.55); background: rgba(245, 158, 11, 0.15); color: #fbbf24; }
.btn-pinned { border-color: rgba(52, 211, 153, 0.5); background: rgba(16, 185, 129, 0.14); color: #34d399; }
.studio-auto-pill { padding: 4px 8px; border-radius: 7px; font-size: 11px; font-weight: 600; color: #34d399; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(52, 211, 153, 0.28); }
.field-hint-amber { margin-top: 6px; padding: 8px 10px; border-radius: 8px; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); color: #fbbf24; font-size: 12px; line-height: 1.5; }
.pagination-bar { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border-subtle); display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.pagination-info { display: flex; align-items: center; gap: 12px; font-size: 12.5px; color: var(--text-muted); }
.page-size-picker { display: inline-flex; align-items: center; gap: 6px; }
.page-size-select { width: auto; min-width: 78px; height: 30px; padding: 0 8px; font-size: 12px; }
.pagination-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.page-num-btn { min-width: 30px; justify-content: center; }
.page-ellipsis { padding: 0 4px; color: var(--text-muted); font-size: 12px; }
.stat-top { display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; color: var(--text-secondary); font-weight: 600; }
.stat-num { font-size: 28px; font-weight: 800; margin-top: 8px; }
.agent-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; margin-top: 16px; }
.agent-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border-radius: 15px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  transition: transform 0.18s ease, border-color 0.18s ease;
}
.agent-card:hover { transform: translateY(-2px); border-color: var(--border-strong); }
.agent-head { display: flex; align-items: center; gap: 12px; }
.agent-emblem { width: 46px; height: 46px; border-radius: 13px; }
.agent-title-box { min-width: 0; flex: 1; }
.agent-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agent-name-row h3 { margin: 0; font-size: 16px; }
.agent-id-line { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 11.5px; color: var(--text-muted); }
.agent-desc { margin: 0; font-size: 12.5px; color: var(--text-secondary); line-height: 1.6; flex: 1; }
.agent-badges { display: flex; flex-wrap: wrap; gap: 6px; }
.agent-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.tag-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(99, 102, 241, 0.12);
  color: #a5b4fc;
}
[data-theme='light'] .tag-pill { color: #4f46e5; }
.agent-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  border-top: 1px solid var(--border-subtle);
  padding-top: 12px;
}
.owner-text { font-size: 11.5px; color: var(--text-muted); }
.agent-actions { display: flex; gap: 6px; }

.template-strip {
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  margin-bottom: 16px;
}
.template-label { font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 8px; }
.template-list { display: flex; flex-wrap: wrap; gap: 8px; }
.template-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}
.template-chip:hover { border-color: var(--border-strong); background: var(--bg-hover); }
.template-chip.active { background: var(--brand-grad); color: #fff; border-color: transparent; }

.picker-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.picker-btn {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.picker-btn.active { background: var(--brand-grad); color: #fff; border-color: transparent; }
.color-dot-btn {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
}
.color-dot-btn.active { border-color: #ffffff; box-shadow: 0 0 0 2px var(--brand-1); }

.role-check-wrap { display: flex; flex-wrap: wrap; gap: 8px; }
.role-check-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 9px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  cursor: pointer;
}
.mono-area { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
.ws-files-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.danger-box {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 16px;
  border-radius: 12px;
  background: rgba(244, 63, 94, 0.08);
  border: 1px solid rgba(244, 63, 94, 0.32);
}
.danger-box p { margin: 4px 0 0; font-size: 12px; color: var(--text-secondary); }
.prune-check { display: inline-flex; align-items: center; gap: 6px; margin-top: 8px; font-size: 12px; color: #fda4af; cursor: pointer; }
</style>
