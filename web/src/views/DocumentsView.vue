<template>
  <div class="docs-layout">
    <div class="card doc-sidebar">
      <div class="side-head">
        <div style="display: inline-flex; align-items: center; gap: 8px;">
          <SvgIcon name="book-open" :size="16" />
          <strong>文档知识库</strong>
        </div>
        <button class="btn btn-sm btn-primary" @click="showCreate = true">
          <SvgIcon name="plus" :size="13" />
          <span>新建</span>
        </button>
      </div>
      <div style="padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;">
        <div class="search-box" style="width: 100%;">
          <SvgIcon name="search" :size="14" class="search-ico" />
          <input v-model="keyword" class="input" placeholder="搜索个人文档标题、目录或标签..." @keyup.enter="applyFilter" />
        </div>
        <div class="privacy-hint">
          <SvgIcon name="lock" :size="12" />
          <span>仅展示个人私有文档，支持按需开启公开/口令分享</span>
        </div>
        <div v-if="folders.length" class="folder-chips">
          <span class="badge" :class="folderFilter === '' ? 'badge-indigo' : ''" style="cursor:pointer" @click="selectFolder('')">全部目录</span>
          <span
            v-for="f in folders"
            :key="f.name"
            class="badge"
            :class="folderFilter === f.name ? 'badge-cyan' : ''"
            style="cursor:pointer"
            @click="selectFolder(f.name)"
          >
            <SvgIcon name="folder" :size="11" />
            <span>{{ f.name }} ({{ f.count }})</span>
          </span>
        </div>
      </div>

      <div class="doc-list">
        <div v-if="loading && !documents.length" style="padding: 20px; text-align: center; color: var(--text-muted); font-size: 12.5px;">正在加载文档...</div>
        <div v-else-if="!documents.length" style="padding: 20px; text-align: center; color: var(--text-muted); font-size: 12.5px;">暂无文档</div>
        <div
          v-for="d in documents"
          :key="d.id"
          class="doc-item"
          :class="{ active: activeDoc?.id === d.id }"
          @click="selectDoc(d)"
        >
          <div class="doc-name">
            <SvgIcon name="file-text" :size="13" />
            <span>{{ d.fileName }}</span>
          </div>
          <div class="doc-sub">
            <span class="inline-meta"><SvgIcon name="folder" :size="11" /> {{ d.folder }}</span>
            <span class="inline-meta"><SvgIcon :name="visibilityIcon(d.visibility)" :size="11" /> {{ visibilityLabel(d.visibility) }}</span>
          </div>
        </div>
      </div>

      <div class="doc-pagination">
        <div class="doc-page-meta">
          <span>共 {{ total }} 篇</span>
          <label class="doc-size-picker">
            <span>每页</span>
            <select v-model.number="pageSize" class="select doc-size-select" @change="onPageSizeChange">
              <option :value="10">10</option>
              <option :value="20">20</option>
              <option :value="50">50</option>
            </select>
          </label>
        </div>
        <div class="doc-page-nav">
          <button class="btn btn-sm" :disabled="loading || page <= 1" @click="goToPage(page - 1)">
            <SvgIcon name="chevron-left" :size="12" />
            <span>上一页</span>
          </button>
          <span class="doc-page-indicator">{{ page }} / {{ totalPages }}</span>
          <button class="btn btn-sm" :disabled="loading || page >= totalPages" @click="goToPage(page + 1)">
            <span>下一页</span>
            <SvgIcon name="chevron-right" :size="12" />
          </button>
        </div>
      </div>
    </div>

    <div class="card doc-editor-wrap">
      <template v-if="activeDoc">
        <div class="editor-head">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <input v-model="metaTitle" class="input" style="width: 240px; font-weight: 700;" />
            <input v-model="metaFolder" class="input" style="width: 130px;" placeholder="目录" />
            <span class="badge" :class="shareBadgeClass(activeDoc?.share?.visibility)">
              <SvgIcon :name="visibilityIcon(activeDoc?.share?.visibility)" :size="11" />
              <span>{{ visibilityLabel(activeDoc?.share?.visibility) }}</span>
            </span>
          </div>
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button class="btn btn-sm btn-primary" @click="saveDoc" :disabled="saving">
              <SvgIcon name="save" :size="13" />
              <span>{{ saving ? '保存中...' : '保存' }}</span>
            </button>
            <button class="btn btn-sm btn-success" @click="openGenerateModal('slides')">
              <SvgIcon name="presentation" :size="13" />
              <span>转演讲 PPT</span>
            </button>
            <button class="btn btn-sm btn-success" @click="openGenerateModal('miniapp')">
              <SvgIcon name="layers" :size="13" />
              <span>智造作品</span>
            </button>
            <button class="btn btn-sm" @click="openDocShare">
              <SvgIcon name="qr-code" :size="13" />
              <span>分享 / 扫码</span>
            </button>
            <button class="btn btn-sm btn-primary" @click="openWordModal">
              <SvgIcon name="file-text" :size="13" />
              <span>转 Word</span>
            </button>
            <button class="btn btn-sm" @click="exportMd">
              <SvgIcon name="download" :size="13" />
              <span>导出 MD</span>
            </button>
            <button class="btn btn-sm btn-danger btn-icon" @click="removeDoc" title="删除文档">
              <SvgIcon name="trash" :size="13" />
            </button>
          </div>
        </div>

        <div class="split-editor">
          <textarea v-model="content" class="textarea md-input" placeholder="在这里使用 Markdown 撰写产品需求文档、技术方案或小游戏策划案..."></textarea>
          <div class="md-preview md-body" v-html="renderedHtml"></div>
        </div>
      </template>
      <div v-else class="empty-state" style="margin: auto;">
        <div class="icon-box amber" style="width: 52px; height: 52px; border-radius: 16px;">
          <SvgIcon name="book-open" :size="24" />
        </div>
        <h4>选择或新建一篇 Markdown 云文档</h4>
        <p>在织机智造中，文档不仅是知识沉淀，点击上方「转演讲 PPT / 智造作品」即可把方案文档直接变成演讲 PPT、小程序、小游戏、3D 展厅或宣传视频。</p>
      </div>
    </div>

    <!-- Create Doc Modal -->
    <div v-if="showCreate" class="modal-mask" @click.self="showCreate = false">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="modal-title"><SvgIcon name="file-text" :size="17" /> <span>新建云文档</span></h3>
          <button class="btn btn-sm btn-icon" @click="showCreate = false"><SvgIcon name="x" :size="14" /></button>
        </div>
        <div class="form-grid">
          <div class="form-row-2">
            <div class="field"><label>文档标题 *</label><input v-model="createForm.file_name" class="input" placeholder="如：校园活动报名小程序PRD.md" /></div>
            <div class="field"><label>所属目录</label><input v-model="createForm.folder" class="input" placeholder="需求文档 / 技术方案" /></div>
          </div>
          <div class="field"><label>摘要</label><input v-model="createForm.summary" class="input" placeholder="一句话说明文档用途" /></div>
          <div class="field"><label>初始内容（可选）</label><textarea v-model="createForm.content" class="textarea" placeholder="# 背景与目标&#10;&#10;..."></textarea></div>
          <div style="display: flex; justify-content: flex-end; gap: 8px;">
            <button class="btn" @click="showCreate = false">取消</button>
            <button class="btn btn-primary" @click="submitCreate">创建文档</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Document Public / Passcode QR Share Modal -->
    <div v-if="showDocShare && activeDoc" class="modal-mask" @click.self="showDocShare = false">
      <div class="modal-box modal-wide" style="max-width: 780px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="qr-code" :size="18" />
            <span>文档公开分享与口令访问 · {{ activeDoc.fileName }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showDocShare = false"><SvgIcon name="x" :size="14" /></button>
        </div>
        <div class="share-grid">
          <div class="form-grid">
            <div class="field">
              <label>访问与分享策略（与云文件交付中心一致）</label>
              <select v-model="docShareForm.visibility" class="select">
                <option value="private">仅自己私有（关闭外部分享链接）</option>
                <option value="public">公开扫码阅读（免登录在线阅读与下载）</option>
                <option value="passcode">口令保护访问（输入分享口令后阅读与下载）</option>
              </select>
            </div>
            <div v-if="docShareForm.visibility === 'passcode'" class="field">
              <label>设置访问口令（4-32 位{{ activeDoc.share?.hasPasscode ? '，留空保持原口令' : '' }}）</label>
              <input v-model="docShareForm.passcode" class="input" placeholder="如：doc2026" />
            </div>
            <div class="share-meta-box">
              <div><strong>所属目录：</strong>{{ activeDoc.folder || '默认目录' }}</div>
              <div><strong>累计扫码阅读：</strong>{{ activeDoc.share?.viewCount || 0 }} 次</div>
              <div v-if="activeDoc.share?.shareUrl">
                <strong>在线阅读页：</strong>
                <a :href="activeDoc.share.shareUrl" target="_blank" style="color: #38bdf8;">在新窗口打开预览</a>
              </div>
            </div>
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              <button class="btn btn-primary" :disabled="savingDocShare" @click="saveDocShare">
                <SvgIcon name="check" :size="14" />
                <span>{{ savingDocShare ? '保存中...' : '保存并生效' }}</span>
              </button>
              <button v-if="activeDoc.share?.shareUrl" class="btn" @click="copyDocShareUrl(activeDoc.share.shareUrl)">
                <SvgIcon name="copy" :size="13" />
                <span>复制分享链接</span>
              </button>
            </div>
          </div>

          <div class="share-qr-col">
            <template v-if="activeDoc.share?.visibility !== 'private' && activeDoc.share?.shareUrl">
              <QrCodeSvg
                :url="buildPublicShareUrl(activeDoc.share.shareUrl)"
                :size="210"
                :caption="activeDoc.share.visibility === 'passcode' ? '扫码输入口令阅读文档' : '手机扫码即刻在线阅读'"
                :show-url="true"
              />
            </template>
            <div v-else class="qr-locked-box">
              <div class="icon-box" style="width: 48px; height: 48px; border-radius: 14px;">
                <SvgIcon name="lock" :size="22" />
              </div>
              <strong>当前仅本人可见</strong>
              <p>在左侧选择「公开扫码阅读」或「口令保护访问」并保存，即可生成离线高清二维码与在线阅读链接。</p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Markdown to Word (.docx) Dual-Mode Workshop Modal -->
    <div v-if="showWordModal" class="modal-mask" @click.self="showWordModal = false">
      <div class="modal-box modal-wide">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="file-text" :size="18" />
            <span>文档转 Word (.docx) · {{ activeDoc?.fileName }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showWordModal = false"><SvgIcon name="x" :size="14" /></button>
        </div>

        <div class="tabs">
          <button class="tab-btn" :class="{ active: wordTab === 'builtin' }" @click="wordTab = 'builtin'">
            <SvgIcon name="download" :size="14" />
            <span>内置格式一键转换下载</span>
          </button>
          <button class="tab-btn" :class="{ active: wordTab === 'ai' }" @click="wordTab = 'ai'">
            <SvgIcon name="sparkles" :size="14" />
            <span>AI 润色转换并自动上传</span>
          </button>
          <button class="tab-btn" :class="{ active: wordTab === 'history' }" @click="wordTab = 'history'; loadWordExports()">
            <SvgIcon name="clock" :size="14" />
            <span>转换记录 ({{ wordExports.length }})</span>
          </button>
        </div>

        <!-- Tab 1: Built-in 5 Formats -->
        <div v-if="wordTab === 'builtin'" class="form-grid">
          <div class="field">
            <label>选择内置 Word 排版格式（纯引擎即时生成标准 .docx）</label>
            <div class="tpl-grid">
              <button
                v-for="tpl in wordTemplates"
                :key="tpl.id"
                type="button"
                class="tpl-card"
                :class="{ active: wordForm.template_id === tpl.id }"
                @click="wordForm.template_id = tpl.id"
              >
                <div class="tpl-accent" :style="{ background: tpl.accentColor }"></div>
                <div class="tpl-card-body">
                  <div class="tpl-card-head">
                    <strong>{{ tpl.name }}</strong>
                    <span v-if="wordForm.template_id === tpl.id" class="badge badge-indigo">已选</span>
                  </div>
                  <div class="tpl-sub">{{ tpl.subtitle }}</div>
                  <div class="tpl-spec">{{ tpl.fontSpec }}</div>
                  <div class="tpl-best">适用：{{ tpl.bestFor }}</div>
                </div>
              </button>
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>封面副标题 / 摘要（选填）</label>
              <input v-model="wordForm.subtitle" class="input" placeholder="如：全国科创大赛核心方案文档" />
            </div>
            <div class="field">
              <label>封面作者署名（选填）</label>
              <input v-model="wordForm.author" class="input" placeholder="留空默认当前账号昵称" />
            </div>
          </div>

          <div class="word-switches">
            <label class="switch-pill">
              <input type="checkbox" v-model="wordForm.include_cover" />
              <span>生成独立风格封面页</span>
            </label>
            <label class="switch-pill">
              <input type="checkbox" v-model="wordForm.include_header_footer" />
              <span>包含页眉与动态页码</span>
            </label>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap;">
            <button class="btn" :disabled="exportingWord" @click="runBuiltinWordExport(true)">
              <SvgIcon name="upload" :size="14" />
              <span>{{ exportingWord ? '处理中...' : '转换并归档至云文件库' }}</span>
            </button>
            <button class="btn btn-primary" :disabled="exportingWord" @click="runBuiltinWordExport(false)">
              <SvgIcon name="download" :size="14" />
              <span>{{ exportingWord ? '正在生成 .docx...' : '立即转换并下载 Word' }}</span>
            </button>
          </div>
        </div>

        <!-- Tab 2: AI Skill Conversion & Upload -->
        <div v-else-if="wordTab === 'ai'" class="form-grid">
          <div class="ai-tip-box">
            <SvgIcon name="bot" :size="18" />
            <div>
              <strong>内置 `md-to-word` 技能协同</strong>
              <p>派发智能体深度阅读并润色当前文档（优化结构、补全执行摘要与规范表格），按所选排版风格生成 `.docx` 后自动上传至云文件库与会话。</p>
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>选择执行转换的智能体</label>
              <select v-model="aiWordForm.agent_id" class="select">
                <option v-for="ag in availableAgents" :key="ag.id" :value="ag.id">{{ ag.name || ag.id }} ({{ ag.id }})</option>
              </select>
            </div>
            <div class="field">
              <label>目标 Word 排版格式</label>
              <select v-model="aiWordForm.template_id" class="select">
                <option v-for="tpl in wordTemplates" :key="tpl.id" :value="tpl.id">{{ tpl.name }} — {{ tpl.subtitle }}</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>AI 润色与转换要求（可点击快捷指令）</label>
            <div class="quick-prompts">
              <button
                type="button"
                class="btn btn-sm"
                @click="aiWordForm.prompt = '请将本文档润色为正式比赛申报书语气，补全执行摘要与核心指标对照表，按商务汇报版生成 Word 并上传'"
              >
                <span>润色为比赛申报书</span>
              </button>
              <button
                type="button"
                class="btn btn-sm"
                @click="aiWordForm.prompt = '请按政府/企业公文规范整理段落结构与编号层级，去除口语化表达，按公文规范版转换为 Word 并上传'"
              >
                <span>规范为正式公文</span>
              </button>
              <button
                type="button"
                class="btn btn-sm"
                @click="aiWordForm.prompt = '请提炼技术架构亮点与接口参数表，优化代码块说明，按技术文档版转换为 Word 并上传'"
              >
                <span>重构为技术白皮书</span>
              </button>
            </div>
            <textarea
              v-model="aiWordForm.prompt"
              class="textarea"
              style="margin-top: 8px; min-height: 110px;"
              placeholder="输入你希望 AI 如何润色、补充或重排这篇文档，随后自动生成 Word 并上传..."
            ></textarea>
          </div>

          <div class="word-switches">
            <label class="switch-pill">
              <input type="checkbox" v-model="aiWordForm.include_cover" />
              <span>要求 AI 生成独立封面页</span>
            </label>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px;">
            <button class="btn" @click="showWordModal = false">取消</button>
            <button class="btn btn-primary" :disabled="dispatchingAiWord" @click="runAiWordConvert">
              <SvgIcon name="sparkles" :size="14" />
              <span>{{ dispatchingAiWord ? '正在派发智能体...' : '派发 AI 转换并自动上传' }}</span>
            </button>
          </div>
        </div>

        <!-- Tab 3: Word Export & Upload History -->
        <div v-else class="form-grid">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span style="font-size: 12.5px; color: var(--text-secondary);">包含内置归档与 AI 智能体转换上传的全部 `.docx` 交付文件</span>
            <div style="display: flex; gap: 6px;">
              <button class="btn btn-sm btn-primary" @click="goToWordLibrary">
                <SvgIcon name="qr-code" :size="13" />
                <span>去交付库扫码分享</span>
              </button>
              <button class="btn btn-sm" @click="loadWordExports">
                <SvgIcon name="refresh" :size="13" />
                <span>刷新状态</span>
              </button>
            </div>
          </div>
          <div v-if="!wordExports.length" class="empty-state">
            <div class="icon-box"><SvgIcon name="file-text" :size="20" /></div>
            <h4>暂无 Word 转换记录</h4>
            <p>可使用「转换并归档至云文件库」或「AI 润色转换并自动上传」生成可长期复用的 `.docx` 文档。</p>
          </div>
          <div v-else class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>文件名 / 任务说明</th>
                  <th>来源与模板</th>
                  <th>状态</th>
                  <th>大小 / 时间</th>
                  <th style="text-align: right;">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="exp in wordExports" :key="exp.taskId">
                  <td>
                    <div style="font-weight: 700;">{{ exp.fileName || '等待智能体生成 .docx...' }}</div>
                    <div style="font-size: 11.5px; color: var(--text-muted);">{{ exp.prompt }}</div>
                    <div v-if="exp.errorMessage" style="font-size: 11.5px; color: #fb7185;">{{ exp.errorMessage }}</div>
                  </td>
                  <td>
                    <span class="badge" :class="exp.source === 'agent' ? 'badge-cyan' : 'badge-indigo'">
                      {{ exp.source === 'agent' ? `AI (${exp.agentId})` : '内置引擎' }}
                    </span>
                    <span v-if="exp.templateName" class="badge" style="margin-left: 4px;">{{ exp.templateName }}</span>
                  </td>
                  <td>
                    <span class="badge" :class="exp.status === 'completed' ? 'badge-green' : exp.status === 'failed' ? 'badge-rose' : 'badge-amber'">
                      {{ wordStatusLabel(exp.status) }}
                    </span>
                  </td>
                  <td style="font-size: 12px; color: var(--text-muted);">
                    <div>{{ exp.fileSize ? `${(exp.fileSize / 1024).toFixed(1)} KB` : '--' }}</div>
                    <div>{{ formatTime(exp.updatedAt || exp.createdAt) }}</div>
                  </td>
                  <td style="text-align: right; white-space: nowrap;">
                    <button v-if="exp.fileUrl" class="btn btn-sm btn-primary" @click="downloadArchivedWord(exp)">
                      <SvgIcon name="download" :size="12" />
                      <span>下载 .docx</span>
                    </button>
                    <span v-else style="font-size: 12px; color: var(--text-muted);">处理中</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- Document-driven AI Project Creation Modal -->
    <div v-if="showGenModal && activeDoc" class="modal-mask" @click.self="closeGenerateModal">
      <div class="modal-box" style="max-width: 620px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon :name="getProjectKindMeta(genForm.kind).icon" :size="18" />
            <span>文档驱动 · 智造{{ getProjectKindMeta(genForm.kind).label }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="closeGenerateModal">
            <SvgIcon name="x" :size="14" />
          </button>
        </div>

        <div class="gen-doc-banner">
          <SvgIcon name="file-text" :size="15" />
          <div style="min-width: 0; flex: 1;">
            <div class="gen-doc-title">{{ activeDoc.fileName }}</div>
            <div class="gen-doc-sub">提交时将自动保存当前文档，并携全文内容派发给所选智能体与模型进行创作</div>
          </div>
          <span class="badge badge-indigo">
            {{ getProjectKindMeta(genForm.kind).aiLabel }}
          </span>
        </div>

        <div class="form-grid" style="margin-top: 14px;">
          <div class="field">
            <label>目标智造形态 <span class="req-star">*</span></label>
            <select v-model="genForm.kind" class="select" :disabled="submittingGen">
              <option value="slides">交互式演讲 PPT（动态 ECharts + .pptx 导出 + 手机遥控）</option>
              <option value="miniapp">AI 小程序（全栈工具 / 业务应用）</option>
              <option value="minigame">AI 小游戏（Canvas / LoomGame SDK）</option>
              <option value="dashboard">可视化数据大屏（Apache ECharts 5）</option>
              <option value="scene3d">3D 交互展厅 / 数字孪生（Three.js WebGL）</option>
              <option value="promo">动态宣传视频 / 海报（1080p MP4 + PNG 导出）</option>
            </select>
          </div>
          <div class="field">
            <div class="gen-field-label-row">
              <label>选择执行智能体 <span class="req-star">*</span></label>
              <span
                v-if="genForm.agent_id"
                class="badge"
                :class="isGenAgentBusy ? 'badge-amber' : 'badge-green'"
              >
                <SvgIcon :name="isGenAgentBusy ? 'activity' : 'check-circle'" :size="11" />
                <span>{{ isGenAgentBusy ? `所选会话工作中：${genBusyLabel}` : '所选会话空闲，可提交' }}</span>
              </span>
            </div>
            <select
              v-model="genForm.agent_id"
              class="select"
              :disabled="loadingGenAgents || submittingGen"
              @change="onGenAgentChange"
            >
              <option value="" disabled>{{ loadingGenAgents ? '正在加载可用智能体...' : '请选择智能体' }}</option>
              <option v-for="a in availableAgents" :key="a.id" :value="a.id">
                {{ a.name }} ({{ a.id }})
              </option>
            </select>
            <div v-if="!loadingGenAgents && !availableAgents.length" class="gen-field-hint err">
              当前账号暂无可用的智能体，请联系管理员分配访问权限。
            </div>
          </div>

          <div class="field">
            <label>选择执行模型 <span class="req-star">*</span></label>
            <select
              v-model="genForm.model"
              class="select"
              :disabled="!genForm.agent_id || loadingGenModels || submittingGen"
            >
              <option value="" disabled>
                {{ loadingGenModels ? '正在加载可用模型...' : (genModels.length ? '请选择模型' : '当前智能体暂无可用模型') }}
              </option>
              <option v-for="m in genModels" :key="m.model" :value="m.model">
                {{ m.label || m.model }}
              </option>
            </select>
            <div v-if="!loadingGenModels && genForm.agent_id && !genModels.length" class="gen-field-hint err">
              当前角色在该智能体下无可用模型，请切换智能体或联系管理员在角色管理中授权模型。
            </div>
          </div>

          <div class="field">
            <div class="gen-field-label-row">
              <label>执行会话 <span class="req-star">*</span></label>
              <span v-if="genForm.session_id === '__new__'" class="badge badge-cyan">全新上下文</span>
            </div>
            <select
              v-model="genForm.session_id"
              class="select"
              :disabled="!genForm.agent_id || loadingGenSessions || submittingGen"
              @change="onGenSessionChange"
            >
              <option value="__new__">＋ 新会话（默认，独立上下文）</option>
              <option v-for="s in genSessions" :key="s.id" :value="s.id">
                {{ s.title || '未命名会话' }} · {{ s.message_count }} 条{{ s.busy ? ' · 处理中' : '' }}
              </option>
            </select>
            <div class="gen-field-hint">
              选「新会话」让本次智造从零上下文开始，无论智能体是否在别处忙碌都立即可用；选已有会话则复用它的历史与记忆。
            </div>
          </div>

          <div class="field">
            <label>需求补齐 <span class="opt-tag">（可选）</span></label>
            <textarea
              v-model="genForm.extraPrompt"
              class="textarea"
              rows="5"
              :disabled="submittingGen"
              placeholder="可选：补充界面视觉风格、核心交互细节、数据结构、边界条件或额外功能诉求；留空则完全基于当前云文档内容进行智造..."
            ></textarea>
          </div>

          <div v-if="isGenAgentBusy" class="gen-busy-alert">
            <SvgIcon name="alert-triangle" :size="16" />
            <div>
              <strong>所选会话正在工作中，暂不可提交创作</strong>
              <p>
                该会话正在执行「{{ genBusyLabel }}」。为避免冲突或打断进行中的任务，请等待其完成、换一个空闲会话，或改选「新会话」后提交。
              </p>
            </div>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px;">
            <button class="btn" :disabled="submittingGen" @click="closeGenerateModal">取消</button>
            <button
              class="btn btn-primary"
              :disabled="submittingGen || loadingGenAgents || loadingGenModels || !genForm.agent_id || !genForm.model || isGenAgentBusy"
              @click="submitGenerateProject"
            >
              <SvgIcon name="rocket" :size="14" />
              <span>{{ submittingGen ? '校验并提交中...' : `开始智造${getProjectKindMeta(genForm.kind).shortLabel}` }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 提交中遮罩：等服务端建好项目与会话后再跳转 -->
    <DispatchOverlay
      :show="submittingGen"
      title="正在提交智造任务"
      description="服务端正在初始化项目目录、创建对应会话并把文档需求派发给智能体，完成后自动跳转到 AI 智造工坊。"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { marked } from 'marked';
import { api } from '../api/client';
import { buildPublicShareUrl, sessionStore, showToast } from '../stores/session';
import { useDispatchSession } from '../utils/dispatch-session';
import { getProjectKindMeta, type ProjectKind } from '../utils/projectKinds';
import SvgIcon from '../components/SvgIcon.vue';
import DispatchOverlay from '../components/DispatchOverlay.vue';
import { rememberLastSession } from '../utils/session-storage';
import QrCodeSvg from '../components/QrCodeSvg.vue';

const emit = defineEmits<{
  (e: 'navigate', tab: string): void;
  (e: 'open-studio', payload: { agentId: string; model?: string; sessionId?: string }): void;
}>();

const documents = ref<any[]>([]);
const folders = ref<Array<{ name: string; count: number }>>([]);
const folderFilter = ref('');
const keyword = ref('');
const loading = ref(false);
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);
const totalPages = ref(1);

const activeDoc = ref<any>(null);
const content = ref('');
const metaTitle = ref('');
const metaFolder = ref('默认目录');
const saving = ref(false);

const showCreate = ref(false);
const createForm = ref({ file_name: '', folder: '需求文档', summary: '', content: '' });

const showGenModal = ref(false);
const loadingGenAgents = ref(false);
const loadingGenModels = ref(false);
const submittingGen = ref(false);
const genModels = ref<any[]>([]);
const genForm = ref<{
  kind: ProjectKind;
  agent_id: string;
  session_id: string;
  model: string;
  extraPrompt: string;
}>({
  kind: 'miniapp',
  agent_id: '',
  session_id: '__new__',
  model: '',
  extraPrompt: '',
});

/**
 * 与项目管理中心同一套派发口径：新会话必定可用，只有复用已有会话才判断空闲。
 */
const {
  sessions: genSessions,
  loadingSessions: loadingGenSessions,
  isBusy: isGenAgentBusy,
  busyLabel: genBusyLabel,
  loadSessions: loadGenSessions,
  refreshBusy: refreshGenBusy,
  ensureIdle: ensureGenIdle,
  reset: resetGenDispatch,
} = useDispatchSession({
  agentId: computed(() => genForm.value.agent_id),
  sessionId: computed({
    get: () => genForm.value.session_id,
    set: (value: string) => {
      genForm.value.session_id = value;
    },
  }),
});

const showDocShare = ref(false);
const savingDocShare = ref(false);
const docShareForm = ref<{ visibility: 'private' | 'public' | 'passcode'; passcode: string }>({
  visibility: 'public',
  passcode: '',
});

const showWordModal = ref(false);
const wordTab = ref<'builtin' | 'ai' | 'history'>('builtin');
const wordTemplates = ref<any[]>([]);
const wordExports = ref<any[]>([]);
const availableAgents = ref<any[]>([]);
const exportingWord = ref(false);
const dispatchingAiWord = ref(false);
const wordForm = ref({
  template_id: 'business_modern',
  subtitle: '',
  author: '',
  include_cover: true,
  include_header_footer: true,
});
const aiWordForm = ref({
  agent_id: 'nova',
  template_id: 'business_modern',
  include_cover: true,
  prompt: '',
});

const renderedHtml = computed(() => marked.parse(content.value || '*空白文档*', { async: false }) as string);

function visibilityLabel(v?: string) {
  return ({ public: '公开分享', passcode: '口令访问', private: '仅自己私有' } as Record<string, string>)[v || 'private'] || '仅自己私有';
}
function visibilityIcon(v?: string) {
  return ({ public: 'globe', passcode: 'key', private: 'lock' } as Record<string, string>)[v || 'private'] || 'lock';
}
function shareBadgeClass(v?: string) {
  if (v === 'public') return 'badge-green';
  if (v === 'passcode') return 'badge-amber';
  return '';
}

async function load() {
  loading.value = true;
  try {
    const res = await api.listDocuments({
      folder: folderFilter.value,
      keyword: keyword.value.trim(),
      page: page.value,
      page_size: pageSize.value,
    });
    documents.value = res.documents || [];
    folders.value = res.folders || [];
    total.value = typeof res.total === 'number' ? res.total : documents.value.length;
    totalPages.value = Math.max(1, Number(res.totalPages || Math.ceil(total.value / pageSize.value) || 1));
    if (typeof res.page === 'number' && res.page >= 1) {
      page.value = Math.min(res.page, totalPages.value);
    }
    if (activeDoc.value) {
      const refreshed = documents.value.find((d) => d.id === activeDoc.value.id);
      if (refreshed) activeDoc.value = refreshed;
    } else if (documents.value.length) {
      await selectDoc(documents.value[0]);
    }
  } catch (err: any) {
    showToast(err?.message || '加载文档失败', 'error');
  } finally {
    loading.value = false;
  }
}

function applyFilter() {
  page.value = 1;
  load();
}

function selectFolder(name: string) {
  folderFilter.value = name;
  page.value = 1;
  load();
}

function goToPage(target: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(target || 1)));
  if (clamped === page.value && documents.value.length > 0) return;
  page.value = clamped;
  load();
}

function onPageSizeChange() {
  page.value = 1;
  load();
}

async function selectDoc(doc: any) {
  activeDoc.value = doc;
  metaTitle.value = doc.fileName;
  metaFolder.value = doc.folder || '默认目录';
  try {
    const file = await api.readDocumentContent(doc.id);
    content.value = file.content || '';
  } catch {
    content.value = '';
  }
}

async function submitCreate() {
  if (!createForm.value.file_name.trim()) {
    showToast('请填写文档标题', 'error');
    return;
  }
  try {
    const created = await api.createDocument(createForm.value);
    showCreate.value = false;
    createForm.value = { file_name: '', folder: '需求文档', summary: '', content: '' };
    showToast('文档已创建', 'success');
    page.value = 1;
    await load();
    await selectDoc(created);
  } catch (err: any) {
    showToast(err?.message || '创建失败', 'error');
  }
}

async function saveDoc() {
  if (!activeDoc.value) return;
  saving.value = true;
  try {
    await api.saveDocumentContent(activeDoc.value.id, content.value);
    const updated = await api.updateDocument(activeDoc.value.id, {
      file_name: metaTitle.value,
      folder: metaFolder.value,
    });
    activeDoc.value = updated;
    showToast('文档已保存', 'success');
    await load();
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'error');
  } finally {
    saving.value = false;
  }
}

