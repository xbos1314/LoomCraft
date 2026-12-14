<template>
  <div class="studio-wrap">
    <!-- Compact pane switcher for tablets / narrow windows / phones -->
    <div class="studio-mobile-tabs">
      <button
        type="button"
        class="studio-mobile-tab"
        :class="{ active: mobilePane === 'chat' }"
        @click="mobilePane = 'chat'"
      >
        <SvgIcon name="zap" :size="13" />
        <span>智能体对话</span>
      </button>
      <button
        type="button"
        class="studio-mobile-tab"
        :class="{ active: mobilePane === 'preview' }"
        @click="mobilePane = 'preview'"
      >
        <SvgIcon name="monitor" :size="13" />
        <span>实时预览</span>
        <span v-if="selectedProject || selectedDocument" class="studio-mobile-dot"></span>
      </button>
    </div>

    <div class="studio-layout" :class="[`mobile-pane-${mobilePane}`, { 'preview-collapsed': previewCollapsed }]">
      <div class="chat-pane">
        <div class="pane-head">
          <div class="head-controls">
            <div ref="agentPickerRef" class="agent-picker-wrap">
              <button type="button" class="agent-picker-trigger" @click="toggleAgentPicker">
                <span class="agent-picker-ico" :class="currentAgent?.avatar_color || 'indigo'">
                  <SvgIcon :name="currentAgent?.avatar_icon || 'bot'" :size="13" />
                </span>
                <span class="agent-picker-name">{{ currentAgentDisplayName }}</span>
                <span v-if="currentAgent?.is_platform_builtin" class="agent-src-tag builtin">内置</span>
                <span v-else-if="currentAgent?.source_agent_id" class="agent-src-tag cloned">克隆</span>
                <svg class="agent-picker-caret" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
              </button>

              <div v-if="agentPickerOpen" class="agent-picker-popover">
                <div class="agent-picker-search">
                  <SvgIcon name="search" :size="13" />
                  <input
                    v-model="agentPickerQuery"
                    class="agent-picker-input"
                    placeholder="搜索我的独立智能体..."
                    @keydown.esc="agentPickerOpen = false"
                  />
                </div>
                <div class="agent-picker-list">
                  <template v-for="grp in groupedStudioAgents" :key="grp.key">
                    <div class="agent-group-label">{{ grp.label }}</div>
                    <button
                      v-for="ag in grp.items"
                      :key="ag.id"
                      type="button"
                      class="agent-picker-item"
                      :class="{ active: ag.id === selectedAgentId }"
                      @click="pickStudioAgent(ag.id)"
                    >
                      <span class="agent-picker-ico" :class="ag.avatar_color || 'indigo'">
                        <SvgIcon :name="ag.avatar_icon || 'bot'" :size="13" />
                      </span>
                      <div class="agent-picker-meta">
                        <div class="agent-picker-row">
                          <span class="agent-picker-title">{{ ag.name || ag.id }}</span>
                          <span v-if="ag.is_locked" class="agent-mini-badge">受保护</span>
                        </div>
                        <div class="agent-picker-desc">{{ ag.description || ag.category || ag.id }}</div>
                      </div>
                      <SvgIcon v-if="ag.id === selectedAgentId" name="check" :size="14" class="agent-check-ico" />
                    </button>
                  </template>
                  <div v-if="!groupedStudioAgents.length" class="agent-picker-empty">
                    没有匹配的专属智能体
                  </div>
                </div>
                <div class="agent-picker-foot">
                  <span class="agent-iso-tip">独立工作区 · 记忆隔离</span>
                  <button type="button" class="agent-plaza-link" @click="goToAgentPlaza">
                    <span>去模板广场克隆更多 →</span>
                  </button>
                </div>
              </div>
            </div>
            <div ref="sessionTriggerRef" class="session-trigger-wrap">
              <button
                type="button"
                class="session-trigger"
                :class="{ 'is-archived': currentSessionArchived, 'is-empty': !currentSessionId }"
                @click="toggleSessionMenu"
              >
                <SvgIcon name="message-square" :size="13" />
                <span class="session-trigger-name">{{ currentSessionTitle }}</span>
                <svg class="session-trigger-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
              </button>

              <div v-if="sessionMenuOpen" class="session-popover">
                <button type="button" class="session-popover-new" @click="startNewSession()">
                  <SvgIcon name="plus" :size="13" />
                  <span>开启新会话</span>
                </button>
                <div class="session-popover-list">
                  <button
                    v-for="s in sessions.slice(0, 8)"
                    :key="s.id"
                    type="button"
                    class="session-popover-item"
                    :class="{ active: s.id === currentSessionId }"
                    @click="selectSession(s.id)"
                  >
                    <span class="sp-title">
                      <SvgIcon v-if="s.pinned" name="pin" :size="11" class="sp-pin" />
                      {{ s.title || '未命名会话' }}
                    </span>
                    <span class="sp-meta">
                      {{ formatSessionTime(s.last_message_at) }} · {{ s.message_count }} 条
                    </span>
                    <span v-if="s.busy" class="sp-running" title="正在处理"></span>
                  </button>
                  <div v-if="!sessions.length && !sessionsLoading" class="session-popover-empty">
                    还没有会话，点上方「开启新会话」开始
                  </div>
                </div>
                <button type="button" class="session-popover-foot" @click="openSessionPicker()">
                  <span>全部会话与归档管理</span>
                  <SvgIcon name="chevron-right" :size="12" />
                </button>
              </div>
            </div>
            <select v-if="models.length" v-model="selectedModel" class="select pane-select model-select">
              <option value="">默认模型</option>
              <option v-for="m in models" :key="m.id || m.model" :value="m.id || m.model">{{ m.label || m.name || m.id || m.model }}</option>
            </select>
            <span class="badge" :class="currentActivity ? 'badge-cyan' : 'badge-green'">
              <SvgIcon :name="currentActivity ? 'activity' : 'check-circle'" :size="11" />
              <span>{{ currentActivity ? currentActivity.label : '就绪' }}</span>
            </span>
          </div>
          <div class="pane-head-actions">
            <button v-if="currentActivity" class="btn btn-sm btn-danger" @click="stopAgent">
              <SvgIcon name="stop" :size="12" />
              <span>停止</span>
            </button>
            <button class="btn btn-sm" @click="refreshMessages" title="刷新消息">
              <SvgIcon name="refresh" :size="13" />
            </button>
            <button class="btn btn-sm" @click="startNewSession()" title="清空当前对话，直接开始新的对话">
              <SvgIcon name="plus" :size="12" />
              <span>新会话</span>
            </button>
            <button class="btn btn-sm btn-brand" @click="openSessionPicker()" title="会话列表 / 归档 / 删除">
              <SvgIcon name="archive" :size="12" />
              <span>会话</span>
            </button>
          </div>
        </div>

        <div v-if="currentSessionArchived" class="session-archived-bar">
          <SvgIcon name="archive" :size="14" />
          <span>该会话已归档，仅可查看历史消息。取消归档后可继续对话。</span>
          <button type="button" class="btn btn-sm" @click="unarchiveSession(currentSession)">取消归档</button>
        </div>
        <div ref="msgBox" class="msg-list" @scroll.passive="onMsgListScroll">
          <div v-if="!messages.length" class="welcome-box">
            <div class="icon-box" style="width: 52px; height: 52px; margin: 0 auto 14px; border-radius: 16px;">
              <SvgIcon name="sparkles" :size="24" />
            </div>
            <h3>织机智造 · AI 智能体协同工坊</h3>
            <p>直接用自然语言指挥 AI 智能体创作全栈小程序、小游戏、数据大屏、交互式演讲 PPT、3D 展厅、动态宣传视频与云文档。</p>
            <div class="prompt-chips">
              <button
                v-for="(chip, index) in promptChips"
                :key="`${chip.label}-${index}`"
                class="btn btn-sm"
                @click="draft = chip.prompt"
              >
                <SvgIcon :name="chip.icon" :size="13" />
                <span>{{ chip.label }}</span>
              </button>
            </div>
          </div>
          <div v-for="m in messages" :key="m.id" class="msg-row" :class="m.direction === 'inbound' ? 'user' : 'assistant'">
            <div class="msg-bubble" :class="{ 'msg-bubble--media': hasPrimaryMedia(m) }">
              <!-- 1. Attached media / files (supports single and multiple attachments) -->
              <template v-if="hasPrimaryMedia(m)">
                <!-- 图片一律先渲染成占位卡片，点了才去取原图（避免一次会话里几十张大图直接下载解码）。 -->
                <div
                  v-if="getMessageImageAttachments(m).length === 1"
                  class="msg-image-chip"
                  role="button"
                  tabindex="0"
                  :title="`点击预览 ${getMessageImageAttachments(m)[0].fileName || '图片'}`"
                  @click="openMessageImage(m, 0)"
                  @keydown.enter.prevent="openMessageImage(m, 0)"
                  @keydown.space.prevent="openMessageImage(m, 0)"
                >
                  <span class="msg-image-chip__ico"><SvgIcon name="image" :size="15" /></span>
                  <span class="msg-image-chip__body">
                    <span class="msg-image-chip__name" :title="getMessageImageAttachments(m)[0].fileName || '图片'">{{ getMessageImageAttachments(m)[0].fileName || '图片' }}</span>
                    <span class="msg-image-chip__meta">
                      点击预览<span v-if="getMessageImageAttachments(m)[0].fileSize"> · {{ formatFileSize(getMessageImageAttachments(m)[0].fileSize || 0) }}</span>
                    </span>
                  </span>
                  <button
                    type="button"
                    class="msg-image-chip__btn"
                    title="下载图片"
                    @click.stop="downloadChatFile(getMessageImageAttachments(m)[0].fileUrl, getMessageImageAttachments(m)[0].fileName || 'image.png')"
                  >
                    <SvgIcon name="download" :size="13" />
                  </button>
                </div>

                <div
                  v-else-if="getMessageImageAttachments(m).length > 1"
                  class="msg-image-stack"
                >
                  <div
                    v-for="(att, attIdx) in visibleImageAttachments(m)"
                    :key="`${att.fileUrl}_${attIdx}`"
                    class="msg-image-chip msg-image-chip--compact"
                    role="button"
                    tabindex="0"
                    :title="`点击预览 ${att.fileName || `图片 ${attIdx + 1}`}`"
                    @click="openMessageImage(m, attIdx)"
                    @keydown.enter.prevent="openMessageImage(m, attIdx)"
                    @keydown.space.prevent="openMessageImage(m, attIdx)"
                  >
                    <span class="msg-image-chip__ico"><SvgIcon name="image" :size="14" /></span>
                    <span class="msg-image-chip__body">
                      <span class="msg-image-chip__name" :title="att.fileName || `图片 ${attIdx + 1}`">{{ att.fileName || `图片 ${attIdx + 1}` }}</span>
                      <span v-if="att.fileSize" class="msg-image-chip__meta">{{ formatFileSize(att.fileSize) }}</span>
                    </span>
                    <button
                      type="button"
                      class="msg-image-chip__btn"
                      title="下载图片"
                      @click.stop="downloadChatFile(att.fileUrl, att.fileName || 'image.png')"
                    >
                      <SvgIcon name="download" :size="13" />
                    </button>
                  </div>
                  <button
                    v-if="getMessageImageAttachments(m).length > IMAGE_CHIP_PREVIEW_LIMIT"
                    type="button"
                    class="msg-image-more"
                    @click="toggleImageGroup(m.id)"
                  >
                    <SvgIcon :name="isImageGroupExpanded(m.id) ? 'chevron-up' : 'chevron-down'" :size="13" />
                    <span>
                      {{ isImageGroupExpanded(m.id)
                        ? '收起'
                        : `展开其余 ${getMessageImageAttachments(m).length - IMAGE_CHIP_PREVIEW_LIMIT} 张` }}
                    </span>
                  </button>
                </div>

                <template
                  v-for="(att, attIdx) in getMessageNonImageAttachments(m)"
                  :key="`${att.fileUrl}_${attIdx}`"
                >
                  <div v-if="getAttachmentMediaKind(att, m.contentType) === 'video'" class="msg-media-block">
                    <video
                      class="msg-media-video"
                      controls
                      playsinline
                      preload="metadata"
                      :poster="att.coverUrl ? resolveMediaUrl(att.coverUrl) : undefined"
                      :src="resolveMediaUrl(att.fileUrl)"
                    ></video>
                    <div class="msg-media-caption">
                      <span class="msg-media-caption__name" :title="att.fileName || '视频'">{{ att.fileName || '视频消息' }}</span>
                      <button
                        type="button"
                        class="msg-media-caption__btn"
                        title="下载视频"
                        @click="downloadChatFile(att.fileUrl, att.fileName || 'video.mp4')"
                      >
                        <SvgIcon name="download" :size="12" />
                      </button>
                    </div>
                  </div>

                  <!-- Voice bubble: an agent-produced `content_type: "audio"` row.
                       Rendered like a messenger voice note — play/pause + a static
                       waveform + duration — instead of the native <audio> chrome
                       with a filename caption. -->
                  <div
                    v-else-if="getAttachmentMediaKind(att, m.contentType) === 'audio' && getMessageAttachments(m).length === 1"
                    class="voice-bubble"
                    :class="{ 'voice-bubble--playing': playingVoiceId === String(m.id) }"
                    :style="voiceBubbleStyle(m)"
                    role="button"
                    tabindex="0"
                    :aria-label="`播放语音${formatVoiceDuration(m) ? '，' + formatVoiceDuration(m) : ''}`"
                    @click="toggleVoice(m)"
                    @keydown.enter.prevent="toggleVoice(m)"
                    @keydown.space.prevent="toggleVoice(m)"
                  >
                    <span class="voice-bubble__icon">
                      <SvgIcon :name="playingVoiceId === String(m.id) ? 'pause' : 'play'" :size="13" />
                    </span>
                    <span class="voice-bubble__wave" aria-hidden="true">
                      <i
                        v-for="(bar, barIndex) in VOICE_WAVE_BARS"
                        :key="barIndex"
                        :style="{ height: `${Math.round(bar * 100)}%` }"
                        :class="{ 'is-lit': isVoiceBarLit(m, barIndex) }"
                      ></i>
                    </span>
                    <span class="voice-bubble__dur">{{ formatVoiceDuration(m) || '··' }}</span>
                  </div>

                  <div v-else-if="getAttachmentMediaKind(att, m.contentType) === 'audio'" class="msg-media-block msg-audio-block">
                    <div class="msg-audio-head">
                      <SvgIcon name="volume-2" :size="14" />
                      <span class="msg-media-caption__name" :title="att.fileName || '音频'">{{ att.fileName || '音频文件' }}</span>
                    </div>
                    <audio class="msg-media-audio" controls preload="metadata" :src="resolveMediaUrl(att.fileUrl)"></audio>
                  </div>

                  <div v-else class="msg-file-card">
                    <div class="msg-file-card__ico">
                      <SvgIcon :name="attachmentIcon(att.fileName || att.fileUrl, att.contentType)" :size="16" />
                    </div>
                    <div class="msg-file-card__info">
                      <div class="msg-file-card__name" :title="att.fileName || '文件'">{{ att.fileName || '未命名文件' }}</div>
                      <div class="msg-file-card__meta">
                        <span>{{ fileExtLabel(att.fileName || att.fileUrl) }}</span>
                        <span v-if="att.fileSize">· {{ formatFileSize(att.fileSize) }}</span>
                      </div>
                    </div>
                    <div class="msg-file-card__actions">
                      <button
                        v-if="canPreviewChatFile(att.fileName || att.fileUrl)"
                        type="button"
                        class="msg-file-btn"
                        title="在线预览"
                        @click="openFilePreviewModal({ fileName: att.fileName || '文件', fileUrl: att.fileUrl })"
                      >
                        <SvgIcon name="eye" :size="13" />
                        <span>预览</span>
                      </button>
                      <button
                        type="button"
                        class="msg-file-btn"
                        title="下载文件"
                        @click="downloadChatFile(att.fileUrl, att.fileName || 'download')"
                      >
                        <SvgIcon name="download" :size="13" />
                        <span>下载</span>
                      </button>
                    </div>
                  </div>
                </template>
              </template>

              <!-- 2. Text / Markdown body (skipped if purely auto-placeholder for attached media) -->
              <ExecutionTracePanel
                v-if="m.trace && m.direction !== 'inbound'"
                :trace="m.trace"
                :live="false"
              />
              <div
                v-if="hasVisibleMessageText(m)"
                class="msg-text md-body"
                v-html="renderMsg(m)"
                @click="onMessageHtmlClick"
              ></div>

              <!-- 3. Local file links extracted from Markdown (parity with MiniProgram local-file-links) -->
              <div v-if="getMessageLocalFiles(m).length" class="msg-local-files">
                <template v-for="lf in getMessageLocalFiles(m)" :key="lf.path">
                  <div
                    v-if="lf.type === 'image'"
                    class="msg-image-chip"
                    role="button"
                    tabindex="0"
                    :title="`点击预览 ${lf.label}`"
                    @click="openImageLightbox(buildLocalFileViewUrl(lf.path), lf.label)"
                    @keydown.enter.prevent="openImageLightbox(buildLocalFileViewUrl(lf.path), lf.label)"
                    @keydown.space.prevent="openImageLightbox(buildLocalFileViewUrl(lf.path), lf.label)"
                  >
                    <span class="msg-image-chip__ico"><SvgIcon name="image" :size="15" /></span>
                    <span class="msg-image-chip__body">
                      <span class="msg-image-chip__name" :title="lf.path">{{ lf.label }}</span>
                      <span class="msg-image-chip__meta">点击预览</span>
                    </span>
                    <a
                      class="msg-image-chip__btn"
                      :href="buildLocalFileViewUrl(lf.path)"
                      :download="lf.fileName"
                      target="_blank"
                      rel="noopener noreferrer"
                      title="打开/下载图片"
                      @click.stop
                    >
                      <SvgIcon name="download" :size="13" />
                    </a>
                  </div>
                  <div v-else-if="lf.type === 'video'" class="msg-media-block">
                    <video
                      class="msg-media-video"
                      controls
                      playsinline
                      preload="metadata"
                      :src="buildLocalFileViewUrl(lf.path)"
                    ></video>
                    <div class="msg-media-caption">
                      <span class="msg-media-caption__name" :title="lf.path">{{ lf.label }}</span>
                    </div>
                  </div>
                  <div v-else-if="lf.type === 'audio'" class="msg-media-block msg-audio-block">
                    <div class="msg-audio-head">
                      <SvgIcon name="play" :size="13" />
                      <span class="msg-media-caption__name" :title="lf.path">{{ lf.label }}</span>
                    </div>
                    <audio class="msg-media-audio" controls preload="metadata" :src="buildLocalFileViewUrl(lf.path)"></audio>
                  </div>
                  <div v-else class="msg-file-card">
                    <div class="msg-file-card__ico">
                      <SvgIcon :name="attachmentIcon(lf.fileName)" :size="16" />
                    </div>
                    <div class="msg-file-card__info">
                      <div class="msg-file-card__name" :title="lf.path">{{ lf.label }}</div>
                      <div class="msg-file-card__meta">
                        <span>{{ fileExtLabel(lf.fileName) }}</span>
                      </div>
                    </div>
                    <div class="msg-file-card__actions">
                      <button
                        v-if="lf.type === 'markdown' || lf.type === 'code' || canPreviewChatFile(lf.fileName)"
                        type="button"
                        class="msg-file-btn"
                        @click="openFilePreviewModal({ fileName: lf.fileName, localPath: lf.path, fileUrl: buildLocalFileViewUrl(lf.path) })"
                      >
                        <SvgIcon name="eye" :size="13" />
                        <span>预览</span>
                      </button>
                      <a
                        class="msg-file-btn"
                        :href="buildLocalFileViewUrl(lf.path)"
                        :download="lf.fileName"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <SvgIcon name="download" :size="13" />
                        <span>下载</span>
                      </a>
                    </div>
                  </div>
                </template>
              </div>

              <!-- 4. Protected file URLs pasted as text (/files/download/..., /voices/download/...)
                   Models often answer with a download URL instead of an absolute path; render
                   audio/video inline so a tap actually plays instead of hitting a 401. -->
              <div v-if="getMessageRemoteMedia(m).length" class="msg-local-files">
                <template v-for="rm in getMessageRemoteMedia(m)" :key="rm.url">
                  <div v-if="rm.type === 'audio'" class="msg-media-block msg-audio-block">
                    <div class="msg-audio-head">
                      <SvgIcon name="play" :size="13" />
                      <span class="msg-media-caption__name" :title="rm.url">{{ rm.fileName }}</span>
                      <button
                        type="button"
                        class="msg-media-caption__btn"
                        title="下载音频"
                        @click="downloadChatFile(rm.url, rm.fileName)"
                      >
                        <SvgIcon name="download" :size="12" />
                      </button>
                    </div>
                    <audio class="msg-media-audio" controls preload="metadata" :src="resolveMediaUrl(rm.url)"></audio>
                  </div>
                  <div v-else class="msg-media-block">
                    <video class="msg-media-video" controls playsinline preload="metadata" :src="resolveMediaUrl(rm.url)"></video>
                    <div class="msg-media-caption">
                      <span class="msg-media-caption__name" :title="rm.url">{{ rm.fileName }}</span>
                    </div>
                  </div>
                </template>
              </div>

              <div class="msg-time">{{ formatTime(m.createdAt || m.timestamp) }}</div>
            </div>
          </div>

          <!-- Streaming assistant bubble: thinking / tool cards appear live, and
               the same card is replaced in-place by the persisted message. -->
          <div v-if="currentLiveTurn" class="msg-row assistant msg-row--streaming">
            <div class="msg-bubble msg-bubble--streaming">
              <ExecutionTracePanel
                :trace="currentLiveTurn.trace"
                :live="true"
                :default-expanded="true"
              />
              <div v-if="streamingText" class="msg-text md-body" v-html="streamingHtml"></div>
              <div v-else-if="!currentLiveTurn.trace?.steps?.length" class="streaming-hint">
                <span class="streaming-dots"><i></i><i></i><i></i></span>
                <span>正在准备执行…</span>
              </div>
            </div>
          </div>
        </div>

        <div class="composer">
          <div ref="quickStripRef" class="composer-quick-strip" @wheel="onQuickStripWheel">
            <button
              v-for="chip in COMPOSER_KIND_CHIPS"
              :key="chip.key"
              type="button"
              class="btn btn-sm composer-chip-btn"
              :class="{ 'is-kind-active': draftKind === chip.key }"
              :aria-pressed="draftKind === chip.key"
              :disabled="chip.key === 'doc' && creatingDoc"
              :title="
                draftKind === chip.key
                  ? `已选「${chip.label}」：再点一次取消，改选其他品类会自动切换`
                  : `选中「${chip.label}」后，在输入框写需求再发送（需求必填）`
              "
              @click="pickKind(chip.key)"
            >
              <SvgIcon :name="draftKind === chip.key ? 'check' : chip.icon" :size="12" />
              <span>{{ chip.key === 'doc' && creatingDoc ? '正在创建文档...' : chip.label }}</span>
            </button>
            <label class="btn btn-sm composer-chip-btn" style="cursor: pointer;" title="上传 Excel (.xlsx/.xls) 或 CSV 文件并由智能体生成可视化大屏（不参与品类勾选）">
              <SvgIcon name="upload" :size="12" />
              <span>{{ uploadingDataset ? '解析数据中...' : '导入 Excel/CSV' }}</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv,.tsv,.json,.txt"
                style="display: none;"
                :disabled="uploadingDataset"
                @change="onDatasetFilePicked"
              />
            </label>
          </div>
          <div v-if="referencedDoc || pendingAttachments.length" class="composer-pending-files">
            <div v-if="referencedDoc" class="pending-file-chip pending-doc-chip">
              <SvgIcon name="file-text" :size="12" />
              <span class="pending-doc-tag">云文档</span>
              <span class="pending-file-name" :title="getDocDisplayName(referencedDoc)">{{ getDocDisplayName(referencedDoc) }}</span>
              <button
                type="button"
                class="pending-file-remove"
                :disabled="sendingMessage"
                title="移除引用云文档"
                @click="referencedDoc = null"
              >
                <SvgIcon name="x" :size="11" />
              </button>
            </div>
            <div v-for="att in pendingAttachments" :key="att.uid" class="pending-file-chip">
              <SvgIcon :name="attachmentIcon(att.name, att.type)" :size="12" />
              <span class="pending-file-name" :title="att.name">{{ att.name }}</span>
              <span class="pending-file-size">{{ formatFileSize(att.size) }}</span>
              <button
                type="button"
                class="pending-file-remove"
                :disabled="sendingMessage"
                title="移除文件"
                @click="removePendingAttachment(att.uid)"
              >
                <SvgIcon name="x" :size="11" />
              </button>
            </div>
            <button
              v-if="pendingAttachments.length > 1"
              type="button"
              class="pending-clear-btn"
              :disabled="sendingMessage"
              @click="clearPendingAttachments"
            >
              清空
            </button>
          </div>

          <div v-if="showQueueBar" class="composer-queue-bar">
            <div class="composer-queue-head">
              <div class="composer-queue-title">
                <span v-if="pendingSteers.length" class="queue-pill queue-pill-steer">
                  <SvgIcon name="zap" :size="11" />
                  <span>待注入引导 {{ pendingSteers.length }}</span>
                </span>
                <span v-if="queuedTurns.length" class="queue-pill queue-pill-wait">
                  <span>待发送队列 {{ queuedTurns.length }}</span>
                </span>
                <span v-if="queuePaused" class="queue-pill queue-pill-paused">已暂停</span>
              </div>
              <div class="composer-queue-head-actions">
                <button
                  v-if="queuePaused && queuedTurns.length"
                  type="button"
                  class="queue-head-btn primary"
                  @click="resumeSessionQueue"
                >
                  <SvgIcon name="play" :size="11" />
                  <span>继续执行</span>
                </button>
                <button
                  v-if="queuedTurns.length"
                  type="button"
                  class="queue-head-btn danger"
                  @click="clearSessionQueue"
                >
                  清空队列
                </button>
              </div>
            </div>
            <div v-if="pendingSteers.length" class="composer-queue-list">
              <div v-for="st in pendingSteers" :key="st.id" class="composer-queue-item steer">
                <span class="queue-item-badge steer">引导</span>
                <span class="queue-item-text" :title="st.displayText">{{ st.displayText }}</span>
                <span class="queue-item-hint">将在下一步注入</span>
              </div>
            </div>
            <div v-if="queuedTurns.length" class="composer-queue-list">
              <div v-for="(q, idx) in queuedTurns" :key="q.id" class="composer-queue-item">
                <span class="queue-item-badge">#{{ idx + 1 }}</span>
                <template v-if="editingQueueId === q.id">
                  <input
                    v-model="editingQueueDraft"
                    class="input queue-edit-input"
                    @keydown.enter.prevent="saveEditQueued(q.id)"
                    @keydown.esc.prevent="cancelEditQueued"
                  />
                  <div class="queue-item-actions">
                    <button type="button" class="queue-act-btn primary" @click="saveEditQueued(q.id)">保存</button>
                    <button type="button" class="queue-act-btn" @click="cancelEditQueued">取消</button>
                  </div>
                </template>
                <template v-else>
                  <span class="queue-item-text" :title="q.displayText">{{ q.displayText }}</span>
                  <div class="queue-item-actions">
                    <button
                      type="button"
                      class="queue-act-btn steer"
                      :title="isCurrentSessionBusy ? '将此项立即作为中途引导注入当前任务' : '立即插队执行'"
                      @click="promoteQueuedItem(q.id)"
                    >
                      <SvgIcon name="zap" :size="11" />
                      <span>{{ isCurrentSessionBusy ? '立即引导' : '立即发送' }}</span>
                    </button>
                    <button type="button" class="queue-act-btn" @click="startEditQueued(q)">编辑</button>
                    <button type="button" class="queue-act-btn danger" title="移除排队" @click="cancelQueuedItem(q.id)">
                      <SvgIcon name="x" :size="11" />
                    </button>
                  </div>
                </template>
              </div>
            </div>
          </div>

          <div class="composer-input-row">
            <div class="composer-input-main">
              <textarea
                ref="composerTextareaRef"
                v-model="draft"
                class="textarea composer-textarea"
                rows="3"
                :disabled="composerDisabled"
                :placeholder="composerPlaceholder"
                @paste="onComposerPaste"
                @keydown="onComposerKeydown"
              ></textarea>
              <!-- Read-only context-window indicator, pinned to the input's
                   bottom-right corner. Never a control: no click handler. -->
              <span
                v-if="contextBadgeText"
                class="context-badge context-badge--corner"
                :class="`context-badge--${contextBadgeTone}`"
                :title="contextBadgeTitle"
              >
                <span class="context-badge__text">{{ contextBadgeText }}</span>
              </span>
            </div>
            <input
              ref="attachInputRef"
              type="file"
              multiple
              style="display: none;"
              :disabled="sendingMessage"
              @change="onAttachFilesPicked"
            />
            <div class="composer-actions">
              <button
                type="button"
                class="btn composer-attach-btn"
                :disabled="sendingMessage"
                title="选择文件（支持多选，也可在输入框直接粘贴文件）"
                @click="triggerAttachFile"
              >
                <SvgIcon name="paperclip" :size="13" />
                <span>选择文件</span>
              </button>
              <button
                v-if="isCurrentSessionBusy"
                type="button"
                class="btn composer-steer-btn"
                :disabled="sendingMessage || composerDisabled || (!draft.trim() && !pendingAttachments.length && !referencedDoc)"
                title="不中断当前任务，在智能体下一步立即注入此引导纠偏"
                @click="sendText('steer')"
              >
                <SvgIcon name="zap" :size="13" />
                <span>立即引导</span>
              </button>
              <button
                class="btn btn-primary composer-send-btn"
                :disabled="sendingMessage || composerDisabled || dispatchingKind || (!draft.trim() && !pendingAttachments.length && !referencedDoc && !draftKind)"
                @click="sendText(isCurrentSessionBusy || hasQueueBacklog ? 'queue' : 'auto')"
              >
                <SvgIcon name="send" :size="13" />
                <span>{{ sendingMessage ? '发送中...' : (isCurrentSessionBusy || hasQueueBacklog ? '加入排队' : '发送') }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="preview-pane">
        <div class="pane-head">
          <div class="preview-head-left">
            <select v-model="selectedTarget" class="select pane-select target-select">
              <option value="">请选择</option>
              <optgroup v-if="projectOptions.length" label="AI 智造作品">
                <option v-for="p in projectOptions" :key="p.appId" :value="`project:${p.appId}`">
                  [{{ getProjectKindMeta(p.kind).shortLabel }}] {{ p.name }}
                </option>
              </optgroup>
              <optgroup v-if="documents.length" label="云文档">
                <option v-for="d in documents" :key="d.id" :value="`doc:${d.id}`">
                  [云文档] {{ getDocDisplayName(d) }}{{ d.folder ? ` · ${d.folder}` : '' }}
                </option>
              </optgroup>
            </select>

            <!-- Tabs for Project Preview -->
            <div v-if="selectedKind !== 'document'" class="mini-tabs">
              <button class="mini-tab" :class="{ active: rightTab === 'preview' }" @click="rightTab = 'preview'">
                <SvgIcon name="monitor" :size="12" />
                <span>实时预览</span>
              </button>
              <button class="mini-tab" :class="{ active: rightTab === 'quality' }" @click="rightTab = 'quality'; loadSelectedInspection()">
                <SvgIcon name="shield-check" :size="12" />
                <span>质量门禁</span>
              </button>
              <button class="mini-tab" :class="{ active: rightTab === 'code' }" @click="rightTab = 'code'; loadSelectedFiles()">
                <SvgIcon name="code" :size="12" />
                <span>源码速览</span>
              </button>
            </div>

            <!-- Tabs for Cloud Document Preview -->
            <div v-else class="mini-tabs">
              <button class="mini-tab" :class="{ active: docTab === 'preview' }" @click="docTab = 'preview'">
                <SvgIcon name="book-open" :size="12" />
                <span>文档预览</span>
              </button>
              <button class="mini-tab" :class="{ active: docTab === 'source' }" @click="docTab = 'source'">
                <SvgIcon name="code" :size="12" />
                <span>Markdown 源码</span>
              </button>
            </div>
          </div>

          <div class="pane-head-actions">
            <button
              class="btn btn-sm btn-icon preview-collapse-btn"
              type="button"
              title="收起预览面板（收起后点右侧浮动条可展开）"
              aria-label="收起预览面板"
              @click="togglePreviewCollapsed(true)"
            >
              <SvgIcon name="chevron-right" :size="14" />
            </button>
            <template v-if="selectedKind === 'document'">
              <button
                class="btn btn-sm"
                title="将当前云文档作为上下文挂载到左侧输入框"
                @click="referenceSelectedDocInComposer"
              >
                <SvgIcon name="paperclip" :size="12" />
                <span>引用到对话</span>
              </button>
              <button
                class="btn btn-sm"
                :class="docDispatchOpen ? 'btn-primary' : 'picker-toggle-btn'"
                title="将当前云文档与需求直接发送给智能体"
                @click="toggleDocDispatchPanel"
              >
                <SvgIcon name="send" :size="12" />
                <span>{{ docDispatchOpen ? '收起派发' : '发给智能体' }}</span>
              </button>
              <button class="btn btn-sm btn-icon" :disabled="docLoading" @click="loadSelectedDocumentContent" title="刷新文档内容">
                <SvgIcon name="refresh" :size="13" />
              </button>
              <button
                v-if="docTab === 'source'"
                class="btn btn-sm btn-primary"
                :disabled="docSaving"
                @click="saveSelectedDocumentContent"
              >
                <SvgIcon name="save" :size="13" />
                <span>{{ docSaving ? '保存中...' : '保存' }}</span>
              </button>
            </template>
            <template v-else>
              <template v-if="rightTab === 'preview'">
                <button
                  v-if="selectedProject"
                  class="btn btn-sm picker-toggle-btn"
                  :class="{ active: visualPickMode }"
                  @click="toggleVisualPickMode"
                  title="开启点选修改：在预览区点击任意元素即可原地输入精修意见（ESC 退出）"
                >
                  <SvgIcon name="crosshair" :size="13" />
                  <span>{{ visualPickMode ? '退出点选' : '点选修改' }}</span>
                </button>
                <button class="btn btn-sm btn-icon" :class="{ 'btn-primary': previewViewport === 'mobile' }" @click="previewViewport = 'mobile'" title="手机视角">
                  <SvgIcon name="smartphone" :size="14" />
                </button>
                <button class="btn btn-sm btn-icon" :class="{ 'btn-primary': previewViewport === 'desktop' }" @click="previewViewport = 'desktop'" title="宽屏视角">
                  <SvgIcon name="monitor" :size="14" />
                </button>
                <button class="btn btn-sm btn-icon" @click="reloadPreview" title="刷新预览">
                  <SvgIcon name="refresh" :size="13" />
                </button>
              </template>
              <button v-if="selectedProject" class="btn btn-sm btn-primary" @click="buildSelected" :disabled="building">
                <SvgIcon name="hammer" :size="13" />
                <span>{{ building ? '构建中...' : '构建' }}</span>
              </button>
            </template>
          </div>
        </div>

        <!-- Cloud Document Preview & Source Editor -->
        <template v-if="selectedDocument">
          <div class="doc-meta-strip">
            <div class="doc-meta-left">
              <SvgIcon name="file-text" :size="14" />
              <strong class="doc-meta-title" :title="getDocDisplayName(selectedDocument)">{{ getDocDisplayName(selectedDocument) }}</strong>
              <span class="badge">{{ selectedDocument.folder || '默认目录' }}</span>
            </div>
            <span class="doc-meta-time">
              {{ getDocUpdatedAt(selectedDocument) ? `更新于 ${formatTime(getDocUpdatedAt(selectedDocument))}` : '实时云文档' }}
            </span>
          </div>

          <!-- Send Document + Requirement to Agent Drawer -->
          <div v-if="docDispatchOpen" class="doc-dispatch-panel">
            <div class="doc-dispatch-modes">
              <button
                v-for="m in docDispatchModeOptions"
                :key="m.value"
                type="button"
                class="doc-mode-pill"
                :class="{ active: docDispatchMode === m.value }"
                @click="docDispatchMode = m.value"
              >
                <SvgIcon :name="m.icon" :size="12" />
                <span>{{ m.label }}</span>
              </button>
            </div>
            <div class="doc-dispatch-chips">
              <button
                v-for="tip in docDispatchSuggestions"
                :key="tip"
                type="button"
                class="vep-chip"
                @click="docDispatchPrompt = tip"
              >
                <SvgIcon name="sparkles" :size="11" />
                <span>{{ tip }}</span>
              </button>
            </div>
            <textarea
              ref="docDispatchInputRef"
              v-model="docDispatchPrompt"
              class="textarea doc-dispatch-textarea"
              rows="2"
              :placeholder="docDispatchMode === 'chat' ? '输入你希望智能体基于这份文档执行的具体需求（如：补充接口设计、润色结构、生成测试方案等）...' : '可选补充开发要求（留空则直接严格按照当前文档内容发起智造）...'"
              @keydown="onDocDispatchKeydown"
            ></textarea>
            <div class="doc-dispatch-foot">
              <span class="doc-dispatch-hint">
                <span class="dot online"></span>
                <span>目标智能体：{{ currentAgentDisplayName }} · 文档《{{ getDocDisplayName(selectedDocument) }}》</span>
              </span>
              <div class="doc-dispatch-actions">
                <button type="button" class="btn btn-sm" @click="docDispatchOpen = false">取消</button>
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  :disabled="sendingDocDispatch || !selectedAgentId || (docDispatchMode === 'chat' && !docDispatchPrompt.trim())"
                  @click="dispatchSelectedDocToAgent"
                >
                  <SvgIcon name="send" :size="12" />
                  <span>{{ sendingDocDispatch ? '发送中...' : (docDispatchMode === 'chat' ? '发送给智能体' : '按文档发起智造') }}</span>
                </button>
              </div>
            </div>
          </div>

          <div v-if="docTab === 'preview'" class="doc-preview-body">
            <div v-if="docLoading && !docContent" class="welcome-box">
              <p>正在加载云文档内容...</p>
            </div>
            <article v-else-if="docContent.trim()" class="doc-markdown md-body" v-html="renderedDocHtml"></article>
            <div v-else class="welcome-box">
              <div class="icon-box" style="width: 48px; height: 48px; margin: 0 auto 12px; border-radius: 14px;">
                <SvgIcon name="file-text" :size="22" />
              </div>
              <h3>文档内容生成中</h3>
              <p>智能体正在撰写该云文档，完成后将自动刷新展示，也可点击右上角刷新按钮查看最新进度。</p>
            </div>
          </div>

          <div v-else class="doc-source-body">
            <textarea
              v-model="docContent"
              class="doc-source-editor"
              placeholder="# 在此查看或编辑 Markdown 源码..."
            ></textarea>
          </div>
        </template>

        <!-- Tab A: Live Sandbox Preview -->
        <div
          v-else-if="rightTab === 'preview'"
          ref="previewBodyRef"
          class="preview-body"
          :class="{ 'pick-mode-active': visualPickMode, 'preview-body--flush': selectedProject && previewViewport === 'desktop' }"
        >
          <!-- Visual Picker Live Status Strip -->
          <div v-if="visualPickMode && selectedProject" class="picker-status-bar">
            <div class="picker-status-left">
              <span class="picker-live-dot"></span>
              <span v-if="pickedElement">
                已锁定 <strong>{{ pickedElement.friendlyLabel }}</strong>
                <code class="picker-status-code">{{ pickedElement.selector }}</code>
              </span>
              <span v-else-if="hoveredElement">
                定位到 <strong>{{ hoveredElement.friendlyLabel }}</strong>
                <code class="picker-status-code">{{ hoveredElement.selector }}</code>
              </span>
              <span v-else>点选精修已开启 · 悬停预览区定位组件，点击即可原地修改</span>
            </div>
            <button type="button" class="picker-exit-btn" @click="exitVisualPickMode">
              <span>ESC 退出</span>
              <SvgIcon name="x" :size="12" />
            </button>
          </div>

          <iframe
            v-if="selectedProject"
            ref="previewIframeRef"
            :key="previewKey"
            :src="previewIframeSrc"
            class="studio-iframe"
            :class="[previewViewport, { 'pick-mode': visualPickMode }]"
            @load="onPreviewIframeLoad"
          ></iframe>
          <div v-else class="welcome-box">
            <div class="icon-box cyan" style="width: 52px; height: 52px; margin: 0 auto 14px; border-radius: 16px;">
              <SvgIcon name="monitor" :size="24" />
            </div>
            <h3>实时预览区</h3>
            <p>在上方手动选择作品或云文档，或当当前会话出现小程序、小游戏、数据大屏、演讲 PPT、3D 展厅、宣传视频或云文档相关消息时将自动展示最新内容。</p>
          </div>

          <!-- Floating Click-to-Edit Popover -->
          <div
            v-if="visualPickMode && pickedElement && selectedProject"
            class="visual-edit-popover"
            :class="popoverDockClass"
            @click.stop
          >
            <div class="vep-head">
              <div class="vep-target-meta">
                <span class="vep-kind-pill">
                  <SvgIcon name="crosshair" :size="11" />
                  <span>{{ pickedElement.friendlyLabel }}</span>
                </span>
                <code class="vep-selector" :title="pickedElement.selector">{{ pickedElement.selector }}</code>
                <span class="vep-dim">{{ pickedElement.rect.width }}×{{ pickedElement.rect.height }}</span>
              </div>
              <button type="button" class="vep-close" title="取消选中" @click="clearPickedElement">
                <SvgIcon name="x" :size="13" />
              </button>
            </div>

            <!-- Interactive DOM Ancestor Breadcrumb (Click any parent to widen selection) -->
            <div v-if="pickedElement.ancestors.length > 1" class="vep-breadcrumb">
              <span class="vep-bc-label">层级扩选：</span>
              <template v-for="(anc, idx) in pickedElement.ancestors" :key="`${anc.selector}-${idx}`">
                <button
                  type="button"
                  class="vep-bc-chip"
                  :class="{ current: anc.depthFromTarget === 0 }"
                  :title="anc.depthFromTarget === 0 ? '当前选中元素' : `点击扩大选中外层容器：${anc.label}`"
                  @click="selectPickedAncestor(anc.depthFromTarget)"
                >
                  {{ anc.label }}
                </button>
                <span v-if="idx < pickedElement.ancestors.length - 1" class="vep-bc-sep">›</span>
              </template>
            </div>

            <div v-if="pickedElement.textSnippet" class="vep-text-preview">
              <span class="vep-text-label">文本：</span>
              <span class="vep-text-val">“{{ pickedElement.textSnippet }}”</span>
            </div>

            <!-- Context-Aware Quick Edit Chips -->
            <div class="vep-chips">
              <button
                v-for="tip in visualEditSuggestions"
                :key="tip"
                type="button"
                class="vep-chip"
                @click="applyVisualEditSuggestion(tip)"
              >
                <SvgIcon name="sparkles" :size="11" />
                <span>{{ tip }}</span>
              </button>
            </div>

            <textarea
              ref="visualEditInputRef"
              v-model="visualEditInstruction"
              class="textarea vep-textarea"
              rows="2"
              placeholder="输入对当前选中组件的精修意见（例如：改成折线图 / 配色换成琥珀金 / 放大按钮并加发光效果）..."
              @keydown="onVisualEditKeydown"
            ></textarea>

            <div class="vep-foot">
              <span class="vep-agent-hint">
                <template v-if="currentActivity">
                  <span class="dot warning"></span>
                  <span>智能体工作中，发送后将排队执行</span>
                </template>
                <template v-else>
                  <span class="dot online"></span>
                  <span>派发给 {{ currentAgentDisplayName }} · 保留现有数据</span>
                </template>
              </span>
              <div class="vep-actions">
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="!visualEditInstruction.trim()"
                  @click="insertVisualEditToDraft"
                >
                  <span>填入对话</span>
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  :disabled="!visualEditInstruction.trim() || sendingVisualEdit || !selectedAgentId"
                  @click="dispatchVisualEdit"
                >
                  <SvgIcon name="sparkles" :size="12" />
                  <span>{{ sendingVisualEdit ? '派发中...' : '立即精修' }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Tab B: Visual Quality Gate Card -->
        <div v-else-if="rightTab === 'quality'" class="inspect-body">
          <div v-if="!selectedProject" class="welcome-box">
            <h3>请先选择一个项目</h3>
            <p>选择上方任意小程序或小游戏，即可查看 8 项静态工程规范与构建门禁体检报告。</p>
          </div>
          <template v-else>
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
              <span style="font-size: 12.5px; color: var(--text-secondary);">项目标识：<code>{{ selectedProject.appId }}</code></span>
              <button class="btn btn-sm" @click="loadSelectedInspection">
                <SvgIcon name="refresh" :size="12" />
                <span>重新体检</span>
              </button>
            </div>
            <QualityGateCard :validation="selectedValidation" />
          </template>
        </div>

        <!-- Tab C: Source Code Quick Inspector -->
        <div v-else class="code-inspect-body">
          <div v-if="!selectedProject" class="welcome-box">
            <h3>请先选择一个项目</h3>
            <p>快速浏览 AI 生成的 Vue 前端组件与独立 Node Worker 后端代码。</p>
          </div>
          <div v-else class="studio-code-wrap">
            <div class="studio-file-bar">
              <select v-model="selectedFile" class="select" style="flex: 1;" @change="readStudioFile(selectedFile)">
                <option v-for="f in studioFiles" :key="f" :value="f">{{ f }}</option>
              </select>
              <button class="btn btn-sm" @click="loadSelectedFiles">
                <SvgIcon name="refresh" :size="12" />
              </button>
            </div>
            <pre class="studio-code-pre"><code>{{ studioFileContent || '// 选择文件查看源码' }}</code></pre>
          </div>
        </div>
      </div>

      <!-- 收起态：贴右侧中线的浮动展开条 -->
      <button
        v-if="previewCollapsed"
        type="button"
        class="preview-rail"
        title="展开预览面板"
        aria-label="展开预览面板"
        @click="togglePreviewCollapsed(false)"
      >
        <SvgIcon name="chevron-left" :size="14" />
        <span class="preview-rail-label">预览</span>
        <span v-if="selectedProject || selectedDocument" class="preview-rail-dot"></span>
      </button>
    </div>

    <!-- Session Picker / Archive Manager -->
    <div v-if="sessionPickerOpen" class="session-modal-mask" @click.self="closeSessionPicker">
      <div class="session-modal">
        <div class="session-modal-head">
          <div class="session-modal-title">
            <SvgIcon name="message-square" :size="16" />
            <span>{{ currentAgentDisplayName }} · 会话</span>
          </div>
          <button type="button" class="btn btn-sm btn-icon" @click="closeSessionPicker">
            <SvgIcon name="x" :size="14" />
          </button>
        </div>

        <div class="session-modal-toolbar">
          <button type="button" class="session-new-btn" @click="startNewSession()">
            <SvgIcon name="plus" :size="14" />
            <span>开启新会话</span>
          </button>
          <div class="session-modal-tabs">
            <button
              type="button"
              class="session-modal-tab"
              :class="{ active: sessionTab === 'active' }"
              @click="sessionTab = 'active'"
            >
              进行中 <span class="tab-count">{{ sessions.length }}</span>
            </button>
            <button
              type="button"
              class="session-modal-tab"
              :class="{ active: sessionTab === 'archived' }"
              @click="sessionTab = 'archived'"
            >
              已归档 <span class="tab-count">{{ archivedSessions.length }}</span>
            </button>
          </div>
        </div>

        <div class="session-modal-list">
          <div v-if="sessionsLoading" class="session-modal-empty">正在加载会话…</div>
          <template v-else>
            <div
              v-for="s in (sessionTab === 'active' ? sessions : archivedSessions)"
              :key="s.id"
              class="session-row"
              :class="{ active: s.id === currentSessionId, archived: s.status === 'archived' }"
            >
              <button type="button" class="session-row-main" @click="selectSession(s.id)">
                <div class="session-row-title">
                  <SvgIcon v-if="s.pinned" name="pin" :size="11" class="sp-pin" />
                  <span class="session-row-name">{{ s.title || '未命名会话' }}</span>
                  <span v-if="s.busy" class="sp-running" title="正在处理"></span>
                </div>
                <div class="session-row-meta">
                  <span>{{ formatSessionTime(s.last_message_at) }}</span>
                  <span>· {{ s.message_count }} 条消息</span>
                  <span v-if="s.project_id" class="session-row-project">· 已绑定项目</span>
                </div>
                <div v-if="s.preview" class="session-row-preview">{{ s.preview }}</div>
              </button>
              <div class="session-row-actions">
                <button type="button" class="session-icon-btn" title="重命名" @click.stop="renameSessionPrompt(s)">
                  <SvgIcon name="edit" :size="13" />
                </button>
                <button type="button" class="session-icon-btn" :title="s.pinned ? '取消置顶' : '置顶'" @click.stop="toggleSessionPin(s)">
                  <SvgIcon name="pin" :size="13" />
                </button>
                <button
                  v-if="s.status === 'archived'"
                  type="button"
                  class="session-icon-btn"
                  title="取消归档"
                  @click.stop="unarchiveSession(s)"
                >
                  <SvgIcon name="archive" :size="13" />
                </button>
                <button v-else type="button" class="session-icon-btn" title="归档" @click.stop="archiveSession(s)">
                  <SvgIcon name="archive" :size="13" />
                </button>
                <button type="button" class="session-icon-btn danger" title="删除会话" @click.stop="deleteSessionConfirm(s)">
                  <SvgIcon name="trash" :size="13" />
                </button>
              </div>
            </div>
            <div v-if="!(sessionTab === 'active' ? sessions : archivedSessions).length" class="session-modal-empty">
              {{ sessionTab === 'active' ? '还没有会话，开启一个新会话吧' : '暂无已归档的会话' }}
            </div>
          </template>
        </div>

        <div class="session-modal-foot">
          <span>会话相互独立，同一智能体的多个会话可并行处理</span>
          <span v-if="sessions.length + archivedSessions.length">共 {{ sessions.length + archivedSessions.length }} 个</span>
        </div>
      </div>
    </div>

    <!-- Image Lightbox Modal -->
    <div v-if="imageLightbox.visible" class="media-modal-mask" @click="closeImageLightbox">
      <div class="media-lightbox" @click.stop>
        <div class="media-lightbox__head">
          <span class="media-lightbox__title" :title="imageLightbox.name">{{ imageLightbox.name || '图片预览' }}</span>
          <div class="media-lightbox__actions">
            <a
              class="btn btn-sm"
              :href="imageLightbox.url"
              :download="imageLightbox.name || 'image.png'"
              target="_blank"
              rel="noopener noreferrer"
            >
              <SvgIcon name="download" :size="13" />
              <span>下载原图</span>
            </a>
            <button type="button" class="btn btn-sm" @click="closeImageLightbox">
              <SvgIcon name="x" :size="14" />
            </button>
          </div>
        </div>
        <div class="media-lightbox__body">
          <button
            v-if="imageLightbox.items.length > 1"
            type="button"
            class="media-lightbox__nav media-lightbox__nav--prev"
            title="上一张（←）"
            @click="stepImageLightbox(-1)"
          >
            <SvgIcon name="chevron-left" :size="18" />
          </button>
          <img :src="imageLightbox.url" :alt="imageLightbox.name || '图片预览'" class="media-lightbox__img" />
          <button
            v-if="imageLightbox.items.length > 1"
            type="button"
            class="media-lightbox__nav media-lightbox__nav--next"
            title="下一张（→）"
            @click="stepImageLightbox(1)"
          >
            <SvgIcon name="chevron-right" :size="18" />
          </button>
        </div>
        <div v-if="imageLightbox.items.length > 1" class="media-lightbox__foot">
          <span>{{ imageLightbox.index + 1 }} / {{ imageLightbox.items.length }}</span>
          <span class="media-lightbox__hint">← → 切换 · Esc 关闭</span>
        </div>
      </div>
    </div>

    <!-- File / Document Inline Preview Modal -->
    <div v-if="filePreview.visible" class="media-modal-mask" @click="closeFilePreviewModal">
      <div class="file-preview-modal card" @click.stop>
        <div class="media-lightbox__head">
          <span class="media-lightbox__title" :title="filePreview.fileName">{{ filePreview.fileName }}</span>
          <div class="media-lightbox__actions">
            <button
              v-if="filePreview.fileUrl"
              type="button"
              class="btn btn-sm"
              @click="downloadChatFile(filePreview.fileUrl, filePreview.fileName)"
            >
              <SvgIcon name="download" :size="13" />
              <span>下载</span>
            </button>
            <button type="button" class="btn btn-sm" @click="closeFilePreviewModal">
              <SvgIcon name="x" :size="14" />
            </button>
          </div>
        </div>
        <div class="file-preview-modal__body">
          <div v-if="filePreview.loading" class="file-preview-modal__state">正在加载文件内容...</div>
          <div v-else-if="filePreview.error" class="file-preview-modal__state file-preview-modal__state--err">
            {{ filePreview.error }}
          </div>
          <div v-else-if="filePreview.kind === 'docx'" ref="chatDocxHostRef" class="chat-docx-stage"></div>
          <iframe
            v-else-if="filePreview.kind === 'pdf'"
            :src="filePreview.resolvedUrl"
            class="chat-pdf-frame"
          ></iframe>
          <div
            v-else-if="filePreview.kind === 'markdown'"
            class="doc-markdown md-body"
            v-html="filePreview.renderedHtml"
          ></div>
          <pre v-else class="chat-text-pre"><code>{{ filePreview.textContent }}</code></pre>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { marked } from 'marked';
import { renderAsync } from 'docx-preview';
import {
  attachIframeVisualPicker,
  buildVisualEditPrompt,
  getVisualEditQuickSuggestions,
  type PickedElementContext,
  type VisualPickerController,
} from '../utils/visualPicker';
import {
  ALL_PROJECT_KINDS,
  PROJECT_KIND_UI,
  getProjectKindMeta,
  isWideViewportKind,
  normalizeProjectKind,
  type ProjectKind,
} from '../utils/projectKinds';
import { forgetLastSession, getLastSession, rememberLastSession } from '../utils/session-storage';
import { api, sessionList } from '../api/client';
import {
  appendAuthTokenToUrl,
  buildLocalFileViewUrl,
  ensureDownloadToken,
  onWsMessage,
  resolveMediaUrl,
  sendWsMessage,
  sessionStore,
  showToast,
} from '../stores/session';
import SvgIcon from '../components/SvgIcon.vue';
import QualityGateCard from '../components/QualityGateCard.vue';
import ExecutionTracePanel from '../components/ExecutionTracePanel.vue';

const props = defineProps<{ initialAgentId?: string; initialModel?: string; initialSessionId?: string }>();
const emit = defineEmits<{
  (e: 'session-change', payload: { agentId: string; model?: string; sessionId?: string }): void;
  (e: 'navigate', nav: string): void;
}>();

/**
 * 一次性目标会话快照。挂载过程中智能体/模型还会经历若干中间态（并向上层 emit
 * session-change），上层可能据此清空 initialSessionId，等到 switchAgentSession
 * 读取 prop 时交接目标已经丢了。挂载瞬间先把它钉住，接管成功后自行清空，
 * 保证「做同款 / 新建项目 → 精准落到服务端写入的那条会话」不被中间态抹掉。
 */
const pendingTargetSession = ref(String(props.initialSessionId || '').trim());

const agents = ref<any[]>([]);
const selectedAgentId = ref('');
const sessions = ref<any[]>([]);
const archivedSessions = ref<any[]>([]);
const currentSessionId = ref('');
const sessionsLoading = ref(false);
const sessionMenuOpen = ref(false);
const sessionPickerOpen = ref(false);
const sessionTab = ref<'active' | 'archived'>('active');
const sessionTriggerRef = ref<HTMLElement | null>(null);
const agentPickerOpen = ref(false);
const agentPickerQuery = ref('');
const agentPickerRef = ref<HTMLElement | null>(null);
const models = ref<any[]>([]);
const selectedModel = ref('');
const messages = ref<any[]>([]);
const draft = ref('');

interface PromptChip {
  icon: string;
  label: string;
  prompt: string;
}

/**
 * 推荐位只渲染服务端结果：不再预置静态 chip。
 * 预置会让刷新时先闪一组固定项、拿到接口结果后再被替换，视觉上是一次跳动，
 * 且容易让人误以为推荐位是写死的。接口失败时保持空行（容器已预留高度，不会顶动下方布局）。
 */
const promptChips = ref<PromptChip[]>([]);

/** 拉取服务端推荐；失败就保持空白，不打断首屏。 */
async function loadPromptChips(): Promise<void> {
  try {
    const res = await api.studioSuggestions();
    const items = Array.isArray(res?.items) ? res.items : [];
    if (!items.length) return;
    promptChips.value = items.map((item) => ({
      icon: item.icon || 'sparkles',
      label: item.label,
      prompt: item.prompt,
    }));
  } catch {
    // 静默失败：留空即可，不回填静态项
  }
}
const msgBox = ref<HTMLElement | null>(null);
const quickStripRef = ref<HTMLElement | null>(null);
const attachInputRef = ref<HTMLInputElement | null>(null);
const sendingMessage = ref(false);

/**
 * Read-only context-window badge.
 *
 * Auto-compaction is entirely server-side: this value is *display only* and the
 * console deliberately exposes no manual "compact" action.
 */
interface ContextUsageView {
  estimatedTokens: number;
  contextWindow: number;
  usageRatio: number;
  checkpointCount: number;
  lastCompactedAt: number | null;
}

const contextUsage = ref<ContextUsageView | null>(null);
let contextUsageSeq = 0;

function formatTokenCount(value: number): string {
  const count = Math.max(0, Number(value) || 0);
  if (count >= 1_000_000) {
    const value = count / 1_000_000;
    return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10}M`;
  }
  if (count >= 1000) {
    const value = count / 1000;
    return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10}K`;
  }
  return String(Math.round(count));
}

const contextBadgeText = computed(() => {
  const usage = contextUsage.value;
  if (!usage || usage.contextWindow <= 0) return '';
  const percent = Math.round((usage.estimatedTokens / usage.contextWindow) * 100);
  return `${formatTokenCount(usage.estimatedTokens)} / ${formatTokenCount(usage.contextWindow)} · ${percent}%`;
});

/** < 70% neutral, 70–85% amber, ≥ 85% red (mirrors the 75% auto-compaction trigger). */
const contextBadgeTone = computed(() => {
  const usage = contextUsage.value;
  if (!usage || usage.contextWindow <= 0) return 'neutral';
  const ratio = usage.estimatedTokens / usage.contextWindow;
  if (ratio >= 0.85) return 'danger';
  if (ratio >= 0.7) return 'warn';
  return 'neutral';
});

const contextBadgeTitle = computed(() => {
  const usage = contextUsage.value;
  if (!usage) return '';
  const parts = [
    `上下文估算 ${formatTokenCount(usage.estimatedTokens)} / 窗口 ${formatTokenCount(usage.contextWindow)}`,
    '达到窗口 75% 时由服务端自动压缩（无需手动操作）',
  ];
  if (usage.checkpointCount > 0) parts.push(`已生成 ${usage.checkpointCount} 个压缩检查点`);
  if (usage.lastCompactedAt) parts.push(`最近压缩：${new Date(usage.lastCompactedAt).toLocaleString()}`);
  return parts.join('\n');
});

async function loadContextUsage(sessionId: string = currentSessionId.value): Promise<void> {
  const target = String(sessionId || '').trim();
  const agentId = String(selectedAgentId.value || '').trim();
  const seq = ++contextUsageSeq;
  if (!target || !agentId) {
    contextUsage.value = null;
    return;
  }
  try {
    const data = await api.sessionContext(target, agentId, selectedModel.value || undefined);
    // A slow response for a conversation the user already left must not paint
    // its badge over the new one.
    if (seq !== contextUsageSeq || target !== currentSessionId.value) return;
    contextUsage.value = {
      estimatedTokens: Number(data?.estimated_tokens || 0),
      contextWindow: Number(data?.context_window || 0),
      usageRatio: Number(data?.usage_ratio || 0),
      checkpointCount: Number(data?.checkpoint_count || 0),
      lastCompactedAt: data?.last_compacted_at ?? null,
    };
  } catch {
    if (seq === contextUsageSeq) contextUsage.value = null;
  }
}

interface QueuedTurnView {
  id: string;
  requestId: string;
  text: string;
  displayText: string;
  attachmentCount: number;
  enqueuedAt: number;
}

interface PendingSteerView {
  id: string;
  requestId?: string;
  text: string;
  displayText: string;
  enqueuedAt: number;
}

const queuedTurns = ref<QueuedTurnView[]>([]);
const pendingSteers = ref<PendingSteerView[]>([]);
const queuePaused = ref(false);
const editingQueueId = ref('');
const editingQueueDraft = ref('');

interface PendingAttachment {
  uid: string;
  file: File;
  name: string;
  size: number;
  type: string;
}

const pendingAttachments = ref<PendingAttachment[]>([]);
let attachSeq = 1;

/**
 * Live execution-trace state, isolated per conversation.
 *
 * Keyed by `sessionId` so two conversations streaming in parallel can never
 * bleed into each other; `currentLiveTurn` additionally pins the agent id.
 */
interface LiveTurnViewState {
  turnId: string;
  sessionId: string;
  agentId: string;
  text: string;
  trace: any;
  updatedAt: number;
  handedOff?: boolean;
}

const liveTurnsBySession = ref<Record<string, LiveTurnViewState>>({});
/** Throttled copy of the streaming text actually rendered as Markdown. */
const streamingText = ref('');
let streamFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lastStreamFlushAt = 0;
let liveFinishTimers: Record<string, ReturnType<typeof setTimeout>> = {};
/** Only auto-scroll while the reader is parked near the bottom. */
let stickToBottom = true;

const imageLightbox = ref<{
  visible: boolean;
  url: string;
  name: string;
  items: Array<{ url: string; name: string }>;
  index: number;
}>({
  visible: false,
  url: '',
  name: '',
  items: [],
  index: 0,
});

const chatDocxHostRef = ref<HTMLElement | null>(null);
const filePreview = ref<{
  visible: boolean;
  loading: boolean;
  error: string;
  fileName: string;
  fileUrl: string;
  resolvedUrl: string;
  kind: 'docx' | 'pdf' | 'markdown' | 'text';
  textContent: string;
  renderedHtml: string;
}>({
  visible: false,
  loading: false,
  error: '',
  fileName: '',
  fileUrl: '',
  resolvedUrl: '',
  kind: 'text',
  textContent: '',
  renderedHtml: '',
});

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic)(?:$|[?#])/i;
const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|avi|mkv)(?:$|[?#])/i;
const AUDIO_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|flac|amr|opus)(?:$|[?#])/i;
const MARKDOWN_EXT_RE = /\.(md|markdown)(?:$|[?#])/i;
const CODE_EXT_RE = /\.(txt|log|json|jsonc|yaml|yml|toml|xml|html?|css|scss|less|js|cjs|mjs|jsx|ts|tsx|vue|py|go|rs|java|kt|c|h|cpp|cs|php|rb|sh|zsh|sql|csv|tsv|ini|env)(?:$|[?#])/i;

interface ExtractedLocalFile {
  path: string;
  fileName: string;
  label: string;
  type: 'image' | 'video' | 'audio' | 'markdown' | 'code' | 'file';
}

interface NormalizedAttachment {
  type?: string;
  fileUrl: string;
  coverUrl?: string;
  fileName?: string;
  fileSize?: number;
  contentType?: string;
  fileId?: string;
}

function normalizeAttachmentsList(rawList: any): NormalizedAttachment[] {
  if (!Array.isArray(rawList)) return [];
  const out: NormalizedAttachment[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const fileUrl = String(item.fileUrl || item.file_url || '').trim();
    if (!fileUrl) continue;
    out.push({
      type: typeof item.type === 'string' ? item.type : undefined,
      fileUrl,
      coverUrl: String(item.coverUrl || item.cover_url || '').trim() || undefined,
      fileName: String(item.fileName || item.file_name || '').trim() || undefined,
      fileSize: Number(item.fileSize ?? item.file_size ?? 0) || 0,
      contentType: String(item.contentType || item.content_type || '').trim() || undefined,
      fileId: String(item.fileId || item.file_id || '').trim() || undefined,
    });
  }
  return out;
}

function normalizeChatMessage(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw;
  const attachments = normalizeAttachmentsList(raw.attachments);
  const firstAtt = attachments[0];
  const fileUrl = raw.fileUrl || raw.file_url || firstAtt?.fileUrl || '';
  const coverUrl = raw.coverUrl || raw.cover_url || firstAtt?.coverUrl || '';
  const fileName = raw.fileName || raw.file_name || firstAtt?.fileName || '';
  const fileSize = Number(raw.fileSize ?? raw.file_size ?? firstAtt?.fileSize ?? 0) || 0;
  const duration = Number(raw.duration ?? 0) || 0;
  const contentType = raw.contentType || raw.content_type || 'text';
  return {
    ...raw,
    id: raw.id || `msg_${Date.now()}`,
    requestId: raw.requestId || raw.request_id || '',
    direction: raw.direction || 'outbound',
    contentType,
    content: raw.content ?? '',
    fileUrl,
    coverUrl,
    fileName,
    fileSize,
    duration,
    fileId: raw.fileId || raw.file_id || firstAtt?.fileId || '',
    attachments: attachments.length > 0 ? attachments : undefined,
    app_id: raw.app_id || raw.appId || '',
    document_id: raw.document_id || raw.documentId || '',
    createdAt: raw.createdAt || raw.created_at || raw.timestamp || Date.now(),
    // Execution trace rides along with the reply (pure additive fields).
    turnId: raw.turnId || raw.turn_id || '',
    trace: raw.trace && Array.isArray(raw.trace.steps) ? raw.trace : undefined,
  };
}

function getMessageAttachments(m: any): NormalizedAttachment[] {
  if (!m) return [];
  if (Array.isArray(m.attachments) && m.attachments.length > 0) {
    return m.attachments.filter((a: any) => a && typeof a.fileUrl === 'string' && a.fileUrl.trim().length > 0);
  }
  if (m.fileUrl) {
    return [
      {
        type: m.contentType,
        fileUrl: m.fileUrl,
        coverUrl: m.coverUrl || undefined,
        fileName: m.fileName || undefined,
        fileSize: m.fileSize || 0,
        contentType: m.contentType,
        fileId: m.fileId || undefined,
      },
    ];
  }
  return [];
}

function getAttachmentMediaKind(att: NormalizedAttachment, fallbackContentType?: string): 'image' | 'video' | 'audio' | 'file' {
  const explicit = String(att?.type || '').toLowerCase();
  if (explicit === 'image') return 'image';
  if (explicit === 'video') return 'video';
  if (explicit === 'audio' || explicit === 'voice') return 'audio';
  const mime = String(att?.contentType || '').toLowerCase();
  if (mime === 'image' || mime.startsWith('image/')) return 'image';
  if (mime === 'video' || mime.startsWith('video/')) return 'video';
  if (mime === 'audio' || mime === 'voice' || mime.startsWith('audio/')) return 'audio';
  const refStr = `${att?.fileName || ''} ${att?.fileUrl || ''}`;
  if (IMAGE_EXT_RE.test(refStr)) return 'image';
  if (VIDEO_EXT_RE.test(refStr)) return 'video';
  if (AUDIO_EXT_RE.test(refStr)) return 'audio';
  const fb = String(fallbackContentType || '').toLowerCase();
  if (fb === 'image') return 'image';
  if (fb === 'video') return 'video';
  if (fb === 'audio' || fb === 'voice') return 'audio';
  return 'file';
}

function getMessageImageAttachments(m: any): NormalizedAttachment[] {
  return getMessageAttachments(m).filter((att) => getAttachmentMediaKind(att, m?.contentType) === 'image');
}

/**
 * 图片默认只列文件名、不加载原图：一屏十几张大图时，浏览器会把它们全部下载并解码，
 * 长会话直接卡住。这里默认只露前几张，其余折叠，点条目才在灯箱里取原图。
 */
const IMAGE_CHIP_PREVIEW_LIMIT = 3;
const expandedImageGroups = ref<Record<string, boolean>>({});

function isImageGroupExpanded(messageId: string | number) {
  return !!expandedImageGroups.value[String(messageId)];
}

function toggleImageGroup(messageId: string | number) {
  const key = String(messageId);
  expandedImageGroups.value = { ...expandedImageGroups.value, [key]: !expandedImageGroups.value[key] };
}

function visibleImageAttachments(m: any): NormalizedAttachment[] {
  const all = getMessageImageAttachments(m);
  return isImageGroupExpanded(m?.id) ? all : all.slice(0, IMAGE_CHIP_PREVIEW_LIMIT);
}

function openMessageImage(m: any, index: number) {
  const items = getMessageImageAttachments(m).map((att, i) => ({
    url: resolveMediaUrl(att.fileUrl),
    name: att.fileName || `图片 ${i + 1}`,
  }));
  openImageGallery(items, index);
}

function getMessageNonImageAttachments(m: any): NormalizedAttachment[] {
  return getMessageAttachments(m).filter((att) => getAttachmentMediaKind(att, m?.contentType) !== 'image');
}

function getMessageMediaKind(m: any): 'image' | 'video' | 'audio' | 'file' {
  const first = getMessageAttachments(m)[0];
  if (first) return getAttachmentMediaKind(first, m?.contentType);
  const ct = String(m?.contentType || '').toLowerCase();
  if (ct === 'image') return 'image';
  if (ct === 'video') return 'video';
  if (ct === 'audio' || ct === 'voice') return 'audio';
  const refStr = `${m?.fileName || ''} ${m?.fileUrl || ''}`;
  if (IMAGE_EXT_RE.test(refStr)) return 'image';
  if (VIDEO_EXT_RE.test(refStr)) return 'video';
  if (AUDIO_EXT_RE.test(refStr)) return 'audio';
  return 'file';
}

function hasPrimaryMedia(m: any): boolean {
  return getMessageAttachments(m).length > 0;
}

function fileExtLabel(nameOrUrl: string): string {
  const clean = String(nameOrUrl || '').split(/[?#]/)[0];
  const ext = clean.includes('.') ? clean.split('.').pop() || '' : '';
  return ext ? ext.toUpperCase().slice(0, 8) : 'FILE';
}

function formatAudioDuration(rawDuration: number): string {
  const numeric = Number(rawDuration || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  const secs = numeric > 1000 ? Math.round(numeric / 1000) : Math.round(numeric);
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ *
 * Voice bubble (`content_type: 'audio'` messages from tts_synthesize)
 *
 * Agent-generated speech arrives as its own message row with a protected
 * `/files/download/...` URL, so it cannot use a plain <audio controls>:
 * the URL needs the download token and the native chrome looks nothing
 * like a chat voice note. We stream it through a single shared Audio
 * element, which also guarantees only one voice note plays at a time.
 * ------------------------------------------------------------------ */
const VOICE_WAVE_BARS = [0.34, 0.58, 0.42, 0.78, 0.5, 0.66, 0.38];
const VOICE_MIN_WIDTH = 118;
const VOICE_MAX_WIDTH = 236;

const playingVoiceId = ref('');
const voiceDurations = reactive<Record<string, number>>({});
const voiceRatios = reactive<Record<string, number>>({});
let voiceAudio: HTMLAudioElement | null = null;

function voiceKey(m: any): string {
  return String(m?.id || m?.fileUrl || '');
}

/** Server-side duration (ms) wins; the audio element fills it in otherwise. */
function voiceDurationMs(m: any): number {
  const measured = voiceDurations[voiceKey(m)];
  if (Number.isFinite(measured) && measured > 0) return measured;
  const raw = Number(m?.duration || 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function formatVoiceDuration(m: any): string {
  const ms = voiceDurationMs(m);
  if (ms <= 0) return '';
  const secs = Math.max(1, Math.round(ms / 1000));
  return `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
}

function voiceProgress(m: any): number {
  const ratio = voiceRatios[voiceKey(m)];
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(1, ratio) : 0;
}

function isVoiceBarLit(m: any, index: number): boolean {
  return voiceProgress(m) * VOICE_WAVE_BARS.length > index;
}

/** Messenger habit: the bubble grows with the clip, within a sane range. */
function voiceBubbleStyle(m: any): Record<string, string> {
  const secs = voiceDurationMs(m) / 1000;
  const width = Math.min(VOICE_MAX_WIDTH, Math.max(VOICE_MIN_WIDTH, 104 + secs * 5));
  return { width: `${Math.round(width)}px` };
}

function stopVoice() {
  if (voiceAudio) {
    voiceAudio.pause();
    voiceAudio = null;
  }
  playingVoiceId.value = '';
}

function toggleVoice(m: any) {
  const key = voiceKey(m);
  const url = resolveMediaUrl(m?.fileUrl);
  if (!key || !url) return;

  if (playingVoiceId.value === key) {
    stopVoice();
    return;
  }
  stopVoice();

  const audio = new Audio(url);
  audio.preload = 'metadata';
  audio.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      voiceDurations[key] = Math.round(audio.duration * 1000);
    }
  });
  audio.addEventListener('timeupdate', () => {
    voiceRatios[key] = audio.duration > 0 ? Math.min(1, audio.currentTime / audio.duration) : 0;
  });
  audio.addEventListener('ended', () => {
    voiceRatios[key] = 0;
    if (playingVoiceId.value === key) {
      playingVoiceId.value = '';
      voiceAudio = null;
    }
  });
  audio.addEventListener('error', () => {
    if (playingVoiceId.value === key) stopVoice();
  });

  voiceAudio = audio;
  playingVoiceId.value = key;
  void audio.play().catch(() => {
    if (playingVoiceId.value === key) stopVoice();
  });
}

function canPreviewChatFile(nameOrUrl: string): boolean {
  const s = String(nameOrUrl || '').toLowerCase();
  return /\.docx(?:$|[?#])/.test(s) || /\.pdf(?:$|[?#])/.test(s) || MARKDOWN_EXT_RE.test(s) || CODE_EXT_RE.test(s);
}

function normalizeLocalPath(target: string): string {
  let cleaned = String(target || '')
    .trim()
    .replace(/^<|>$/g, '')
    .replace(/&amp;/g, '&')
    .replace(/\\([\\>()[\]])/g, '$1');
  if (!cleaned.startsWith('/')) return '';
  if (
    cleaned.startsWith('/files/') ||
    cleaned.startsWith('/voices/') ||
    cleaned.startsWith('/api/') ||
    cleaned.startsWith('/miniprogram/') ||
    cleaned.startsWith('/minigame/') ||
    cleaned.startsWith('/dashboard/') ||
    cleaned.startsWith('/slides/') ||
    cleaned.startsWith('/scene3d/') ||
    cleaned.startsWith('/promo/') ||
    cleaned.startsWith('/preview/') ||
    cleaned.startsWith('/document/') ||
    cleaned.startsWith('/share/') ||
    cleaned.startsWith('/web')
  ) {
    return '';
  }
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // keep raw
  }
  return cleaned.replace(/:\d+(?::\d+)?$/, '');
}

function classifyLocalFilePath(filePath: string, label?: string): ExtractedLocalFile {
  const fileName = filePath.split('/').filter(Boolean).pop() || '文件';
  let type: ExtractedLocalFile['type'] = 'file';
  if (IMAGE_EXT_RE.test(fileName)) type = 'image';
  else if (VIDEO_EXT_RE.test(fileName)) type = 'video';
  else if (AUDIO_EXT_RE.test(fileName)) type = 'audio';
  else if (MARKDOWN_EXT_RE.test(fileName)) type = 'markdown';
  else if (CODE_EXT_RE.test(fileName)) type = 'code';
  return {
    path: filePath,
    fileName,
    label: (label || '').trim() || fileName,
    type,
  };
}

function extractLocalFilesAndCleanMarkdown(rawText: string): { files: ExtractedLocalFile[]; cleanedText: string } {
  const text = String(rawText || '');
  if (!text || (text.trim().startsWith('{') && text.trim().endsWith('}'))) {
    return { files: [], cleanedText: text };
  }
  const files: ExtractedLocalFile[] = [];
  const seen = new Set<string>();
  const linkRe = /!?\[([^\]]*)\]\((?:<([^>]+)>|([^\s)]+))\)/g;

  const collect = (label: string, target: string): ExtractedLocalFile | null => {
    const normalized = normalizeLocalPath(target);
    if (!normalized) return null;
    const classified = classifyLocalFilePath(normalized, label);
    if (!seen.has(classified.path)) {
      seen.add(classified.path);
      files.push(classified);
    }
    return classified;
  };

  const cleanedText = text
    .split('\n')
    .map((line) => {
      let hasLocal = false;
      const remainder = line.replace(linkRe, (full, label, angled, plain) => {
        const file = collect(label, angled || plain || '');
        if (file) {
          hasLocal = true;
          return '';
        }
        return full;
      });
      if (hasLocal && /^(?:[-*+]\s*|\d+[.)]\s*)?$/.test(remainder.trim())) {
        return '';
      }
      return line.replace(linkRe, (full, label, angled, plain) => {
        const file = collect(label, angled || plain || '');
        return file ? `\`${file.label}\`` : full;
      });
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { files, cleanedText };
}

function getMessageLocalFiles(m: any): ExtractedLocalFile[] {
  if (!m || typeof m.content !== 'string' || !m.content.includes('/')) return [];
  return extractLocalFilesAndCleanMarkdown(m.content).files;
}

interface RemoteMediaRef {
  url: string;
  fileName: string;
  type: 'audio' | 'video';
}

// Account-scoped download URLs the model tends to paste verbatim. Public files
// are excluded: they need no token and never belong to a private conversation.
const PROTECTED_MEDIA_URL_RE = /\/(?:files|voices)\/download\/[^\s)\]<>"'`\\]+/g;

function getMessageRemoteMedia(m: any): RemoteMediaRef[] {
  if (!m || hasPrimaryMedia(m) || typeof m.content !== 'string') return [];
  if (!m.content.includes('/download/')) return [];
  const found: RemoteMediaRef[] = [];
  const seen = new Set<string>();
  for (const match of m.content.match(PROTECTED_MEDIA_URL_RE) || []) {
    const url = String(match).replace(/[.,;:!?]+$/, '');
    if (url.startsWith('/files/download/public/') || seen.has(url)) continue;
    let fileName = url.split('/').filter(Boolean).pop() || '';
    try {
      fileName = decodeURIComponent(fileName);
    } catch {
      // keep the raw segment when it is not valid percent-encoding
    }
    if (AUDIO_EXT_RE.test(fileName)) {
      seen.add(url);
      found.push({ url, fileName: fileName || '音频文件', type: 'audio' });
    } else if (VIDEO_EXT_RE.test(fileName)) {
      seen.add(url);
      found.push({ url, fileName: fileName || '视频文件', type: 'video' });
    }
  }
  return found;
}

/**
 * A pasted `/files/download/<account>/<file>` link 401s when opened directly:
 * the route accepts a download token or an owner session, and a plain anchor
 * carries neither. Attach the token before opening.
 */
async function openProtectedFileUrl(href: string) {
  try {
    await ensureDownloadToken();
    window.open(resolveMediaUrl(href), '_blank', 'noopener,noreferrer');
  } catch {
    showToast('打开文件失败，请重试', 'error');
  }
}

function stripRedundantMediaPlaceholder(m: any): string {
  let text = String(m?.content || '').trim();
  if (!text) return '';
  const atts = getMessageAttachments(m);
  if (atts.length > 0) {
    // Strip exact auto-generated placeholders like "[image: foo.png]" or "[file: bar.pdf]"
    if (/^\[(image|video|audio|voice|file):\s*[^\]]+\]$/i.test(text)) {
      return '';
    }
    // Strip leading "[附件: xxx]" tags for every attachment already shown in media cards
    const escapedNames = atts
      .map((att) => String(att.fileName || '').trim())
      .filter(Boolean)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (escapedNames.length > 0) {
      const tagRe = new RegExp(`^(?:\\[附件:\\s*(?:${escapedNames.join('|')})\\]\\s*)+`, 'i');
      text = text.replace(tagRe, '').trim();
    }
  }
  return text;
}

function hasVisibleMessageText(m: any): boolean {
  const raw = stripRedundantMediaPlaceholder(m);
  if (!raw) return false;
  const { cleanedText } = extractLocalFilesAndCleanMarkdown(raw);
  return cleanedText.trim().length > 0;
}

function openImageLightbox(url: string, name = '图片') {
  if (!url) return;
  openImageGallery([{ url, name }], 0);
}

/** 一条消息里有多张图时，点任意一张都能在灯箱里左右翻，不用反复关掉再点。 */
function openImageGallery(items: Array<{ url: string; name: string }>, index: number) {
  const list = items.filter((item) => item && item.url);
  if (!list.length) return;
  const safeIndex = Math.min(Math.max(index, 0), list.length - 1);
  imageLightbox.value = {
    visible: true,
    url: list[safeIndex].url,
    name: list[safeIndex].name,
    items: list,
    index: safeIndex,
  };
}

function stepImageLightbox(delta: number) {
  const { items, index, visible } = imageLightbox.value;
  if (!visible || items.length < 2) return;
  const next = (index + delta + items.length) % items.length;
  imageLightbox.value = {
    ...imageLightbox.value,
    url: items[next].url,
    name: items[next].name,
    index: next,
  };
}

function closeImageLightbox() {
  imageLightbox.value.visible = false;
}

async function downloadChatFile(fileUrl: string, fileName = 'download') {
  try {
    await ensureDownloadToken();
    await api.downloadProtectedFile(resolveMediaUrl(fileUrl), fileName);
  } catch (err: any) {
    showToast(err?.message || '下载文件失败', 'error');
  }
}

async function openFilePreviewModal(opts: { fileName: string; fileUrl?: string; localPath?: string }) {
  const fileName = opts.fileName || '文件';
  const lower = fileName.toLowerCase();
  const isDocx = /\.docx(?:$|[?#])/.test(lower);
  const isPdf = /\.pdf(?:$|[?#])/.test(lower);
  const isMd = MARKDOWN_EXT_RE.test(lower);

  await ensureDownloadToken();
  const resolvedUrl = opts.fileUrl ? resolveMediaUrl(opts.fileUrl) : '';

  filePreview.value = {
    visible: true,
    loading: true,
    error: '',
    fileName,
    fileUrl: opts.fileUrl || '',
    resolvedUrl,
    kind: isDocx ? 'docx' : isPdf ? 'pdf' : isMd ? 'markdown' : 'text',
    textContent: '',
    renderedHtml: '',
  };

  try {
    if (isPdf) {
      if (!resolvedUrl) throw new Error('PDF 地址不可用');
      filePreview.value.loading = false;
      return;
    }
    if (isDocx) {
      if (!resolvedUrl) throw new Error('Word 文件地址不可用');
      const buf = await api.fetchProtectedFileArrayBuffer(resolvedUrl);
      filePreview.value.loading = false;
      await nextTick();
      if (chatDocxHostRef.value) {
        chatDocxHostRef.value.innerHTML = '';
        await renderAsync(buf, chatDocxHostRef.value, undefined, {
          className: 'loom-docx',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
        });
      }
      return;
    }
    let text = '';
    if (opts.localPath) {
      const res = await api.readLocalFileText(opts.localPath);
      text = String(res?.content || '');
    } else if (resolvedUrl) {
      const buf = await api.fetchProtectedFileArrayBuffer(resolvedUrl);
      text = new TextDecoder('utf-8').decode(buf);
    }
    filePreview.value.textContent = text;
    if (isMd) {
      filePreview.value.renderedHtml = marked.parse(text, { async: false }) as string;
    }
  } catch (err: any) {
    filePreview.value.error = err?.message || '文件预览失败';
  } finally {
    filePreview.value.loading = false;
  }
}

function closeFilePreviewModal() {
  filePreview.value.visible = false;
}

function onMessageHtmlClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (target && target.tagName === 'IMG') {
    const img = target as HTMLImageElement;
    if (img.src) {
      openImageLightbox(img.src, img.alt || '图片');
    }
    return;
  }
  const anchor = target?.closest?.('a') as HTMLAnchorElement | null;
  const href = anchor?.getAttribute('href') || '';
  if (!href.startsWith('/files/download/') && !href.startsWith('/voices/download/')) return;
  if (href.startsWith('/files/download/public/')) return;
  e.preventDefault();
  void openProtectedFileUrl(href);
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function attachmentIcon(name: string, mime = ''): string {
  const lower = (name || '').toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp)$/.test(lower)) return 'eye';
  if (mime.startsWith('video/') || mime.startsWith('audio/') || /\.(mp4|mov|mp3|wav|m4a)$/.test(lower)) return 'play';
  if (/\.(xlsx|xls|csv|tsv|json)$/.test(lower)) return 'database';
  return 'file-text';
}

function triggerAttachFile() {
  attachInputRef.value?.click();
}

function enqueueFiles(files: File[]) {
  const maxBytes = 20 * 1024 * 1024;
  let added = 0;
  for (const file of files) {
    if (!file) continue;
    if (file.size > maxBytes) {
      showToast(`文件「${file.name}」超过 20 MB 限制，已跳过`, 'error');
      continue;
    }
    let name = (file.name || '').trim();
    if (!name || name === 'image.png') {
      const ext = file.type.includes('/') ? file.type.split('/')[1].replace(/[^a-z0-9]/gi, '') : 'bin';
      const now = new Date();
      const stamp = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
      name = name === 'image.png' ? `粘贴图片_${stamp}_${attachSeq}.${ext || 'png'}` : `粘贴文件_${stamp}_${attachSeq}.${ext || 'bin'}`;
    }
    pendingAttachments.value.push({
      uid: `att_${Date.now()}_${attachSeq++}`,
      file,
      name,
      size: file.size,
      type: file.type || 'application/octet-stream',
    });
    added += 1;
  }
  if (added > 0) {
    showToast(`已加入 ${added} 个待发送文件`, 'info');
  }
}

function onAttachFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const list = input.files ? Array.from(input.files) : [];
  input.value = '';
  if (list.length > 0) {
    enqueueFiles(list);
  }
}

function onComposerPaste(e: ClipboardEvent) {
  const dt = e.clipboardData;
  if (!dt) return;
  const files: File[] = [];
  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      files.push(f);
    }
  } else if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (files.length > 0) {
    e.preventDefault();
    enqueueFiles(files);
  }
}

function removePendingAttachment(uid: string) {
  pendingAttachments.value = pendingAttachments.value.filter((a) => a.uid !== uid);
}

function clearPendingAttachments() {
  pendingAttachments.value = [];
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error(`读取文件「${file.name}」失败`));
    reader.readAsDataURL(file);
  });
}

function onQuickStripWheel(e: WheelEvent) {
  const el = quickStripRef.value;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  }
}
const projects = ref<any[]>([]);
/**
 * 预览下拉只列「自己的作品」——管理员也一样。
 * 作品归作者所有：授权只开放访问，别人（包括被授权的同事）不能在工坊里改你的作品，
 * 因此这里也不需要「会话引用的共享作品」这类临时选项。
 */
const projectOptions = computed(() => projects.value);
const documents = ref<any[]>([]);
const selectedTarget = ref('');
const previewKey = ref(1);
const previewViewport = ref<'desktop' | 'mobile'>('desktop');
const rightTab = ref<'preview' | 'quality' | 'code'>('preview');
const mobilePane = ref<'chat' | 'preview'>('chat');
const docTab = ref<'preview' | 'source'>('preview');
/** 预览区是否收起（收到右侧，仅剩浮动展开条）。偏好跨会话保留。 */
const PREVIEW_COLLAPSED_KEY = 'loomcraft.studio.previewCollapsed';
const previewCollapsed = ref(localStorage.getItem(PREVIEW_COLLAPSED_KEY) === '1');
watch(previewCollapsed, (value) => {
  localStorage.setItem(PREVIEW_COLLAPSED_KEY, value ? '1' : '0');
});
function togglePreviewCollapsed(value?: boolean): void {
  const next = value ?? !previewCollapsed.value;
  if (next === previewCollapsed.value) return;
  previewCollapsed.value = next;
}
const building = ref(false);
const creatingDoc = ref(false);
const uploadingDataset = ref(false);

// Click-to-Edit / Visual Picker state
const previewBodyRef = ref<HTMLElement | null>(null);
const previewIframeRef = ref<HTMLIFrameElement | null>(null);
const visualEditInputRef = ref<HTMLTextAreaElement | null>(null);
const visualPickMode = ref(false);
const hoveredElement = ref<PickedElementContext | null>(null);
const pickedElement = ref<PickedElementContext | null>(null);
const visualEditInstruction = ref('');
const sendingVisualEdit = ref(false);
let visualPickerCtrl: VisualPickerController | null = null;

const selectedValidation = ref<any>(null);
const studioFiles = ref<string[]>([]);
const selectedFile = ref('');
const studioFileContent = ref('');

const docContent = ref('');
const docLoading = ref(false);
const docSaving = ref(false);
const composerTextareaRef = ref<HTMLTextAreaElement | null>(null);
const referencedDoc = ref<any>(null);
const docDispatchOpen = ref(false);
const docDispatchMode = ref<'chat' | ProjectKind>('chat');
const docDispatchPrompt = ref('');
const sendingDocDispatch = ref(false);
const docDispatchInputRef = ref<HTMLTextAreaElement | null>(null);

const docDispatchModeOptions = [
  { value: 'chat' as const, label: '对话 / 改写文档', icon: 'file-text' },
  { value: 'slides' as const, label: '一键转演讲 PPT', icon: 'presentation' },
  { value: 'miniapp' as const, label: '按文档智造小程序', icon: 'layers' },
  { value: 'minigame' as const, label: '按文档智造小游戏', icon: 'gamepad' },
  { value: 'dashboard' as const, label: '按文档智造大屏', icon: 'monitor' },
  { value: 'scene3d' as const, label: '按文档智造 3D 展厅', icon: 'box' },
  { value: 'promo' as const, label: '按文档智造宣传视频', icon: 'film' },
];

const docDispatchSuggestions = computed(() => {
  if (docDispatchMode.value === 'chat') {
    return [
      '请通读这份文档，润色并完善核心需求与交互细节',
      '基于这份文档补充数据表结构与后端 API 接口设计',
      '总结这份文档的核心亮点并梳理验收测试清单',
    ];
  }
  return [
    '严格按文档功能清单完成全栈开发，同时适配手机端与 PC 宽屏',
    '按文档需求优先做出高颜值、可直接交互体验的完整版本',
  ];
});

function getDocDisplayName(doc: any): string {
  if (!doc) return '未命名文档';
  const raw = doc.fileName || doc.file_name || doc.title || doc.name || '';
  return String(raw || doc.id || '未命名文档').trim();
}

function getDocUpdatedAt(doc: any): number {
  if (!doc) return 0;
  return Number(doc.updatedAt || doc.updated_at || doc.createdAt || doc.created_at || 0);
}

function normalizeDocItem(doc: any) {
  const fileName = getDocDisplayName(doc);
  const updatedAt = getDocUpdatedAt(doc);
  return {
    ...doc,
    fileName,
    file_name: fileName,
    updatedAt,
    updated_at: updatedAt,
  };
}

const selectedKind = computed<'project' | 'document' | ''>(() => {
  if (selectedTarget.value.startsWith('project:')) return 'project';
  if (selectedTarget.value.startsWith('doc:')) return 'document';
  return '';
});

const selectedAppId = computed(() =>
  selectedTarget.value.startsWith('project:') ? selectedTarget.value.slice('project:'.length) : '',
);
const selectedDocId = computed(() =>
  selectedTarget.value.startsWith('doc:') ? selectedTarget.value.slice('doc:'.length) : '',
);

const selectedProject = computed(() =>
  selectedAppId.value ? projectOptions.value.find((p) => p.appId === selectedAppId.value) || null : null,
);
const previewIframeSrc = computed(() => {
  const url = selectedProject.value?.previewUrl || '';
  if (!url) return '';
  const sep = url.includes('?') ? '&' : '?';
  return appendAuthTokenToUrl(`${url}${sep}_v=${previewKey.value}`);
});
const selectedDocument = computed(() =>
  selectedDocId.value ? documents.value.find((d) => d.id === selectedDocId.value) || null : null,
);
const renderedDocHtml = computed(() => marked.parse(docContent.value || '', { async: false }) as string);

const currentSession = computed(() =>
  [...sessions.value, ...archivedSessions.value].find((s) => s.id === currentSessionId.value) || null,
);
const currentSessionArchived = computed(() => currentSession.value?.status === 'archived');
/** No id yet: the user is composing a brand-new conversation ("draft"). */
const isDraftSession = computed(() => !currentSessionId.value);
const currentSessionTitle = computed(() =>
  currentSession.value?.title || (currentSessionId.value ? '未命名会话' : '新会话'),
);
const composerDisabled = computed(() => currentSessionArchived.value || sessionsLoading.value);
/** 与后端 `POST /api/projects/create` 的校验保持一致，避免拦不住时收到 400。 */
const MIN_REQUIREMENT_LENGTH = 6;
const draftKindLabel = computed(() => {
  const kind = draftKind.value;
  if (!kind) return '';
  return kind === 'doc' ? '云文档' : PROJECT_KIND_UI[kind].label;
});

const composerPlaceholder = computed(() => {
  if (currentSessionArchived.value) return '该会话已归档，取消归档后才能继续对话';
  if (isCurrentSessionBusy.value) {
    return '智能体处理中：按 Enter 加入排队，或点击「立即引导」中途纠偏（Ctrl / Cmd + Enter 换行）...';
  }
  const kind = draftKind.value;
  if (kind) {
    const guide = kind === 'doc'
      ? '描述你想让 AI 撰写的文档主题'
      : PROJECT_KIND_UI[kind].defaultPromptPlaceholder;
    return `${guide}（已选「${draftKindLabel.value}」，先描述需求再按 Enter 创建；再点一次该品类可取消）...`;
  }
  const doc = referencedDoc.value;
  if (doc) {
    return `已关联云文档「${getDocDisplayName(doc)}」，输入你的需求发送给智能体（Enter 发送 · Ctrl / Cmd + Enter 换行）...`;
  }
  if (isDraftSession.value) return '输入需求直接发送，将会自动开启新会话（Enter 发送 · Ctrl / Cmd + Enter 换行）...';
  return '输入指令与智能体对话，支持直接粘贴文件（Enter 发送 · Ctrl / Cmd + Enter 换行）...';
});

const currentActivity = computed(() => {
  // A draft conversation has nothing in flight: never inherit another session's signal.
  if (!currentSessionId.value) return null;
  // Strictly session-scoped: an agent-wide signal (no session id) says nothing
  // about which conversation is running, so it must not light up this one.
  return (
    sessionStore.activeActivities.find(
      (a) => a.agent_id === selectedAgentId.value && a.session_id === currentSessionId.value,
    ) || null
  );
});

const isCurrentSessionBusy = computed(() =>
  Boolean(currentActivity.value && ['thinking', 'tool', 'answering'].includes(currentActivity.value.status)),
);
const hasQueueBacklog = computed(() => queuedTurns.value.length > 0 || queuePaused.value);
const showQueueBar = computed(
  () => queuedTurns.value.length > 0 || pendingSteers.value.length > 0 || queuePaused.value,
);

const currentAgent = computed(() =>
  agents.value.find((a) => a.id === selectedAgentId.value) || null,
);

const currentAgentDisplayName = computed(() => {
  const found = currentAgent.value;
  return found?.name || found?.id || selectedAgentId.value || '当前智能体';
});

const groupedStudioAgents = computed(() => {
  const q = agentPickerQuery.value.trim().toLowerCase();
  const filtered = agents.value.filter((a) => {
    if (!q) return true;
    const hay = `${a.id || ''} ${a.name || ''} ${a.category || ''} ${a.description || ''} ${(a.tags || []).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });
  const builtin = filtered.filter((a) => a.is_platform_builtin);
  const custom = filtered.filter((a) => !a.is_platform_builtin && !a.source_agent_id);
  const cloned = filtered.filter((a) => !a.is_platform_builtin && Boolean(a.source_agent_id));
  const groups: Array<{ key: string; label: string; items: any[] }> = [];
  if (builtin.length) groups.push({ key: 'builtin', label: '平台内置主助手', items: builtin });
  if (custom.length) groups.push({ key: 'mine', label: '我的专属自建', items: custom });
  if (cloned.length) groups.push({ key: 'cloned', label: '模板广场克隆', items: cloned });
  return groups;
});

function toggleAgentPicker() {
  agentPickerOpen.value = !agentPickerOpen.value;
  if (agentPickerOpen.value) {
    agentPickerQuery.value = '';
  }
}

function pickStudioAgent(agentId: string) {
  agentPickerOpen.value = false;
  if (selectedAgentId.value === agentId) return;
  selectedAgentId.value = agentId;
  void onAgentChange();
}

function goToAgentPlaza() {
  agentPickerOpen.value = false;
  emit('navigate', 'agents');
}

function onDocClickForAgentPicker(e: MouseEvent) {
  if (agentPickerOpen.value) {
    const el = agentPickerRef.value;
    if (el && !el.contains(e.target as Node)) {
      agentPickerOpen.value = false;
    }
  }
  if (sessionMenuOpen.value) {
    const el = sessionTriggerRef.value;
    if (el && !el.contains(e.target as Node)) {
      sessionMenuOpen.value = false;
    }
  }
}

const visualEditSuggestions = computed(() =>
  pickedElement.value ? getVisualEditQuickSuggestions(pickedElement.value) : [],
);

const popoverDockClass = computed(() => {
  if (!pickedElement.value || !previewBodyRef.value) return 'dock-bottom';
  const bodyH = previewBodyRef.value.clientHeight || 600;
  const centerY = pickedElement.value.rect.top + pickedElement.value.rect.height / 2;
  // If selected element is in the lower half of the preview pane, dock popover at top so element stays visible
  return centerY > bodyH * 0.52 ? 'dock-top' : 'dock-bottom';
});

let unsubWs: (() => void) | null = null;
let sessionSwitchSeq = 0;

type PreviewCandidate = { kind: 'project'; id: string } | { kind: 'document'; id: string };

function extractAppIdsFromText(text: string): string[] {
  if (!text) return [];
  const rawMatches: string[] = [];
  const pushMatch = (id?: string | null) => {
    const cleaned = String(id || '')
      .trim()
      .replace(/[),.;:!?'"`\]}>]+$/g, '');
    if (cleaned) rawMatches.push(cleaned);
  };

  // Match route paths like /miniprogram/:id, /minigame/:id, /dashboard/:id, /slides/:id, /scene3d/:id, /promo/:id
  const routeRe = /(?:\/(?:api|preview))?\/(?:miniprogram|minigame|miniapp|dashboard|slides|scene3d|promo)\/([a-zA-Z0-9_-]{3,})/gi;
  let m: RegExpExecArray | null;
  while ((m = routeRe.exec(text)) !== null) {
    const candidate = m[1];
    if (!['create', 'list', 'build', 'file', 'files', 'sdk', 'leaderboard'].includes(candidate.toLowerCase())) {
      pushMatch(candidate);
    }
  }

  // Match explicit mp_ / mg_ / db_ / sl_ / s3_ / pm_ project IDs
  const idRe = /\b((?:mp|mg|db|sl|s3|pm)_[a-zA-Z0-9_-]{4,})\b/g;
  while ((m = idRe.exec(text)) !== null) {
    pushMatch(m[1]);
  }

  const ordered: string[] = [];
  for (let i = rawMatches.length - 1; i >= 0; i--) {
    if (!ordered.includes(rawMatches[i])) {
      ordered.push(rawMatches[i]);
    }
  }
  return ordered;
}

function extractDocIdsFromText(text: string): string[] {
  if (!text) return [];
  const rawMatches: string[] = [];
  const pushMatch = (id?: string | null) => {
    const cleaned = String(id || '')
      .trim()
      .replace(/[),.;:!?'"`\]}>]+$/g, '');
    if (cleaned) rawMatches.push(cleaned);
  };

  // Match /document/doc_xxx route URLs
  const routeRe = /\/document\/(doc_[a-zA-Z0-9_-]{4,})/gi;
  let m: RegExpExecArray | null;
  while ((m = routeRe.exec(text)) !== null) {
    pushMatch(m[1]);
  }

  // Match explicit doc_<uuid/slug> IDs
  const idRe = /\b(doc_[a-zA-Z0-9_-]{6,})\b/g;
  while ((m = idRe.exec(text)) !== null) {
    pushMatch(m[1]);
  }

  const ordered: string[] = [];
  for (let i = rawMatches.length - 1; i >= 0; i--) {
    if (!ordered.includes(rawMatches[i])) {
      ordered.push(rawMatches[i]);
    }
  }
  return ordered;
}

function extractPreviewCandidatesFromMessage(msg: any): PreviewCandidate[] {
  if (!msg) return [];
  const ordered: PreviewCandidate[] = [];
  const seen = new Set<string>();
  const pushCandidate = (kind: 'project' | 'document', id?: string | null) => {
    const cleaned = String(id || '').trim();
    if (!cleaned) return;
    const key = `${kind}:${cleaned}`;
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push({ kind, id: cleaned });
    }
  };

  // 1. Explicit structured fields on WS / DB message
  pushCandidate('project', msg.app_id || msg.appId || msg.data?.app_id || msg.data?.appId);
  pushCandidate(
    'document',
    msg.document_id || msg.documentId || msg.data?.document_id || msg.data?.documentId || (msg.type === 'document' ? msg.data?.id : ''),
  );

  // 2. Structured JSON payloads in content
  const rawContent = typeof msg.content === 'string' ? msg.content : '';
  const trimmed = rawContent.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        pushCandidate('project', parsed.app_id || parsed.appId || parsed.project?.app_id || parsed.project?.appId);
        pushCandidate('document', parsed.document_id || parsed.documentId || parsed.document?.id);
        for (const urlField of [parsed.public_url, parsed.publicUrl, parsed.preview_url, parsed.previewUrl]) {
          if (typeof urlField === 'string') {
            for (const id of extractAppIdsFromText(urlField)) pushCandidate('project', id);
          }
        }
      }
    } catch {
      // plain text / markdown
    }
  }

  // 3. Plain text / Markdown URLs and mp_/mg_/doc_ IDs
  for (const id of extractAppIdsFromText(rawContent)) {
    pushCandidate('project', id);
  }
  for (const id of extractDocIdsFromText(rawContent)) {
    pushCandidate('document', id);
  }

  return ordered;
}

