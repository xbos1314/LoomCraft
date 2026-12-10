<template>
  <div class="models-page">
    <!-- Top Header -->
    <div class="card card-pad top-bar">
      <div>
        <h2 style="margin: 0 0 4px;">模型管理中心</h2>
        <p style="margin: 0; font-size: 13px; color: var(--text-secondary);">
          统一管理大模型服务商、API 密钥、模型能力参数、全局默认主备路由与实时连通性测试
        </p>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <button class="btn" :disabled="loading" @click="load">
          <SvgIcon name="refresh" :size="14" />
          <span>刷新配置</span>
        </button>
        <button class="btn btn-primary" @click="openCreateProvider">
          <SvgIcon name="plus" :size="15" />
          <span>添加服务商</span>
        </button>
      </div>
    </div>

    <!-- KPI Summary Strip -->
    <div class="kpi-strip">
      <div class="card kpi-mini">
        <div class="kpi-mini-head">
          <span>模型服务商</span>
          <div class="icon-box" style="width: 30px; height: 30px;"><SvgIcon name="server" :size="15" /></div>
        </div>
        <div class="kpi-mini-val">{{ stats.providerCount }}</div>
        <div class="kpi-mini-sub">合并模式：{{ mode === 'replace' ? '仅自定义' : '合并内置与自定义' }}</div>
      </div>
      <div class="card kpi-mini">
        <div class="kpi-mini-head">
          <span>已注册模型</span>
          <div class="icon-box cyan" style="width: 30px; height: 30px;"><SvgIcon name="cpu" :size="15" /></div>
        </div>
        <div class="kpi-mini-val">
          {{ stats.enabledModelCount }}
          <span class="kpi-mini-slash">/ {{ stats.modelCount }}</span>
        </div>
        <div class="kpi-mini-sub">深度思考 {{ stats.reasoningModelCount }} · 视觉多模态 {{ stats.visionModelCount }}</div>
      </div>
      <div class="card kpi-mini">
        <div class="kpi-mini-head">
          <span>默认主模型</span>
          <div class="icon-box green" style="width: 30px; height: 30px;"><SvgIcon name="zap" :size="15" /></div>
        </div>
        <div class="kpi-mini-val mono-val" :title="defaultsForm.primary">{{ shortModelName(defaultsForm.primary) || '未配置' }}</div>
        <div class="kpi-mini-sub">默认思考强度：{{ thinkingLabel(defaultsForm.thinkingDefault) }}</div>
      </div>
      <div class="card kpi-mini">
        <div class="kpi-mini-head">
          <span>降级备用链</span>
          <div class="icon-box amber" style="width: 30px; height: 30px;"><SvgIcon name="shield-check" :size="15" /></div>
        </div>
        <div class="kpi-mini-val">{{ defaultsForm.fallbacks.length }}</div>
        <div class="kpi-mini-sub">主模型异常时自动平滑切换备用模型</div>
      </div>
    </div>

    <!-- Global Routing Defaults Card -->
    <div class="card card-pad routing-card">
      <div class="sec-head">
        <div class="sec-title">
          <SvgIcon name="settings" :size="16" />
          <h3>全局默认模型与降级路由策略</h3>
        </div>
        <button class="btn btn-sm btn-primary" :disabled="savingDefaults" @click="saveDefaults">
          <SvgIcon name="save" :size="13" />
          <span>{{ savingDefaults ? '保存中...' : '保存全局路由' }}</span>
        </button>
      </div>

      <div class="routing-grid">
        <div class="field">
          <label>全局默认主模型 (Primary)</label>
          <select v-model="defaultsForm.primary" class="select">
            <option value="">请选择主模型...</option>
            <option v-for="m in allModelOptions" :key="m.fullId" :value="m.fullId">
              {{ m.fullId }} ({{ m.name }})
            </option>
          </select>
        </div>

        <div class="field">
          <label>默认思考强度 (Thinking Default)</label>
          <select v-model="defaultsForm.thinkingDefault" class="select">
            <option v-for="lv in thinkingLevels" :key="lv" :value="lv">
              {{ lv }} — {{ thinkingLabel(lv) }}
            </option>
          </select>
          <div class="field-hint">模型自己没设思考强度时用它；默认 low，兼容性最好。</div>
        </div>

        <div class="field">
          <label>模型目录模式 (models.mode)</label>
          <select v-model="defaultsForm.mode" class="select">
            <option value="merge">merge（合并平台内置与自定义）</option>
            <option value="replace">replace（仅使用下方配置）</option>
          </select>
        </div>
      </div>

      <div class="field" style="margin-top: 12px;">
        <label>自动降级备用模型（Fallbacks，多选，主模型不可用时按顺序回退）</label>
        <div v-if="fallbackCandidates.length" class="check-wrap">
          <label v-for="m in fallbackCandidates" :key="m.fullId" class="check-chip">
            <input type="checkbox" :value="m.fullId" v-model="defaultsForm.fallbacks" />
            <span>{{ m.fullId }}</span>
          </label>
        </div>
        <div v-else style="font-size: 12px; color: var(--text-muted);">暂无其他可选备用模型，添加更多模型后即可配置降级链。</div>
      </div>
    </div>

    <!-- Search / Filter Toolbar -->
    <div class="toolbar-row">
      <div class="search-box" style="max-width: 320px; flex: 1;">
        <SvgIcon name="search" :size="14" class="search-ico" />
        <input v-model="keyword" class="input" placeholder="搜索服务商、模型 ID、别名或接口地址..." />
      </div>
      <span class="badge">
        <SvgIcon name="server" :size="11" />
        <span>共 {{ filteredProviders.length }} 个服务商</span>
      </span>
    </div>

    <!-- Providers & Models List -->
    <div v-if="loading && !providers.length" class="card card-pad empty-state">
      正在读取模型配置...
    </div>

    <div v-else-if="!filteredProviders.length" class="card card-pad empty-state">
      <div class="icon-box" style="width: 48px; height: 48px; margin: 0 auto 12px;"><SvgIcon name="cpu" :size="22" /></div>
      <h3 style="margin: 0 0 6px;">暂无匹配的模型服务商</h3>
      <p style="margin: 0 0 14px; font-size: 13px; color: var(--text-secondary);">
        点击右上角「添加服务商」，可一键接入 DeepSeek、MiniMax、OpenAI、通义千问、智谱或本地 Ollama 服务。
      </p>
      <button class="btn btn-primary" @click="openCreateProvider">
        <SvgIcon name="plus" :size="14" />
        <span>立即添加服务商</span>
      </button>
    </div>

    <div v-for="prov in filteredProviders" :key="prov.id" class="card provider-card">
      <div class="provider-head">
        <div class="provider-meta">
          <div class="icon-box" :class="providerAccent(prov.id)" style="width: 40px; height: 40px; border-radius: 12px;">
            <SvgIcon name="server" :size="18" />
          </div>
          <div style="min-width: 0;">
            <div class="provider-title-row">
              <strong class="provider-id">{{ prov.id }}</strong>
              <span class="badge badge-indigo">{{ prov.api }}</span>
              <span class="badge" :class="prov.hasApiKey ? 'badge-green' : 'badge-amber'">
                <SvgIcon name="key" :size="10" />
                <span>{{ prov.hasApiKey ? `已配置 Key (${prov.apiKeyMasked})` : '未配置 API Key' }}</span>
              </span>
              <span v-if="prov.authHeader" class="badge">Bearer Header</span>
            </div>
            <div class="provider-url">
              <SvgIcon name="globe" :size="12" />
              <code>{{ prov.baseUrl || '未设置 Base URL' }}</code>
            </div>
          </div>
        </div>

        <div class="provider-actions">
          <button class="btn btn-sm" :disabled="testingMap[prov.id]" @click="testProvider(prov)">
            <SvgIcon name="activity" :size="13" />
            <span>{{ testingMap[prov.id] ? '探测中...' : '测试连通性' }}</span>
          </button>
          <button class="btn btn-sm btn-primary" @click="openCreateModel(prov)">
            <SvgIcon name="plus" :size="13" />
            <span>添加模型</span>
          </button>
          <button class="btn btn-sm" @click="openEditProvider(prov)">
            <SvgIcon name="edit" :size="12" />
            <span>编辑</span>
          </button>
          <button class="btn btn-sm btn-danger" @click="removeProvider(prov)" title="删除服务商">
            <SvgIcon name="trash" :size="12" />
          </button>
        </div>
      </div>

      <!-- Connectivity Probe Result Banner -->
      <div
        v-if="testResults[prov.id]"
        class="probe-banner"
        :class="testResults[prov.id].ok ? 'ok' : 'fail'"
      >
        <div class="probe-main">
          <SvgIcon :name="testResults[prov.id].ok ? 'check-circle' : 'x-circle'" :size="15" />
          <strong>{{ testResults[prov.id].ok ? '连通测试通过' : '连通测试未通过' }}</strong>
          <span>{{ testResults[prov.id].message }}</span>
          <span class="badge">{{ testResults[prov.id].latencyMs }} ms</span>
        </div>
        <div v-if="testResults[prov.id].discoveredModels?.length" class="probe-discovered">
          <span>远端发现 {{ testResults[prov.id].discoveredModels.length }} 个可用模型：</span>
          <button
            v-for="mid in testResults[prov.id].discoveredModels.slice(0, 8)"
            :key="mid"
            class="mini-discover-chip"
            @click="openCreateModel(prov, mid)"
            title="点击快速添加该模型"
          >
            + {{ mid }}
          </button>
        </div>
      </div>

      <!-- Models Table inside Provider -->
      <div class="table-wrap">
        <table class="data-table models-table">
          <thead>
            <tr>
              <th>模型标识 / 别名</th>
              <th>能力特性</th>
              <th>上下文 / 最大输出</th>
              <th>费率 (输入/输出)</th>
              <th>状态</th>
              <th style="text-align: right;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!prov.models.length">
              <td colspan="6" class="empty-cell">该服务商下尚未配置模型，点击右上方「添加模型」即可接入。</td>
            </tr>
            <tr v-for="m in prov.models" :key="m.id">
              <td class="model-id-cell">
                <div class="model-name-row">
                  <strong>{{ m.name }}</strong>
                  <span v-if="m.isPrimary" class="badge badge-green">默认主模型</span>
                  <span v-else-if="m.isFallback" class="badge badge-amber">备用模型</span>
                </div>
                <div class="model-sub-row">
                  <code>{{ m.fullId }}</code>
                  <span v-if="m.alias" class="alias-tag">别名：{{ m.alias }}</span>
                </div>
              </td>
              <td class="model-caps-cell">
                <div class="chip-group">
                  <span v-if="m.reasoning" class="badge badge-indigo">
                    <SvgIcon name="sparkles" :size="10" />
                    <span>深度思考</span>
                  </span>
                  <span v-if="m.input?.includes('image')" class="badge badge-cyan">
                    <SvgIcon name="eye" :size="10" />
                    <span>视觉多模态</span>
                  </span>
                  <span
                    v-if="m.reasoning && m.thinkingDefault"
                    class="badge badge-purple"
                    :title="`该模型默认思考强度：${thinkingLabel(m.thinkingDefault)}`"
                  >
                    <SvgIcon name="sparkles" :size="10" />
                    <span>{{ thinkingShort(m.thinkingDefault) }}</span>
                  </span>
                  <span v-if="!m.reasoning && !m.input?.includes('image')" class="badge">标准文本</span>
                </div>
              </td>
              <td style="font-size: 12.5px; white-space: nowrap;">
                <span>{{ formatTokens(m.contextWindow) }}</span>
                <span style="color: var(--text-muted);"> / {{ formatTokens(m.maxTokens) }}</span>
              </td>
              <td style="font-size: 12px; color: var(--text-secondary); white-space: nowrap;">
                <span v-if="m.cost">{{ m.cost.input ?? '-' }} / {{ m.cost.output ?? '-' }}</span>
                <span v-else style="color: var(--text-muted);">未配置</span>
              </td>
              <td class="cell-nowrap">
                <button
                  class="status-toggle"
                  :class="m.enabled ? 'on' : 'off'"
                  :disabled="m.isPrimary"
                  :title="m.isPrimary ? '默认主模型不可停用' : '点击切换启用状态'"
                  @click="toggleModelEnabled(prov.id, m)"
                >
                  <span class="status-dot"></span>
                  <span>{{ m.enabled ? '已启用' : '已停用' }}</span>
                </button>
              </td>
              <td class="cell-nowrap" style="text-align: right;">
                <div class="model-actions">
                  <button
                    v-if="!m.isPrimary"
                    class="btn btn-sm"
                    @click="setAsPrimary(m.fullId)"
                    title="设为全局默认主模型"
                  >
                    <SvgIcon name="zap" :size="12" />
                    <span>设为主模型</span>
                  </button>
                  <button class="btn btn-sm" @click="openEditModel(prov, m)">
                    <SvgIcon name="edit" :size="12" />
                    <span>编辑</span>
                  </button>
                  <button
                    class="btn btn-sm btn-danger"
                    :disabled="m.isPrimary || m.boundAgents?.length > 0"
                    :title="m.isPrimary ? '默认主模型不可删除' : m.boundAgents?.length ? '存在绑定智能体，请先解绑' : '删除模型'"
                    @click="removeModel(prov.id, m)"
                  >
                    <SvgIcon name="trash" :size="12" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Modal 1: Create / Edit Provider -->
    <div v-if="showProviderModal" class="modal-mask" @click.self="showProviderModal = false">
      <div class="modal-box" style="max-width: 640px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="server" :size="17" />
            <span>{{ editingProvider ? `编辑服务商：${editingProvider.id}` : '添加大模型服务商' }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showProviderModal = false"><SvgIcon name="x" :size="14" /></button>
        </div>

        <div v-if="!editingProvider && presets.length" class="preset-block">
          <div class="preset-label">快捷填充主流厂商模板（点击自动填入地址与协议）：</div>
          <div class="preset-chips">
            <button
              v-for="p in presets"
              :key="p.id"
              type="button"
              class="preset-chip"
              :class="{ active: providerForm.id === p.id }"
              @click="applyPreset(p)"
            >
              {{ p.label }}
            </button>
          </div>
        </div>

        <div class="form-grid">
          <div class="form-row-2">
            <div class="field">
              <label>服务商标识 (Provider ID) *</label>
              <input
                v-model="providerForm.id"
                class="input"
                :disabled="Boolean(editingProvider)"
                placeholder="如：deepseek / openai / qwen"
              />
            </div>
            <div class="field">
              <label>接口协议 (API Protocol) *</label>
              <select v-model="providerForm.api" class="select">
                <option v-for="proto in protocols" :key="proto.value" :value="proto.value">
                  {{ proto.label }}
                </option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>接口地址 (Base URL) *</label>
            <input v-model="providerForm.baseUrl" class="input" placeholder="如：https://api.openai.com/v1" />
          </div>

          <div class="field">
            <label>
              API 密钥 (API Key)
              <span v-if="editingProvider && editingProvider.hasApiKey" style="font-weight: 400; color: var(--text-muted);">
                （当前已配置 {{ editingProvider.apiKeyMasked }}，留空则保持不变）
              </span>
            </label>
            <input
              v-model="providerForm.apiKey"
              class="input"
              type="password"
              autocomplete="new-password"
              :placeholder="editingProvider ? '留空保持当前密钥，输入新值则覆盖' : 'sk-xxxxxxxxxxxxxxxx（本地 Ollama 可留空）'"
            />
          </div>

          <div style="display: flex; align-items: center; gap: 18px; flex-wrap: wrap;">
            <label class="check-chip">
              <input type="checkbox" v-model="providerForm.authHeader" />
              <span>启用 Authorization Bearer 请求头</span>
            </label>
            <label v-if="editingProvider && editingProvider.hasApiKey" class="check-chip" style="border-color: rgba(244,63,94,0.35);">
              <input type="checkbox" v-model="providerForm.clearApiKey" />
              <span>清空现有 API Key</span>
            </label>
          </div>

          <div v-if="!editingProvider" class="init-model-box">
            <div style="font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 8px;">
              同时初始化首个模型（可选）
            </div>
            <div class="form-row-2">
              <div class="field">
                <label>模型 ID</label>
                <input v-model="providerForm.initialModelId" class="input" placeholder="如：gpt-4o / deepseek-chat" />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input v-model="providerForm.initialModelName" class="input" placeholder="留空默认同模型 ID" />
              </div>
            </div>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 6px;">
            <button class="btn" @click="showProviderModal = false">取消</button>
            <button class="btn btn-primary" :disabled="submittingProvider" @click="submitProvider">
              <SvgIcon name="save" :size="14" />
              <span>{{ submittingProvider ? '保存中...' : '保存服务商' }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Modal 2: Create / Edit Model -->
    <div v-if="showModelModal" class="modal-mask" @click.self="showModelModal = false">
      <div class="modal-box" style="max-width: 600px;">
        <div class="modal-head">
          <h3 class="modal-title">
            <SvgIcon name="cpu" :size="17" />
            <span>{{ editingModel ? `编辑模型：${modelTargetProvider}/${editingModel.id}` : `为 ${modelTargetProvider} 添加模型` }}</span>
          </h3>
          <button class="btn btn-sm btn-icon" @click="showModelModal = false"><SvgIcon name="x" :size="14" /></button>
        </div>

        <div class="form-grid">
          <div class="form-row-2">
            <div class="field">
              <label>模型 ID *</label>
              <input
                v-model="modelForm.id"
                class="input"
                :disabled="Boolean(editingModel)"
                placeholder="如：deepseek-v4-pro / gpt-4o"
              />
            </div>
            <div class="field">
              <label>显示名称</label>
              <input v-model="modelForm.name" class="input" placeholder="留空默认同模型 ID" />
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>快捷别名 (Alias)</label>
              <input v-model="modelForm.alias" class="input" placeholder="如：ds-pro / minimax" />
            </div>
            <div class="field">
              <label>启用状态</label>
              <select v-model="modelForm.enabled" class="select" :disabled="Boolean(editingModel?.isPrimary)">
                <option :value="true">启用（允许智能体调用）</option>
                <option :value="false">停用（从可选清单隐藏）</option>
              </select>
            </div>
          </div>

          <div class="form-row-2">
            <div class="field">
              <label>上下文窗口 (Context Window)</label>
              <input v-model.number="modelForm.contextWindow" class="input" type="number" min="1024" step="1024" />
              <div class="quick-nums">
                <button type="button" class="mini-num-btn" @click="modelForm.contextWindow = 32768">32K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.contextWindow = 128000">128K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.contextWindow = 204800">200K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.contextWindow = 1048576">1M</button>
              </div>
            </div>
            <div class="field">
              <label>最大输出 Token (Max Tokens)</label>
              <input v-model.number="modelForm.maxTokens" class="input" type="number" min="256" step="1024" />
              <div class="quick-nums">
                <button type="button" class="mini-num-btn" @click="modelForm.maxTokens = 8192">8K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.maxTokens = 16384">16K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.maxTokens = 32768">32K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.maxTokens = 65536">64K</button>
                <button type="button" class="mini-num-btn" @click="modelForm.maxTokens = 131072">128K</button>
              </div>
            </div>
          </div>

          <div class="field">
            <label>模型能力标签</label>
            <div class="check-wrap">
              <label class="check-chip">
                <input type="checkbox" v-model="modelForm.reasoning" />
                <SvgIcon name="sparkles" :size="12" />
                <span>支持深度思考 / 推理 (Reasoning)</span>
              </label>
              <label class="check-chip">
                <input type="checkbox" v-model="modelForm.supportsImage" />
                <SvgIcon name="eye" :size="12" />
                <span>支持图片多模态输入 (Image)</span>
              </label>
            </div>
            <div v-if="modelForm.reasoning && Number(modelForm.maxTokens || 0) <= 16384" class="reasoning-budget-warn">
              <span>推理模型的思考过程与正文/工具调用共享 Max Tokens，当前 ≤ 16K 容易在思考阶段耗尽预算，建议调至 32K–64K 或关闭深度思考。</span>
              <button type="button" class="mini-num-btn reasoning-budget-btn" @click="modelForm.maxTokens = 65536">
                设为 64K
              </button>
            </div>
          </div>

          <div class="field">
            <label>默认思考强度</label>
            <select v-model="modelForm.thinkingDefault" class="select" :disabled="!modelForm.reasoning">
              <option value="">跟随平台默认（不指定）</option>
              <option v-for="lv in thinkingLevels" :key="lv" :value="lv">
                {{ lv }} — {{ thinkingLabel(lv) }}
              </option>
            </select>
            <div class="field-hint">
              {{
                modelForm.reasoning
                  ? '该模型每次对话都按这个档位思考；未指定时取平台默认。会话中不可临时改档。'
                  : '非推理模型只能以 off 运行，此处无需设置。'
              }}
            </div>
          </div>

          <div class="field">
            <label>Token 计费参考（可选，单位：每百万 Token）</label>
            <div class="cost-grid">
              <input v-model="modelForm.costInput" class="input" type="number" step="0.01" min="0" placeholder="输入价格" />
              <input v-model="modelForm.costOutput" class="input" type="number" step="0.01" min="0" placeholder="输出价格" />
              <input v-model="modelForm.costCacheRead" class="input" type="number" step="0.01" min="0" placeholder="缓存读取" />
              <input v-model="modelForm.costCacheWrite" class="input" type="number" step="0.01" min="0" placeholder="缓存写入" />
            </div>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 6px;">
            <button class="btn" @click="showModelModal = false">取消</button>
            <button class="btn btn-primary" :disabled="submittingModel" @click="submitModel">
              <SvgIcon name="save" :size="14" />
              <span>{{ submittingModel ? '保存中...' : '保存模型' }}</span>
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
import { showToast } from '../stores/session';
import SvgIcon from '../components/SvgIcon.vue';

const loading = ref(false);
const savingDefaults = ref(false);
const mode = ref('merge');
const providers = ref<any[]>([]);
const presets = ref<any[]>([]);
const protocols = ref<Array<{ value: string; label: string }>>([]);
const thinkingLevels = ref<string[]>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive']);
const stats = ref({
  providerCount: 0,
  modelCount: 0,
  enabledModelCount: 0,
  reasoningModelCount: 0,
  visionModelCount: 0,
});
const keyword = ref('');

const defaultsForm = ref({
  primary: '',
  fallbacks: [] as string[],
  thinkingDefault: 'low',
  mode: 'merge',
});

const testingMap = ref<Record<string, boolean>>({});
const testResults = ref<Record<string, any>>({});

// Provider Modal state
const showProviderModal = ref(false);
const submittingProvider = ref(false);
const editingProvider = ref<any>(null);
const providerForm = ref({
  id: '',
  baseUrl: '',
  apiKey: '',
  clearApiKey: false,
  api: 'openai-completions',
  authHeader: true,
  initialModelId: '',
  initialModelName: '',
});

// Model Modal state
const showModelModal = ref(false);
const submittingModel = ref(false);
const modelTargetProvider = ref('');
const editingModel = ref<any>(null);
const modelForm = ref({
  id: '',
  name: '',
  alias: '',
  enabled: true,
  reasoning: true,
  thinkingDefault: '',
  supportsImage: false,
  contextWindow: 128000,
  maxTokens: 16384,
  costInput: '',
  costOutput: '',
  costCacheRead: '',
  costCacheWrite: '',
});

const allModelOptions = computed(() => {
  const list: Array<{ fullId: string; name: string }> = [];
  for (const p of providers.value) {
    for (const m of p.models || []) {
      list.push({ fullId: m.fullId, name: m.name || m.id });
    }
  }
  return list;
});

const fallbackCandidates = computed(() =>
  allModelOptions.value.filter((m) => m.fullId !== defaultsForm.value.primary),
);

const filteredProviders = computed(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return providers.value;
  return providers.value.filter((p) => {
    if (String(p.id).toLowerCase().includes(q)) return true;
    if (String(p.baseUrl || '').toLowerCase().includes(q)) return true;
    if (String(p.api || '').toLowerCase().includes(q)) return true;
    return (p.models || []).some(
      (m: any) =>
        String(m.id).toLowerCase().includes(q) ||
        String(m.name || '').toLowerCase().includes(q) ||
        String(m.alias || '').toLowerCase().includes(q),
    );
  });
});

function applyOverview(data: any) {
  if (!data) return;
  mode.value = data.mode || 'merge';
  providers.value = data.providers || [];
  presets.value = data.presets || [];
  protocols.value = data.protocols || [];
  if (Array.isArray(data.thinkingLevels) && data.thinkingLevels.length) {
    thinkingLevels.value = data.thinkingLevels;
  }
  stats.value = data.stats || stats.value;
  defaultsForm.value = {
    primary: data.defaults?.primary || '',
    fallbacks: [...(data.defaults?.fallbacks || [])],
    thinkingDefault: data.defaults?.thinkingDefault || 'low',
    mode: data.mode || 'merge',
  };
}

async function load() {
  loading.value = true;
  try {
    const data = await api.modelsOverview();
    applyOverview(data);
  } catch (err: any) {
    showToast(err?.message || '加载模型配置失败', 'error');
  } finally {
    loading.value = false;
  }
}

function shortModelName(fullId: string) {
  if (!fullId) return '';
  return fullId.includes('/') ? fullId.split('/').slice(1).join('/') : fullId;
}

function thinkingLabel(level: string) {
  const map: Record<string, string> = {
    off: '关闭思考',
    minimal: '极简思考',
    low: '轻量思考',
    medium: '均衡思考',
    high: '深度思考',
    xhigh: '极致思考',
    adaptive: '自适应思考',
  };
  return map[level] || level;
}

/** Compact form used in the capability chip (the full label lives in the tooltip). */
function thinkingShort(level: string) {
  const map: Record<string, string> = {
    off: '思考关闭',
    minimal: '极简',
    low: '轻量思考',
    medium: '均衡思考',
    high: '深度思考',
    xhigh: '极致思考',
    adaptive: '自适应',
  };
  return map[level] || thinkingLabel(level);
}

function formatTokens(n: number) {
  const val = Number(n || 0);
  if (!val) return '-';
  if (val >= 1000000) return `${(val / 1000000).toFixed(val % 1000000 === 0 ? 0 : 1)}M`;
  if (val >= 1000) return `${Math.round(val / 1000)}K`;
  return String(val);
}

function providerAccent(id: string) {
  const key = id.toLowerCase();
  if (key.includes('deepseek')) return 'cyan';
  if (key.includes('minimax')) return '';
  if (key.includes('openai')) return 'green';
  if (key.includes('anthropic')) return 'amber';
  return '';
}

async function saveDefaults() {
  savingDefaults.value = true;
  try {
    const data = await api.updateModelDefaults({
      primary: defaultsForm.value.primary,
      fallbacks: defaultsForm.value.fallbacks.filter((f) => f !== defaultsForm.value.primary),
      thinkingDefault: defaultsForm.value.thinkingDefault,
      mode: defaultsForm.value.mode,
    });
    applyOverview(data);
    showToast('全局默认模型与路由策略已保存', 'success');
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'error');
  } finally {
    savingDefaults.value = false;
  }
}