async function loadGenAgentModels(agentId: string) {
  genModels.value = [];
  genForm.value.model = '';
  if (!agentId) return;
  loadingGenModels.value = true;
  try {
    const res = await api.agentModels(agentId);
    if (genForm.value.agent_id !== agentId) return;
    const list = Array.isArray(res?.models) ? res.models : [];
    genModels.value = list;
    const preferred = String(res?.selection?.model || '').trim();
    if (preferred && list.some((m: any) => m.model === preferred)) {
      genForm.value.model = preferred;
    } else if (list.length > 0) {
      genForm.value.model = list[0].model;
    }
    // 忙碌状态按「所选会话」判定，不消费智能体级 busy。
  } catch (err: any) {
    showToast(err?.message || '加载可用模型失败', 'error');
  } finally {
    loadingGenModels.value = false;
  }
}

async function openGenerateModal(kind: ProjectKind) {
  if (!activeDoc.value) return;
  genForm.value = {
    kind,
    agent_id: '',
    session_id: '__new__',
    model: '',
    extraPrompt: '',
  };
  genModels.value = [];
  resetGenDispatch();
  showGenModal.value = true;

  loadingGenAgents.value = true;
  try {
    const res = await api.agents();
    availableAgents.value = Array.isArray(res?.agents) ? res.agents : [];
    if (availableAgents.value.length > 0) {
      // Prefer an idle agent by default if possible
      const busySet = new Set(
        sessionStore.activeActivities.filter((a) => a.status === 'running').map((a) => a.agent_id),
      );
      const idleFirst = availableAgents.value.find((a) => !busySet.has(a.id));
      genForm.value.agent_id = (idleFirst || availableAgents.value[0]).id;
    }
  } catch (err: any) {
    showToast(err?.message || '加载可用智能体失败', 'error');
  } finally {
    loadingGenAgents.value = false;
  }

  if (genForm.value.agent_id) {
    await Promise.all([
      loadGenAgentModels(genForm.value.agent_id),
      loadGenSessions(genForm.value.agent_id),
    ]);
  }
}