function targetValueForCandidate(c: PreviewCandidate): string {
  return c.kind === 'project' ? `project:${c.id}` : `doc:${c.id}`;
}

async function findLatestTargetFromMessages(targetMessages: any[], allowRefresh = true): Promise<string> {
  const resolveFromLoaded = () => {
    const knownProjects = new Set(projectOptions.value.map((p) => p.appId));
    const knownDocs = new Set(documents.value.map((d) => d.id));
    let unmatchedProject = false;
    let unmatchedDoc = false;

    for (let i = targetMessages.length - 1; i >= 0; i--) {
      const candidates = extractPreviewCandidatesFromMessage(targetMessages[i]);
      for (const c of candidates) {
        if (c.kind === 'project') {
          if (knownProjects.has(c.id)) return { matched: targetValueForCandidate(c), unmatchedProject, unmatchedDoc };
          unmatchedProject = true;
        } else {
          if (knownDocs.has(c.id)) return { matched: targetValueForCandidate(c), unmatchedProject, unmatchedDoc };
          unmatchedDoc = true;
        }
      }
    }
    return { matched: '', unmatchedProject, unmatchedDoc };
  };

  const firstPass = resolveFromLoaded();
  if (firstPass.matched) return firstPass.matched;

  if (allowRefresh && (firstPass.unmatchedProject || firstPass.unmatchedDoc)) {
    const tasks: Promise<any>[] = [];
    if (firstPass.unmatchedProject) tasks.push(loadProjects());
    if (firstPass.unmatchedDoc) tasks.push(loadDocuments());
    await Promise.all(tasks);
    return resolveFromLoaded().matched;
  }

  return '';
}