async function setAsPrimary(fullId: string) {
  defaultsForm.value.primary = fullId;
  defaultsForm.value.fallbacks = defaultsForm.value.fallbacks.filter((f) => f !== fullId);
  await saveDefaults();
}

function openCreateProvider() {
  editingProvider.value = null;
  providerForm.value = {
    id: '',
    baseUrl: '',
    apiKey: '',
    clearApiKey: false,
    api: 'openai-completions',
    authHeader: true,
    initialModelId: '',
    initialModelName: '',
  };
  showProviderModal.value = true;
}

function applyPreset(preset: any) {
  providerForm.value.id = preset.id;
  providerForm.value.baseUrl = preset.baseUrl;
  providerForm.value.api = preset.api;
  providerForm.value.authHeader = preset.authHeader;
  if (!providerForm.value.initialModelId) {
    providerForm.value.initialModelId = preset.sampleModelId || '';
    providerForm.value.initialModelName = preset.sampleModelName || '';
  }
}

function openEditProvider(prov: any) {
  editingProvider.value = prov;
  providerForm.value = {
    id: prov.id,
    baseUrl: prov.baseUrl || '',
    apiKey: '',
    clearApiKey: false,
    api: prov.api || 'openai-completions',
    authHeader: prov.authHeader !== false,
    initialModelId: '',
    initialModelName: '',
  };
  showProviderModal.value = true;
}