function closeGenerateModal() {
  if (submittingGen.value) return;
  showGenModal.value = false;
}

async function onGenAgentChange() {
  genForm.value.session_id = '__new__';
  await Promise.all([
    loadGenAgentModels(genForm.value.agent_id),
    loadGenSessions(genForm.value.agent_id),
  ]);
}

async function onGenSessionChange() {
  await refreshGenBusy();
}

async function submitGenerateProject() {
  if (!activeDoc.value) return;
  const agentId = genForm.value.agent_id.trim();
  const model = genForm.value.model.trim();
  if (!agentId) {
    showToast('请选择执行智能体', 'error');
    return;
  }
  if (!model) {
    showToast('请选择执行模型', 'error');
    return;
  }

  // 新会话永远可派发；只有复用已有会话才需要确认它空闲。
  const blocked = await ensureGenIdle();
  if (blocked) {
    showToast(blocked, 'error');
    return;
  }

  submittingGen.value = true;
  try {
    await saveDoc();
    const extra = genForm.value.extraPrompt.trim();
    const basePrompt = `请基于文档《${activeDoc.value.fileName}》完成开发与构建`;
    const fullPrompt = extra ? `${basePrompt}。\n\n补充需求：\n${extra}` : basePrompt;

    const created = await api.createProject({
      kind: genForm.value.kind,
      mode: 'ai',
      name: activeDoc.value.fileName.replace(/\.md$/i, ''),
      document_id: activeDoc.value.id,
      agent_id: agentId,
      session_id: genForm.value.session_id || '__new__',
      model,
      prompt: fullPrompt,
    });

    // 与项目管理中心一致：记住并透传服务端实际写入的会话，工坊才能精准接管。
    const createdSessionId = String(created?.session_id || '').trim();
    if (createdSessionId) rememberLastSession(agentId, createdSessionId);

    const kindLabel = getProjectKindMeta(genForm.value.kind).shortLabel;
    showGenModal.value = false;
    showToast(`已派发智能体开始智造${kindLabel}，正在跳转至 AI 智造工坊`, 'success');
    emit('open-studio', { agentId, model, sessionId: createdSessionId });
  } catch (err: any) {
    showToast(err?.message || '提交智造任务失败', 'error');
  } finally {
    submittingGen.value = false;
  }
}