async function syncSelectedTargetFromMessages(seq?: number) {
  const latestTarget = await findLatestTargetFromMessages(messages.value, true);
  if (seq !== undefined && seq !== sessionSwitchSeq) return;
  const changed = selectedTarget.value !== latestTarget;
  selectedTarget.value = latestTarget;
  if (latestTarget && changed) {
    if (latestTarget.startsWith('project:')) {
      previewKey.value++;
    }
  } else if (latestTarget && latestTarget.startsWith('doc:')) {
    await loadSelectedDocumentContent();
  }
}

async function handleIncomingArtifactMessage(msg: any) {
  const candidates = extractPreviewCandidatesFromMessage(msg);
  if (!candidates.length) return;

  const currentSeq = sessionSwitchSeq;
  const contentType = String(msg.contentType || msg.content_type || '').toLowerCase();
  const isProjectResult =
    contentType === 'miniprogram_result' ||
    contentType === 'miniprogram_created' ||
    msg.type === 'miniprogram_created' ||
    msg.type === 'miniprogram_ready' ||
    msg.type === 'miniprogram_updated';
  const isDocResult =
    contentType === 'document_result' ||
    contentType === 'document_edit_request' ||
    contentType === 'document_request' ||
    msg.type === 'document';

  const pickMatched = () => {
    const knownProjects = new Set(projectOptions.value.map((p) => p.appId));
    const knownDocs = new Set(documents.value.map((d) => d.id));
    return candidates.find((c) => (c.kind === 'project' ? knownProjects.has(c.id) : knownDocs.has(c.id))) || null;
  };

  let matched = pickMatched();
  const hasProjectCandidate = candidates.some((c) => c.kind === 'project');
  const hasDocCandidate = candidates.some((c) => c.kind === 'document');

  if (!matched || (isProjectResult && hasProjectCandidate) || (isDocResult && hasDocCandidate)) {
    const tasks: Promise<any>[] = [];
    if (hasProjectCandidate) tasks.push(loadProjects());
    if (hasDocCandidate) tasks.push(loadDocuments());
    await Promise.all(tasks);
    if (currentSeq !== sessionSwitchSeq) return;
    matched = pickMatched();
  }

  if (!matched) return;

  const nextTarget = targetValueForCandidate(matched);
  const sameTarget = selectedTarget.value === nextTarget;
  selectedTarget.value = nextTarget;

  if (matched.kind === 'project') {
    previewKey.value++;
    if (sameTarget) {
      loadSelectedInspection();
      if (rightTab.value === 'code') {
        loadSelectedFiles();
      }
    }
  } else {
    if (sameTarget) {
      await loadSelectedDocumentContent();
    }
  }
}