async function submitProvider() {
  submittingProvider.value = true;
  try {
    if (editingProvider.value) {
      const data = await api.updateModelProvider(editingProvider.value.id, {
        baseUrl: providerForm.value.baseUrl,
        api: providerForm.value.api,
        authHeader: providerForm.value.authHeader,
        apiKey: providerForm.value.apiKey,
        clearApiKey: providerForm.value.clearApiKey,
      });
      applyOverview(data);
      showToast(`服务商 ${editingProvider.value.id} 配置已更新`, 'success');
    } else {
      const models: any[] = [];
      if (providerForm.value.initialModelId.trim()) {
        models.push({
          id: providerForm.value.initialModelId.trim(),
          name: providerForm.value.initialModelName.trim() || providerForm.value.initialModelId.trim(),
          reasoning: true,
          input: ['text'],
          contextWindow: 128000,
          maxTokens: 16384,
          enabled: true,
        });
      }
      const data = await api.createModelProvider({
        id: providerForm.value.id,
        baseUrl: providerForm.value.baseUrl,
        apiKey: providerForm.value.apiKey,
        api: providerForm.value.api,
        authHeader: providerForm.value.authHeader,
        models,
      });
      applyOverview(data);
      showToast(`已成功添加服务商 ${providerForm.value.id}`, 'success');
    }
    showProviderModal.value = false;
  } catch (err: any) {
    showToast(err?.message || '保存服务商失败', 'error');
  } finally {
    submittingProvider.value = false;
  }
}

