<template>
  <div class="qgate-card">
    <div class="qgate-head">
      <div class="qgate-title-wrap">
        <span class="qgate-badge-icon" :class="overallClass">
          <SvgIcon :name="validation?.ok ? 'shield-check' : 'shield-alert'" :size="18" />
        </span>
        <div>
          <div class="qgate-title">{{ isDashboard ? '可视化大屏 DataV 静态规范门禁' : '自动化工程质量门禁体检' }}</div>
          <div class="qgate-sub">
            {{ validation ? (validation.ok ? '全部静态结构与产物规范校验通过，可安全发布' : `检测到 ${errorCount} 项阻断问题、${warningCount} 项规范提醒`) : '等待加载校验报告' }}
          </div>
        </div>
      </div>
      <div class="qgate-score-wrap">
        <span class="badge" :class="validation?.ok ? 'badge-green' : 'badge-rose'">
          {{ validation?.ok ? `PASSED · ${passCount}/${checkItems.length}` : `NEEDS FIX · ${passCount}/${checkItems.length}` }}
        </span>
        <span class="badge badge-cyan" title="重建或版本迭代时自动保留项目 data/ 持久化数据目录">
          <SvgIcon name="database" :size="12" />
          <span>data/ 持久化保护</span>
        </span>
      </div>
    </div>

    <div v-if="validation" class="check-grid">
      <div
        v-for="item in checkItems"
        :key="item.key"
        class="check-item"
        :class="item.state"
      >
        <SvgIcon
          :name="item.state === 'pass' ? 'check-circle' : item.state === 'warn' ? 'alert-triangle' : 'x-circle'"
          :size="15"
        />
        <div class="check-copy">
          <div class="check-name">{{ item.label }}</div>
          <div class="check-desc">{{ item.desc }}</div>
        </div>
      </div>
    </div>

    <div v-if="validation && (validation.errors?.length || validation.warnings?.length)" class="issue-list">
      <div v-for="(err, idx) in validation.errors || []" :key="`e-${idx}`" class="issue-row error">
        <SvgIcon name="x-circle" :size="14" />
        <div>
          <strong>[{{ err.code }}]</strong> {{ err.message }}
          <span v-if="err.file" class="issue-file">({{ err.file }})</span>
        </div>
      </div>
      <div v-for="(warn, idx) in validation.warnings || []" :key="`w-${idx}`" class="issue-row warn">
        <SvgIcon name="alert-triangle" :size="14" />
        <div>
          <strong>[{{ warn.code }}]</strong> {{ warn.message }}
          <span v-if="warn.file" class="issue-file">({{ warn.file }})</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import SvgIcon from './SvgIcon.vue';

const props = defineProps<{
  validation: any;
}>();

interface CheckView {
  key: string;
  label: string;
  desc: string;
  state: 'pass' | 'warn' | 'fail';
}

const isDashboard = computed(() => props.validation?.kind === 'dashboard' || Boolean(props.validation?.dashboard_checks));