function renderMsg(msgOrContent: any) {
  const rawInput = typeof msgOrContent === 'string' ? msgOrContent : stripRedundantMediaPlaceholder(msgOrContent);
  let text = String(rawInput || '');
  let isStructuredJson = false;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      isStructuredJson = true;
      if (parsed.type === 'miniprogram_created') {
        const title = parsed.name || parsed.app_id || '新项目';
        const kindLabel = getProjectKindMeta(parsed.kind).aiLabel;
        text = `**[${kindLabel}已创建 · 正在开发]** ${title}${parsed.app_id ? `（\`${parsed.app_id}\`）` : ''}${parsed.summary ? `：${parsed.summary}` : ''}\n\n> 右侧已同步加载初始基座预览，智能体正在编写代码，构建完成后将自动刷新。`;
      } else if (parsed.type === 'miniprogram_result' || parsed.type === 'miniprogram_ready' || parsed.type === 'miniprogram_updated') {
        const title = parsed.name || parsed.app_id || '新项目';
        text = `**[项目已就绪]** ${title}${parsed.summary ? `：${parsed.summary}` : ''}`;
      } else if (parsed.type === 'miniprogram_edit_request') {
        if (parsed.remixed_from_name) {
          const title = parsed.name || parsed.app_id || '同款项目';
          text = `**[复刻做同款 · 智能体改造中]** ${title}${parsed.app_id ? `（\`${parsed.app_id}\`）` : ''}\n复刻自「${parsed.remixed_from_name}」：${parsed.prompt || ''}`;
        } else {
          text = `**[项目迭代]** ${parsed.app_id ? `\`${parsed.app_id}\` ` : ''}${parsed.prompt || ''}`;
        }
      } else if (parsed.type === 'miniprogram_context_request') {
        if (parsed.remixed_from_name) {
          const title = parsed.name || parsed.app_id || '同款项目';
          text = `**[复刻做同款 · 已独立创建]** ${title}${parsed.app_id ? `（\`${parsed.app_id}\`）` : ''}（复刻自「${parsed.remixed_from_name}」）\n\n> 右侧已同步加载你的独立项目副本，智能体正在读取新项目结构并待命继续修改。`;
        } else {
          text = `**[关联项目]** ${parsed.name || parsed.app_id || ''}${parsed.summary ? `：${parsed.summary}` : ''}`;
        }
      } else if (parsed.type === 'document_result') {
        const title = parsed.file_name || parsed.title || parsed.document_id || '云文档';
        text = `**[云文档已更新]** ${title}${parsed.summary ? `：${parsed.summary}` : ''}`;
      } else if (parsed.type === 'document_edit_request') {
        const title = parsed.file_name || parsed.document_id || '云文档';
        text = `**[云文档创作任务]** ${title}${parsed.summary ? `：${parsed.summary}` : ''}`;
      } else if (parsed.type === 'document_request') {
        const title = parsed.file_name || parsed.document_id || '云文档';
        text = `**[关联云文档]** ${title}${parsed.summary ? `：${parsed.summary}` : ''}`;
      } else if (parsed.type === 'document_word_request') {
        const title = parsed.file_name || parsed.document_id || '云文档';
        text = `**[Word 转换任务]** ${title}`;
      } else if (parsed.type === 'memo_result' || parsed.type === 'memo_request' || parsed.type === 'memo_edit_request') {
        const title = parsed.title || parsed.memo_title || '语音备忘';
        const prefix = parsed.type === 'memo_result' ? '语音备忘整理完成' : '语音备忘';
        text = `**[${prefix}]** ${title}${parsed.summary ? `：${parsed.summary}` : ''}`;
      } else if (parsed.prompt) {
        text = `**[创作任务]** ${parsed.name ? `${parsed.name}：` : ''}${parsed.prompt}`;
      }
    }
  } catch {
    // plain markdown
  }
  if (!isStructuredJson) {
    text = extractLocalFilesAndCleanMarkdown(text).cleanedText;
  }
  let html = marked.parse(text, { async: false }) as string;
  // Attach download token to any inline <img src="/files/download/..."> rendered inside Markdown
  html = html.replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/gi, (_full, pre, src, post) => {
    if (src.startsWith('/files/download/') || src.startsWith('/voices/download/')) {
      return `${pre}${resolveMediaUrl(src)}${post}`;
    }
    return `${pre}${src}${post}`;
  });
  return html;
}

function formatTime(ts: number) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

async function scrollToBottom() {
  await nextTick();
  if (msgBox.value) msgBox.value.scrollTop = msgBox.value.scrollHeight;
}

// ============ 执行轨迹（思考 / 工具调用 / 文件读写） ============

/** The conversation currently streaming, pinned to the selected agent. */
const currentLiveTurn = computed<LiveTurnViewState | null>(() => {
  const sid = currentSessionId.value;
  if (!sid) return null;
  const state = liveTurnsBySession.value[sid];
  if (!state || state.agentId !== selectedAgentId.value) return null;
  return state;
});

/** Markdown of the streaming answer, refreshed on a ~60ms throttle. */
const streamingHtml = computed(() => (streamingText.value ? renderMsg(streamingText.value) : ''));

function emptyLiveTrace(turnId: string): any {
  return {
    version: 1,
    turnId,
    status: 'running',
    startedAt: Date.now(),
    steps: [],
    summary: {
      stepCount: 0,
      toolCallCount: 0,
      errorCount: 0,
      thinkingChars: 0,
      filesRead: 0,
      filesWritten: 0,
    },
  };
}

function liveStateFor(sessionId: string, agentId: string, turnId: string): LiveTurnViewState {
  const existing = liveTurnsBySession.value[sessionId];
  if (existing && existing.turnId === turnId && existing.agentId === agentId) return existing;
  const created: LiveTurnViewState = {
    turnId,
    sessionId,
    agentId,
    text: '',
    trace: emptyLiveTrace(turnId),
    updatedAt: Date.now(),
  };
  liveTurnsBySession.value[sessionId] = created;
  return created;
}

function currentTraceStep(trace: any, stepNumber: number): any {
  const steps: any[] = Array.isArray(trace?.steps) ? trace.steps : (trace.steps = []);
  let found = steps.find((item) => item?.step === stepNumber);
  if (!found) {
    found = { step: stepNumber, toolCalls: [] };
    steps.push(found);
    steps.sort((a, b) => Number(a.step) - Number(b.step));
  }
  if (!Array.isArray(found.toolCalls)) found.toolCalls = [];
  return found;
}

/** Mirrors `buildTurnTraceSummary()` on the server so live and stored agree. */
function refreshLiveSummary(trace: any): void {
  const steps: any[] = Array.isArray(trace?.steps) ? trace.steps : [];
  const readPaths = new Set<string>();
  const writtenPaths = new Set<string>();
  let toolCallCount = 0;
  let errorCount = 0;
  let thinkingChars = 0;
  for (const step of steps) {
    thinkingChars += String(step?.thinking || '').length;
    for (const call of Array.isArray(step?.toolCalls) ? step.toolCalls : []) {
      toolCallCount += 1;
      if (call?.status === 'error' || call?.isError) errorCount += 1;
      const files = Array.isArray(call?.presentation?.files) ? call.presentation.files : [];
      for (const file of files) {
        if (file?.op === 'read') readPaths.add(String(file.path));
        if (file?.op === 'write' || file?.op === 'edit' || file?.op === 'delete') {
          writtenPaths.add(String(file.path));
        }
      }
    }
  }
  trace.summary = {
    stepCount: steps.length,
    toolCallCount,
    errorCount,
    thinkingChars,
    filesRead: readPaths.size,
    filesWritten: writtenPaths.size,
  };
}

function scheduleStreamFlush(): void {
  if (streamFlushTimer) return;
  const delay = Math.max(0, 60 - (Date.now() - lastStreamFlushAt));
  streamFlushTimer = setTimeout(() => {
    streamFlushTimer = null;
    lastStreamFlushAt = Date.now();
    const turn = currentLiveTurn.value;
    streamingText.value = turn ? turn.text : '';
    if (stickToBottom) void scrollToBottom();
  }, delay);
}

/** Drops a live card once its persisted message has taken over. */
function handoffLiveTurn(sessionId: string, turnId?: string): void {
  const state = liveTurnsBySession.value[sessionId];
  if (!state) return;
  if (turnId && state.turnId !== turnId) return;
  state.handedOff = true;
  delete liveTurnsBySession.value[sessionId];
  const timer = liveFinishTimers[sessionId];
  if (timer) {
    clearTimeout(timer);
    delete liveFinishTimers[sessionId];
  }
  if (sessionId === currentSessionId.value) streamingText.value = '';
}

function scheduleLiveTurnCleanup(sessionId: string, turnId: string): void {
  const existing = liveFinishTimers[sessionId];
  if (existing) clearTimeout(existing);
  liveFinishTimers[sessionId] = setTimeout(() => {
    delete liveFinishTimers[sessionId];
    const state = liveTurnsBySession.value[sessionId];
    // 1500ms is enough for the final `message` frame to arrive and take over;
    // beyond that (e.g. an aborted turn with no reply) the card would be a ghost.
    if (state && state.turnId === turnId) handoffLiveTurn(sessionId, turnId);
  }, 1500);
}

/** Rebuilds the streaming card after a refresh or a session switch. */
async function restoreLiveTrace(sessionId: string): Promise<void> {
  const agentId = selectedAgentId.value;
  if (!sessionId || !agentId) return;
  try {
    const res = await api.getSessionLiveTrace(sessionId, agentId);
    if (sessionId !== currentSessionId.value || agentId !== selectedAgentId.value) return;
    const live = res?.live;
    if (!live || !live.turnId) return;
    const state = liveStateFor(sessionId, agentId, String(live.turnId));
    if (typeof live.text === 'string') state.text = live.text;
    if (live.trace && Array.isArray(live.trace.steps)) state.trace = live.trace;
    state.updatedAt = Number(live.updatedAt || Date.now());
    if (sessionId === currentSessionId.value) {
      streamingText.value = state.text;
      if (stickToBottom) void scrollToBottom();
    }
  } catch {
    // Recovery is best effort: a failure simply leaves the transcript as-is.
  }
}

/** Sticky-bottom tracking: never yank the view while the reader scrolls back. */
function onMsgListScroll(): void {
  const box = msgBox.value;
  if (!box) return;
  stickToBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
}

async function loadModels(preferredModel?: string) {
  if (!selectedAgentId.value) return;
  try {
    const res = await api.agentModels(selectedAgentId.value);
    models.value = Array.isArray(res?.models) ? res.models : [];
    const targetModel = String(preferredModel || '').trim();
    if (targetModel && models.value.some((m) => m.model === targetModel)) {
      selectedModel.value = targetModel;
    } else {
      selectedModel.value = res?.selection?.model || models.value[0]?.model || '';
    }
  } catch {
    models.value = [];
  }
}

async function loadSessionQueue() {
  if (!selectedAgentId.value || !currentSessionId.value) {
    queuedTurns.value = [];
    pendingSteers.value = [];
    queuePaused.value = false;
    editingQueueId.value = '';
    return;
  }
  const requested = currentSessionId.value;
  try {
    const res = await api.sessionQueue(requested, selectedAgentId.value);
    if (requested !== currentSessionId.value) return;
    const data = res?.data || res || {};
    queuedTurns.value = Array.isArray(data.queued) ? data.queued : [];
    pendingSteers.value = Array.isArray(data.pending_steers) ? data.pending_steers : [];
    queuePaused.value = Boolean(data.paused);
  } catch {
    // ignore transient fetch errors
  }
}

function startEditQueued(item: QueuedTurnView) {
  editingQueueId.value = item.id;
  editingQueueDraft.value = item.displayText || item.text;
}

function cancelEditQueued() {
  editingQueueId.value = '';
  editingQueueDraft.value = '';
}

function saveEditQueued(queueId: string) {
  const nextText = editingQueueDraft.value.trim();
  if (!nextText) {
    showToast('排队内容不能为空', 'error');
    return;
  }
  sendWsMessage({
    type: 'queue_update',
    agent_id: selectedAgentId.value,
    session_id: currentSessionId.value,
    queue_id: queueId,
    text: nextText,
    request_id: `qupd_${Date.now()}`,
  });
  editingQueueId.value = '';
  editingQueueDraft.value = '';
}

function cancelQueuedItem(queueId: string) {
  if (editingQueueId.value === queueId) cancelEditQueued();
  sendWsMessage({
    type: 'queue_cancel',
    agent_id: selectedAgentId.value,
    session_id: currentSessionId.value,
    queue_id: queueId,
    request_id: `qcan_${Date.now()}`,
  });
}

function promoteQueuedItem(queueId: string) {
  if (editingQueueId.value === queueId) cancelEditQueued();
  sendWsMessage({
    type: 'queue_promote_steer',
    agent_id: selectedAgentId.value,
    session_id: currentSessionId.value,
    queue_id: queueId,
    request_id: `qpro_${Date.now()}`,
  });
  showToast(isCurrentSessionBusy.value ? '已转为中途引导，将在下一步注入' : '已开始执行该排队任务', 'info');
}

function resumeSessionQueue() {
  sendWsMessage({
    type: 'queue_resume',
    agent_id: selectedAgentId.value,
    session_id: currentSessionId.value,
    request_id: `qres_${Date.now()}`,
  });
}

function clearSessionQueue() {
  cancelEditQueued();
  sendWsMessage({
    type: 'queue_clear',
    agent_id: selectedAgentId.value,
    session_id: currentSessionId.value,
    request_id: `qclr_${Date.now()}`,
  });
}

async function loadMessages() {
  if (!selectedAgentId.value || !currentSessionId.value) {
    messages.value = [];
    queuedTurns.value = [];
    pendingSteers.value = [];
    queuePaused.value = false;
    return;
  }
  const requested = currentSessionId.value;
  try {
    const res = await api.messages(selectedAgentId.value, 1, 80, requested);
    if (requested !== currentSessionId.value) return;
    messages.value = (res.data || []).map((item: any) => normalizeChatMessage(item)).reverse();
    scrollToBottom();
    void loadSessionQueue();
    // A turn may still be running: rehydrate its thinking/tool progress so a
    // refresh (or a switch away and back) does not look frozen.
    void restoreLiveTrace(requested);
  } catch {
    // The conversation may have been deleted on another tab or device. Re-read
    // the directory and drop the stale selection instead of showing an empty
    // conversation the user can no longer talk into.
    await loadSessions();
    if (requested !== currentSessionId.value) return;
    const known = [...sessions.value, ...archivedSessions.value].some((item) => item.id === requested);
    if (known) return;
    currentSessionId.value = '';
    forgetLastSession(selectedAgentId.value);
    messages.value = [];
    sessionPickerOpen.value = true;
  }
}

async function refreshMessages() {
  const seq = ++sessionSwitchSeq;
  await loadMessages();
  if (seq !== sessionSwitchSeq) return;
  await syncSelectedTargetFromMessages(seq);
}

async function loadProjects() {
  try {
    // 预览选择器只列「自己的作品」：管理员同样如此，不能在这里挑别人的作品挂进自己的会话预览。
    // 用服务端 scope=mine（按 project.accountId 归属过滤）而不是前端筛，避免分页后仍有越权项；
    // 作品管理页（ProjectsView）需要全量可见性，那是另一条链路，不受此处影响。
    const res = await api.listProjects({ scope: 'mine', page_size: 100 });
    projects.value = res.items || [];
    if (selectedAppId.value && !projectOptions.value.some((p) => p.appId === selectedAppId.value)) {
      selectedTarget.value = '';
    }
  } catch {
    // ignore
  }
}

async function loadDocuments() {
  try {
    const res = await api.listDocuments({ page: 1, page_size: 100 });
    documents.value = (res.documents || []).map(normalizeDocItem);
    if (selectedDocId.value && !documents.value.some((d) => d.id === selectedDocId.value)) {
      selectedTarget.value = '';
    }
    if (referencedDoc.value) {
      const freshRef = documents.value.find((d) => d.id === referencedDoc.value.id);
      if (freshRef) referencedDoc.value = freshRef;
    }
  } catch {
    // ignore
  }
}

async function loadSelectedDocumentContent() {
  const docId = selectedDocId.value;
  if (!docId) {
    docContent.value = '';
    return;
  }
  docLoading.value = true;
  try {
    const res = await api.readDocumentContent(docId);
    if (selectedDocId.value === docId) {
      docContent.value = res?.content || '';
    }
  } catch {
    if (selectedDocId.value === docId) {
      docContent.value = '';
    }
  } finally {
    docLoading.value = false;
  }
}

async function saveSelectedDocumentContent() {
  const docId = selectedDocId.value;
  if (!docId) return;
  docSaving.value = true;
  try {
    await api.saveDocumentContent(docId, docContent.value);
    showToast('云文档已保存', 'success');
    await loadDocuments();
  } catch (err: any) {
    showToast(err?.message || '保存文档失败', 'error');
  } finally {
    docSaving.value = false;
  }
}

async function loadSelectedInspection() {
  if (!selectedAppId.value) {
    selectedValidation.value = null;
    return;
  }
  try {
    const d = await api.getProject(selectedAppId.value);
    selectedValidation.value = d?.validation || null;
  } catch {
    selectedValidation.value = null;
  }
}

function flattenTree(nodes: any[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.type === 'file') out.push(n.path);
    if (Array.isArray(n.children)) flattenTree(n.children, out);
  }
  return out;
}

async function loadSelectedFiles() {
  if (!selectedAppId.value) {
    studioFiles.value = [];
    studioFileContent.value = '';
    return;
  }
  try {
    const res = await api.projectFiles(selectedAppId.value);
    studioFiles.value = flattenTree(res.items || []);
    if (studioFiles.value.length) {
      const preferred =
        studioFiles.value.find((f) => f.endsWith('App.vue') || f.endsWith('index.html')) ||
        studioFiles.value[0];
      selectedFile.value = preferred;
      await readStudioFile(preferred);
    }
  } catch {
    studioFiles.value = [];
  }
}

async function readStudioFile(filePath: string) {
  if (!selectedAppId.value || !filePath) return;
  try {
    const res = await api.readProjectFile(selectedAppId.value, filePath);
    studioFileContent.value = res?.content || '';
  } catch {
    studioFileContent.value = '// 无法读取该文件';
  }
}

watch(selectedTarget, () => {
  if (selectedKind.value === 'project') {
    docContent.value = '';
    if (isWideViewportKind(selectedProject.value?.kind)) {
      previewViewport.value = 'desktop';
    }
    loadSelectedInspection();
    if (rightTab.value === 'code') {
      loadSelectedFiles();
    }
  } else if (selectedKind.value === 'document') {
    selectedValidation.value = null;
    studioFiles.value = [];
    studioFileContent.value = '';
    docTab.value = 'preview';
    void loadSelectedDocumentContent();
  } else {
    selectedValidation.value = null;
    studioFiles.value = [];
    studioFileContent.value = '';
    docContent.value = '';
  }
});

/** Tells the backend "create a conversation for this message" (see session-service). */
const NEW_SESSION_SENTINEL = '__new__';

/** Session id to send with a message: the draft conversation resolves on the backend. */
function outboundSessionId(): string {
  return currentSessionId.value || NEW_SESSION_SENTINEL;
}

/**
 * A message sent from the draft state has just been assigned a conversation by
 * the backend. Adopt it in place — reloading the transcript here would drop the
 * optimistic message that is already on screen.
 */
function adoptDraftSession(sessionId: unknown, agentId: unknown): void {
  const id = String(sessionId || '');
  if (!id || id === NEW_SESSION_SENTINEL || currentSessionId.value) return;
  if (!selectedAgentId.value) return;
  if (agentId && String(agentId) !== selectedAgentId.value) return;
  currentSessionId.value = id;
  rememberLastSession(selectedAgentId.value, id);
  void loadSessions();
}

/**
 * Creation dispatched over HTTP (project / document / memo) also resolves a
 * conversation, but that id only comes back in the HTTP response — the inbound
 * message is broadcast before this tab knows it, so it looks like the user's
 * request disappeared. Adopt the id and reload the transcript from the server.
 */
async function adoptCreatedSession(sessionId: unknown): Promise<void> {
  const id = String(sessionId || '').trim();
  if (!id || id === NEW_SESSION_SENTINEL) return;
  const agentId = selectedAgentId.value;
  if (!agentId) return;
  if (currentSessionId.value === id) {
    await loadMessages();
    return;
  }
  currentSessionId.value = id;
  rememberLastSession(agentId, id);
  await loadSessions();
  await loadMessages();
}

function formatSessionTime(ts: number): string {
  const value = Number(ts || 0);
  if (!value) return '暂无消息';
  const diff = Date.now() - value;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const d = new Date(value);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

async function loadSessions(): Promise<void> {
  const agentId = selectedAgentId.value;
  if (!agentId) {
    sessions.value = [];
    archivedSessions.value = [];
    return;
  }
  sessionsLoading.value = true;
  try {
    const [activeRes, archivedRes] = await Promise.all([
      api.sessions(agentId, 'active'),
      api.sessions(agentId, 'archived'),
    ]);
    sessions.value = sessionList(activeRes);
    archivedSessions.value = sessionList(archivedRes);
  } catch {
    sessions.value = [];
    archivedSessions.value = [];
  } finally {
    sessionsLoading.value = false;
  }
}

/** Switch the visible conversation. Messages, preview target and composer follow it. */
async function enterSession(sessionId: string): Promise<void> {
  const seq = ++sessionSwitchSeq;
  currentSessionId.value = sessionId;
  rememberLastSession(selectedAgentId.value, sessionId);
  sessionMenuOpen.value = false;
  sessionPickerOpen.value = false;
  messages.value = [];
  selectedTarget.value = '';
  selectedValidation.value = null;
  studioFiles.value = [];
  studioFileContent.value = '';
  docContent.value = '';
  await loadMessages();
  void loadContextUsage(sessionId);
  if (seq !== sessionSwitchSeq) return;
  await syncSelectedTargetFromMessages(seq);
}

function selectSession(sessionId: string) {
  if (!sessionId) return;
  sessionMenuOpen.value = false;
  if (sessionId === currentSessionId.value) {
    sessionPickerOpen.value = false;
    return;
  }
  void enterSession(sessionId);
}

async function openSessionPicker() {
  sessionMenuOpen.value = false;
  sessionTab.value = 'active';
  sessionPickerOpen.value = true;
  await loadSessions();
}

function closeSessionPicker() {
  sessionPickerOpen.value = false;
}

async function toggleSessionMenu() {
  if (!selectedAgentId.value) return;
  sessionMenuOpen.value = !sessionMenuOpen.value;
  if (sessionMenuOpen.value) await loadSessions();
}

/**
 * "New conversation" is purely local: drop the visible transcript and every
 * attached context, then let the composer mint the session on first send.
 * No dialog, no empty catalog row, one click to start typing.
 */
function startNewSession() {
  if (!selectedAgentId.value) return;
  const previous = currentSessionId.value;
  // Invalidate in-flight transcript loads of the conversation we are leaving.
  ++sessionSwitchSeq;
  currentSessionId.value = '';
  messages.value = [];
  contextUsage.value = null;
  referencedDoc.value = null;
  pendingAttachments.value = [];
  selectedTarget.value = '';
  selectedValidation.value = null;
  studioFiles.value = [];
  studioFileContent.value = '';
  docContent.value = '';
  sessionMenuOpen.value = false;
  sessionPickerOpen.value = false;
  forgetLastSession(selectedAgentId.value);
  // Clearing a conversation that is still running does not abort it; say so.
  if (
    previous &&
    sessionStore.activeActivities.some((a) => a.agent_id === selectedAgentId.value && a.session_id === previous)
  ) {
    showToast('上一个会话仍在后台执行，可在会话列表中查看进度', 'info');
  }
  void nextTick(() => composerTextareaRef.value?.focus());
}

async function renameSessionPrompt(session: any) {
  if (!session?.id) return;
  const next = window.prompt('重命名会话', session.title || '未命名会话');
  if (next === null) return;
  const title = next.trim();
  if (!title) return;
  try {
    await api.updateSession(session.id, { agent_id: selectedAgentId.value, title });
    await loadSessions();
  } catch (err: any) {
    showToast(err?.message || '重命名失败', 'error');
  }
}

async function toggleSessionPin(session: any) {
  if (!session?.id) return;
  try {
    await api.updateSession(session.id, {
      agent_id: selectedAgentId.value,
      pinned: !session.pinned,
    });
    await loadSessions();
  } catch (err: any) {
    showToast(err?.message || '操作失败', 'error');
  }
}

async function archiveSession(session: any) {
  if (!session?.id) return;
  try {
    await api.updateSession(session.id, { agent_id: selectedAgentId.value, status: 'archived' });
    await loadSessions();
    if (session.id === currentSessionId.value) {
      // Archived conversations stay readable, just not writable.
      showToast('会话已归档，仅可查看历史', 'info');
    } else {
      showToast('会话已归档', 'success');
    }
  } catch (err: any) {
    showToast(err?.message || '归档失败', 'error');
  }
}

async function unarchiveSession(session: any) {
  if (!session?.id) return;
  try {
    await api.updateSession(session.id, { agent_id: selectedAgentId.value, status: 'active' });
    await loadSessions();
    showToast('已取消归档', 'success');
  } catch (err: any) {
    showToast(err?.message || '取消归档失败', 'error');
  }
}

async function deleteSessionConfirm(session: any) {
  if (!session?.id) return;
  const label = session.title || '未命名会话';
  if (session.busy) {
    showToast('该会话正在执行任务，请先停止后再删除', 'error');
    return;
  }
  if (!window.confirm(`删除会话「${label}」？\n\n会话记录与其中的附件将被永久删除，无法恢复。`)) return;
  try {
    await api.deleteSession(session.id, selectedAgentId.value);
    const wasCurrent = session.id === currentSessionId.value;
    await loadSessions();
    if (wasCurrent) startNewSession();
    showToast('会话已删除', 'success');
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

async function switchAgentSession(preferredModel?: string) {
  const seq = ++sessionSwitchSeq;
  currentSessionId.value = '';
  messages.value = [];
  contextUsage.value = null;
  selectedTarget.value = '';
  selectedValidation.value = null;
  studioFiles.value = [];
  studioFileContent.value = '';
  docContent.value = '';
  await loadSessions();
  await loadModels(preferredModel);
  if (seq !== sessionSwitchSeq) return;

  // A task dispatched elsewhere (plaza remix / project center create) hands over the
  // exact session it wrote to. Adopt it directly instead of guessing from the
  // session list — the new session may not be indexed yet at this instant.
  const pending = pendingTargetSession.value;
  if (pending) {
    pendingTargetSession.value = '';
    await enterSession(pending);
    emit('session-change', { agentId: selectedAgentId.value, model: selectedModel.value, sessionId: pending });
    return;
  }

  // Nothing remembered (or it was deleted): stay in the draft conversation so the
  // user can just type. The session is created on the first send.
  const remembered = getLastSession(selectedAgentId.value);
  const restored = sessions.value.find((s) => s.id === remembered) || archivedSessions.value.find((s) => s.id === remembered);
  if (restored) {
    await enterSession(restored.id);
    return;
  }
}

async function onAgentChange() {
  await switchAgentSession();
  emit('session-change', { agentId: selectedAgentId.value, model: selectedModel.value, sessionId: currentSessionId.value });
}

watch(selectedModel, (val) => {
  if (selectedAgentId.value) {
    emit('session-change', { agentId: selectedAgentId.value, model: val, sessionId: currentSessionId.value });
    // The window depends on the model: refresh the badge for the new one.
    if (currentSessionId.value) void loadContextUsage();
  }
});

function toggleDocDispatchPanel() {
  if (!selectedDocument.value) return;
  docDispatchOpen.value = !docDispatchOpen.value;
  if (docDispatchOpen.value) {
    void nextTick(() => {
      docDispatchInputRef.value?.focus();
    });
  }
}

function referenceSelectedDocInComposer() {
  if (!selectedDocument.value) return;
  referencedDoc.value = selectedDocument.value;
  showToast(`已将云文档「${getDocDisplayName(selectedDocument.value)}」挂载到左侧输入框`, 'success');
  void nextTick(() => {
    composerTextareaRef.value?.focus();
  });
}

function buildDocumentContextPrompt(doc: any, markdownContent: string, requirement: string): string {
  const name = getDocDisplayName(doc);
  const folder = doc?.folder || '默认目录';
  const trimmedContent = String(markdownContent || '').trim();
  const maxInlineLen = 14000;
  const truncated = trimmedContent.length > maxInlineLen;
  const bodyBlock = truncated
    ? `${trimmedContent.slice(0, maxInlineLen)}\n\n...(文档较长已截断，完整内容请调用 loomcraft_document.get 读取 document_id=${doc.id})`
    : trimmedContent;

  return [
    `[云文档协同需求] 文档：《${name}》（document_id: ${doc.id}，目录：${folder}）`,
    '',
    '【我的需求】',
    requirement.trim() || '请阅读这份文档并结合内容协助处理。',
    '',
    bodyBlock
      ? ['【文档内容】', '```markdown', bodyBlock, '```'].join('\n')
      : `（请先调用 loomcraft_document.get 获取 document_id=${doc.id} 的完整正文内容）`,
    '',
    '如需直接修改该云文档原文件，请通过 loomcraft_document 的 read_content / write_content 托管工具读写正文。',
  ].join('\n');
}

async function dispatchSelectedDocToAgent() {
  if (sendingDocDispatch.value || !selectedDocument.value) return;
  if (!selectedAgentId.value) {
    showToast('请先在左侧选择智能体', 'error');
    return;
  }

  const doc = selectedDocument.value;
  const docName = getDocDisplayName(doc);
  const reqText = docDispatchPrompt.value.trim();

  if (docDispatchMode.value === 'chat' && !reqText) {
    showToast('请先输入针对该文档的具体需求', 'info');
    return;
  }

  sendingDocDispatch.value = true;
  try {
    if (docDispatchMode.value === 'chat') {
      let content = docContent.value;
      if (!content) {
        try {
          const res = await api.readDocumentContent(doc.id);
          content = res?.content || '';
        } catch {
          content = '';
        }
      }
      const prompt = buildDocumentContextPrompt(doc, content, reqText);
      const reqId = `web_doc_${Date.now()}`;
      const sent = sendWsMessage({
        type: 'send_text',
        agent_id: selectedAgentId.value,
        session_id: outboundSessionId(),
        text: prompt,
        model: selectedModel.value,
        request_id: reqId,
      });
      if (!sent) {
        showToast('WebSocket 尚未连接，请稍候重试', 'error');
        return;
      }
      const localMsg = normalizeChatMessage({
        id: reqId,
        requestId: reqId,
        direction: 'inbound',
        contentType: 'text',
        content: prompt,
        createdAt: Date.now(),
      });
      messages.value.push(localMsg);
      scrollToBottom();
      docDispatchPrompt.value = '';
      docDispatchOpen.value = false;
      showToast(`已将文档《${docName}》与需求发送给 ${currentAgentDisplayName.value}`, 'success');
    } else {
      if (docTab.value === 'source' && docContent.value) {
        await api.saveDocumentContent(doc.id, docContent.value);
      }
      const kind = docDispatchMode.value;
      const kindLabel = ` ${getProjectKindMeta(kind).aiLabel}`;
      const basePrompt = `请基于云文档《${docName}》完成${kindLabel}开发与构建`;
      const fullPrompt = reqText ? `${basePrompt}。\n\n补充需求：\n${reqText}` : basePrompt;

      const res = await api.createProject({
        kind,
        mode: 'ai',
        name: docName.replace(/\.md$/i, ''),
        document_id: doc.id,
        agent_id: selectedAgentId.value,
        session_id: outboundSessionId(),
        model: selectedModel.value || undefined,
        prompt: fullPrompt,
      });
      docDispatchPrompt.value = '';
      docDispatchOpen.value = false;
      await adoptCreatedSession(res?.session_id);
      showToast(`已基于《${docName}》派发智能体创建${kindLabel}`, 'success');
      const createdAppId = res?.project?.appId || res?.app_id || res?.appId || '';
      if (createdAppId) {
        await loadProjects();
        if (projects.value.some((p) => p.appId === createdAppId)) {
          selectedTarget.value = `project:${createdAppId}`;
          previewKey.value++;
        }
      } else {
        setTimeout(loadProjects, 3000);
      }
    }
  } catch (err: any) {
    showToast(err?.message || '发送文档与需求失败', 'error');
  } finally {
    sendingDocDispatch.value = false;
  }
}

/**
 * 在光标处插入换行，保持撤销栈并通过 input 事件同步 v-model。
 */
function insertComposerNewline(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  try {
    if (document.execCommand('insertText', false, '\n')) return;
  } catch {
    /* 降级为手工插入 */
  }
  el.setRangeText('\n', start, end, 'end');
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 输入框键盘约定：Enter 发送；Ctrl / Cmd + Enter 换行（Shift / Alt + Enter 亦换行）。
 * 输入法组合中（中文拼音选词）按 Enter 不触发发送。
 */
function handleComposerKeydown(e: KeyboardEvent, send: () => void): void {
  if (e.key !== 'Enter') return;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    insertComposerNewline(e.target as HTMLTextAreaElement | null);
    return;
  }
  if (e.shiftKey || e.altKey) return;
  e.preventDefault();
  send();
}

const onComposerKeydown = (e: KeyboardEvent) =>
  handleComposerKeydown(e, () => void sendText(isCurrentSessionBusy.value || hasQueueBacklog.value ? 'queue' : 'auto'));
const onDocDispatchKeydown = (e: KeyboardEvent) => handleComposerKeydown(e, () => void dispatchSelectedDocToAgent());
const onVisualEditKeydown = (e: KeyboardEvent) => handleComposerKeydown(e, () => void dispatchVisualEdit());

async function sendText(deliveryMode: 'auto' | 'queue' | 'steer' = 'auto') {
  const rawText = draft.value.trim();
  const refDoc = referencedDoc.value;
  const queued = [...pendingAttachments.value];
  // 勾选了品类时走构建接口；但描述不能为空——空描述会让智能体拿模板当需求直接开工。
  const kindDispatch = deliveryMode !== 'steer' && draftKind.value !== null;
  if (kindDispatch && !rawText && !refDoc) {
    showToast(`请先描述你想创建的${draftKindLabel.value}（至少 ${MIN_REQUIREMENT_LENGTH} 个字），再发送`, 'info');
    void nextTick(() => composerTextareaRef.value?.focus());
    return;
  }
  if ((!rawText && queued.length === 0 && !refDoc && !kindDispatch) || !selectedAgentId.value || sendingMessage.value) return;
  if (composerDisabled.value) {
    showToast('该会话已归档，取消归档后才能继续对话', 'info');
    return;
  }
  if (kindDispatch) {
    // 品类派发走独立的构建接口，不进入对话发送队列（也不适用于「立即引导」）。
    await dispatchDraftKind();
    return;
  }

  sendingMessage.value = true;
  try {
    let text = rawText;
    if (refDoc) {
      let refContent = selectedDocument.value?.id === refDoc.id ? docContent.value : '';
      if (!refContent) {
        try {
          const res = await api.readDocumentContent(refDoc.id);
          refContent = res?.content || '';
        } catch {
          refContent = '';
        }
      }
      text = buildDocumentContextPrompt(refDoc, refContent, rawText);
    }
    const uploadedAttachments: Array<{
      file_url: string;
      cover_url?: string;
      file_name: string;
      file_size: number;
      content_type: string;
      file_id?: string;
    }> = [];

    for (const item of queued) {
      const base64 = await readFileAsBase64(item.file);
      const uploaded = await api.uploadFileBase64({
        file_name: item.name,
        content_type: item.type || 'application/octet-stream',
        data: base64,
        agent_id: selectedAgentId.value,
      });
      uploadedAttachments.push({
        file_id: uploaded.id,
        file_url: uploaded.file_url,
        cover_url: uploaded.cover_url || undefined,
        file_name: uploaded.file_name || item.name,
        file_size: uploaded.file_size ?? item.size,
        content_type: uploaded.content_type || item.type || 'application/octet-stream',
      });
    }

    const reqId = `web_${Date.now()}`;
    const shouldDeferBubble =
      (deliveryMode === 'steer' && isCurrentSessionBusy.value) ||
      ((deliveryMode === 'queue' || deliveryMode === 'auto') && (isCurrentSessionBusy.value || hasQueueBacklog.value));
    const sent = sendWsMessage({
      type: 'send_text',
      agent_id: selectedAgentId.value,
      session_id: outboundSessionId(),
      delivery_mode: deliveryMode,
      text,
      model: selectedModel.value,
      attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
      request_id: reqId,
    });
    if (!sent) {
      showToast('WebSocket 尚未连接，请稍候重试', 'error');
      return;
    }

    if (shouldDeferBubble) {
      draft.value = '';
      referencedDoc.value = null;
      pendingAttachments.value = [];
      return;
    }

    const firstAtt = uploadedAttachments[0];
    const standaloneMediaKind =
      uploadedAttachments.length === 1 && !text
        ? getMessageMediaKind({ fileName: firstAtt?.file_name, fileUrl: firstAtt?.file_url })
        : 'text';
    const attTags = uploadedAttachments.map((a) => `[附件: ${a.file_name}]`).join(' ');
    const displayContent = [attTags, text].filter(Boolean).join('\n');
    const localMsg = normalizeChatMessage({
      id: reqId,
      requestId: reqId,
      direction: 'inbound',
      contentType: standaloneMediaKind,
      content: displayContent,
      fileName: firstAtt?.file_name || '',
      fileUrl: firstAtt?.file_url || '',
      coverUrl: firstAtt?.cover_url || '',
      fileSize: firstAtt?.file_size || 0,
      fileId: firstAtt?.file_id || '',
      attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
      createdAt: Date.now(),
    });
    messages.value.push(localMsg);
    draft.value = '';
    referencedDoc.value = null;
    pendingAttachments.value = [];
    scrollToBottom();
    void handleIncomingArtifactMessage(localMsg);
  } catch (err: any) {
    showToast(err?.message || '文件上传或发送失败', 'error');
  } finally {
    sendingMessage.value = false;
  }
}

function stopAgent() {
  if (!selectedAgentId.value) return;
  sendWsMessage({
    type: 'stop_agent',
    agent_id: selectedAgentId.value,
    session_id: currentSessionId.value,
    request_id: `stop_${Date.now()}`,
  });
  showToast('已发送停止指令', 'info');
}


/** 输入框上方的品类勾选条：单选语义，Excel/CSV 导入属于输入来源，不参与勾选。 */
type ComposerKind = ProjectKind | 'doc';

const COMPOSER_KIND_CHIPS: Array<{ key: ComposerKind; icon: string; label: string }> = [
  ...ALL_PROJECT_KINDS.map((kind) => ({
    key: kind as ComposerKind,
    icon: PROJECT_KIND_UI[kind].icon,
    label: PROJECT_KIND_UI[kind].label,
  })),
  { key: 'doc', icon: 'file-text', label: '云文档' },
];

/** 当前勾选的品类；null 表示普通对话（不指定品类）。 */
const draftKind = ref<ComposerKind | null>(null);

function pickKind(kind: ComposerKind): void {
  draftKind.value = draftKind.value === kind ? null : kind;
  composerTextareaRef.value?.focus();
}

/** 勾选了品类时，发送即派发对应构建/文档任务，而不是普通对话。 */
const dispatchingKind = ref(false);
async function dispatchDraftKind(): Promise<void> {
  const kind = draftKind.value;
  if (!kind || dispatchingKind.value) return;
  dispatchingKind.value = true;
  try {
    const ok = kind === 'doc' ? await quickCreateDocument() : await quickCreate(kind);
    if (ok) draftKind.value = null;
  } finally {
    dispatchingKind.value = false;
  }
}

async function quickCreate(kind: ProjectKind): Promise<boolean> {
  const draftText = draft.value.trim();
  const refDoc = referencedDoc.value;
  // 勾选品类只是指定「做成什么」，需求仍必须由用户给出；
  // 空描述不派发，避免智能体把模板/占位语当成真需求直接开工。
  if (!refDoc && draftText.length < MIN_REQUIREMENT_LENGTH) {
    showToast(`请先在输入框描述你想创建的${getProjectKindMeta(kind).aiLabel}（至少 ${MIN_REQUIREMENT_LENGTH} 个字）`, 'error');
    void nextTick(() => composerTextareaRef.value?.focus());
    return false;
  }
  const prompt = draftText;
  try {
    const label = ` ${getProjectKindMeta(kind).aiLabel}`;
    const docName = refDoc ? getDocDisplayName(refDoc) : '';
    const finalPrompt = refDoc
      ? (draftText ? `请基于云文档《${docName}》完成${label}开发与构建。\n\n补充需求：\n${draftText}` : `请基于云文档《${docName}》完成${label}开发与构建`)
      : prompt;
    const payload: Record<string, any> = {
      kind,
      mode: 'ai',
      agent_id: selectedAgentId.value || 'nova',
      session_id: currentSessionId.value || undefined,
      model: selectedModel.value || undefined,
      prompt: finalPrompt,
    };
    if (refDoc) {
      payload.document_id = refDoc.id;
      payload.name = docName.replace(/\.md$/i, '');
    }
    if (kind === 'dashboard' && (prompt.includes('\n') || prompt.includes(',') || prompt.includes('|') || prompt.includes('\t'))) {
      payload.dataset_text = prompt;
    }
    const res = await api.createProject(payload);
    draft.value = '';
    referencedDoc.value = null;
    // The dispatch minted (or reused) a conversation; show it, otherwise the
    // request we just sent is invisible and a refresh looks like it was lost.
    await adoptCreatedSession(res?.session_id);
    showToast(`已派发智能体创建${label}`, 'success');
    const createdAppId = res?.project?.appId || res?.app_id || res?.appId || '';
    if (createdAppId) {
      await loadProjects();
      if (projects.value.some((p) => p.appId === createdAppId)) {
        selectedTarget.value = `project:${createdAppId}`;
        previewKey.value++;
      }
    } else {
      setTimeout(loadProjects, 3000);
    }
    return true;
  } catch (err: any) {
    showToast(err?.message || '派发失败', 'error');
    return false;
  }
}

async function onDatasetFilePicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    showToast('数据文件不能超过 10 MB', 'error');
    return;
  }
  uploadingDataset.value = true;
  try {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsDataURL(file);
    });
    const extraPrompt = draft.value.trim();
    const res = await api.createProject({
      kind: 'dashboard',
      mode: 'ai',
      agent_id: selectedAgentId.value || 'nova',
      session_id: outboundSessionId(),
      prompt: extraPrompt || `请解析上传的数据文件「${file.name}」，自动提炼核心 KPI、趋势、排行、占比与多维对比，构建专业可视化数据大屏。`,
      dataset_file_base64: base64,
      dataset_file_name: file.name,
    });
    draft.value = '';
    await adoptCreatedSession(res?.session_id);
    showToast(`已上传「${file.name}」并派发智能体生成可视化大屏`, 'success');
    setTimeout(loadProjects, 3000);
  } catch (err: any) {
    showToast(err?.message || '导入数据生成大屏失败', 'error');
  } finally {
    uploadingDataset.value = false;
  }
}

function buildDocTitleFromPrompt(prompt: string): string {
  const cleaned = prompt
    .replace(/^(请帮我|帮我|请)?(写一份|撰写一份|生成一份|创建一份|写一个|撰写|生成|创建|编写)?/i, '')
    .replace(/[\\/:*?"<>|#\r\n]+/g, ' ')
    .trim();
  const base = cleaned.slice(0, 24).trim();
  if (base.length >= 2) return `${base}.md`;
  const d = new Date();
  const stamp = `${d.getMonth() + 1}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  return `AI云文档_${stamp}.md`;
}