async function removeProvider(prov: any) {
  if (!confirm(`确定删除服务商「${prov.id}」及其下属的 ${prov.models?.length || 0} 个模型？`)) return;
  try {
    const data = await api.deleteModelProvider(prov.id);
    applyOverview(data);
    delete testResults.value[prov.id];
    showToast(`已删除服务商 ${prov.id}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '删除失败', 'error');
  }
}

async function testProvider(prov: any) {
  testingMap.value[prov.id] = true;
  try {
    const res = await api.testModelProvider(prov.id, prov.models?.[0]?.id);
    testResults.value[prov.id] = res;
    showToast(
      res.ok ? `${prov.id} 连通成功 (${res.latencyMs}ms)` : `${prov.id} 连通失败：${res.message}`,
      res.ok ? 'success' : 'error',
    );
  } catch (err: any) {
    showToast(err?.message || '连通性测试失败', 'error');
  } finally {
    testingMap.value[prov.id] = false;
  }
}

function openCreateModel(prov: any, presetModelId = '') {
  modelTargetProvider.value = prov.id;
  editingModel.value = null;
  modelForm.value = {
    id: presetModelId,
    name: presetModelId,
    alias: presetModelId,
    enabled: true,
    reasoning: true,
    thinkingDefault: '',
    supportsImage: false,
    contextWindow: 128000,
    maxTokens: 16384,
    costInput: '',
    costOutput: '',
    costCacheRead: '',
    costCacheWrite: '',
  };
  showModelModal.value = true;
}

function openEditModel(prov: any, m: any) {
  modelTargetProvider.value = prov.id;
  editingModel.value = m;
  modelForm.value = {
    id: m.id,
    name: m.name || m.id,
    alias: m.alias || '',
    enabled: Boolean(m.enabled),
    reasoning: Boolean(m.reasoning),
    thinkingDefault: m.thinkingDefault || '',
    supportsImage: Array.isArray(m.input) && m.input.includes('image'),
    contextWindow: Number(m.contextWindow || 128000),
    maxTokens: Number(m.maxTokens || 16384),
    costInput: m.cost?.input ?? '',
    costOutput: m.cost?.output ?? '',
    costCacheRead: m.cost?.cacheRead ?? '',
    costCacheWrite: m.cost?.cacheWrite ?? '',
  };
  showModelModal.value = true;
}

function buildCostPayload() {
  const cost: Record<string, number> = {};
  const pairs: Array<[string, any]> = [
    ['input', modelForm.value.costInput],
    ['output', modelForm.value.costOutput],
    ['cacheRead', modelForm.value.costCacheRead],
    ['cacheWrite', modelForm.value.costCacheWrite],
  ];
  for (const [k, v] of pairs) {
    if (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v))) {
      cost[k] = Number(v);
    }
  }
  return Object.keys(cost).length > 0 ? cost : undefined;
}

async function submitModel() {
  submittingModel.value = true;
  const payload = {
    id: modelForm.value.id.trim(),
    name: modelForm.value.name.trim() || modelForm.value.id.trim(),
    alias: modelForm.value.alias.trim(),
    enabled: modelForm.value.enabled,
    reasoning: modelForm.value.reasoning,
    thinkingDefault: modelForm.value.reasoning ? modelForm.value.thinkingDefault || '' : '',
    input: modelForm.value.supportsImage ? ['text', 'image'] : ['text'],
    contextWindow: Number(modelForm.value.contextWindow) || 128000,
    maxTokens: Number(modelForm.value.maxTokens) || 16384,
    cost: buildCostPayload(),
  };

  try {
    if (editingModel.value) {
      const data = await api.updateModelItem(modelTargetProvider.value, editingModel.value.id, payload);
      applyOverview(data);
      showToast(`模型 ${payload.id} 已更新`, 'success');
    } else {
      const data = await api.createModelItem(modelTargetProvider.value, payload);
      applyOverview(data);
      showToast(`已添加模型 ${modelTargetProvider.value}/${payload.id}`, 'success');
    }
    showModelModal.value = false;
  } catch (err: any) {
    showToast(err?.message || '保存模型失败', 'error');
  } finally {
    submittingModel.value = false;
  }
}

async function toggleModelEnabled(providerId: string, m: any) {
  try {
    const data = await api.updateModelItem(providerId, m.id, { enabled: !m.enabled });
    applyOverview(data);
    showToast(`${m.fullId} 已${!m.enabled ? '启用' : '停用'}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '状态切换失败', 'error');
  }
}