function openDocShare() {
  if (!activeDoc.value) return;
  docShareForm.value = {
    visibility: activeDoc.value.share?.visibility || 'public',
    passcode: '',
  };
  showDocShare.value = true;
}

async function saveDocShare() {
  if (!activeDoc.value) return;
  savingDocShare.value = true;
  try {
    const res = await api.updateDocumentShare(activeDoc.value.id, {
      visibility: docShareForm.value.visibility,
      passcode: docShareForm.value.passcode.trim() || undefined,
    });
    if (res?.share) {
      activeDoc.value = {
        ...activeDoc.value,
        visibility: res.share.visibility,
        share: res.share,
      };
    }
    docShareForm.value.passcode = '';
    showToast(
      docShareForm.value.visibility === 'private' ? '已关闭外部分享，恢复仅本人可见' : '文档分享链接与二维码已生效',
      'success',
    );
    await load();
  } catch (err: any) {
    showToast(err?.message || '保存分享设置失败', 'error');
  } finally {
    savingDocShare.value = false;
  }
}

async function copyDocShareUrl(relativeUrl: string) {
  const full = buildPublicShareUrl(relativeUrl);
  try {
    await navigator.clipboard.writeText(full);
    showToast(`已复制文档分享链接：${full}`, 'success');
  } catch {
    showToast(full, 'info');
  }
}