async function quickCreateDocument(): Promise<boolean> {
  if (creatingDoc.value) return false;
  const draftText = draft.value.trim();
  // 同 quickCreate：必须由用户给出文档需求，空描述不派发。
  if (draftText.length < MIN_REQUIREMENT_LENGTH) {
    showToast(`请先在输入框描述这份云文档要写什么（至少 ${MIN_REQUIREMENT_LENGTH} 个字）`, 'error');
    void nextTick(() => composerTextareaRef.value?.focus());
    return false;
  }
  const prompt = draftText;
  const agentId = selectedAgentId.value || 'nova';
  creatingDoc.value = true;
  try {
    const fileName = buildDocTitleFromPrompt(draftText);
    const titleText = fileName.replace(/\.md$/i, '');
    const initialMarkdown = `# ${titleText}\n\n## 需求说明\n\n${draftText}\n\n> 请根据以上需求说明撰写完整、结构清晰的 Markdown 文档，并直接替换写入本文件。\n`;
    const created = await api.createDocument({
      file_name: fileName,
      agent_id: agentId,
      summary: draftText.slice(0, 120),
      folder: '默认目录',
      content: initialMarkdown,
    });
    const docId = created?.id;
    if (!docId) {
      throw new Error('创建云文档失败');
    }

    draft.value = '';
    await loadDocuments();
    selectedTarget.value = `doc:${docId}`;
    docContent.value = initialMarkdown;

    await api.sendDocumentToAgent(docId, {
      agent_id: agentId,
      mode: 'edit',
      prompt,
    });
    showToast(`已创建云文档「${created.fileName || created.file_name || fileName}」并派发智能体撰写`, 'success');
    return true;
  } catch (err: any) {
    showToast(err?.message || '创建云文档失败', 'error');
    return false;
  } finally {
    creatingDoc.value = false;
  }
}