async function removeModel(providerId: string, m: any) {
  if (!confirm(`确定删除模型「${m.fullId}」？`)) return;
  try {
    const data = await api.deleteModelItem(providerId, m.id);
    applyOverview(data);
    showToast(`已删除模型 ${m.fullId}`, 'success');
  } catch (err: any) {
    showToast(err?.message || '删除模型失败', 'error');
  }
}

onMounted(() => {
  void load();
});
</script>

<style scoped>
.models-page { display: flex; flex-direction: column; gap: 16px; }
.top-bar, .toolbar-row { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
.kpi-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; }
.kpi-mini { padding: 16px 18px; }
.kpi-mini-head { display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; font-weight: 600; color: var(--text-secondary); }
.kpi-mini-val { font-size: 26px; font-weight: 800; margin: 8px 0 4px; letter-spacing: -0.02em; }
.kpi-mini-val.mono-val { font-size: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kpi-mini-slash { font-size: 15px; color: var(--text-muted); font-weight: 600; }
.kpi-mini-sub { font-size: 11.5px; color: var(--text-muted); }

.sec-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.sec-title { display: inline-flex; align-items: center; gap: 8px; }
.sec-head h3 { margin: 0; font-size: 15px; }
.routing-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }

.provider-card { padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
.provider-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; flex-wrap: wrap; }
.provider-meta { display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1; }
.provider-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 5px; }
.provider-id { font-size: 16px; font-weight: 800; letter-spacing: 0.01em; }
.provider-url { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); word-break: break-all; }
.provider-actions { display: flex; gap: 6px; flex-wrap: wrap; }

