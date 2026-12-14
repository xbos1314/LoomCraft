<template>
  <div class="projects-page">
    <div class="card card-pad top-bar">
      <div>
        <h2 style="margin: 0 0 4px;">项目管理中心</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">统一管理小程序、小游戏、数据大屏、交互式演讲 PPT、3D 展厅与动态宣传视频六大工坊：创建、静态门禁、构建、审核发布与版本回滚</p>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <button class="btn btn-primary" @click="openCreate('miniapp')">
          <SvgIcon name="layers" :size="14" />
          <span>新建小程序</span>
        </button>
        <button class="btn btn-game" @click="openCreate('minigame')">
          <SvgIcon name="gamepad" :size="14" />
          <span>新建小游戏</span>
        </button>
        <button class="btn btn-success" @click="openCreate('dashboard')">
          <SvgIcon name="monitor" :size="14" />
          <span>新建数据大屏</span>
        </button>
        <button class="btn" @click="openCreate('slides')">
          <SvgIcon name="presentation" :size="14" />
          <span>新建演讲 PPT</span>
        </button>
        <button class="btn" @click="openCreate('scene3d')">
          <SvgIcon name="box" :size="14" />
          <span>新建 3D 展厅</span>
        </button>
        <button class="btn" @click="openCreate('promo')">
          <SvgIcon name="film" :size="14" />
          <span>新建宣传视频</span>
        </button>
      </div>
    </div>

    <div class="card card-pad projects-list-card">
      <div class="filter-bar">
        <div class="tabs filter-tabs">
          <button class="tab-btn" :class="{ active: activeTab === 'all' }" @click="selectTab('all')">
            <SvgIcon name="app-grid" :size="14" />
            <span>全部项目</span>
          </button>
          <button class="tab-btn" :class="{ active: activeTab === 'miniapp' }" @click="selectTab('miniapp')">
            <SvgIcon name="layers" :size="14" />
            <span>AI 小程序</span>
          </button>
          <button class="tab-btn" :class="{ active: activeTab === 'minigame' }" @click="selectTab('minigame')">
            <SvgIcon name="gamepad" :size="14" />
            <span>AI 小游戏</span>
          </button>
          <button class="tab-btn" :class="{ active: activeTab === 'dashboard' }" @click="selectTab('dashboard')">
            <SvgIcon name="monitor" :size="14" />
            <span>数据大屏</span>
          </button>
          <button class="tab-btn" :class="{ active: activeTab === 'slides' }" @click="selectTab('slides')">
            <SvgIcon name="presentation" :size="14" />
            <span>演讲 PPT</span>
          </button>
          <button class="tab-btn" :class="{ active: activeTab === 'scene3d' }" @click="selectTab('scene3d')">
            <SvgIcon name="box" :size="14" />
            <span>3D 展厅</span>
          </button>
          <button class="tab-btn" :class="{ active: activeTab === 'promo' }" @click="selectTab('promo')">
            <SvgIcon name="film" :size="14" />
            <span>宣传视频</span>
          </button>
          <button v-if="canReview" class="tab-btn" :class="{ active: activeTab === 'pending_review' }" @click="selectTab('pending_review')">
            <SvgIcon name="check-circle" :size="14" />
            <span>待审发布队列</span>
          </button>
        </div>
        <div class="filter-search">
          <div class="search-box">
            <SvgIcon name="search" :size="14" class="search-ico" />
            <input v-model="keyword" class="input filter-search-input" placeholder="搜索名称 / AppID / 标签..." @keyup.enter="handleSearch" />
          </div>
          <button class="btn" :disabled="loading" @click="handleSearch">搜索</button>
        </div>
      </div>

      <div class="table-wrap" style="margin-top: 14px;">
        <table class="data-table projects-table">
          <thead>
            <tr>
              <th>项目名称 / ID</th>
              <th>形态</th>
              <th>开发态</th>
              <th>发布状态 / 版本</th>
              <th>访问策略</th>
              <th>作者 / 浏览</th>
              <th style="text-align: right;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading && !items.length">
              <td colspan="7" class="empty-cell">正在加载项目数据...</td>
            </tr>
            <tr v-else-if="!items.length">
              <td colspan="7" class="empty-cell">暂无符合条件的项目数据</td>
            </tr>
            <tr v-for="p in items" :key="p.appId">
              <td class="proj-name-cell">
                <div class="proj-name-title" :title="p.name">{{ p.name }}</div>
                <div class="proj-name-sub" :title="`${p.appId} · ${p.category || '未分类'}`">{{ p.appId }} · {{ p.category || '未分类' }}</div>
              </td>
              <td class="cell-nowrap">
                <span class="badge" :class="kindBadgeClass(p.kind)">
                  <SvgIcon :name="getProjectKindMeta(p.kind).icon" :size="11" />
                  <span>{{ getProjectKindMeta(p.kind).shortLabel }}</span>
                </span>
              </td>
              <td class="cell-nowrap">
                <span class="badge" :class="p.status === 'ready' ? 'badge-green' : p.status === 'failed' ? 'badge-rose' : 'badge-amber'">
                  {{ p.status }}
                </span>
              </td>
              <td class="cell-nowrap">
                <div class="badge-row">
                  <span class="badge" :class="publishClass(p.publishStatus)">{{ publishText(p.publishStatus) }}</span>
                  <span v-if="p.publishedVersion" class="badge">v{{ p.publishedVersion }}</span>
                </div>
              </td>
              <td class="cell-nowrap">
                <div class="badge-row">
                  <span class="badge">
                    <SvgIcon :name="visibilityIcon(p.visibility)" :size="11" />
                    <span>{{ visibilityText(p.visibility) }}</span>
                  </span>
                  <span v-if="p.aclCount" style="font-size: 11.5px; color: var(--text-muted); white-space: nowrap;">{{ p.aclCount }} 条授权</span>
                </div>
              </td>
              <td class="cell-nowrap">
                <div class="proj-owner-name">{{ p.ownerName }}</div>
                <div class="inline-stat" style="font-size: 11.5px; color: var(--text-muted);">
                  <SvgIcon name="eye" :size="11" />
                  <span>{{ p.viewCount }} 次</span>
                </div>
              </td>
              <td class="cell-nowrap" style="text-align: right;">
                <div class="proj-actions">
                  <button
                    v-if="canEditProject(p)"
                    class="btn btn-sm btn-success"
                    @click="openReviseModal(p)"
                  >
                    <SvgIcon name="sparkles" :size="12" />
                    <span>优化 / 完善</span>
                  </button>
                  <button class="btn btn-sm btn-primary" @click="openDetail(p.appId)">
                    <SvgIcon name="settings" :size="12" />
                    <span>{{ canManageProject(p) ? '管理 / 发布' : '查看' }}</span>
                  </button>
                  <button v-if="p.publishStatus === 'published'" class="btn btn-sm" @click="qrProject = p" title="生成离线扫码二维码">
                    <SvgIcon name="qr-code" :size="12" />
                    <span>扫码</span>
                  </button>
                  <a v-if="p.publishStatus === 'published'" class="btn btn-sm" :href="appendAuthTokenToUrl(p.publicUrl)" target="_blank">
                    <SvgIcon name="external" :size="12" />
                    <span>访问</span>
                  </a>
                  <a v-else class="btn btn-sm" :href="appendAuthTokenToUrl(p.previewUrl)" target="_blank">
                    <SvgIcon name="eye" :size="12" />
                    <span>预览</span>
                  </a>
                  <button
                    v-if="canDeleteProject(p)"
                    class="btn btn-sm btn-danger btn-icon"
                    :disabled="deletingAppId === p.appId"
                    title="删除项目"
                    @click="removeProjectItem(p)"
                  >
                    <SvgIcon name="trash" :size="12" />
                  </button>
                </div>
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

    <!-- Create Modal -->
    <div v-if="showCreate" class="modal-mask" @click.self="showCreate = false">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon :name="getProjectKindMeta(createForm.kind).icon" :size="18" />
            <span>新建 {{ getProjectKindMeta(createForm.kind).aiLabel }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showCreate = false"><SvgIcon name="x" :size="14" /></button>
        </div>
        <div class="form-grid">
          <div class="form-row-2">
            <div class="field">
              <label>项目形态</label>
              <select v-model="createForm.kind" class="select" @change="onCreateKindChange">
                <option value="miniapp">AI 小程序（全栈工具 / 业务应用）</option>
                <option value="minigame">AI 小游戏（Canvas / LoomGame SDK）</option>
                <option value="dashboard">可视化大屏（Vue 3 + ECharts + DataV 基座）</option>
                <option value="slides">交互式演讲 PPT（动态图表 + .pptx 导出 + 手机遥控器）</option>
                <option value="scene3d">3D 交互展厅 / 数字孪生（Three.js WebGL + 热点定位 + 拆解视图）</option>
                <option value="promo">动态宣传视频 / 海报（1080p MP4 视频 + 9:16 竖屏高清海报导出）</option>
              </select>
            </div>
            <div class="field">
              <label>创建方式</label>
              <select v-model="createForm.mode" class="select" @change="onCreateModeChange">
                <option value="ai">派发 AI 智能体全栈定制生成</option>
                <option value="template">极速模板立即创建（秒级可预览发布）</option>
              </select>
            </div>
          </div>

          <!-- AI Agent & Model Selection + Live Session Status (Required in AI mode) -->
          <template v-if="createForm.mode === 'ai'">
            <div class="form-row-2">
              <div class="field">
                <div class="create-label-row">
                  <label>选择执行智能体 <span class="req-star">*</span></label>
                  <span
                    v-if="createForm.agent_id"
                    class="badge"
                    :class="isCreateAgentBusy ? 'badge-amber' : 'badge-green'"
                  >
                    <SvgIcon :name="isCreateAgentBusy ? 'activity' : 'check-circle'" :size="11" />
                    <span>{{ isCreateAgentBusy ? `工作中：${createBusyLabel}` : '会话空闲' }}</span>
                  </span>
                </div>
                <select
                  v-model="createForm.agent_id"
                  class="select"
                  :disabled="loadingCreateAgents || creating"
                  @change="onCreateAgentChange"
                >
                  <option value="" disabled>{{ loadingCreateAgents ? '正在加载可用智能体...' : '请选择智能体' }}</option>
                  <option v-for="a in availableAgents" :key="a.id" :value="a.id">
                    {{ a.name }} ({{ a.id }})
                  </option>
                </select>
                <div v-if="!loadingCreateAgents && !availableAgents.length" class="create-field-hint err">
                  当前账号暂无专属智能体，请刷新页面或前往「智能体编排」从模板广场克隆创建。
                </div>
              </div>
              <div class="field">
                <label>选择执行模型 <span class="req-star">*</span></label>
                <select
                  v-model="createForm.model"
                  class="select"
                  :disabled="!createForm.agent_id || loadingCreateModels || creating"
                >
                  <option value="" disabled>
                    {{ loadingCreateModels ? '正在加载可用模型...' : (createModels.length ? '请选择模型' : '当前智能体暂无可用模型') }}
                  </option>
                  <option v-for="m in createModels" :key="m.model" :value="m.model">
                    {{ m.label || m.model }}
                  </option>
                </select>
                <div v-if="!loadingCreateModels && createForm.agent_id && !createModels.length" class="create-field-hint err">
                  当前角色无可用模型，请切换智能体或联系管理员在角色管理中授权。
                </div>
              </div>
            </div>

            <div class="field">
              <div class="create-label-row">
                <label>执行会话 <span class="req-star">*</span></label>
                <span v-if="createForm.session_id === '__new__'" class="badge badge-cyan">全新上下文</span>
              </div>
              <select
                v-model="createForm.session_id"
                class="select"
                :disabled="loadingCreateSessions || creating"
                @change="onCreateSessionChange"
              >
                <option value="__new__">＋ 新会话（默认，独立上下文）</option>
                <option v-for="s in createSessions" :key="s.id" :value="s.id">
                  {{ s.title || '未命名会话' }} · {{ s.message_count }} 条{{ s.busy ? ' · 处理中' : '' }}
                </option>
              </select>
              <div class="create-field-hint">
                选「新会话」让该项目从零上下文开始；选已有会话则复用它的历史与记忆。
              </div>
            </div>

            <div v-if="isCreateAgentBusy" class="create-busy-alert">
              <SvgIcon name="alert-triangle" :size="16" />
              <div>
                <strong>所选会话正在工作中，暂不可提交创作</strong>
                <p>
                  该会话正在执行「{{ createBusyLabel }}」。为避免冲突或打断进行中的任务，请等待其完成、换一个空闲会话，或改选「新会话」后提交。
                </p>
              </div>
            </div>
          </template>
          <div class="form-row-2">
            <div class="field">
              <label>项目名称 *</label>
              <input
                v-model="createForm.name"
                class="input"
                :placeholder="createNamePlaceholder"
              />
            </div>
            <div class="field">
              <label>分类</label>
              <input
                v-model="createForm.category"
                class="input"
                :placeholder="createCategoryPlaceholder"
              />
            </div>
          </div>
          <div class="field">
            <label>{{ createPromptLabel }}</label>
            <textarea
              v-model="createForm.prompt"
              class="textarea"
              :placeholder="getProjectKindMeta(createForm.kind).defaultPromptPlaceholder"
            ></textarea>
          </div>
          <div v-if="createForm.kind === 'dashboard'" class="field">
            <label>数据源导入（支持上传 Excel / CSV 文件，或直接粘贴 CSV / 表格文本）</label>
            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;">
              <label class="btn btn-sm" style="cursor: pointer;">
                <SvgIcon name="upload" :size="13" />
                <span>选择 Excel / CSV 文件</span>
                <input type="file" accept=".xlsx,.xls,.csv,.tsv,.json,.txt" style="display: none;" @change="onCreateDatasetFile" />
              </label>
              <span v-if="createForm.dataset_file_name" class="badge badge-green">
                已选择：{{ createForm.dataset_file_name }}
              </span>
              <button v-if="createForm.dataset_file_name" type="button" class="btn btn-sm" @click="clearCreateDatasetFile">清除文件</button>
            </div>
            <textarea
              v-model="createForm.dataset_text"
              class="textarea"
              style="min-height: 76px; font-family: ui-monospace, monospace; font-size: 12px;"
              placeholder="可选：直接粘贴 CSV、Markdown 表格或文本数据（如：区域,销售额,增长率）..."
            ></textarea>
          </div>
          <div class="form-row-2">
            <div class="field">
              <label>初始访问策略</label>
              <select v-model="createForm.visibility" class="select">
                <option value="private">私有（仅自己与管理员）</option>
                <option value="authorized">角色 / 成员授权访问</option>
                <option value="public">公开访问（上线至广场）</option>
                <option value="passcode">访问口令解锁</option>
              </select>
            </div>
            <div class="field">
              <label>模板引擎</label>
              <select v-model="createForm.template_name" class="select">
                <option v-if="createForm.kind === 'minigame'" value="canvas-2d">HTML5 Canvas 2D + LoomGame SDK</option>
                <option v-if="createForm.kind === 'minigame'" value="phaser-2d">Phaser 2D 物理引擎</option>
                <option v-if="createForm.kind === 'dashboard'" value="datav-pro">LoomDataV Pro (Vue 3 + Apache ECharts 5)</option>
                <option v-if="createForm.kind === 'slides'" value="slides-pro">LoomSlides Pro (Vue 3 + ECharts + PptxGenJS + 手机遥控器)</option>
                <option v-if="createForm.kind === 'scene3d'" value="three-studio">Loom3D Studio (Vue 3 + Three.js WebGL + OrbitControls)</option>
                <option v-if="createForm.kind === 'promo'" value="promo-studio">LoomPromo Studio (16:9 动态视频 + 9:16 竖屏海报 + MP4/PNG 渲染)</option>
                <option v-if="createForm.kind === 'miniapp'" value="base">Vue 3 + Node Worker + SQLite</option>
              </select>
            </div>
          </div>
          <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 6px;">
            <button class="btn" :disabled="creating" @click="showCreate = false">取消</button>
            <button
              class="btn btn-primary"
              :disabled="creating || (createForm.mode === 'ai' && (loadingCreateAgents || loadingCreateModels || !createForm.agent_id || !createForm.model || isCreateAgentBusy))"
              @click="submitCreate"
            >
              <SvgIcon :name="createForm.mode === 'ai' ? 'rocket' : 'plus'" :size="14" />
              <span>{{ creating ? (createForm.mode === 'ai' ? '校验并派发中...' : '创建中...') : (createForm.mode === 'ai' ? '提交并进入智造工坊' : '立即创建') }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Detail & Publish & ACL Modal -->
    <div v-if="detail" class="modal-mask" @click.self="detail = null">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <span class="badge" :class="kindBadgeClass(detail.project.kind)">
              <SvgIcon :name="getProjectKindMeta(detail.project.kind).icon" :size="12" />
              <span>{{ getProjectKindMeta(detail.project.kind).shortLabel }}</span>
            </span>
            <h3 class="modal-title">{{ detail.project.name }}</h3>
            <span class="badge" :class="publishClass(detail.project.publishStatus)">
              {{ publishText(detail.project.publishStatus) }} · v{{ detail.project.publishedVersion || 0 }}
            </span>
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <button
              v-if="canEditProject(detail.project)"
              class="btn btn-sm btn-success"
              @click="openReviseFromDetail"
            >
              <SvgIcon name="sparkles" :size="13" />
              <span>优化 / 完善</span>
            </button>
            <a class="btn btn-sm" :href="appendAuthTokenToUrl(detail.project.previewUrl)" target="_blank">
              <SvgIcon name="eye" :size="13" />
              <span>草稿预览</span>
            </a>
            <button v-if="detail.project.publishStatus === 'published'" class="btn btn-sm" @click="qrProject = detail.project">
              <SvgIcon name="qr-code" :size="13" />
              <span>扫码分享</span>
            </button>
            <a v-if="detail.project.publishStatus === 'published'" class="btn btn-sm btn-success" :href="appendAuthTokenToUrl(detail.project.publicUrl)" target="_blank">
              <SvgIcon name="external" :size="13" />
              <span>正式版访问</span>
            </a>
            <button class="btn btn-sm btn-icon" @click="detail = null"><SvgIcon name="x" :size="14" /></button>
          </div>
        </div>

        <div class="tabs">
          <button class="tab-btn" :class="{ active: detailTab === 'publish' }" @click="detailTab = 'publish'">
            <SvgIcon name="rocket" :size="14" />
            <span>发布与版本回滚</span>
          </button>
          <button
            v-if="canManageProject(detail.project)"
            class="tab-btn"
            :class="{ active: detailTab === 'acl' }"
            @click="detailTab = 'acl'"
          >
            <SvgIcon name="shield-check" :size="14" />
            <span>访问授权</span>
          </button>
          <button
            v-if="canManageProject(detail.project) || canReview"
            class="tab-btn"
            :class="{ active: detailTab === 'files' }"
            @click="detailTab = 'files'; loadProjectFiles()"
          >
            <SvgIcon name="code" :size="14" />
            <span>{{ canManageProject(detail.project) ? '在线源码与构建' : '源码只读（审核）' }}</span>
          </button>
          <button
            v-if="canManageProject(detail.project)"
            class="tab-btn"
            :class="{ active: detailTab === 'meta' }"
            @click="detailTab = 'meta'"
          >
            <SvgIcon name="settings" :size="14" />
            <span>基础信息</span>
          </button>
          <button v-if="detail.project.kind === 'minigame'" class="tab-btn" :class="{ active: detailTab === 'leaderboard' }" @click="detailTab = 'leaderboard'">
            <SvgIcon name="trophy" :size="14" />
            <span>小游戏排行榜</span>
          </button>
          <button v-if="detail.project.kind === 'promo'" class="tab-btn" :class="{ active: detailTab === 'renders' }" @click="detailTab = 'renders'; loadPromoRenders()">
            <SvgIcon name="film" :size="14" />
            <span>渲染成品管理</span>
          </button>
        </div>

        <!-- Tab 1: Publish & Releases -->
        <div v-if="detailTab === 'publish'" class="form-grid">
          <div v-if="!canManageProject(detail.project)" class="card card-pad" style="background: var(--bg-elevated);">
            <h4 style="margin: 0 0 8px;">只读查看</h4>
            <p style="margin: 0; font-size: 12.5px; color: var(--text-muted);">
              作品归创建者所有，授权只开放「访问」。发布、回滚与授权配置仅创建者（或管理员）可操作。
            </p>
          </div>
          <div v-if="canManageProject(detail.project)" class="card card-pad" style="background: var(--bg-elevated);">
            <h4 style="margin: 0 0 12px;">发起新版本发布</h4>
            <div class="form-row-2">
              <div class="field">
                <label>版本更新说明</label>
                <input v-model="publishForm.changelog" class="input" placeholder="如：优化游戏手感，新增实时排行榜" />
              </div>
              <div class="field">
                <label>发布后访问策略</label>
                <select v-model="publishForm.visibility" class="select">
                  <option value="public">公开访问（需审核通过后生效，收录至广场）</option>
                  <option value="authorized">授权访问（仅名单内的账号可见）</option>
                  <option value="private">私有（仅自己与管理员）</option>
                  <option value="passcode">口令访问（需审核通过后生效）</option>
                </select>
                <div
                  v-if="(publishForm.visibility === 'public' || publishForm.visibility === 'passcode') && !canDirectPublish"
                  style="font-size: 11.5px; color: var(--warning-text, #b45309); margin-top: 6px;"
                >
                  放开可见性需要审核：提交后作品保持原可见性，审核通过才切换。
                </div>
              </div>
            </div>
            <div v-if="publishForm.visibility === 'passcode'" class="field" style="margin-top: 10px;">
              <label>设置访问口令</label>
              <input v-model="publishForm.passcode" class="input" placeholder="输入访问口令，如 2026loom" />
            </div>
            <div style="display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap;">
              <button class="btn btn-primary" @click="doPublish(true)" v-if="canDirectPublish">
                <SvgIcon name="rocket" :size="14" />
                <span>固化快照并直接发布上线</span>
              </button>
              <button class="btn" @click="doPublish(false)">
                <SvgIcon name="upload" :size="14" />
                <span>提交发布审核</span>
              </button>
              <button v-if="detail.project.publishStatus === 'pending_review' && canReview" class="btn btn-success" @click="doReview('approve')">
                <SvgIcon name="check" :size="14" />
                <span>审核通过并上线</span>
              </button>
              <button v-if="detail.project.publishStatus === 'pending_review' && canReview" class="btn btn-danger" @click="doReview('reject')">
                <SvgIcon name="x" :size="14" />
                <span>驳回审核</span>
              </button>
              <button
                v-if="detail.project.publishStatus === 'published' && (canManageProject(detail.project) || canReview)"
                class="btn btn-danger"
                @click="doUnpublish"
              >
                <SvgIcon name="pause" :size="14" />
                <span>下架项目</span>
              </button>
            </div>
          </div>

          <div>
            <h4 style="margin: 0 0 10px;">历史发布快照（支持秒级回滚）</h4>
            <div v-if="!detail.releases.length" style="color: var(--text-muted); font-size: 13px;">尚无发布记录</div>
            <div class="table-wrap" v-else>
              <table class="data-table">
                <thead>
                  <tr><th>版本</th><th>状态</th><th>更新说明</th><th>时间</th><th style="text-align: right;">操作</th></tr>
                </thead>
                <tbody>
                  <tr v-for="rel in detail.releases" :key="rel.id">
                    <td><strong>v{{ rel.version }}</strong></td>
                    <td><span class="badge" :class="rel.status === 'approved' ? 'badge-green' : rel.status === 'rejected' ? 'badge-rose' : 'badge-amber'">{{ rel.status }}</span></td>
                    <td>{{ rel.changelog }}</td>
                    <td>{{ new Date(rel.createdAt).toLocaleString('zh-CN') }}</td>
                    <td style="text-align: right;">
                      <button
                        v-if="rel.version !== detail.project.publishedVersion && canManageProject(detail.project)"
                        class="btn btn-sm"
                        @click="doRollback(rel.version)"
                      >
                        <SvgIcon name="rotate-ccw" :size="12" />
                        <span>回滚至此版本</span>
                      </button>
                      <span v-else class="badge badge-green">当前线上</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- Tab 2: 访问授权（作者点名授权；按角色批量仅管理员） -->
        <div v-if="detailTab === 'acl'" class="form-grid">
          <div v-if="!canManageProject(detail.project)" class="card card-pad" style="background: var(--bg-elevated);">
            <h4 style="margin: 0 0 8px;">无权配置授权</h4>
            <p style="margin: 0; font-size: 12.5px; color: var(--text-muted);">
              访问策略与授权名单仅作品创建者（或管理员）可修改。
            </p>
          </div>

          <template v-else>
            <div class="form-row-2">
              <div class="field">
                <label>当前可见性策略</label>
                <select v-model="aclForm.visibility" class="select">
                  <option value="public" :disabled="!canBatchGrantByRole">公开访问（需审核通过后生效）</option>
                  <option value="authorized">授权访问（仅名单内的账号可见）</option>
                  <option value="private">私有（仅创建者与管理员可见）</option>
                  <option value="passcode" :disabled="!canBatchGrantByRole">口令访问（需审核通过后生效）</option>
                </select>
                <div
                  v-if="(aclForm.visibility === 'public' || aclForm.visibility === 'passcode') && !canBatchGrantByRole"
                  style="font-size: 11.5px; color: var(--warning-text, #b45309); margin-top: 6px;"
                >
                  放开可见性需要审核，请到「发布与版本回滚」提交，通过后生效。
                </div>
              </div>
              <div class="field" v-if="aclForm.visibility === 'passcode'">
                <label>重置访问口令（留空保持不变）</label>
                <input v-model="aclForm.passcode" class="input" placeholder="输入新口令" />
              </div>
            </div>

            <div v-if="canBatchGrantByRole" class="card card-pad" style="background: var(--bg-elevated);">
              <h4 style="margin: 0 0 10px;">按角色批量授权（管理员）</h4>
              <p style="margin: 0 0 10px; font-size: 11.5px; color: var(--text-muted);">
                角色是动态集合：成员变动会自动继承这份授权。作者侧只支持按账号点名授权。
              </p>
              <div class="acl-grid">
                <div v-for="r in allRoles" :key="r.id" class="acl-row">
                  <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
                    <input type="checkbox" :checked="hasAcl('role', r.id)" @change="toggleAcl('role', r.id)" />
                    <strong>{{ r.name }}</strong>
                    <span style="font-size: 11.5px; color: var(--text-muted);">({{ r.code }})</span>
                  </label>
                  <span class="badge">只读访问</span>
                </div>
              </div>
            </div>

            <div class="card card-pad" style="background: var(--bg-elevated);">
              <h4 style="margin: 0 0 10px;">按账号授权（搜到人才能勾选）</h4>
              <div class="field">
                <label>搜索登录用户名</label>
                <div style="display: flex; gap: 8px; align-items: center;">
                  <input
                    v-model="aclUserKeyword"
                    class="input"
                    style="flex: 1;"
                    placeholder="输入对方的登录用户名"
                    @input="onAclUserKeywordInput"
                    @keydown.enter="runAclUserSearch()"
                  />
                  <button
                    class="btn btn-primary"
                    :disabled="aclUserSearching || aclUserKeyword.trim().length < 2"
                    @click="runAclUserSearch()"
                  >
                    <SvgIcon name="search" :size="14" />
                    <span>{{ aclUserSearching ? '搜索中…' : '搜索' }}</span>
                  </button>
                </div>
                <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 6px;">
                  {{ aclUserSearchHint }}
                </div>
              </div>

              <div v-if="aclUserResults.length" class="acl-grid" style="margin-top: 10px;">
                <div v-for="u in aclUserResults" :key="u.accountId" class="acl-row">
                  <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
                    <input type="checkbox" :checked="hasAcl('user', u.accountId)" @change="toggleAcl('user', u.accountId)" />
                    <span>{{ u.nickname || u.username }}</span>
                    <span style="font-size: 11.5px; color: var(--text-muted);">@{{ u.username }}</span>
                  </label>
                  <span class="badge">只读访问</span>
                </div>
              </div>

              <div v-if="aclUserEntries.length" style="margin-top: 12px;">
                <div style="font-size: 12px; color: var(--text-muted); margin-bottom: 6px;">已授权账号</div>
                <div class="acl-grid">
                  <div v-for="e in aclUserEntries" :key="e.subjectId" class="acl-row">
                    <span>{{ aclUserName(e.subjectId) }}</span>
                    <button class="btn btn-sm" @click="toggleAcl('user', e.subjectId)">
                      <SvgIcon name="x" :size="12" />
                      <span>移除</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="detail.accessRequests?.length" class="card card-pad" style="background: var(--bg-elevated);">
              <h4 style="margin: 0 0 10px;">访问权限申请列表</h4>
              <div v-for="req in detail.accessRequests" :key="req.id" class="acl-row">
                <div>
                  <strong>{{ req.accountId }}</strong> · {{ req.reason }}
                  <span class="badge" style="margin-left: 6px;">{{ req.status }}</span>
                </div>
                <div v-if="req.status === 'pending'" style="display: flex; gap: 6px;">
                  <button class="btn btn-sm btn-success" @click="decideReq(req.id, 'approved')">同意授权</button>
                  <button class="btn btn-sm btn-danger" @click="decideReq(req.id, 'rejected')">拒绝</button>
                </div>
              </div>
            </div>

            <div style="display: flex; justify-content: flex-end;">
              <button class="btn btn-primary" @click="saveAcl">
                <SvgIcon name="save" :size="14" />
                <span>保存访问策略与授权</span>
              </button>
            </div>
          </template>
        </div>

        <!-- Tab 3: Online Code & Build -->
        <div v-if="detailTab === 'files'" class="form-grid">
          <QualityGateCard :validation="detail.validation" />
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
            <div style="display: flex; gap: 8px; align-items: center;">
              <span class="badge" :class="detail.validation?.ok ? 'badge-green' : 'badge-amber'">
                <SvgIcon :name="detail.validation?.ok ? 'check-circle' : 'activity'" :size="12" />
                <span>质量体检：{{ detail.validation?.ok ? '全部通过' : `${detail.validation?.errors?.length || 0} 项异常` }}</span>
              </span>
              <span style="font-size: 12px; color: var(--text-muted);">{{ selectedFilePath || '请选择左侧源码文件' }}</span>
            </div>
            <div style="display: flex; gap: 8px; align-items: center;">
              <span v-if="!canManageProject(detail.project)" class="badge">只读（审核用）</span>
              <button
                v-if="selectedFilePath && canManageProject(detail.project)"
                class="btn btn-sm btn-primary"
                @click="saveFileContent"
              >
                <SvgIcon name="save" :size="13" />
                <span>保存文件</span>
              </button>
              <button v-if="canManageProject(detail.project)" class="btn btn-sm btn-success" @click="runBuild">
                <SvgIcon name="hammer" :size="13" />
                <span>校验并构建</span>
              </button>
              <button v-if="canManageProject(detail.project)" class="btn btn-sm" @click="runReload">
                <SvgIcon name="refresh" :size="13" />
                <span>重载 Worker</span>
              </button>
            </div>
          </div>
          <div class="code-split">
            <div class="file-tree">
              <div
                v-for="f in flatFiles"
                :key="f"
                class="file-node"
                :class="{ active: f === selectedFilePath }"
                @click="openFile(f)"
              >
                <SvgIcon name="file-text" :size="12" />
                <span>{{ f }}</span>
              </div>
            </div>
            <textarea
              v-model="fileContent"
              class="textarea code-area"
              spellcheck="false"
              :readonly="!canManageProject(detail.project)"
              placeholder="点击左侧源码文件查看或在线修改..."
            ></textarea>
          </div>
        </div>

        <!-- Tab 4: Meta -->
        <div v-if="detailTab === 'meta'" class="form-grid">
          <div class="form-row-2">
            <div class="field"><label>项目名称</label><input v-model="metaForm.name" class="input" /></div>
            <div class="field">
              <label>形态类型</label>
              <!-- 形态类型决定路由前缀、构建产物结构与工具链品类，创建后固定：
                   这里只读展示，换品类请新建作品（服务端同样拒绝 kind 变更）。 -->
              <div class="input" style="display: flex; align-items: center; gap: 6px; color: var(--text-muted); cursor: not-allowed;">
                <SvgIcon :name="getProjectKindMeta(metaForm.kind).icon" :size="13" />
                <span>{{ getProjectKindMeta(metaForm.kind).aiLabel }}</span>
              </div>
              <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 4px;">
                创建后固定，不可修改；需要换品类请新建作品。
              </div>
            </div>
          </div>
          <div class="form-row-2">
            <div class="field"><label>分类</label><input v-model="metaForm.category" class="input" /></div>
            <div class="field"><label>标签（逗号分隔）</label><input v-model="metaForm.tagsText" class="input" /></div>
          </div>
          <div class="field"><label>简介</label><input v-model="metaForm.summary" class="input" /></div>
          <div class="field"><label>详细说明</label><textarea v-model="metaForm.description" class="textarea"></textarea></div>
          <div style="display: flex; justify-content: space-between; margin-top: 8px;">
            <button class="btn btn-danger" @click="removeProject">
              <SvgIcon name="trash" :size="14" />
              <span>删除项目</span>
            </button>
            <button class="btn btn-primary" @click="saveMeta">
              <SvgIcon name="save" :size="14" />
              <span>保存基础信息</span>
            </button>
          </div>
        </div>

        <!-- Tab 5: Leaderboard -->
        <div v-if="detailTab === 'leaderboard'">
          <div v-if="!detail.leaderboard?.length" class="empty-state">
            <div class="icon-box amber"><SvgIcon name="trophy" :size="20" /></div>
            <h4>暂无玩家上榜</h4>
            <p>立即打开游戏体验一局，成绩将通过 LoomGame SDK 自动写入实时排行榜。</p>
          </div>
          <table v-else class="data-table">
            <thead><tr><th>排名</th><th>玩家</th><th>最高得分</th><th>更新时间</th></tr></thead>
            <tbody>
              <tr v-for="(s, idx) in detail.leaderboard" :key="s.id">
                <td><strong>#{{ Number(idx) + 1 }}</strong></td>
                <td>{{ s.playerName }}</td>
                <td><strong style="color: #38bdf8">{{ s.score }}</strong></td>
                <td>{{ new Date(s.updatedAt).toLocaleString('zh-CN') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <!-- Tab 6: Promo Pre-Rendered Assets -->
        <div v-if="detailTab === 'renders'" class="form-grid">
          <div class="card card-pad" style="background: var(--bg-elevated);">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px;">
              <div>
                <h4 style="margin: 0 0 4px;">项目内渲染成品库（独立存储 · 覆盖更新）</h4>
                <p style="margin: 0; font-size: 12.5px; color: var(--text-secondary);">
                  仅项目作者本人可执行服务端渲染与删除管理；渲染成品直接保存在本项目目录内（重新渲染自动覆盖旧版，不堆积云文件、不发送对话消息），广场访客直接下载已渲染好的成品。
                </p>
              </div>
              <button class="btn btn-sm" :disabled="promoRendersLoading" @click="loadPromoRenders">
                <SvgIcon name="refresh" :size="13" />
                <span>刷新状态</span>
              </button>
            </div>

            <div class="form-row-2" style="margin-top: 14px;">
              <!-- Poster Card -->
              <div class="card card-pad" style="background: var(--bg-surface-solid);">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                  <strong>9:16 高清营销海报（PNG）</strong>
                  <span class="badge" :class="promoRenders.poster ? 'badge-green' : ''">
                    {{ promoRenders.poster ? '已生成' : '未生成' }}
                  </span>
                </div>
                <div v-if="promoRenders.poster" style="font-size: 12px; color: var(--text-secondary); line-height: 1.7; margin-bottom: 12px;">
                  <div>文件名：{{ promoRenders.poster.file_name }}</div>
                  <div>尺寸与大小：{{ promoRenders.poster.width }}×{{ promoRenders.poster.height }} · {{ formatBytes(promoRenders.poster.file_size) }}</div>
                  <div>更新时间：{{ new Date(promoRenders.poster.rendered_at).toLocaleString('zh-CN') }}</div>
                </div>
                <div v-else style="font-size: 12.5px; color: var(--text-muted); margin-bottom: 12px;">
                  尚未渲染海报成品。点击下方按钮渲染后，公开访客即可直接下载。
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                  <button
                    v-if="promoRenders.can_manage"
                    class="btn btn-sm btn-primary"
                    :disabled="promoRenderingKind !== ''"
                    @click="doPromoRender('poster')"
                  >
                    <SvgIcon name="sparkles" :size="13" />
                    <span>{{ promoRenderingKind === 'poster' ? '正在渲染海报...' : (promoRenders.poster ? '重新渲染海报' : '渲染高清海报') }}</span>
                  </button>
                  <a
                    v-if="promoRenders.poster"
                    class="btn btn-sm btn-success"
                    :href="promoRenders.poster.download_url"
                    :download="promoRenders.poster.file_name"
                  >
                    <SvgIcon name="download" :size="13" />
                    <span>下载 PNG</span>
                  </a>
                  <button
                    v-if="promoRenders.can_manage && promoRenders.poster"
                    class="btn btn-sm btn-danger"
                    :disabled="promoRenderingKind !== ''"
                    @click="doDeletePromoRender('poster')"
                  >
                    <SvgIcon name="trash" :size="13" />
                    <span>删除</span>
                  </button>
                </div>
              </div>

              <!-- Video Card -->
              <div class="card card-pad" style="background: var(--bg-surface-solid);">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                  <strong>16:9 1080p 宣传视频（MP4）</strong>
                  <span class="badge" :class="promoRenders.video ? 'badge-green' : ''">
                    {{ promoRenders.video ? '已生成' : '未生成' }}
                  </span>
                </div>
                <div v-if="promoRenders.video" style="font-size: 12px; color: var(--text-secondary); line-height: 1.7; margin-bottom: 12px;">
                  <div>文件名：{{ promoRenders.video.file_name }}</div>
                  <div>规格与大小：{{ promoRenders.video.width }}×{{ promoRenders.video.height }} · {{ promoRenders.video.duration_sec || 18 }}s · {{ formatBytes(promoRenders.video.file_size) }}</div>
                  <div>更新时间：{{ new Date(promoRenders.video.rendered_at).toLocaleString('zh-CN') }}</div>
                </div>
                <div v-else style="font-size: 12.5px; color: var(--text-muted); margin-bottom: 12px;">
                  尚未渲染视频成品。点击下方按钮发起 1080p MP4 渲染：逐帧驱动无头 Chrome 约需 2~3 分钟，
                  渲染在服务端后台进行，可以关掉本页面，稍后回来接上进度。
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                  <button
                    v-if="promoRenders.can_manage"
                    class="btn btn-sm btn-primary"
                    :disabled="promoRenderingKind !== ''"
                    @click="doPromoRender('video')"
                  >
                    <SvgIcon name="film" :size="13" />
                    <span>{{ promoRenderingKind === 'video' ? '渲染中...' : (promoRenders.video ? '重新渲染 MP4' : '渲染 1080p MP4') }}</span>
                  </button>
                  <a
                    v-if="promoRenders.video"
                    class="btn btn-sm btn-success"
                    :href="promoRenders.video.download_url"
                    :download="promoRenders.video.file_name"
                  >
                    <SvgIcon name="download" :size="13" />
                    <span>下载 MP4</span>
                  </a>
                  <button
                    v-if="promoRenders.can_manage && promoRenders.video"
                    class="btn btn-sm btn-danger"
                    :disabled="promoRenderingKind !== ''"
                    @click="doDeletePromoRender('video')"
                  >
                    <SvgIcon name="trash" :size="13" />
                    <span>删除</span>
                  </button>
                </div>
                <div v-if="promoRenderJob" style="margin-top: 12px;">
                  <div style="font-size: 12px; color: var(--text-secondary); margin-bottom: 6px;">
                    {{ promoRenderProgressText }}
                  </div>
                  <div style="height: 6px; border-radius: 3px; background: var(--bg-elevated); overflow: hidden;">
                    <div
                      :style="{
                        width: Math.round(Number(promoRenderJob.percent || 0) * 100) + '%',
                        height: '100%',
                        background: '#38bdf8',
                        transition: 'width .4s ease',
                      }"
                    ></div>
                  </div>
                  <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 6px;">
                    渲染在服务端后台进行，可以离开本页面；回来后会自动接上进度。
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Revise / Continue Optimizing Project Modal -->
    <div v-if="reviseTarget" class="modal-mask" @click.self="closeReviseModal">
      <div class="modal-box" style="max-width: 640px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="sparkles" :size="18" />
            <span>继续优化 / 完善项目</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="closeReviseModal">
            <SvgIcon name="x" :size="14" />
          </button>
        </div>

        <div class="revise-project-banner">
          <div class="icon-box" :class="getProjectKindMeta(reviseTarget.kind).iconBoxClass">
            <SvgIcon :name="getProjectKindMeta(reviseTarget.kind).icon" :size="16" />
          </div>
          <div style="min-width: 0; flex: 1;">
            <div class="revise-project-name">{{ reviseTarget.name }}</div>
            <div class="revise-project-sub">{{ reviseTarget.appId }} · 智能体将在保留现有业务数据与源码的基础上进行增量迭代与重新构建</div>
          </div>
          <span class="badge" :class="kindBadgeClass(reviseTarget.kind)">
            {{ getProjectKindMeta(reviseTarget.kind).shortLabel }}
          </span>
        </div>

        <div class="form-grid" style="margin-top: 14px;">
          <div class="form-row-2">
            <div class="field">
              <div class="create-label-row">
                <label>选择执行智能体 <span class="req-star">*</span></label>
                <span
                  v-if="reviseForm.agent_id"
                  class="badge"
                  :class="isReviseAgentBusy ? 'badge-amber' : 'badge-green'"
                >
                  <SvgIcon :name="isReviseAgentBusy ? 'activity' : 'check-circle'" :size="11" />
                  <span>{{ isReviseAgentBusy ? `工作中：${reviseBusyLabel}` : '会话空闲' }}</span>
                </span>
              </div>
              <select
                v-model="reviseForm.agent_id"
                class="select"
                :disabled="loadingReviseAgents || revising"
                @change="onReviseAgentChange"
              >
                <option value="" disabled>{{ loadingReviseAgents ? '正在加载可用智能体...' : '请选择智能体' }}</option>
                <option v-for="a in availableAgents" :key="a.id" :value="a.id">
                  {{ a.name }} ({{ a.id }})
                </option>
              </select>
              <div v-if="!loadingReviseAgents && !availableAgents.length" class="create-field-hint err">
                当前账号暂无专属智能体，请刷新页面或前往「智能体编排」从模板广场克隆创建。
              </div>
            </div>
            <div class="field">
              <label>选择执行模型 <span class="req-star">*</span></label>
              <select
                v-model="reviseForm.model"
                class="select"
                :disabled="!reviseForm.agent_id || loadingReviseModels || revising"
              >
                <option value="" disabled>
                  {{ loadingReviseModels ? '正在加载可用模型...' : (reviseModels.length ? '请选择模型' : '当前智能体暂无可用模型') }}
                </option>
                <option v-for="m in reviseModels" :key="m.model" :value="m.model">
                  {{ m.label || m.model }}
                </option>
              </select>
              <div v-if="!loadingReviseModels && reviseForm.agent_id && !reviseModels.length" class="create-field-hint err">
                当前角色无可用模型，请切换智能体或联系管理员在角色管理中授权。
              </div>
            </div>
          </div>

          <div class="field">
            <div class="create-label-row">
              <label>执行会话 <span class="req-star">*</span></label>
              <span v-if="reviseSessionBound" class="badge badge-cyan">该项目最近使用的会话</span>
            </div>
            <select
              v-model="reviseForm.session_id"
              class="select"
              :disabled="loadingReviseSessions || revising || !reviseForm.agent_id"
              @change="onReviseSessionChange"
            >
              <option value="__new__">＋ 新会话（独立上下文）</option>
              <option v-for="s in reviseSessions" :key="s.id" :value="s.id">
                {{ s.title || '未命名会话' }} · {{ s.message_count }} 条{{ s.busy ? ' · 处理中' : '' }}
              </option>
            </select>
            <div class="create-field-hint">
              默认沿用项目创建时的会话，保证上下文连续；也可指定其他会话或全新会话。
            </div>
          </div>

          <div class="field">
            <label>优化 / 完善需求说明 <span class="req-star">*</span></label>
            <textarea
              v-model="reviseForm.prompt"
              class="textarea"
              rows="5"
              :disabled="revising"
              placeholder="描述本次要新增的功能、界面视觉优化、交互改进或待修复的问题（如：新增筛选与导出功能、优化移动端适配、增加图表联动筛选...）"
            ></textarea>
          </div>

          <div class="field">
            <label>补充约束 / 备注 <span style="font-size: 11.5px; font-weight: 400; color: var(--text-muted);">（可选）</span></label>
            <textarea
              v-model="reviseForm.notes"
              class="textarea"
              rows="2"
              :disabled="revising"
              placeholder="可选：说明需要保留的模块、数据结构要求或视觉风格偏好..."
            ></textarea>
          </div>

          <div v-if="isReviseAgentBusy" class="create-busy-alert">
            <SvgIcon name="alert-triangle" :size="16" />
            <div>
              <strong>所选会话正在工作中，暂不可提交优化</strong>
              <p>
                该会话正在执行「{{ reviseBusyLabel }}」。为避免冲突或打断进行中的任务，请等待其完成、换一个空闲会话，或改选「新会话」后提交。
              </p>
            </div>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 4px;">
            <button class="btn" :disabled="revising" @click="closeReviseModal">取消</button>
            <button
              class="btn btn-primary"
              :disabled="revising || loadingReviseAgents || loadingReviseModels || !reviseForm.agent_id || !reviseForm.model || isReviseAgentBusy"
              @click="submitRevise"
            >
              <SvgIcon name="rocket" :size="14" />
              <span>{{ revising ? '校验并派发中...' : '提交优化并进入智造工坊' }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Quick QR Share Modal -->
    <div v-if="qrProject" class="modal-mask" @click.self="qrProject = null">
      <div class="modal-box" style="max-width: 440px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="qr-code" :size="18" />
            <span>扫码体验 · {{ qrProject.name }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="qrProject = null"><SvgIcon name="x" :size="14" /></button>
        </div>
        <div style="display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 8px 0;">
          <QrCodeSvg
            :url="buildPublicShareUrl(qrProject.publicUrl)"
            :size="220"
            :caption="`${getProjectKindMeta(qrProject.kind).aiLabel} · v${qrProject.publishedVersion || 1}（${visibilityText(qrProject.visibility)}）`"
            :show-url="true"
          />
        </div>
      </div>
    </div>
    <!-- 提交中遮罩：等服务端建好项目与会话后再跳转，避免落到无关会话 -->
    <DispatchOverlay
      :show="showDispatchOverlay"
      :title="revising ? '正在提交优化任务' : '正在创建作品与会话'"
      :description="revising
        ? '服务端正在校验项目、绑定会话并把优化需求派发给智能体，完成后自动跳转到 AI 智造工坊。'
        : '服务端正在初始化项目目录并创建对应会话，完成后会自动跳转到 AI 智造工坊并接管该会话。'"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api/client';
import { appendAuthTokenToUrl, buildPublicShareUrl, hasPerm, sessionStore, showToast } from '../stores/session';
import { useDispatchSession } from '../utils/dispatch-session';
import { ALL_PROJECT_KINDS, getProjectKindMeta, type ProjectKind } from '../utils/projectKinds';
import { rememberLastSession } from '../utils/session-storage';
import SvgIcon from '../components/SvgIcon.vue';
import QualityGateCard from '../components/QualityGateCard.vue';
import QrCodeSvg from '../components/QrCodeSvg.vue';
import DispatchOverlay from '../components/DispatchOverlay.vue';

const emit = defineEmits<{
  (e: 'open-studio', payload: { agentId: string; model?: string; sessionId?: string }): void;
}>();

const items = ref<any[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(10);
const totalPages = ref(1);
const loading = ref(false);
const jumpPage = ref('');
const qrProject = ref<any>(null);
const activeTab = ref<'all' | ProjectKind | 'pending_review'>('all');
const keyword = ref('');
const canReview = computed(() => hasPerm('project:review'));
const canDirectPublish = computed(() => hasPerm('project:publish_direct'));

const rangeStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1));
const rangeEnd = computed(() => Math.min(total.value, page.value * pageSize.value));

const visiblePages = computed<(number | '...')[]>(() => {
  const totalP = Math.max(1, totalPages.value);
  const curr = page.value;
  if (totalP <= 7) {
    return Array.from({ length: totalP }, (_, i) => i + 1);
  }
  const pages: (number | '...')[] = [1];
  const start = Math.max(2, curr - 1);
  const end = Math.min(totalP - 1, curr + 1);
  if (start > 2) pages.push('...');
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < totalP - 1) pages.push('...');
  pages.push(totalP);
  return pages;
});

function kindBadgeClass(kind: unknown): string {
  const k = getProjectKindMeta(kind).kind;
  if (k === 'minigame') return 'badge-cyan';
  if (k === 'dashboard' || k === 'slides') return 'badge-green';
  if (k === 'promo') return 'badge-rose';
  if (k === 'scene3d') return 'badge-amber';
  return 'badge-indigo';
}

const createNamePlaceholder = computed(() => {
  const map: Record<ProjectKind, string> = {
    miniapp: '如：智能会议纪要助手',
    minigame: '如：星际织梦大冒险',
    dashboard: '如：2026 全国经营指挥大屏',
    slides: '如：织机智造 2026 发布会演讲稿',
    scene3d: '如：智慧算力中心 3D 数字孪生展厅',
    promo: '如：织机智造新品 15 秒宣传片',
  };
  return map[createForm.value.kind];
});

const createCategoryPlaceholder = computed(() => {
  const map: Record<ProjectKind, string> = {
    miniapp: '效率工具 / 校园办公',
    minigame: '休闲益智 / 科普互动',
    dashboard: '数据大屏 / 经营分析',
    slides: '演讲汇报 / 路演答辩',
    scene3d: '3D 展厅 / 数字孪生',
    promo: '动态视频 / 营销海报',
  };
  return map[createForm.value.kind];
});

const createPromptLabel = computed(() => {
  const map: Record<ProjectKind, string> = {
    miniapp: '核心需求 / 功能说明',
    minigame: '玩法规则 / 关卡与视觉说明',
    dashboard: '大屏分析需求（可描述重点指标与期望图表类型）',
    slides: '演讲主题、目标听众、核心页数与图表要求',
    scene3d: '3D 展品/场景结构、可交互热点与拆解视图需求',
    promo: '宣传卖点、分镜节奏、标语文案与海报主题风格',
  };
  return map[createForm.value.kind];
});

const showCreate = ref(false);
const creating = ref(false);
const availableAgents = ref<any[]>([]);
const loadingCreateAgents = ref(false);
const loadingCreateModels = ref(false);
const createModels = ref<any[]>([]);
const createForm = ref({
  kind: 'miniapp' as ProjectKind,
  mode: 'ai' as 'template' | 'ai',
  agent_id: '',
  // Declared here so the inferred ref type covers it: `openCreate()` assigns a
  // value for it and the template binds it with v-model.
  session_id: '__new__',
  model: '',
  name: '',
  category: '',
  prompt: '',
  visibility: 'public',
  template_name: 'base',
  dataset_text: '',
  dataset_file_base64: '',
  dataset_file_name: '',
});

/**
 * 派发目标（智能体 + 会话）的忙碌判定统一走 useDispatchSession：
 * 新会话必定可用，只有复用已有会话才需要等它空闲。
 */
const {
  sessions: createSessions,
  loadingSessions: loadingCreateSessions,
  isBusy: isCreateAgentBusy,
  busyLabel: createBusyLabel,
  loadSessions: loadCreateSessions,
  refreshBusy: refreshCreateBusy,
  ensureIdle: ensureCreateIdle,
  reset: resetCreateDispatch,
} = useDispatchSession({
  agentId: computed(() => createForm.value.agent_id),
  sessionId: computed({
    get: () => createForm.value.session_id,
    set: (value: string) => {
      createForm.value.session_id = value;
    },
  }),
});

const detail = ref<any>(null);
const deletingAppId = ref('');
const detailTab = ref('publish');
const promoRenders = ref<{ can_manage: boolean; video: any | null; poster: any | null }>({
  can_manage: false,
  video: null,
  poster: null,
});
const promoRendersLoading = ref(false);
const promoRenderingKind = ref<'' | 'poster' | 'video'>('');
/** 服务端视频渲染是后台任务，这里是它的实时进度快照 */
const promoRenderJob = ref<any>(null);
let promoRenderPollTimer: ReturnType<typeof setTimeout> | null = null;
let promoRenderPollToken = 0;
const allRoles = ref<any[]>([]);

const reviseTarget = ref<any>(null);
const revising = ref(false);
/** 仅在「派发智能体」链路上遮罩，模板直建不打扰用户 */
const showDispatchOverlay = computed(() => (creating.value && createForm.value.mode === 'ai') || revising.value);
const loadingReviseAgents = ref(false);
const loadingReviseModels = ref(false);
const reviseModels = ref<any[]>([]);
const reviseForm = ref({
  agent_id: '',
  model: '',
  session_id: '__new__',
  prompt: '',
  notes: '',
});
const reviseSessionBound = ref(false);

const {
  sessions: reviseSessions,
  loadingSessions: loadingReviseSessions,
  isBusy: isReviseAgentBusy,
  busyLabel: reviseBusyLabel,
  loadSessions: loadReviseSessionList,
  refreshBusy: refreshReviseBusy,
  ensureIdle: ensureReviseIdle,
  reset: resetReviseDispatch,
} = useDispatchSession({
  agentId: computed(() => reviseForm.value.agent_id),
  sessionId: computed({
    get: () => reviseForm.value.session_id,
    set: (value: string) => {
      reviseForm.value.session_id = value;
    },
  }),
});

/** 可写 = 作者本人或管理员。授权只开放访问，不再产生写权限。 */
function canManageProject(p: any): boolean {
  if (!p) return false;
  if (p.accessLevel === 'manage') return true;
  if (sessionStore.user?.isSuperAdmin || hasPerm('project:manage_all')) return true;
  if (p.accountId && sessionStore.user?.accountId && p.accountId === sessionStore.user.accountId) return true;
  return false;
}

const canEditProject = canManageProject;

/** 按角色批量授权是平台治理动作，只对管理员开放（服务端同样会拒绝非管理员的 role 条目）。 */
const canBatchGrantByRole = computed(
  () =>
    Boolean(sessionStore.user?.isSuperAdmin) ||
    hasPerm('project:manage_all') ||
    hasPerm('user:manage') ||
    hasPerm('role:manage'),
);

function canDeleteProject(p: any): boolean {
  if (!p) return false;
  if (p.accessLevel === 'manage') return true;
  if (sessionStore.user?.isSuperAdmin || hasPerm('project:manage_all')) return true;
  if (p.accountId && sessionStore.user?.accountId && p.accountId === sessionStore.user.accountId) return true;
  return false;
}

const publishForm = ref({ changelog: '', visibility: 'public', passcode: '' });
const aclForm = ref<{ visibility: string; passcode: string; entries: Array<{ subjectType: 'role' | 'user'; subjectId: string; accessLevel: string }> }>({
  visibility: 'private',
  passcode: '',
  entries: [],
});
const metaForm = ref({ name: '', kind: 'miniapp', category: '', tagsText: '', summary: '', description: '' });

const flatFiles = ref<string[]>([]);
const selectedFilePath = ref('');
const fileContent = ref('');

function publishText(s: string) {
  return ({ published: '已发布', pending_review: '待审核', rejected: '已驳回', unpublished: '草稿' } as Record<string, string>)[s] || s;
}
function publishClass(s: string) {
  if (s === 'published') return 'badge-green';
  if (s === 'pending_review') return 'badge-amber';
  if (s === 'rejected') return 'badge-rose';
  return '';
}
function visibilityText(v: string) {
  return ({ public: '公开', authorized: '角色授权', private: '私有', passcode: '口令' } as Record<string, string>)[v] || v;
}
function visibilityIcon(v: string) {
  return ({ public: 'globe', authorized: 'shield', private: 'lock', passcode: 'key' } as Record<string, string>)[v] || 'lock';
}

async function load() {
  loading.value = true;
  try {
    const params: Record<string, string | number> = {
      page: page.value,
      page_size: pageSize.value,
      keyword: keyword.value.trim(),
    };
    if ((ALL_PROJECT_KINDS as string[]).includes(activeTab.value)) {
      params.kind = activeTab.value;
    }
    if (activeTab.value === 'pending_review') params.scope = 'pending_review';
    const res = await api.listProjects(params);
    const nextTotal = Number(res.total || 0);
    const nextTotalPages = Math.max(1, Number(res.totalPages || Math.ceil(nextTotal / pageSize.value) || 1));
    if (nextTotal > 0 && page.value > nextTotalPages) {
      page.value = nextTotalPages;
      const retryRes = await api.listProjects({ ...params, page: page.value });
      items.value = retryRes.items || [];
      total.value = Number(retryRes.total || 0);
      totalPages.value = Math.max(1, Number(retryRes.totalPages || Math.ceil(total.value / pageSize.value) || 1));
      return;
    }
    items.value = res.items || [];
    total.value = nextTotal;
    totalPages.value = nextTotalPages;
  } catch (err: any) {
    showToast(err?.message || '加载项目失败', 'error');
  } finally {
    loading.value = false;
  }
}

function selectTab(tab: 'all' | ProjectKind | 'pending_review') {
  if (activeTab.value === tab && page.value === 1) {
    void load();
    return;
  }
  activeTab.value = tab;
  page.value = 1;
  void load();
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

async function loadCreateAgentModels(agentId: string) {
  createModels.value = [];
  createForm.value.model = '';
  if (!agentId) return;
  loadingCreateModels.value = true;
  try {
    const res = await api.agentModels(agentId);
    if (createForm.value.agent_id !== agentId) return;
    const list = Array.isArray(res?.models) ? res.models : [];
    createModels.value = list;
    const preferred = String(res?.selection?.model || '').trim();
    if (preferred && list.some((m: any) => m.model === preferred)) {
      createForm.value.model = preferred;
    } else if (list.length > 0) {
      createForm.value.model = list[0].model;
    }
    // 忙碌状态按「所选会话」判定，不在这里消费智能体级 busy：
    // 新会话永远可派发，agent 级状态只用于给默认智能体排序。
  } catch (err: any) {
    showToast(err?.message || '加载可用模型失败', 'error');
  } finally {
    loadingCreateModels.value = false;
  }
}

async function initCreateAgentsAndModels() {
  loadingCreateAgents.value = true;
  try {
    const res = await api.agents();
    availableAgents.value = Array.isArray(res?.agents) ? res.agents : [];
    if (availableAgents.value.length > 0) {
      const busySet = new Set(
        sessionStore.activeActivities.filter((a) => a.status === 'running').map((a) => a.agent_id),
      );
      const currentValid = availableAgents.value.some((a) => a.id === createForm.value.agent_id);
      if (!currentValid) {
        const idleFirst = availableAgents.value.find((a) => !busySet.has(a.id));
        createForm.value.agent_id = (idleFirst || availableAgents.value[0]).id;
      }
    } else {
      createForm.value.agent_id = '';
    }
  } catch (err: any) {
    showToast(err?.message || '加载可用智能体失败', 'error');
  } finally {
    loadingCreateAgents.value = false;
  }

  if (createForm.value.agent_id) {
    await Promise.all([
      loadCreateAgentModels(createForm.value.agent_id),
      loadCreateSessions(createForm.value.agent_id),
    ]);
  }
}

function defaultTemplateForKind(k: ProjectKind): string {
  const map: Record<ProjectKind, string> = {
    miniapp: 'base',
    minigame: 'canvas-2d',
    dashboard: 'datav-pro',
    slides: 'slides-pro',
    scene3d: 'three-studio',
    promo: 'promo-studio',
  };
  return map[k];
}

function defaultCategoryForKind(k: ProjectKind): string {
  const map: Record<ProjectKind, string> = {
    miniapp: '效率工具',
    minigame: '休闲益智',
    dashboard: '数据大屏',
    slides: '演讲汇报',
    scene3d: '3D 展厅',
    promo: '宣传视频',
  };
  return map[k];
}

function onCreateKindChange() {
  const k = createForm.value.kind;
  createForm.value.template_name = defaultTemplateForKind(k);
  createForm.value.category = defaultCategoryForKind(k);
}

async function onCreateModeChange() {
  if (createForm.value.mode === 'ai' && (!availableAgents.value.length || !createForm.value.agent_id || !createModels.value.length)) {
    await initCreateAgentsAndModels();
  }
}

async function onCreateAgentChange() {
  createForm.value.session_id = '__new__';
  await Promise.all([
    loadCreateAgentModels(createForm.value.agent_id),
    loadCreateSessions(createForm.value.agent_id),
  ]);
}

async function onCreateSessionChange() {
  await refreshCreateBusy();
}

async function openCreate(kind: ProjectKind) {
  createForm.value = {
    kind,
    mode: 'ai',
    agent_id: '',
    session_id: '__new__',
    model: '',
    name: '',
    category: defaultCategoryForKind(kind),
    prompt: '',
    visibility: kind === 'dashboard' ? 'private' : 'public',
    template_name: defaultTemplateForKind(kind),
    dataset_text: '',
    dataset_file_base64: '',
    dataset_file_name: '',
  };
  createModels.value = [];
  resetCreateDispatch();
  showCreate.value = true;
  await initCreateAgentsAndModels();
}

async function onCreateDatasetFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    showToast('数据文件不能超过 10 MB', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    createForm.value.dataset_file_base64 = String(reader.result || '');
    createForm.value.dataset_file_name = file.name;
    if (!createForm.value.name.trim()) {
      createForm.value.name = `${file.name.replace(/\.[^.]+$/, '')}数据大屏`;
    }
  };
  reader.readAsDataURL(file);
}

function clearCreateDatasetFile() {
  createForm.value.dataset_file_base64 = '';
  createForm.value.dataset_file_name = '';
}

async function submitCreate() {
  if (createForm.value.mode === 'ai') {
    const agentId = createForm.value.agent_id.trim();
    const model = createForm.value.model.trim();
    if (!agentId) {
      showToast('请选择执行智能体', 'error');
      return;
    }
    if (!model) {
      showToast('请选择执行模型', 'error');
      return;
    }
    const hasDataset =
      createForm.value.kind === 'dashboard' &&
      Boolean(createForm.value.dataset_file_base64 || createForm.value.dataset_text.trim());
    if (!hasDataset && createForm.value.prompt.trim().length < 6) {
      showToast('请填写核心需求或玩法说明（至少 6 个字符）', 'error');
      return;
    }

    const targetSessionId = createForm.value.session_id || '__new__';
    // 新会话永远可派发；只有复用已有会话才需要确认它空闲。
    const blocked = await ensureCreateIdle();
    if (blocked) {
      showToast(blocked, 'error');
      return;
    }

    creating.value = true;
    try {
      const created = await api.createProject({
        ...createForm.value,
        agent_id: agentId,
        session_id: targetSessionId,
        model,
      });
      // The studio restores the agent's last conversation; remember the one the
      // task was actually dispatched to, or the user lands in an unrelated thread.
      rememberLastSession(agentId, String(created?.session_id || ''));
      showCreate.value = false;
      showToast('已派发智能体创建任务，正在跳转至 AI 智造工坊', 'success');
      emit('open-studio', { agentId, model, sessionId: String(created?.session_id || '').trim() });
    } catch (err: any) {
      showToast(err?.message || '创建失败', 'error');
    } finally {
      creating.value = false;
    }
    return;
  }

  creating.value = true;
  try {
    const res = await api.createProject(createForm.value);
    showCreate.value = false;
    showToast('项目已创建，可立即预览与发布', 'success');
    page.value = 1;
    await load();
    if (res?.project?.appId) {
      await openDetail(res.project.appId);
    }
  } catch (err: any) {
    showToast(err?.message || '创建失败', 'error');
  } finally {
    creating.value = false;
  }
}

async function loadReviseAgentModels(agentId: string) {
  reviseModels.value = [];
  reviseForm.value.model = '';
  if (!agentId) return;
  loadingReviseModels.value = true;
  try {
    const res = await api.agentModels(agentId);
    if (reviseForm.value.agent_id !== agentId) return;
    const list = Array.isArray(res?.models) ? res.models : [];
    reviseModels.value = list;
    const preferred = String(res?.selection?.model || '').trim();
    if (preferred && list.some((m: any) => m.model === preferred)) {
      reviseForm.value.model = preferred;
    } else if (list.length > 0) {
      reviseForm.value.model = list[0].model;
    }
    // 忙碌状态按「所选会话」判定，见 useDispatchSession。
  } catch (err: any) {
    showToast(err?.message || '加载可用模型失败', 'error');
  } finally {
    loadingReviseModels.value = false;
  }
}

async function openReviseModal(project: any) {
  if (!project) return;
  reviseTarget.value = project;
  reviseForm.value = {
    agent_id: '',
    model: '',
    session_id: '__new__',
    prompt: '',
    notes: '',
  };
  reviseSessions.value = [];
  reviseSessionBound.value = false;
  reviseModels.value = [];
  resetReviseDispatch();

  loadingReviseAgents.value = true;
  try {
    const res = await api.agents();
    availableAgents.value = Array.isArray(res?.agents) ? res.agents : [];
    if (availableAgents.value.length > 0) {
      const busySet = new Set(
        sessionStore.activeActivities.filter((a) => a.status === 'running').map((a) => a.agent_id),
      );
      const preferredAgent = project.agentId && availableAgents.value.some((a) => a.id === project.agentId)
        ? project.agentId
        : '';
      if (preferredAgent && !busySet.has(preferredAgent)) {
        reviseForm.value.agent_id = preferredAgent;
      } else {
        const idleFirst = availableAgents.value.find((a) => !busySet.has(a.id));
        reviseForm.value.agent_id = (idleFirst || availableAgents.value[0]).id;
      }
    }
  } catch (err: any) {
    showToast(err?.message || '加载可用智能体失败', 'error');
  } finally {
    loadingReviseAgents.value = false;
  }

  if (reviseForm.value.agent_id) {
    await Promise.all([
      loadReviseAgentModels(reviseForm.value.agent_id),
      loadReviseSessions(reviseForm.value.agent_id, project.agentSessionId || ''),
    ]);
  }
}

function openReviseFromDetail() {
  if (!detail.value?.project) return;
  const target = detail.value.project;
  detail.value = null;
  void openReviseModal(target);
}

function closeReviseModal() {
  if (revising.value) return;
  reviseTarget.value = null;
}

/**
 * 改版默认绑回项目最近使用的会话，因此需要额外记住「当前选择是否就是那个会话」，
 * 用于在界面上标注「该项目最近使用的会话」。
 */
async function loadReviseSessions(agentId: string, preferredSessionId = '') {
  reviseSessionBound.value = false;
  await loadReviseSessionList(agentId, preferredSessionId);
  const bound = String(preferredSessionId || '').trim();
  reviseSessionBound.value = Boolean(bound) && reviseForm.value.session_id === bound;
}

async function onReviseAgentChange() {
  reviseForm.value.session_id = '__new__';
  await Promise.all([
    loadReviseAgentModels(reviseForm.value.agent_id),
    loadReviseSessions(reviseForm.value.agent_id, reviseTarget.value?.agentSessionId || ''),
  ]);
}

async function onReviseSessionChange() {
  reviseSessionBound.value = false;
  await refreshReviseBusy();
}

async function submitRevise() {
  if (!reviseTarget.value) return;
  const agentId = reviseForm.value.agent_id.trim();
  const model = reviseForm.value.model.trim();
  const prompt = reviseForm.value.prompt.trim();
  const notes = reviseForm.value.notes.trim();

  if (!agentId) {
    showToast('请选择执行智能体', 'error');
    return;
  }
  if (!model) {
    showToast('请选择执行模型', 'error');
    return;
  }
  if (prompt.length < 2) {
    showToast('请填写优化 / 完善需求说明（至少 2 个字符）', 'error');
    return;
  }

  const targetSessionId = reviseForm.value.session_id || '__new__';
  // 新会话永远可派发；只有复用已有会话才需要确认它空闲。
  const blocked = await ensureReviseIdle();
  if (blocked) {
    showToast(blocked, 'error');
    return;
  }

  revising.value = true;
  try {
    const targetName = reviseTarget.value.name;
    const revised = await api.reviseProject(reviseTarget.value.appId, {
      prompt,
      notes,
      agent_id: agentId,
      session_id: targetSessionId,
      model,
    });
    rememberLastSession(agentId, String(revised?.session_id || ''));
    reviseTarget.value = null;
    showToast(`已派发智能体继续优化「${targetName}」，正在跳转至 AI 智造工坊`, 'success');
    emit('open-studio', { agentId, model, sessionId: String(revised?.session_id || '').trim() });
  } catch (err: any) {
    showToast(err?.message || '提交优化任务失败', 'error');
  } finally {
    revising.value = false;
  }
}

async function openDetail(appId: string) {
  try {
    // 人员目录不再预拉全量：授权面板改为按关键字搜索，避免把全平台用户名单下发给任何登录用户
    const [d, rolesRes] = await Promise.all([
      api.getProject(appId),
      api.listRoles().catch(() => ({ items: [] })),
    ]);
    detail.value = d;
    detailTab.value = 'publish';
    selectedFilePath.value = '';
    fileContent.value = '';
    allRoles.value = rolesRes.items || [];
    aclUserKeyword.value = '';
    aclUserResults.value = [];
    aclUserSearched.value = false;
    publishForm.value = {
      changelog: `发布版本 v${(d.project.publishedVersion || 0) + 1}`,
      visibility: d.project.visibility || 'public',
      passcode: '',
    };
    aclForm.value = {
      visibility: d.project.visibility || 'private',
      passcode: '',
      entries: (d.acl || []).map((e: any) => ({
        subjectType: e.subjectType,
        subjectId: e.subjectId,
        accessLevel: e.accessLevel,
      })),
    };
    metaForm.value = {
      name: d.project.name || '',
      kind: d.project.kind || 'miniapp',
      category: d.project.category || '',
      tagsText: (d.project.tags || []).join(', '),
      summary: d.project.summary || '',
      description: d.project.description || '',
    };
    promoRenders.value = { can_manage: false, video: null, poster: null };
    if (d.project.kind === 'promo') {
      void loadPromoRenders();
      void resumePromoRenderJob(d.project.appId);
    } else {
      stopPromoRenderPolling();
      promoRenderJob.value = null;
      promoRenderingKind.value = '';
    }
  } catch (err: any) {
    showToast(err?.message || '读取项目详情失败', 'error');
  }
}

function formatBytes(bytes: number): string {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

async function loadPromoRenders() {
  const appId = detail.value?.project?.appId;
  if (!appId) return;
  promoRendersLoading.value = true;
  try {
    const res = await api.getPromoRenders(appId);
    promoRenders.value = {
      can_manage: Boolean(res?.can_manage),
      video: res?.video || null,
      poster: res?.poster || null,
    };
  } catch {
    promoRenders.value = { can_manage: false, video: null, poster: null };
  } finally {
    promoRendersLoading.value = false;
  }
}

async function doPromoRender(kind: 'poster' | 'video') {
  const appId = detail.value?.project?.appId;
  if (!appId || promoRenderingKind.value) return;

  // 视频是后台任务：发起后立刻返回 job_id，进度靠轮询，页面关掉也不会中断渲染
  if (kind === 'video') {
    promoRenderingKind.value = 'video';
    try {
      const job = await api.renderPromoVideo(appId);
      promoRenderJob.value = job;
      if (job?.reused) showToast('已有渲染任务在跑，直接接上它的进度', 'info');
      startPromoRenderPolling(appId, job.job_id);
    } catch (err: any) {
      promoRenderingKind.value = '';
      promoRenderJob.value = null;
      showToast(err?.message || '发起渲染失败', 'error');
    }
    return;
  }

  try {
    const res = await api.renderPromoPoster(appId, { mode: 'poster', timestamp: 0 });
    promoRenders.value = {
      ...promoRenders.value,
      can_manage: true,
      poster: res,
    };
    showToast('高清海报 PNG 已渲染并保存至项目成品库', 'success');
  } catch (err: any) {
    showToast(err?.message || '服务端渲染失败', 'error');
  } finally {
    promoRenderingKind.value = '';
  }
}

function stopPromoRenderPolling() {
  promoRenderPollToken += 1;
  if (promoRenderPollTimer) {
    clearTimeout(promoRenderPollTimer);
    promoRenderPollTimer = null;
  }
}

const promoRenderProgressText = computed(() => {
  const job = promoRenderJob.value;
  if (!job) return '';
  if (job.status === 'queued') {
    return job.queue_position > 0 ? `排队中（前面还有 ${job.queue_position} 个渲染任务）` : '排队中，马上开始...';
  }
  if (job.stage === 'encode') return `逐帧渲染已完成（${job.total_frames} 帧），正在编码 MP4...`;
  if (job.stage === 'prepare') return `正在启动无头 Chrome 并载入分镜（共 ${job.total_frames} 帧）...`;
  const pct = Math.round(Number(job.percent || 0) * 100);
  const eta = typeof job.eta_sec === 'number' ? ` · 预计还需 ${job.eta_sec}s` : '';
  return `正在逐帧渲染 ${job.done_frames}/${job.total_frames} 帧（${pct}%）${eta}`;
});

/**
 * 轮询渲染任务。任务状态存在服务端进程内存里，服务重启后 job_id 就查不到了：
 * 这时如实告诉作者「已中断」，不猜它到底跑完没跑完。
 */
function startPromoRenderPolling(appId: string, jobId: string) {
  stopPromoRenderPolling();
  const token = promoRenderPollToken;
  let consecutiveFailures = 0;

  const tick = async () => {
    if (token !== promoRenderPollToken) return;
    try {
      const job = await api.getPromoRenderJob(appId, jobId);
      if (token !== promoRenderPollToken) return;
      consecutiveFailures = 0;
      if (job.status === 'succeeded') {
        promoRenderJob.value = null;
        promoRenderingKind.value = '';
        showToast('1080p MP4 视频已渲染并保存至项目成品库', 'success');
        await loadPromoRenders();
        return;
      }
      if (job.status === 'failed') {
        promoRenderJob.value = null;
        promoRenderingKind.value = '';
        showToast(job.error || '服务端渲染失败', 'error');
        return;
      }
      promoRenderJob.value = job;
      promoRenderPollTimer = setTimeout(() => void tick(), 2000);
    } catch (err: any) {
      if (token !== promoRenderPollToken) return;
      if (err?.status === 404) {
        promoRenderJob.value = null;
        promoRenderingKind.value = '';
        showToast(err?.message || '渲染任务已中断（服务可能重启过），请重新发起渲染', 'error');
        return;
      }
      consecutiveFailures += 1;
      if (consecutiveFailures >= 6) {
        promoRenderJob.value = null;
        promoRenderingKind.value = '';
        showToast(err?.message || '读取渲染进度失败，请刷新后确认成品', 'error');
        return;
      }
      promoRenderPollTimer = setTimeout(() => void tick(), 3000);
    }
  };
  void tick();
}

/** 打开详情页时接上仍在进行的渲染任务（刷新页面、切走再回来都不会丢进度） */
async function resumePromoRenderJob(appId: string) {
  stopPromoRenderPolling();
  promoRenderJob.value = null;
  promoRenderingKind.value = '';
  try {
    const res = await api.getActivePromoRenderJob(appId);
    const job = res?.job || null;
    if (!job) return;
    promoRenderJob.value = job;
    promoRenderingKind.value = 'video';
    startPromoRenderPolling(appId, job.job_id);
  } catch {
    // 没有权限或后端不可达时，不影响详情页其它信息
  }
}

async function doDeletePromoRender(kind: 'poster' | 'video') {
  const appId = detail.value?.project?.appId;
  if (!appId || promoRenderingKind.value) return;
  if (!confirm(`确定删除项目内已渲染的${kind === 'video' ? ' 1080p MP4 视频' : '高清海报 PNG'}成品？`)) return;
  try {
    await api.deletePromoRender(appId, kind);
    promoRenders.value = {
      ...promoRenders.value,
      [kind]: null,
    };
    showToast('已删除该渲染成品', 'success');
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

async function doPublish(direct: boolean) {
  if (!detail.value) return;
  try {
    await api.publishProject(detail.value.project.appId, {
      changelog: publishForm.value.changelog,
      visibility: publishForm.value.visibility,
      passcode: publishForm.value.passcode,
      direct,
    });
    showToast(direct ? '已固化版本快照并正式发布上线' : '已提交发布审核队列', 'success');
    await openDetail(detail.value.project.appId);
    await load();
  } catch (err: any) {
    showToast(err?.message || '发布失败', 'error');
  }
}

async function doReview(decision: 'approve' | 'reject') {
  if (!detail.value) return;
  const note = decision === 'reject' ? (prompt('请输入驳回意见：') || '未通过规范检查') : '审核通过';
  try {
    await api.reviewProject(detail.value.project.appId, { decision, review_note: note });
    showToast(decision === 'approve' ? '审核通过，已正式上线' : '已驳回发布申请', 'success');
    await openDetail(detail.value.project.appId);
    await load();
  } catch (err: any) {
    showToast(err?.message || '审核失败', 'error');
  }
}

async function doUnpublish() {
  if (!detail.value) return;
  try {
    await api.unpublishProject(detail.value.project.appId);
    showToast('项目已下架', 'success');
    await openDetail(detail.value.project.appId);
    await load();
  } catch (err: any) {
    showToast(err?.message || '下架失败', 'error');
  }
}

async function doRollback(version: number) {
  if (!detail.value) return;
  try {
    await api.rollbackProject(detail.value.project.appId, version);
    showToast(`已原子回滚至版本 v${version}`, 'success');
    await openDetail(detail.value.project.appId);
    await load();
  } catch (err: any) {
    showToast(err?.message || '回滚失败', 'error');
  }
}

function hasAcl(subjectType: 'role' | 'user', subjectId: string) {
  return aclForm.value.entries.some((e) => e.subjectType === subjectType && e.subjectId === subjectId);
}
function toggleAcl(subjectType: 'role' | 'user', subjectId: string) {
  const idx = aclForm.value.entries.findIndex((e) => e.subjectType === subjectType && e.subjectId === subjectId);
  if (idx >= 0) aclForm.value.entries.splice(idx, 1);
  // 授权只有一档：可见（只读）
  else aclForm.value.entries.push({ subjectType, subjectId, accessLevel: 'view' });
}

/** 已授权账号（不含角色）：模板里要能逐个移除。 */
const aclUserEntries = computed(() => aclForm.value.entries.filter((e) => e.subjectType === 'user'));

function aclUserName(accountId: string): string {
  const hit = aclUserResults.value.find((u) => u.accountId === accountId)
    || aclUserCache.value.find((u) => u.accountId === accountId);
  return hit ? `${hit.nickname || hit.username}（${accountId}）` : accountId;
}

/**
 * 人员目录只给「搜索」不给「名单」：全平台用户列表（含手机号形式的用户名）不该对
 * 任何登录用户敞开。服务端要求**完整用户名**才命中，所以这里必须由用户显式触发
 * （点「搜索」或回车），不做边打字边请求。
 */
const aclUserKeyword = ref('');
const aclUserResults = ref<any[]>([]);
const aclUserCache = ref<any[]>([]);
const aclUserSearching = ref(false);
/** 是否已经针对当前关键字真正查过一次：用来区分「还没搜」和「搜了没有」。 */
const aclUserSearched = ref(false);

const aclUserSearchHint = computed(() => {
  if (aclUserSearching.value) return '搜索中…';
  const keyword = aclUserKeyword.value.trim();
  if (!keyword) return '输入登录用户名后点「搜索」';
  if (keyword.length < 2) return '至少输入 2 个字符';
  if (!aclUserSearched.value) return '点「搜索」查询';
  if (!aclUserResults.value.length) return '没有找到该用户';
  return `命中 ${aclUserResults.value.length} 个账号`;
});

/** 不自动搜索：必须点「搜索」或按回车才发请求（避免边打字边打接口）。 */
function onAclUserKeywordInput() {
  // 关键字一变就把上一轮结果清掉，免得旧结果留在屏幕上被勾错人
  aclUserResults.value = [];
  aclUserSearched.value = false;
}

function runAclUserSearch() {
  const keyword = aclUserKeyword.value.trim();
  if (keyword.length < 2) return;
  void searchAclUsers(keyword);
}

async function searchAclUsers(keyword: string) {
  aclUserSearching.value = true;
  aclUserSearched.value = true;
  try {
    const res = await api.directoryUsers(keyword);
    aclUserResults.value = res.items || [];
    // 命中的账号要能显示昵称：已授权列表里也要能认出来
    aclUserCache.value = [
      ...aclUserCache.value.filter((u) => !aclUserResults.value.some((n) => n.accountId === u.accountId)),
      ...aclUserResults.value,
    ];
  } catch (err: any) {
    aclUserResults.value = [];
    showToast(err?.message || '搜索用户失败', 'error');
  } finally {
    aclUserSearching.value = false;
  }
}

async function saveAcl() {
  if (!detail.value) return;
  try {
    await api.updateProjectAcl(detail.value.project.appId, {
      visibility: aclForm.value.visibility,
      passcode: aclForm.value.passcode,
      entries: aclForm.value.entries.map((e) => ({ subjectType: e.subjectType, subjectId: e.subjectId })),
    });
    showToast('访问策略与授权已生效', 'success');
    await openDetail(detail.value.project.appId);
    await load();
  } catch (err: any) {
    showToast(err?.message || '保存授权失败', 'error');
  }
}

async function decideReq(requestId: string, decision: 'approved' | 'rejected') {
  if (!detail.value) return;
  try {
    await api.decideAccessRequest(detail.value.project.appId, requestId, decision);
    showToast(decision === 'approved' ? '已同意并加入授权名单' : '已拒绝申请', 'success');
    await openDetail(detail.value.project.appId);
  } catch (err: any) {
    showToast(err?.message || '操作失败', 'error');
  }
}

function flattenTree(nodes: any[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.type === 'file') out.push(n.path);
    if (Array.isArray(n.children)) flattenTree(n.children, out);
  }
  return out;
}

async function loadProjectFiles() {
  if (!detail.value) return;
  try {
    const res = await api.projectFiles(detail.value.project.appId);
    flatFiles.value = flattenTree(res.items || []);
    if (flatFiles.value.length && !selectedFilePath.value) {
      await openFile(flatFiles.value[0]);
    }
  } catch (err: any) {
    showToast(err?.message || '读取文件树失败', 'error');
  }
}

async function openFile(fp: string) {
  if (!detail.value) return;
  selectedFilePath.value = fp;
  try {
    const res = await api.readProjectFile(detail.value.project.appId, fp);
    fileContent.value = res.content || '';
  } catch (err: any) {
    showToast(err?.message || '读取文件失败', 'error');
  }
}

async function saveFileContent() {
  if (!detail.value || !selectedFilePath.value) return;
  try {
    await api.saveProjectFile(detail.value.project.appId, selectedFilePath.value, fileContent.value);
    showToast('源码已保存', 'success');
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'error');
  }
}

async function runBuild() {
  if (!detail.value) return;
  try {
    await api.buildProject(detail.value.project.appId);
    showToast('项目校验并构建成功', 'success');
    await openDetail(detail.value.project.appId);
  } catch (err: any) {
    showToast(err?.message || '构建失败', 'error');
  }
}

async function runReload() {
  if (!detail.value) return;
  try {
    await api.reloadProject(detail.value.project.appId);
    showToast('自定义后端 Worker 已热重载', 'success');
  } catch (err: any) {
    showToast(err?.message || '重载失败', 'error');
  }
}

async function saveMeta() {
  if (!detail.value) return;
  try {
    await api.updateProjectMeta(detail.value.project.appId, {
      name: metaForm.value.name,
      // kind 创建后固定，不随保存提交（服务端会拒绝变更）
      category: metaForm.value.category,
      tags: metaForm.value.tagsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      summary: metaForm.value.summary,
      description: metaForm.value.description,
    });
    showToast('项目信息已更新', 'success');
    await openDetail(detail.value.project.appId);
    await load();
  } catch (err: any) {
    showToast(err?.message || '更新失败', 'error');
  }
}

async function removeProjectItem(p: any) {
  if (!p?.appId) return;
  if (!confirm(`确定彻底删除项目「${p.name}」(${p.appId}) 及其运行数据？删除后不可恢复。`)) return;
  deletingAppId.value = p.appId;
  try {
    await api.deleteProject(p.appId);
    showToast(`已删除项目：${p.name}`, 'success');
    if (detail.value?.project?.appId === p.appId) detail.value = null;
    if (qrProject.value?.appId === p.appId) qrProject.value = null;
    if (reviseTarget.value?.appId === p.appId) reviseTarget.value = null;
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  } finally {
    deletingAppId.value = '';
  }
}

async function removeProject() {
  if (!detail.value) return;
  if (!confirm(`确定彻底删除项目「${detail.value.project.name}」及其运行数据？`)) return;
  try {
    await api.deleteProject(detail.value.project.appId);
    showToast('项目已删除', 'success');
    detail.value = null;
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

onMounted(load);
onUnmounted(stopPromoRenderPolling);
</script>

<style scoped>
.projects-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100dvh - 102px);
  min-height: 520px;
  overflow: hidden;
}
.top-bar, .filter-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.top-bar { flex-shrink: 0; }
.projects-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.projects-list-card .filter-bar,
.projects-list-card .pagination-bar {
  flex-shrink: 0;
}
.projects-list-card .table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.projects-list-card .data-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--bg-surface-solid);
}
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
@media (max-width: 900px) {
  .projects-page {
    height: auto;
    min-height: 0;
    overflow: visible;
  }
  .projects-list-card {
    overflow: visible;
  }
  .projects-list-card .table-wrap {
    overflow-x: auto;
    overflow-y: visible;
  }
}
.filter-tabs {
  margin-bottom: 0;
  border-bottom: none;
  padding-bottom: 2px;
  flex-wrap: nowrap;
  overflow-x: auto;
  max-width: 100%;
  scrollbar-width: none;
}
.filter-tabs::-webkit-scrollbar { display: none; }
.filter-search { display: flex; gap: 8px; flex-shrink: 0; max-width: 100%; }
.filter-search-input { width: 220px; }
.projects-table { min-width: 920px; }
.cell-nowrap { white-space: nowrap; }
.badge-row { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.proj-name-cell { min-width: 190px; max-width: 280px; }
.proj-name-title {
  font-weight: 700;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.proj-name-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.proj-owner-name {
  white-space: nowrap;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.proj-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}
.inline-stat { display: inline-flex; align-items: center; gap: 4px; }
.acl-grid { display: flex; flex-direction: column; gap: 8px; max-height: 200px; overflow-y: auto; }
.acl-row { display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; border-radius: 10px; background: var(--bg-surface); border: 1px solid var(--border-subtle); font-size: 13px; }
.code-split { display: grid; grid-template-columns: 240px 1fr; gap: 12px; height: 420px; }
@media (max-width: 720px) {
  .filter-search { width: 100%; }
  .filter-search .search-box { flex: 1; min-width: 0; }
  .filter-search-input { width: 100%; }
  .code-split { grid-template-columns: 1fr; height: auto; }
}
.file-tree { border: 1px solid var(--border-subtle); border-radius: 10px; overflow-y: auto; padding: 8px; background: var(--bg-elevated); display: flex; flex-direction: column; gap: 2px; }
.file-node { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 7px; font-size: 12px; cursor: pointer; font-family: ui-monospace, monospace; word-break: break-all; }
.file-node:hover { background: var(--bg-hover); }
.file-node.active { background: var(--brand-grad); color: #fff; }
.code-area { height: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; resize: none; }
.create-label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.req-star {
  color: #f43f5e;
  font-weight: 700;
}
.create-field-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 4px;
}
.create-field-hint.err {
  color: #fb7185;
}
.create-busy-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.36);
  color: #fbbf24;
  font-size: 12.5px;
}
.create-busy-alert p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  line-height: 1.55;
}
.revise-project-banner {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 11px 13px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.revise-project-name {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.revise-project-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
}
</style>