function detachVisualPicker() {
  if (visualPickerCtrl) {
    visualPickerCtrl.destroy();
    visualPickerCtrl = null;
  }
  hoveredElement.value = null;
}

function attachVisualPickerNow() {
  detachVisualPicker();
  if (!visualPickMode.value || rightTab.value !== 'preview' || !selectedProject.value) return;
  const iframe = previewIframeRef.value;
  if (!iframe) return;

  const ctrl = attachIframeVisualPicker(iframe, {
    onHover(ctx) {
      hoveredElement.value = ctx;
    },
    onSelect(ctx) {
      pickedElement.value = ctx;
      void nextTick(() => {
        visualEditInputRef.value?.focus();
      });
    },
    onError(reason) {
      showToast(reason, 'error');
      visualPickMode.value = false;
    },
  });
  visualPickerCtrl = ctrl;
}

function toggleVisualPickMode() {
  if (!selectedProject.value || rightTab.value !== 'preview') return;
  if (visualPickMode.value) {
    exitVisualPickMode();
    return;
  }
  visualPickMode.value = true;
  pickedElement.value = null;
  visualEditInstruction.value = '';
  void nextTick(() => {
    attachVisualPickerNow();
  });
}

function exitVisualPickMode() {
  visualPickMode.value = false;
  pickedElement.value = null;
  hoveredElement.value = null;
  visualEditInstruction.value = '';
  detachVisualPicker();
}

function clearPickedElement() {
  pickedElement.value = null;
  visualEditInstruction.value = '';
  visualPickerCtrl?.clearSelection();
}

function selectPickedAncestor(depthFromTarget: number) {
  if (depthFromTarget <= 0) return;
  visualPickerCtrl?.selectAncestor(depthFromTarget);
}

function applyVisualEditSuggestion(tip: string) {
  visualEditInstruction.value = tip;
  void nextTick(() => {
    visualEditInputRef.value?.focus();
  });
}