.probe-banner {
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.probe-banner.ok { background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.34); color: #34d399; }
.probe-banner.fail { background: rgba(244, 63, 94, 0.12); border: 1px solid rgba(244, 63, 94, 0.34); color: #fb7185; }
.probe-main { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.probe-discovered { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--text-secondary); font-size: 12px; }
.mini-discover-chip {
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--text-primary);
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11.5px;
  cursor: pointer;
}
.mini-discover-chip:hover { background: var(--bg-hover); }

.models-table { min-width: 760px; }
.cell-nowrap { white-space: nowrap; }
.model-id-cell { min-width: 190px; }
.model-caps-cell { min-width: 112px; }
.chip-group { display: flex; flex-wrap: wrap; gap: 4px; }
.model-actions { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; white-space: nowrap; }
.model-name-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 3px; }
.model-sub-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11.5px; color: var(--text-muted); }
.alias-tag { color: var(--text-secondary); }

.status-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  color: var(--text-secondary);
}
.status-toggle:disabled { opacity: 0.7; cursor: not-allowed; }
.status-toggle.on { border-color: rgba(16, 185, 129, 0.36); color: #34d399; background: rgba(16, 185, 129, 0.12); }
.status-toggle.off { border-color: rgba(148, 163, 184, 0.28); color: var(--text-muted); }
.status-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; flex-shrink: 0; }