function exportMd() {
  if (!activeDoc.value) return;
  const blob = new Blob([content.value], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = activeDoc.value.fileName.endsWith('.md') ? activeDoc.value.fileName : `${activeDoc.value.fileName}.md`;
  a.click();
}

function wordStatusLabel(s: string) {
  return ({ completed: '已完成', running: '转换中', pending: '已派发', failed: '失败' } as Record<string, string>)[s] || s;
}

function formatTime(ts: number) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function loadWordExports() {
  if (!activeDoc.value) return;
  try {
    const res = await api.documentWordExports(activeDoc.value.id);
    wordExports.value = res.items || [];
  } catch {
    wordExports.value = [];
  }
}

async function openWordModal() {
  if (!activeDoc.value) return;
  wordTab.value = 'builtin';
  wordForm.value.subtitle = activeDoc.value.summary || '';
  showWordModal.value = true;
  try {
    const [tplRes, agRes] = await Promise.all([
      wordTemplates.value.length ? Promise.resolve({ items: wordTemplates.value }) : api.documentWordTemplates(),
      availableAgents.value.length ? Promise.resolve({ agents: availableAgents.value }) : api.agents().catch(() => ({ agents: [] })),
    ]);
    wordTemplates.value = tplRes.items || [];
    availableAgents.value = agRes.agents || [];
    if (availableAgents.value.length && !availableAgents.value.some((a) => a.id === aiWordForm.value.agent_id)) {
      aiWordForm.value.agent_id = availableAgents.value[0].id;
    }
    await loadWordExports();
  } catch (err: any) {
    showToast(err?.message || '加载 Word 模板失败，请确认网关已重启至最新版本', 'error');
  }
}

async function runBuiltinWordExport(saveToFiles: boolean) {
  if (!activeDoc.value) return;
  exportingWord.value = true;
  try {
    const payload = {
      template_id: wordForm.value.template_id,
      subtitle: wordForm.value.subtitle,
      author: wordForm.value.author,
      include_cover: wordForm.value.include_cover,
      include_header_footer: wordForm.value.include_header_footer,
      content: content.value,
    };
    if (saveToFiles) {
      const res = await api.exportDocumentWordArchive(activeDoc.value.id, payload);
      showToast(`已生成「${res.template_name}」Word 并归档：${res.file_name}`, 'success');
      await loadWordExports();
      wordTab.value = 'history';
    } else {
      const { blob, fileName } = await api.downloadDocumentWord(activeDoc.value.id, payload);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`已导出下载：${fileName}`, 'success');
    }
  } catch (err: any) {
    showToast(err?.message || '转换 Word 失败', 'error');
  } finally {
    exportingWord.value = false;
  }
}