function onPreviewIframeLoad() {
  if (!visualPickMode.value) return;
  pickedElement.value = null;
  hoveredElement.value = null;
  // Delay slightly so SPA/ECharts mount inside iframe before attaching overlay
  window.setTimeout(() => {
    if (visualPickMode.value) {
      attachVisualPickerNow();
    }
  }, 120);
}

function buildCurrentVisualPrompt(): string {
  if (!selectedProject.value || !pickedElement.value || !visualEditInstruction.value.trim()) return '';
  return buildVisualEditPrompt({
    projectName: selectedProject.value.name || selectedProject.value.appId,
    appId: selectedProject.value.appId,
    projectKind: normalizeProjectKind(selectedProject.value.kind),
    instruction: visualEditInstruction.value,
    element: pickedElement.value,
  });
}

function insertVisualEditToDraft() {
  const prompt = buildCurrentVisualPrompt();
  if (!prompt) return;
  draft.value = draft.value.trim() ? `${draft.value.trim()}\n\n${prompt}` : prompt;
  exitVisualPickMode();
  showToast('已将选中组件定位信息填入左侧对话框', 'success');
}

async function dispatchVisualEdit() {
  if (sendingVisualEdit.value || !selectedProject.value || !pickedElement.value) return;
  const prompt = buildCurrentVisualPrompt();
  if (!prompt) return;
  if (!selectedAgentId.value) {
    showToast('请先在左侧选择智能体', 'error');
    return;
  }

  const targetLabel = pickedElement.value.friendlyLabel;
  sendingVisualEdit.value = true;
  try {
    const reqId = `web_ve_${Date.now()}`;
    const sent = sendWsMessage({
      type: 'send_text',
      agent_id: selectedAgentId.value,
      session_id: outboundSessionId(),
      text: prompt,
      model: selectedModel.value,
      request_id: reqId,
    });
    if (!sent) {
      showToast('WebSocket 尚未连接，请稍候重试', 'error');
      return;
    }

    const localMsg = normalizeChatMessage({
      id: reqId,
      requestId: reqId,
      direction: 'inbound',
      contentType: 'text',
      content: prompt,
      createdAt: Date.now(),
    });
    messages.value.push(localMsg);
    scrollToBottom();
    exitVisualPickMode();
    showToast(`已将「${targetLabel}」点选精修指令派发给 ${currentAgentDisplayName.value}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '精修指令派发失败', 'error');
  } finally {
    sendingVisualEdit.value = false;
  }
}

function onVisualPickerKeyDown(e: KeyboardEvent) {
  if (imageLightbox.value.visible) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepImageLightbox(-1);
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepImageLightbox(1);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeImageLightbox();
      return;
    }
  }
  if (e.key !== 'Escape' || !visualPickMode.value) return;
  if (pickedElement.value) {
    clearPickedElement();
  } else {
    exitVisualPickMode();
  }
}

watch(
  () => [selectedTarget.value, rightTab.value],
  () => {
    if (visualPickMode.value) {
      exitVisualPickMode();
    }
    if (!selectedTarget.value.startsWith('doc:')) {
      docDispatchOpen.value = false;
    }
  },
);

watch(previewViewport, () => {
  if (!visualPickMode.value) return;
  window.setTimeout(() => {
    visualPickerCtrl?.refreshOverlay();
  }, 240);
});

// Switching conversations swaps which live card is on screen: adopt that
// conversation's buffered text immediately instead of replaying a stale one.
watch(currentSessionId, () => {
  const turn = currentLiveTurn.value;
  streamingText.value = turn ? turn.text : '';
  stickToBottom = true;
  if (turn) void scrollToBottom();
});

function reloadPreview() {
  pickedElement.value = null;
  hoveredElement.value = null;
  previewKey.value++;
}

async function buildSelected() {
  if (!selectedProject.value) return;
  building.value = true;
  try {
    await api.buildProject(selectedProject.value.appId);
    showToast('构建成功，已刷新实时预览与质量门禁', 'success');
    previewKey.value++;
    await loadSelectedInspection();
  } catch (err: any) {
    showToast(err?.message || '构建失败', 'error');
  } finally {
    building.value = false;
  }
}

watch(
  () => [props.initialAgentId, props.initialModel] as const,
  async ([agentVal, modelVal]) => {
    if (agentVal && agents.value.some((a) => a.id === agentVal)) {
      if (selectedAgentId.value !== agentVal) {
        selectedAgentId.value = agentVal;
        await switchAgentSession(modelVal);
      } else if (modelVal && models.value.some((m) => m.model === modelVal)) {
        selectedModel.value = modelVal;
      } else if (modelVal) {
        await loadModels(modelVal);
      }
    }
  },
);

// 目标会话到达时（工坊已挂载的情况下）直接接管；若同时切换了智能体，
// 交由上面的 agent watcher 内部的 switchAgentSession 统一处理，避免重复加载。
watch(
  () => props.initialSessionId,
  async (sessionVal) => {
    const target = String(sessionVal || '').trim();
    // 空值只是上层撤销交接（切模型/智能体时的中间态事件），不应打断当前会话。
    if (!target) return;
    pendingTargetSession.value = target;
    if (!selectedAgentId.value) return;
    if (props.initialAgentId && selectedAgentId.value !== props.initialAgentId) return;
    if (currentSessionId.value === target) {
      pendingTargetSession.value = '';
      return;
    }
    pendingTargetSession.value = '';
    await enterSession(target);
    emit('session-change', { agentId: selectedAgentId.value, model: selectedModel.value, sessionId: target });
  },
);

onMounted(async () => {
  window.addEventListener('keydown', onVisualPickerKeyDown);
  document.addEventListener('click', onDocClickForAgentPicker);
  const seq = ++sessionSwitchSeq;
  void ensureDownloadToken();
  void loadPromptChips();
  try {
    const [agentRes] = await Promise.all([api.agents(), loadProjects(), loadDocuments()]);
    agents.value = agentRes.agents || [];
    if (agents.value.length > 0) {
      const preferred = props.initialAgentId && agents.value.some((a) => a.id === props.initialAgentId)
        ? props.initialAgentId
        : agents.value[0].id;
      selectedAgentId.value = preferred;
      await switchAgentSession(props.initialModel);
    }
  } catch {
    // ignore
  }

  unsubWs = onWsMessage((msg) => {
    // ── 执行轨迹实时帧 ────────────────────────────────────────────────
    // 仅跟踪当前选中智能体的会话；不同会话各自隔离（liveTurnsBySession）。
    if (msg.type === 'turn_start') {
      if (msg.agent_id !== selectedAgentId.value) return;
      const sid = String(msg.session_id || '');
      if (!sid) return;
      const state = liveStateFor(sid, selectedAgentId.value, String(msg.turn_id || ''));
      state.trace = emptyLiveTrace(state.turnId);
      state.trace.model = msg.model || undefined;
      state.trace.thinkingLevel = msg.thinking_level || undefined;
      state.trace.startedAt = Number(msg.timestamp || Date.now());
      state.trace.status = 'running';
      state.text = '';
      state.updatedAt = Date.now();
      if (sid === currentSessionId.value) {
        streamingText.value = '';
        stickToBottom = true;
        void scrollToBottom();
      }
      return;
    }
    if (msg.type === 'stream_delta') {
      if (msg.agent_id !== selectedAgentId.value) return;
      const sid = String(msg.session_id || '');
      if (!sid) return;
      const state = liveStateFor(sid, selectedAgentId.value, String(msg.turn_id || ''));
      const delta = String(msg.delta || '');
      if (!delta) return;
      if (msg.channel === 'text') {
        state.text += delta;
        if (sid === currentSessionId.value) scheduleStreamFlush();
      } else {
        const step = currentTraceStep(state.trace, Number(msg.step || 1) || 1);
        step.thinking = `${step.thinking || ''}${delta}`;
        refreshLiveSummary(state.trace);
        state.updatedAt = Date.now();
        if (sid === currentSessionId.value && stickToBottom) void scrollToBottom();
      }
      return;
    }
    if (msg.type === 'tool_call_started' || msg.type === 'tool_call_finished') {
      if (msg.agent_id !== selectedAgentId.value) return;
      const sid = String(msg.session_id || '');
      if (!sid) return;
      const state = liveStateFor(sid, selectedAgentId.value, String(msg.turn_id || ''));
      const step = currentTraceStep(state.trace, Number(msg.step || 1) || 1);
      const callId = String(msg.tool_call_id || '');
      const finished = msg.type === 'tool_call_finished';
      const presentation = msg.presentation || { category: 'other', title: String(msg.tool_name || '工具调用') };
      let item = step.toolCalls.find((call: any) => call.id === callId);
      const now = Number(msg.timestamp || Date.now());
      if (!item) {
        item = {
          id: callId,
          step: step.step,
          toolName: msg.tool_name || '',
          status: msg.status || 'running',
          startedAt: now,
          presentation,
        };
        step.toolCalls.push(item);
      } else {
        item.status = msg.status || item.status;
        item.presentation = presentation;
        item.toolName = msg.tool_name || item.toolName;
      }
      if (finished) {
        item.finishedAt = now;
        item.durationMs = Number(msg.duration_ms || Math.max(0, now - Number(item.startedAt || now)));
        item.isError = Boolean(msg.is_error);
      }
      refreshLiveSummary(state.trace);
      state.updatedAt = now;
      if (sid === currentSessionId.value && stickToBottom) void scrollToBottom();
      return;
    }
    if (msg.type === 'turn_end') {
      if (msg.agent_id !== selectedAgentId.value) return;
      const sid = String(msg.session_id || '');
      const state = sid ? liveTurnsBySession.value[sid] : null;
      if (!state || (msg.turn_id && state.turnId !== msg.turn_id)) return;
      state.trace.status = msg.status || 'completed';
      state.trace.finishedAt = Number(msg.timestamp || Date.now());
      if (typeof msg.duration_ms === 'number') state.trace.durationMs = msg.duration_ms;
      scheduleLiveTurnCleanup(sid, state.turnId);
      // Authoritative refresh: compaction checkpoints may have been appended.
      if (!sid || sid === currentSessionId.value) void loadContextUsage(sid || currentSessionId.value);
      return;
    }

    // ── 上下文占用（只读，自动压缩由服务端完成）─────────────────────────
    if (msg.type === 'context_usage') {
      if (msg.agent_id !== selectedAgentId.value) return;
      const sid = String(msg.session_id || '');
      if (sid && sid !== currentSessionId.value) return;
      const contextWindow = Number(msg.context_window || 0);
      if (contextWindow <= 0) return;
      contextUsage.value = {
        estimatedTokens: Number(msg.estimated_tokens || 0),
        contextWindow,
        usageRatio: Number(msg.usage_ratio || 0),
        checkpointCount: contextUsage.value?.checkpointCount || 0,
        lastCompactedAt: contextUsage.value?.lastCompactedAt ?? null,
      };
      return;
    }
    if (msg.type === 'session_compacted') {
      if (msg.agent_id !== selectedAgentId.value) return;
      const sid = String(msg.session_id || '');
      if (sid && sid !== currentSessionId.value) return;
      const beforeTokens = Number(msg.before_tokens || 0);
      const afterTokens = Number(msg.after_tokens || 0);
      if (contextUsage.value) {
        contextUsage.value = {
          ...contextUsage.value,
          estimatedTokens: afterTokens,
          checkpointCount: contextUsage.value.checkpointCount + 1,
          lastCompactedAt: Date.now(),
        };
      }
      showToast(`上下文已自动压缩：${formatTokenCount(beforeTokens)} → ${formatTokenCount(afterTokens)}`, 'info');
      return;
    }

    // Fired before the turn streams back: a draft send now knows which
    // conversation the backend minted for it.
    if (msg.type === 'session_resolved') {
      adoptDraftSession(msg.session_id, msg.agent_id);
      return;
    }
    if (msg.type === 'session_queue_updated') {
      if (
        msg.agent_id === selectedAgentId.value &&
        (!msg.session_id || msg.session_id === currentSessionId.value)
      ) {
        queuedTurns.value = Array.isArray(msg.queued) ? msg.queued : [];
        pendingSteers.value = Array.isArray(msg.pending_steers) ? msg.pending_steers : [];
        queuePaused.value = Boolean(msg.paused);
      }
      return;
    }
    if (msg.type === 'message_queued') {
      if (msg.agent_id === selectedAgentId.value) {
        showToast('已加入待发送队列，当前任务完成后自动发送', 'info');
      }
      return;
    }
    if (msg.type === 'steer_queued') {
      if (msg.agent_id === selectedAgentId.value) {
        showToast('已发送中途引导，将在智能体下一步生效', 'info');
      }
      return;
    }
    if (msg.type === 'steer_applied') {
      if (msg.agent_id === selectedAgentId.value && (!msg.session_id || msg.session_id === currentSessionId.value)) {
        showToast('中途引导已注入当前任务', 'success');
      }
      return;
    }
    if (msg.type === 'message_sent' && msg.request_id && msg.message_id) {
      const idx = messages.value.findIndex((m) => m.requestId === msg.request_id || m.id === msg.request_id);
      if (idx >= 0) {
        messages.value[idx] = { ...messages.value[idx], id: msg.message_id };
      }
      adoptDraftSession(msg.session_id, msg.agent_id);
      return;
    }
    if (msg.type === 'message' && msg.agent_id === selectedAgentId.value) {
      const incoming = normalizeChatMessage({
        ...msg,
        id: msg.id || `ws_${Date.now()}`,
        direction: msg.direction || 'outbound',
        createdAt: msg.timestamp || msg.createdAt || Date.now(),
      });
      const incomingSession = String(msg.session_id || '');
      // The persisted reply supersedes the streaming card: drop the live state in
      // the same tick the message is appended, so no duplicate bubble flickers.
      if (incoming.direction !== 'inbound') handoffLiveTurn(incomingSession, incoming.turnId || undefined);
      // Parallel sessions: a reply for another conversation must never leak into
      // this transcript. Just refresh that row's badge instead.
      if (incomingSession && incomingSession !== currentSessionId.value) {
        const row = [...sessions.value, ...archivedSessions.value].find((s) => s.id === incomingSession);
        if (row) {
          row.message_count = Number(row.message_count || 0) + 1;
          row.last_message_at = incoming.createdAt;
          if (incoming.content) row.preview = String(incoming.content).slice(0, 60);
        }
        return;
      }
      const existingIdx = messages.value.findIndex(
        (m) => m.id === incoming.id || (incoming.requestId && m.requestId === incoming.requestId),
      );
      if (existingIdx >= 0) {
        messages.value.splice(existingIdx, 1, { ...messages.value[existingIdx], ...incoming });
      } else {
        messages.value.push(incoming);
        scrollToBottom();
      }
      void handleIncomingArtifactMessage(incoming);
    }
    if (msg.type === 'document') {
      const docData = msg.data || {};
      const docId = String(docData.id || msg.document_id || '').trim();
      const docAgentId = String(docData.agent_id || msg.agent_id || '').trim();
      if (docId && (!docAgentId || docAgentId === selectedAgentId.value)) {
        void handleIncomingArtifactMessage({ type: 'document', document_id: docId, data: docData });
      } else {
        void loadDocuments().then(() => {
          if (docId && docId === selectedDocId.value) {
            void loadSelectedDocumentContent();
          }
        });
      }
    }
    if (msg.type === 'miniprogram_created' || msg.type === 'miniprogram_ready' || msg.type === 'miniprogram_updated') {
      const matchesAgent = !msg.agent_id || msg.agent_id === selectedAgentId.value;
      const eventAppId = msg.app_id || msg.appId || msg.data?.app_id || msg.data?.appId || '';
      if (matchesAgent && eventAppId) {
        void handleIncomingArtifactMessage({ ...msg, app_id: eventAppId });
      } else {
        void loadProjects().then(() => {
          if (eventAppId && eventAppId === selectedAppId.value) {
            loadSelectedInspection();
            previewKey.value++;
          }
        });
      }
    }
  });
});

onUnmounted(() => {
  window.removeEventListener('keydown', onVisualPickerKeyDown);
  document.removeEventListener('click', onDocClickForAgentPicker);
  detachVisualPicker();
  stopVoice();
  unsubWs?.();
  // Streaming throttles/timers must not outlive the view.
  if (streamFlushTimer) clearTimeout(streamFlushTimer);
  streamFlushTimer = null;
  for (const timer of Object.values(liveFinishTimers)) clearTimeout(timer);
  liveFinishTimers = {};
});
</script>

<style scoped>
.studio-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.agent-picker-wrap { position: relative; }
.agent-picker-trigger {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  max-width: 210px;
  padding: 0 9px 0 7px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease;
}
.agent-picker-trigger:hover { border-color: var(--border-strong); }
.agent-picker-ico {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: rgba(99, 102, 241, 0.18);
  color: #818cf8;
}
.agent-picker-ico.cyan { background: rgba(6, 182, 212, 0.18); color: #22d3ee; }
.agent-picker-ico.green { background: rgba(16, 185, 129, 0.18); color: #34d399; }
.agent-picker-ico.amber { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
.agent-picker-ico.rose { background: rgba(244, 63, 94, 0.18); color: #fb7185; }
.agent-picker-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-src-tag {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}
.agent-src-tag.builtin { background: rgba(99, 102, 241, 0.18); color: #a5b4fc; }
.agent-src-tag.cloned { background: rgba(6, 182, 212, 0.18); color: #67e8f9; }
.agent-picker-caret { color: var(--text-muted); flex-shrink: 0; }
.agent-picker-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  width: min(320px, calc(100vw - 24px));
  border-radius: 14px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-solid);
  box-shadow: 0 22px 54px rgba(2, 6, 23, 0.62);
  z-index: 120;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.agent-picker-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface-solid);
  color: var(--text-muted);
}
.agent-picker-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
}
.agent-picker-list {
  max-height: 290px;
  overflow-y: auto;
  padding: 6px;
  background: var(--bg-surface-solid);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.agent-group-label {
  padding: 6px 8px 3px;
  font-size: 11px;
  font-weight: 700;
  color: var(--text-muted);
  letter-spacing: 0.3px;
}
.agent-picker-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.agent-picker-item:hover { background: var(--bg-elevated); }
.agent-picker-item.active {
  background: rgba(99, 102, 241, 0.14);
  border-color: rgba(99, 102, 241, 0.35);
}
.agent-picker-meta { flex: 1; min-width: 0; }
.agent-picker-row { display: flex; align-items: center; gap: 6px; }
.agent-picker-title { font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-mini-badge {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  background: rgba(148, 163, 184, 0.18);
  color: var(--text-muted);
  flex-shrink: 0;
}
.agent-picker-desc {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 2px;
}
.agent-check-ico { color: #38bdf8; flex-shrink: 0; }
.agent-picker-empty { padding: 18px 12px; text-align: center; font-size: 12px; color: var(--text-muted); }
.agent-picker-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface-solid);
}
.agent-iso-tip { font-size: 11px; color: var(--text-muted); }
.agent-plaza-link {
  border: none;
  background: transparent;
  color: #38bdf8;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  padding: 2px 4px;
}
.agent-plaza-link:hover { text-decoration: underline; }
.studio-mobile-tabs {
  display: none;
  flex-shrink: 0;
  padding: 6px 10px;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}
.studio-mobile-tab {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.16s ease;
}
.studio-mobile-tab.active {
  background: var(--brand-grad);
  border-color: transparent;
  color: #ffffff;
}
.studio-mobile-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #34d399;
}
.studio-mobile-tab.active .studio-mobile-dot {
  background: #ffffff;
}
.studio-layout {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1.04fr) minmax(0, 1fr);
  gap: 0;
  position: relative;
}
.chat-pane, .preview-pane {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
  min-height: 0;
}
.chat-pane {
  background: var(--bg-surface);
  border-right: 1px solid var(--border-subtle);
}
.preview-pane {
  background: transparent;
}
/* 收起态默认不渲染展开条：窄屏走顶部 Tab 切换，不需要收起 */
.preview-rail { display: none; }
.preview-collapse-btn { display: none; }
@media (min-width: 1025px) {
  /* 收起：第二列塌陷为 0，聊天区占满；预览面板整块隐藏（DOM 仍在，iframe 不重载） */
  .studio-layout.preview-collapsed {
    grid-template-columns: minmax(0, 1fr);
  }
  .studio-layout.preview-collapsed > .preview-pane {
    display: none;
  }
  .preview-collapse-btn {
    display: inline-flex;
  }
  .preview-rail {
    position: absolute;
    top: 50%;
    right: 0;
    transform: translateY(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 12px 7px;
    border: 1px solid var(--border-subtle);
    border-right: none;
    border-radius: 10px 0 0 10px;
    background: var(--bg-surface-solid);
    color: var(--text-secondary);
    box-shadow: -8px 0 22px rgba(2, 6, 23, 0.16);
    cursor: pointer;
    z-index: 5;
    transition: color 0.16s ease, border-color 0.16s ease, background 0.16s ease;
  }
  .preview-rail:hover {
    color: var(--text-primary);
    border-color: var(--border-strong);
    background: var(--bg-elevated);
  }
  .preview-rail-label {
    writing-mode: vertical-rl;
    font-size: 12px;
    letter-spacing: 3px;
  }
  .preview-rail-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #34d399;
  }
}
@media (max-width: 1024px) {
  .studio-mobile-tabs {
    display: flex;
  }
  .studio-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .chat-pane {
    border-right: none;
  }
  .studio-layout.mobile-pane-chat .preview-pane {
    display: none;
  }
  .studio-layout.mobile-pane-preview .chat-pane {
    display: none;
  }
}
.pane-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px 8px;
  min-height: 48px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-shrink: 0;
  flex-wrap: wrap;
}
.head-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; flex: 1 1 auto; }
.preview-head-left { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; flex-wrap: wrap; }
.pane-head-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
.pane-select {
  height: 32px;
  padding: 0 10px;
  font-size: 12.5px;
  border-radius: 8px;
  min-width: 0;
}
.model-select {
  flex: 0 1 155px;
  width: auto;
  min-width: 108px;
  max-width: 175px;
}
.target-select {
  flex: 1 1 140px;
  width: auto;
  min-width: 112px;
  max-width: 210px;
}
.select-with-ico { position: relative; display: inline-flex; align-items: center; }
.sel-ico { position: absolute; left: 10px; color: var(--brand-1); pointer-events: none; }
.select-indent { padding-left: 32px; }
.mini-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.mini-tabs::-webkit-scrollbar { display: none; }
.mini-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}
.mini-tab.active {
  background: var(--brand-grad);
  color: #ffffff;
}
.msg-list { flex: 1; min-height: 0; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 12px; }
.msg-row { display: flex; min-width: 0; }
.msg-row.user { justify-content: flex-end; }
.msg-row.assistant { justify-content: flex-start; }
.msg-bubble { max-width: 85%; min-width: 0; padding: 11px 14px; border-radius: 14px; font-size: 13.5px; line-height: 1.6; background: var(--bg-elevated); border: 1px solid var(--border-subtle); word-break: break-word; overflow-wrap: anywhere; }
.msg-row.user .msg-bubble { background: var(--brand-grad); color: #fff; border-color: transparent; }
.msg-row.user .msg-text { color: #fff; }
/* Streaming assistant bubble: the trace panel is the primary content, so let it
   breathe wider than a plain text bubble. */
.msg-row--streaming .msg-bubble--streaming {
  width: min(100%, 760px);
  max-width: 92%;
  border-color: var(--border-strong);
}
.msg-bubble--streaming .msg-text { margin-top: 2px; }
.streaming-hint {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--text-muted);
  font-size: 12.5px;
}
.streaming-dots { display: inline-flex; gap: 3px; }
.streaming-dots i {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--brand-2);
  opacity: 0.35;
  animation: streaming-blink 1.1s infinite ease-in-out;
}
.streaming-dots i:nth-child(2) { animation-delay: 0.18s; }
.streaming-dots i:nth-child(3) { animation-delay: 0.36s; }
@keyframes streaming-blink {
  0%, 80%, 100% { opacity: 0.25; transform: translateY(0); }
  40% { opacity: 1; transform: translateY(-2px); }
}
.msg-text :deep(p) { margin: 0 0 6px; }
.msg-text :deep(p:last-child) { margin-bottom: 0; }
.msg-time { font-size: 11px; opacity: 0.72; margin-top: 6px; text-align: right; }
.composer {
  padding: 10px 14px 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.composer-quick-strip {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  padding-bottom: 1px;
}
.composer-quick-strip::-webkit-scrollbar {
  display: none;
}
.composer-chip-btn {
  flex-shrink: 0;
  white-space: nowrap;
  padding: 5px 10px;
  font-size: 12px;
  line-height: 1.3;
}
/* 品类勾选态：与 .btn-brand 同一套配色，避免再多一组色值 */
.composer-chip-btn.is-kind-active {
  background: rgba(99, 102, 241, 0.16);
  border-color: rgba(99, 102, 241, 0.55);
  color: #a5b4fc;
  font-weight: 600;
}
.composer-chip-btn.is-kind-active:hover {
  background: rgba(99, 102, 241, 0.24);
  border-color: var(--brand-1);
}
[data-theme='light'] .composer-chip-btn.is-kind-active {
  background: rgba(99, 102, 241, 0.12);
  color: #4f46e5;
}
.composer-pending-files {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 76px;
  overflow-y: auto;
  padding: 6px 8px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.pending-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  padding: 4px 8px;
  border-radius: 8px;
  background: rgba(99, 102, 241, 0.14);
  border: 1px solid rgba(129, 140, 248, 0.3);
  color: var(--text-primary);
  font-size: 12px;
}
.pending-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.pending-file-size {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.pending-file-remove {
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 2px;
  border-radius: 4px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.pending-file-remove:hover {
  color: #fb7185;
  background: rgba(244, 63, 94, 0.15);
}
.pending-clear-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: pointer;
  padding: 3px 6px;
  border-radius: 6px;
  margin-left: auto;
}
.pending-clear-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.composer-input-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
/* Anchors the read-only context badge to the input's bottom-right corner. */
.composer-input-main {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}
.context-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.5;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: default;
  user-select: none;
}
.context-badge__text {
  font-variant-numeric: tabular-nums;
}
/* Corner variant: sits inside the textarea's reserved bottom-right gutter. */
.context-badge--corner {
  position: absolute;
  right: 9px;
  bottom: 5px;
  padding: 1px 7px;
  font-size: 10.5px;
  line-height: 1.45;
  background: color-mix(in srgb, var(--bg-elevated) 88%, transparent);
  backdrop-filter: blur(2px);
  z-index: 1;
}
.context-badge--corner.context-badge--warn {
  background: rgba(245, 158, 11, 0.14);
}
.context-badge--corner.context-badge--danger {
  background: rgba(244, 63, 94, 0.14);
}
.context-badge--warn {
  color: var(--warning);
  border-color: rgba(245, 158, 11, 0.42);
  background: rgba(245, 158, 11, 0.1);
}
.context-badge--danger {
  color: var(--danger);
  border-color: rgba(244, 63, 94, 0.42);
  background: rgba(244, 63, 94, 0.1);
}
.composer-textarea {
  flex: 1;
  min-width: 0;
  height: 74px;
  min-height: 74px;
  max-height: 74px;
  padding: 9px 12px 22px;
  line-height: 1.5;
  box-sizing: border-box;
  resize: none;
  overflow-y: auto;
}
.composer-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  height: 74px;
  flex-shrink: 0;
}
.composer-attach-btn,
.composer-send-btn {
  flex: 1;
  width: 100%;
  height: 34px;
  min-height: 34px;
  padding: 0 14px;
  font-size: 12.5px;
  line-height: 1;
  white-space: nowrap;
  justify-content: center;
  box-sizing: border-box;
}
.preview-body {
  position: relative;
  flex: 1;
  padding: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(2, 6, 23, 0.24);
  overflow: hidden;
}
.preview-body.preview-body--flush {
  padding: 0;
}
.preview-body.preview-body--flush.pick-mode-active {
  padding-top: 44px;
}
:global([data-theme='light']) .preview-body {
  background: rgba(15, 23, 42, 0.03);
}
.preview-body.pick-mode-active {
  padding-top: 52px;
  background: radial-gradient(circle at top center, rgba(14, 165, 233, 0.14), rgba(2, 6, 23, 0.45));
}
.picker-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-color: rgba(56, 189, 248, 0.38);
  color: #38bdf8;
  background: rgba(14, 165, 233, 0.1);
  transition: all 0.18s ease;
}
.picker-toggle-btn:hover {
  border-color: rgba(56, 189, 248, 0.72);
  background: rgba(14, 165, 233, 0.18);
}
.picker-toggle-btn.active {
  color: #ffffff;
  border-color: #38bdf8;
  background: linear-gradient(135deg, #0284c7, #4f46e5);
  box-shadow: 0 0 18px rgba(56, 189, 248, 0.45);
}
:global([data-theme='light']) .picker-toggle-btn {
  color: #0284c7;
  border-color: rgba(2, 132, 199, 0.38);
  background: rgba(14, 165, 233, 0.08);
}
:global([data-theme='light']) .picker-toggle-btn.active {
  color: #ffffff;
}
.picker-status-bar {
  position: absolute;
  left: 14px;
  right: 14px;
  top: 10px;
  z-index: 25;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  border-radius: 10px;
  background: rgba(8, 15, 34, 0.92);
  border: 1px solid rgba(56, 189, 248, 0.48);
  color: #e2e8f0;
  font-size: 12px;
  backdrop-filter: blur(10px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}
.picker-status-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #38bdf8;
  box-shadow: 0 0 10px #38bdf8;
  flex-shrink: 0;
}
.picker-status-code {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
  font-size: 11px;
}
.picker-exit-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(30, 41, 59, 0.72);
  color: #cbd5e1;
  font-size: 11px;
  cursor: pointer;
  flex-shrink: 0;
}
.picker-exit-btn:hover {
  border-color: rgba(248, 113, 113, 0.6);
  color: #fecaca;
}
.studio-iframe.pick-mode {
  border-color: rgba(56, 189, 248, 0.62);
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.2), 0 16px 36px rgba(0, 0, 0, 0.35);
}
.visual-edit-popover {
  position: absolute;
  left: 22px;
  right: 22px;
  z-index: 35;
  max-width: 560px;
  margin: 0 auto;
  padding: 13px 14px;
  border-radius: 14px;
  background: rgba(11, 18, 36, 0.96);
  border: 1px solid rgba(129, 140, 248, 0.56);
  box-shadow: 0 20px 54px rgba(0, 0, 0, 0.62), 0 0 28px rgba(79, 70, 229, 0.28);
  backdrop-filter: blur(16px);
  color: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.visual-edit-popover.dock-bottom {
  bottom: 22px;
}
.visual-edit-popover.dock-top {
  top: 56px;
}
.vep-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.vep-target-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}
.vep-kind-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(79, 70, 229, 0.85), rgba(2, 132, 199, 0.85));
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}
.vep-selector {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: #7dd3fc;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vep-dim {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #94a3b8;
  flex-shrink: 0;
}
.vep-close {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: rgba(30, 41, 59, 0.65);
  color: #cbd5e1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.vep-close:hover {
  color: #ffffff;
  border-color: rgba(148, 163, 184, 0.55);
}
.vep-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 11px;
}
.vep-bc-label {
  color: #94a3b8;
  margin-right: 2px;
}
.vep-bc-chip {
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(30, 41, 59, 0.72);
  color: #cbd5e1;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.14s ease;
}
.vep-bc-chip:hover:not(.current) {
  border-color: rgba(56, 189, 248, 0.68);
  color: #7dd3fc;
  background: rgba(14, 165, 233, 0.16);
}
.vep-bc-chip.current {
  border-color: rgba(129, 140, 248, 0.72);
  background: rgba(99, 102, 241, 0.24);
  color: #e0e7ff;
  cursor: default;
}
.vep-bc-sep {
  color: #64748b;
}
.vep-text-preview {
  font-size: 11.5px;
  color: #cbd5e1;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 8px;
  padding: 5px 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vep-text-label {
  color: #94a3b8;
}
.vep-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.vep-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.32);
  background: rgba(14, 165, 233, 0.1);
  color: #bae6fd;
  font-size: 11.5px;
  cursor: pointer;
  transition: all 0.14s ease;
}
.vep-chip:hover {
  border-color: rgba(56, 189, 248, 0.72);
  background: rgba(14, 165, 233, 0.22);
  color: #ffffff;
}
.vep-textarea {
  min-height: 58px;
  max-height: 120px;
  resize: vertical;
  background: rgba(2, 6, 23, 0.85);
  border-color: rgba(148, 163, 184, 0.3);
  color: #f8fafc;
  font-size: 12.5px;
}
.vep-textarea:focus {
  border-color: #38bdf8;
}
.vep-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.vep-agent-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #94a3b8;
}
.vep-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.inspect-body { flex: 1; padding: 16px; overflow-y: auto; }
.code-inspect-body { flex: 1; padding: 14px; display: flex; flex-direction: column; min-height: 0; }
.studio-code-wrap { flex: 1; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
.studio-file-bar { display: flex; gap: 8px; align-items: center; }
.studio-code-pre {
  flex: 1;
  margin: 0;
  padding: 14px;
  border-radius: 12px;
  background: #020617;
  color: #e2e8f0;
  border: 1px solid var(--border-subtle);
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.55;
}
.studio-iframe { border: 1px solid var(--border-subtle); border-radius: 14px; background: #fff; transition: all 0.2s ease; }
.studio-iframe.desktop { width: 100%; height: 100%; border: none; border-radius: 0; }
.studio-iframe.mobile { width: 380px; max-width: 100%; height: 100%; }
.welcome-box { margin: auto; text-align: center; max-width: 440px; padding: 24px; color: var(--text-secondary); }
.welcome-box h3 { color: var(--text-primary); margin: 0 0 8px; }
.prompt-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-content: flex-start;
  gap: 8px;
  /* 预留一行 chip 的高度：推荐项是异步到达的，容器若从 0 撑开，
     .welcome-box 的 margin:auto 会重新居中，整块欢迎语会往上跳一下。 */
  min-height: 32px;
  margin-top: 16px;
}
.prompt-chips > .btn {
  animation: chip-fade-in 0.18s ease-out both;
}
@keyframes chip-fade-in {
  from { opacity: 0; transform: translateY(2px); }
  to { opacity: 1; transform: none; }
}
.doc-meta-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  font-size: 12.5px;
  flex-shrink: 0;
}
.doc-meta-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.doc-meta-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.doc-meta-time {
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.pending-doc-chip {
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(14, 165, 233, 0.12);
}
.pending-doc-tag {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  background: rgba(56, 189, 248, 0.22);
  color: #38bdf8;
  flex-shrink: 0;
}
:global([data-theme='light']) .pending-doc-tag {
  color: #0284c7;
}
.doc-dispatch-panel {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
  background: rgba(14, 165, 233, 0.06);
  display: flex;
  flex-direction: column;
  gap: 9px;
  flex-shrink: 0;
}
.doc-dispatch-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.doc-mode-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}
.doc-mode-pill:hover {
  border-color: rgba(56, 189, 248, 0.55);
  color: var(--text-primary);
}
.doc-mode-pill.active {
  border-color: #38bdf8;
  background: linear-gradient(135deg, rgba(79, 70, 229, 0.9), rgba(2, 132, 199, 0.9));
  color: #ffffff;
}
.doc-dispatch-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.doc-dispatch-textarea {
  min-height: 58px;
  max-height: 120px;
  resize: vertical;
  font-size: 12.5px;
}
.doc-dispatch-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.doc-dispatch-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
}
.doc-dispatch-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.doc-preview-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 24px;
}
.doc-markdown {
  max-width: 780px;
  margin: 0 auto;
  font-size: 14px;
  line-height: 1.75;
  color: var(--text-primary);
}
.doc-markdown :deep(h1),
.doc-markdown :deep(h2),
.doc-markdown :deep(h3) {
  margin-top: 1.2em;
  margin-bottom: 0.5em;
  line-height: 1.35;
}
.doc-markdown :deep(h1:first-child) {
  margin-top: 0;
}
.doc-markdown :deep(pre) {
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(2, 6, 23, 0.72);
  border: 1px solid var(--border-subtle);
  overflow-x: auto;
}
.doc-markdown :deep(blockquote) {
  margin: 12px 0;
  padding: 8px 14px;
  border-left: 3px solid var(--brand-1);
  background: var(--bg-elevated);
  border-radius: 0 8px 8px 0;
  color: var(--text-secondary);
}
.doc-source-body {
  flex: 1;
  min-height: 0;
  padding: 14px;
  display: flex;
}
.doc-source-editor {
  flex: 1;
  width: 100%;
  resize: none;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.65;
  outline: none;
}
.doc-source-editor:focus {
  border-color: var(--brand-1);
}

/* Rich Media & File Message Bubbles */
.msg-bubble--media {
  max-width: 78%;
}
.msg-media-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 6px;
}
.msg-media-block:last-of-type {
  margin-bottom: 0;
}
/* 图片消息：默认只渲染文件名占位卡片，点开灯箱时才真正去取原图。
   一张消息带十几张大图时，旧写法会让浏览器一次性下载并解码全部图片。 */
.msg-image-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: min(280px, 100%);
  margin-bottom: 6px;
}
.msg-image-chip {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.26);
  border: 1px solid rgba(148, 163, 184, 0.26);
  color: inherit;
  text-align: left;
  cursor: zoom-in;
  transition: border-color 0.16s ease, background 0.16s ease;
}
.msg-image-chip:hover,
.msg-image-chip:focus-visible {
  border-color: rgba(148, 163, 184, 0.55);
  background: rgba(15, 23, 42, 0.42);
  outline: none;
}
.msg-image-chip--compact {
  padding: 6px 9px;
  gap: 8px;
}
.msg-image-chip__ico {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 8px;
  background: rgba(99, 102, 241, 0.2);
  color: #a5b4fc;
}
.msg-image-chip--compact .msg-image-chip__ico {
  width: 26px;
  height: 26px;
}
.msg-image-chip__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.msg-image-chip__name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.msg-image-chip__meta {
  font-size: 11px;
  opacity: 0.72;
}
.msg-image-chip__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.32);
  background: rgba(15, 23, 42, 0.22);
  color: inherit;
  cursor: pointer;
  text-decoration: none;
}
.msg-image-chip__btn:hover {
  border-color: rgba(148, 163, 184, 0.6);
  background: rgba(99, 102, 241, 0.3);
}
.msg-image-more {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px dashed rgba(148, 163, 184, 0.4);
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  font-weight: 600;
  opacity: 0.85;
  cursor: pointer;
}
.msg-image-more:hover {
  opacity: 1;
  border-color: rgba(148, 163, 184, 0.7);
}
.msg-media-video {
  display: block;
  width: 100%;
  max-width: 380px;
  max-height: 280px;
  border-radius: 10px;
  background: #020617;
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.msg-audio-block {
  min-width: 240px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.28);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.msg-audio-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.msg-audio-duration {
  font-size: 11px;
  opacity: 0.78;
  margin-left: auto;
}
.msg-media-audio {
  width: 100%;
  height: 34px;
}
/* ---- voice bubble (agent `content_type: "audio"` messages) ---- */
.voice-bubble {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 0 10px 0 8px;
  border-radius: 18px;
  background: rgba(15, 23, 42, 0.34);
  border: 1px solid rgba(148, 163, 184, 0.24);
  cursor: pointer;
  user-select: none;
  outline: none;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.voice-bubble:hover {
  background: rgba(15, 23, 42, 0.46);
}
.voice-bubble:focus-visible {
  border-color: var(--brand-500, #6366f1);
}
.voice-bubble--playing {
  border-color: rgba(99, 102, 241, 0.6);
  background: rgba(99, 102, 241, 0.16);
}
.msg-row.user .voice-bubble {
  background: rgba(255, 255, 255, 0.16);
  border-color: rgba(255, 255, 255, 0.28);
}
.msg-row.user .voice-bubble--playing {
  background: rgba(255, 255, 255, 0.26);
}
.voice-bubble__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--brand-grad);
  color: #fff;
}
.voice-bubble__wave {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: 1;
  min-width: 0;
  height: 18px;
}
.voice-bubble__wave i {
  flex: 1;
  min-width: 2px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.32;
  transition: opacity 0.14s ease;
}
.voice-bubble__wave i.is-lit {
  opacity: 0.85;
}
.voice-bubble__dur {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  opacity: 0.78;
  flex-shrink: 0;
}
.msg-row.user .voice-bubble__dur {
  opacity: 0.92;
}
.msg-media-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  opacity: 0.85;
}
.msg-media-caption__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.msg-media-caption__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(15, 23, 42, 0.25);
  color: inherit;
  cursor: pointer;
  flex-shrink: 0;
  text-decoration: none;
}
.msg-media-caption__btn:hover {
  background: rgba(99, 102, 241, 0.28);
}
.msg-file-card {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 9px 11px;
  margin-bottom: 6px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.26);
  border: 1px solid rgba(148, 163, 184, 0.26);
  min-width: 0;
  max-width: 100%;
}
.msg-file-card__ico {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: rgba(99, 102, 241, 0.2);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.msg-file-card__info {
  flex: 1;
  min-width: 0;
}
.msg-file-card__name {
  font-size: 12.5px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.msg-file-card__meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  opacity: 0.78;
  margin-top: 2px;
}
.msg-file-card__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.msg-file-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.32);
  background: rgba(15, 23, 42, 0.22);
  color: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
.msg-file-btn:hover {
  background: rgba(99, 102, 241, 0.3);
}
.msg-local-files {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.msg-text :deep(img) {
  display: block;
  max-width: 100%;
  max-height: 320px;
  border-radius: 10px;
  margin: 6px 0;
  cursor: zoom-in;
}

/* Lightbox & File Preview Modal */
.media-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(2, 6, 23, 0.76);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.media-lightbox {
  max-width: 92vw;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
}
.media-lightbox__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
}
.media-lightbox__title {
  font-size: 13.5px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.media-lightbox__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.media-lightbox__body {
  position: relative;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  background: rgba(2, 6, 23, 0.45);
}
.media-lightbox__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(2, 6, 23, 0.62);
  color: #e2e8f0;
  cursor: pointer;
  z-index: 2;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.media-lightbox__nav:hover {
  background: rgba(99, 102, 241, 0.55);
  border-color: rgba(148, 163, 184, 0.7);
}
.media-lightbox__nav--prev {
  left: 10px;
}
.media-lightbox__nav--next {
  right: 10px;
}
.media-lightbox__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px 10px;
  font-size: 11.5px;
  border-top: 1px solid var(--border-subtle);
  opacity: 0.8;
}
.media-lightbox__hint {
  opacity: 0.72;
}
.media-lightbox__img {
  max-width: 86vw;
  max-height: 76vh;
  object-fit: contain;
  border-radius: 8px;
}
.file-preview-modal {
  width: min(980px, 92vw);
  height: min(82vh, 840px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.file-preview-modal__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px;
}
.file-preview-modal__state {
  padding: 48px 16px;
  text-align: center;
  font-size: 13.5px;
  color: var(--text-secondary);
}
.file-preview-modal__state--err {
  color: #fb7185;
}
.chat-docx-stage {
  background: #e2e8f0;
  border-radius: 10px;
  padding: 12px;
  min-height: 100%;
  overflow: auto;
}
.chat-pdf-frame {
  width: 100%;
  height: 100%;
  min-height: 60vh;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: #fff;
}
.chat-text-pre {
  margin: 0;
  padding: 14px;
  border-radius: 10px;
  background: #020617;
  color: #e2e8f0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
@media (max-width: 640px) {
  .pane-head {
    padding: 8px 10px;
    gap: 6px;
  }
  .agent-picker-trigger {
    max-width: 160px;
  }
  .model-select {
    flex: 1 1 110px;
    max-width: none;
  }
  .target-select {
    flex: 1 1 100%;
    max-width: none;
  }
  .msg-list {
    padding: 10px;
  }
  .msg-bubble {
    max-width: 92%;
    padding: 9px 12px;
    font-size: 13px;
  }
  .welcome-box {
    padding: 16px 10px;
  }
  /* 窄屏 3 条 chip 大概率折成两行，多留一行高度防跳动 */
  .prompt-chips {
    min-height: 72px;
  }
  .composer {
    padding: 8px 10px 10px;
  }
  .composer-input-row {
    flex-direction: column;
    gap: 6px;
  }
  .composer-textarea {
    height: 72px;
    min-height: 72px;
    max-height: 72px;
    padding-bottom: 20px;
  }
  .composer-actions {
    flex-direction: row;
    height: auto;
  }
  .composer-attach-btn,
  .composer-send-btn {
    height: 36px;
    min-height: 36px;
  }
  .visual-edit-popover {
    left: 10px;
    right: 10px;
  }
}

/* ===== Conversation (session) UI ===== */
.session-trigger-wrap { position: relative; }
.session-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  max-width: 240px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color .18s ease, background .18s ease;
}
.session-trigger:hover { border-color: var(--accent, #6366f1); }
.session-trigger.is-empty { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.session-trigger.is-archived { border-color: #b45309; color: #fbbf24; }
.session-trigger-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 168px;
}
.session-trigger-caret { opacity: .6; }

.session-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 60;
  width: 306px;
  padding: 6px;
  border-radius: 12px;
  /* Same opaque surface as the agent picker: translucent panels let the chat
     transcript bleed through and make the list unreadable. */
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-solid);
  box-shadow: 0 22px 54px rgba(2, 6, 23, 0.62);
}
.session-popover-new {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 9px 10px;
  border: 0;
  border-radius: 8px;
  background: var(--accent-soft, rgba(99, 102, 241, .14));
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.session-popover-new:hover { background: var(--accent, #6366f1); color: #fff; }
.session-popover-list {
  max-height: 296px;
  overflow-y: auto;
  margin: 4px 0;
}
.session-popover-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.session-popover-item:hover { background: var(--bg-hover, rgba(255, 255, 255, .05)); }
.session-popover-item.active { background: var(--accent-soft, rgba(99, 102, 241, .16)); }
.session-popover-item .sp-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-popover-item .sp-meta { font-size: 11px; color: var(--text-secondary); }
.session-popover-empty { padding: 14px 10px; font-size: 12px; color: var(--text-secondary); text-align: center; }
.session-popover-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-top: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.session-popover-foot:hover { color: var(--text-primary); }
.sp-pin { color: var(--accent, #818cf8); }
.sp-running {
  width: 7px;
  height: 7px;
  margin-left: auto;
  border-radius: 50%;
  background: #22d3ee;
  box-shadow: 0 0 0 3px rgba(34, 211, 238, .18);
  animation: sessionPulse 1.4s ease-in-out infinite;
}
@keyframes sessionPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .35; }
}

.session-archived-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 12px 0;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
}
.session-archived-bar {
  border: 1px solid rgba(180, 83, 9, .5);
  background: rgba(180, 83, 9, .12);
  color: #fbbf24;
}
.session-archived-bar span { flex: 1; }

.session-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(3, 7, 18, .62);
  backdrop-filter: blur(3px);
}
.session-modal {
  display: flex;
  flex-direction: column;
  width: min(640px, 100%);
  max-height: min(76vh, 720px);
  border-radius: 16px;
  border: 1px solid var(--border-strong);
  /* Opaque like the agent picker: no transcript glowing through the list. */
  background: var(--bg-surface-solid);
  box-shadow: 0 24px 70px rgba(2, 6, 23, 0.66);
  overflow: hidden;
}
.session-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-subtle);
}
.session-modal-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.session-modal-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
}
.session-new-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: var(--accent, #6366f1);
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.session-new-btn:disabled { opacity: .6; cursor: default; }
.session-modal-tabs { display: inline-flex; gap: 4px; padding: 3px; border-radius: 9px; background: var(--bg-elevated); }
.session-modal-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.session-modal-tab.active { background: var(--bg-panel, #111827); color: var(--text-primary); font-weight: 600; }
.tab-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: rgba(99, 102, 241, .22);
  color: inherit;
  font-size: 10.5px;
  text-align: center;
}
.session-modal-list { flex: 1; overflow-y: auto; padding: 8px 10px; }
.session-modal-empty { padding: 26px 12px; text-align: center; font-size: 12.5px; color: var(--text-secondary); }
.session-row {
  display: flex;
  align-items: stretch;
  gap: 6px;
  padding: 2px;
  border-radius: 10px;
  transition: background .16s ease;
}
.session-row:hover { background: var(--bg-hover, rgba(255, 255, 255, .05)); }
.session-row.active { background: var(--accent-soft, rgba(99, 102, 241, .14)); }
.session-row.archived .session-row-name { color: var(--text-secondary); }
.session-row-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.session-row-title { display: flex; align-items: center; gap: 6px; min-width: 0; }
.session-row-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-row-meta { font-size: 11px; color: var(--text-secondary); display: flex; gap: 5px; flex-wrap: wrap; }
.session-row-project { color: #34d399; }
.session-row-preview {
  font-size: 11.5px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
  opacity: .82;
}
.session-row-actions { display: flex; align-items: center; gap: 2px; padding-right: 4px; opacity: 0; transition: opacity .15s ease; }
.session-row:hover .session-row-actions { opacity: 1; }
.session-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 27px;
  height: 27px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.session-icon-btn:hover { background: var(--bg-elevated); color: var(--text-primary); }
.session-icon-btn.danger:hover { color: #f87171; }
.session-modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}
.composer-queue-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: var(--bg-elevated);
}
.composer-queue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.composer-queue-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.queue-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.queue-pill-wait {
  background: rgba(99, 102, 241, 0.14);
  color: #818cf8;
}
.queue-pill-steer {
  background: rgba(14, 165, 233, 0.16);
  color: #38bdf8;
}
.queue-pill-paused {
  background: rgba(245, 158, 11, 0.16);
  color: #fbbf24;
}
.composer-queue-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.queue-head-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.queue-head-btn.primary {
  border-color: rgba(56, 189, 248, 0.45);
  color: #38bdf8;
}
.queue-head-btn.danger:hover {
  border-color: rgba(248, 113, 113, 0.45);
  color: #f87171;
}
.composer-queue-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 132px;
  overflow-y: auto;
}
.composer-queue-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--bg-surface, rgba(255, 255, 255, 0.02));
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}
.composer-queue-item.steer {
  border-color: rgba(56, 189, 248, 0.35);
}
.queue-item-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(99, 102, 241, 0.15);
  color: #a5b4fc;
  font-size: 10.5px;
  font-weight: 600;
}
.queue-item-badge.steer {
  background: rgba(14, 165, 233, 0.18);
  color: #38bdf8;
}
.queue-item-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}
.queue-item-hint {
  flex-shrink: 0;
  font-size: 11px;
  color: #38bdf8;
}
.queue-edit-input {
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
  font-size: 12px;
  height: 26px;
}
.queue-item-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.queue-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.queue-act-btn:hover {
  color: var(--text-primary);
  background: var(--bg-elevated);
}
.queue-act-btn.steer,
.queue-act-btn.primary {
  border-color: rgba(56, 189, 248, 0.45);
  color: #38bdf8;
}
.queue-act-btn.danger:hover {
  border-color: rgba(248, 113, 113, 0.45);
  color: #f87171;
}
.composer-steer-btn {
  border-color: rgba(56, 189, 248, 0.5);
  color: #38bdf8;
  background: rgba(14, 165, 233, 0.1);
}
.composer-steer-btn:hover:not(:disabled) {
  background: rgba(14, 165, 233, 0.2);
}
@media (max-width: 720px) {
  .session-modal { max-height: 86vh; }
  .session-popover { width: min(306px, calc(100vw - 40px)); }
}
</style>