const checkItems = computed<CheckView[]>(() => {
  const dc = props.validation?.dashboard_checks;
  if (dc) {
    const charts = Array.isArray(dc.detected_chart_types) ? dc.detected_chart_types : [];
    return [
      {
        key: 'vite_uses_relative_base',
        label: '大屏相对基址配置',
        desc: dc.vite_uses_relative_base ? 'vite.config.js 已配置 base: "./"' : '缺少相对路径 base 配置',
        state: dc.vite_uses_relative_base ? 'pass' : 'fail',
      },
      {
        key: 'dist_uses_relative_assets',
        label: '构建产物路径安全',
        desc: dc.dist_uses_relative_assets ? 'dist/index.html 静态资源路径规范' : 'dist 存在根路径资源引用',
        state: dc.dist_uses_relative_assets ? 'pass' : 'fail',
      },
      {
        key: 'echarts_integrated',
        label: 'Apache ECharts 引擎接入',
        desc: dc.echarts_integrated ? '已集成 ECharts 与 DataV 图表组件' : '未检测到 ECharts 依赖或调用',
        state: dc.echarts_integrated ? 'pass' : 'fail',
      },
      {
        key: 'min_charts_present',
        label: '多图表可视化丰富度',
        desc: dc.min_charts_present
          ? `已识别 ${charts.length} 类组件：${charts.slice(0, 5).join(' / ')}`
          : '大屏至少需包含 2 种以上可视化组件',
        state: dc.min_charts_present ? 'pass' : 'fail',
      },
      {
        key: 'responsive_viewport',
        label: '多屏视口自适应适配',
        desc: dc.responsive_viewport ? '已接入 ScreenShell / ResizeObserver' : '缺少大屏自适应缩放与监听',
        state: dc.responsive_viewport ? 'pass' : 'fail',
      },
      {
        key: 'no_external_cdn',
        label: '零外部 CDN 离线安全',
        desc: dc.no_external_cdn ? '全部依赖本地打包，支持内网展示' : '检测到外部 http/https CDN 引用',
        state: dc.no_external_cdn ? 'pass' : 'fail',
      },
      {
        key: 'dataset_ready',
        label: '业务数据集完整性',
        desc: dc.dataset_ready ? 'dataset.json 有效且无占位符残留' : '缺少有效数据集或存在占位文本',
        state: dc.dataset_ready ? 'pass' : 'warn',
      },
      {
        key: 'server_entry_valid',
        label: '网关托管与接口规范',
        desc: dc.server_entry_valid ? '无独立端口监听与裸 /api 路径' : '后端入口或接口路径不符合规范',
        state: dc.server_entry_valid ? 'pass' : 'fail',
      },
    ];
  }

  const c = props.validation?.checks;
  if (!c) return [];
  const apiEnabled = Boolean(c.custom_api_enabled);
  return [
    {
      key: 'vite_config_exists',
      label: 'Vite 构建配置就绪',
      desc: c.vite_config_exists ? '已检测 vite.config 配置' : '缺少 vite.config 文件',
      state: c.vite_config_exists ? 'pass' : 'warn',
    },
    {
      key: 'vite_uses_relative_base',
      label: '相对路径资源基址',
      desc: c.vite_uses_relative_base ? 'base: "./" 适配多端挂载' : '建议使用相对 base',
      state: c.vite_uses_relative_base ? 'pass' : 'fail',
    },
    {
      key: 'dist_uses_relative_assets',
      label: 'dist 产物路径校验',
      desc: c.dist_uses_relative_assets ? '构建产物无绝对路径泄漏' : 'dist/index.html 含绝对路径或未构建',
      state: c.dist_uses_relative_assets ? 'pass' : 'warn',
    },
    {
      key: 'frontend_uses_project_api_prefix',
      label: '网关前缀规范调用',
      desc: !apiEnabled
        ? '纯静态前端作品（无需后端）'
        : c.frontend_uses_project_api_prefix
          ? '前端正确调用隔离 API 前缀'
          : '前端未使用项目 API 前缀',
      state: !apiEnabled || c.frontend_uses_project_api_prefix ? 'pass' : 'warn',
    },
    {
      key: 'server_entry_exists',
      label: '后端服务入口存在',
      desc: !apiEnabled
        ? '未启用独立后端 API'
        : c.server_entry_exists
          ? 'server/index.mjs 已就绪'
          : '缺少 server/index.mjs',
      state: !apiEnabled || c.server_entry_exists ? 'pass' : 'fail',
    },
    {
      key: 'server_entry_exports_handle',
      label: '标准 handle 函数导出',
      desc: !apiEnabled
        ? '未启用独立后端 API'
        : c.server_entry_exports_handle
          ? '已导出 async function handle()'
          : '未检测到 handle 导出',
      state: !apiEnabled || c.server_entry_exports_handle ? 'pass' : 'fail',
    },
    {
      key: 'server_entry_uses_express_wrapper',
      label: '零端口冲突无服务器路由',
      desc: !apiEnabled
        ? '无需独立端口监听'
        : !c.server_entry_uses_express_wrapper
          ? '无独立 listen，由网关托管'
          : '检测到 Express 包装，建议改用纯 handle',
      state: !apiEnabled || !c.server_entry_uses_express_wrapper ? 'pass' : 'warn',
    },
    {
      key: 'server_entry_uses_gateway_prefixed_routes',
      label: '路由剥离规范检测',
      desc: !apiEnabled
        ? '无需 API 路由映射'
        : !c.server_entry_uses_gateway_prefixed_routes
          ? '后端路由已使用相对路径'
          : '后端重复拼接了网关前缀',
      state: !apiEnabled || !c.server_entry_uses_gateway_prefixed_routes ? 'pass' : 'fail',
    },
  ];
});

const passCount = computed(() => checkItems.value.filter((i) => i.state === 'pass').length);
const errorCount = computed(() => props.validation?.errors?.length || 0);
const warningCount = computed(() => props.validation?.warnings?.length || 0);
const overallClass = computed(() => (props.validation?.ok ? 'ok' : 'bad'));
</script>

<style scoped>
.qgate-card {
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  padding: 16px;
  background: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.qgate-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.qgate-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
}
.qgate-badge-icon {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: grid;
  place-items: center;
}
.qgate-badge-icon.ok {
  background: rgba(16, 185, 129, 0.16);
  color: #34d399;
}
.qgate-badge-icon.bad {
  background: rgba(244, 63, 94, 0.16);
  color: #fb7185;
}
.qgate-title {
  font-size: 14px;
  font-weight: 700;
}
.qgate-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}
.qgate-score-wrap {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.check-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.check-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.check-item.pass {
  color: #34d399;
}
.check-item.warn {
  color: #fbbf24;
  border-color: rgba(245, 158, 11, 0.35);
}
.check-item.fail {
  color: #fb7185;
  border-color: rgba(244, 63, 94, 0.4);
}
.check-copy {
  min-width: 0;
}
.check-name {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
}
.check-desc {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}
.issue-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.issue-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  padding: 8px 10px;
  border-radius: 9px;
}
.issue-row.error {
  background: rgba(244, 63, 94, 0.12);
  color: #fda4af;
}
.issue-row.warn {
  background: rgba(245, 158, 11, 0.12);
  color: #fcd34d;
}
.issue-file {
  opacity: 0.8;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
@media (max-width: 720px) {
  .check-grid {
    grid-template-columns: 1fr;
  }
}
</style>