.empty-state { text-align: center; padding: 38px 20px; }
.empty-cell { text-align: center; padding: 26px 14px; color: var(--text-muted); font-size: 12.5px; }

.preset-block { margin-bottom: 14px; padding: 12px; border-radius: 12px; background: var(--bg-elevated); border: 1px solid var(--border-subtle); }
.preset-label { font-size: 12px; font-weight: 600; color: var(--text-secondary); margin-bottom: 8px; }
.preset-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.preset-chip {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}
.preset-chip:hover { border-color: var(--border-strong); color: var(--text-primary); }
.preset-chip.active { background: var(--brand-grad); border-color: transparent; color: #fff; }

.init-model-box { padding: 12px; border-radius: 12px; background: var(--bg-elevated); border: 1px dashed var(--border-subtle); }
.check-wrap { display: flex; flex-wrap: wrap; gap: 8px; }
.check-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  cursor: pointer;
}
.quick-nums { display: flex; gap: 5px; margin-top: 6px; }
.mini-num-btn {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.mini-num-btn:hover { border-color: var(--border-strong); color: var(--text-primary); }
.reasoning-budget-warn {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(245, 158, 11, 0.35);
  background: rgba(245, 158, 11, 0.1);
  color: #f59e0b;
  font-size: 12px;
  line-height: 1.5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.reasoning-budget-btn {
  flex-shrink: 0;
  border-color: rgba(245, 158, 11, 0.45);
  color: #f59e0b;
}
.cost-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
@media (max-width: 640px) { .cost-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