async function downloadArchivedWord(exp: any) {
  try {
    await api.downloadProtectedFile(exp.fileUrl, exp.fileName || 'document.docx');
    showToast(`已开始下载：${exp.fileName || 'document.docx'}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '下载失败', 'error');
  }
}

function goToWordLibrary() {
  showWordModal.value = false;
  emit('navigate', 'files');
}

async function runAiWordConvert() {
  if (!activeDoc.value) return;
  dispatchingAiWord.value = true;
  try {
    await saveDoc();
    const res = await api.aiConvertDocumentWord(activeDoc.value.id, {
      agent_id: aiWordForm.value.agent_id,
      template_id: aiWordForm.value.template_id,
      include_cover: aiWordForm.value.include_cover,
      prompt: aiWordForm.value.prompt.trim(),
    });
    showToast(`已派发智能体 (${res.agent_id}) 按「${res.template_name}」润色转换 Word 并自动上传`, 'success');
    await loadWordExports();
    wordTab.value = 'history';
  } catch (err: any) {
    showToast(err?.message || '派发 AI 转换失败', 'error');
  } finally {
    dispatchingAiWord.value = false;
  }
}

async function removeDoc() {
  if (!activeDoc.value) return;
  if (!confirm(`确定删除文档「${activeDoc.value.fileName}」？`)) return;
  try {
    await api.deleteDocument(activeDoc.value.id);
    activeDoc.value = null;
    content.value = '';
    showToast('文档已删除', 'success');
    if (documents.value.length <= 1 && page.value > 1) {
      page.value -= 1;
    }
    await load();
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

onMounted(load);
</script>

<style scoped>
.docs-layout { display: grid; grid-template-columns: 300px 1fr; gap: 16px; height: calc(100vh - 102px); min-height: 580px; }
@media (max-width: 960px) { .docs-layout { grid-template-columns: 1fr; height: auto; } }
.doc-sidebar, .doc-editor-wrap { display: flex; flex-direction: column; overflow: hidden; }
.side-head { display: flex; justify-content: space-between; align-items: center; padding: 14px; border-bottom: 1px solid var(--border-subtle); }
.scope-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.folder-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.doc-list { flex: 1; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.doc-pagination {
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface-solid);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.doc-page-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--text-secondary);
}
.doc-size-picker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.doc-size-select {
  width: 64px;
  padding: 3px 6px;
  font-size: 11.5px;
}
.doc-page-nav {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}
.doc-page-indicator {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.doc-item { padding: 10px 12px; border-radius: 10px; cursor: pointer; border: 1px solid transparent; background: var(--bg-elevated); transition: border-color 0.16s ease; }
.doc-item:hover { border-color: var(--border-strong); }
.doc-item.active { background: var(--brand-grad); color: #fff; }
.doc-name { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 13px; margin-bottom: 5px; word-break: break-all; }
.doc-sub { display: flex; justify-content: space-between; font-size: 11px; opacity: 0.8; }
.inline-meta { display: inline-flex; align-items: center; gap: 4px; }
.editor-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--border-subtle); }
.split-editor { flex: 1; display: grid; grid-template-columns: 1fr 1fr; min-height: 0; }
.md-input { border: none; border-radius: 0; border-right: 1px solid var(--border-subtle); resize: none; height: 100%; font-family: ui-monospace, Menlo, monospace; font-size: 13px; padding: 16px; }
.md-preview { padding: 16px 22px; overflow-y: auto; }
.tpl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.tpl-card {
  display: flex;
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  text-align: left;
  padding: 0;
  cursor: pointer;
  transition: border-color 0.16s ease, transform 0.16s ease;
}
.tpl-card:hover { border-color: var(--border-strong); transform: translateY(-1px); }
.tpl-card.active { border-color: var(--brand-1); box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.24); }
.tpl-accent { width: 7px; flex-shrink: 0; }
.tpl-card-body { padding: 11px 12px; display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0; }
.tpl-card-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 13.5px; }
.tpl-sub { font-size: 11.5px; color: var(--text-secondary); }
.tpl-spec { font-size: 11px; color: var(--text-muted); }
.tpl-best { font-size: 11px; color: var(--text-muted); margin-top: 2px; line-height: 1.4; }
.word-switches { display: flex; gap: 14px; flex-wrap: wrap; }
.switch-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 12px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  cursor: pointer;
}
.ai-tip-box {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 13px 15px;
  border-radius: 12px;
  background: rgba(99, 102, 241, 0.1);
  border: 1px solid rgba(99, 102, 241, 0.28);
  color: var(--text-primary);
}
.ai-tip-box p { margin: 4px 0 0; font-size: 12.5px; color: var(--text-secondary); line-height: 1.55; }
.quick-prompts { display: flex; gap: 6px; flex-wrap: wrap; }
.privacy-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--bg-elevated);
}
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
.gen-doc-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 13px;
  border-radius: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.gen-doc-title {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gen-doc-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
}
.gen-field-label-row {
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
.opt-tag {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--text-muted);
}
.gen-field-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 4px;
}
.gen-field-hint.err {
  color: #fb7185;
}
.gen-busy-alert {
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
.gen-busy-alert p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  line-height: 1.55;
}
</style>
