<template>
  <div class="qr-card" :class="{ compact }">
    <div class="qr-frame" :style="{ width: `${size + 24}px`, height: `${size + 24}px` }">
      <div v-if="svgHtml" class="qr-svg-box" :style="{ width: `${size}px`, height: `${size}px` }" v-html="svgHtml"></div>
      <div v-else class="qr-placeholder" :style="{ width: `${size}px`, height: `${size}px` }">
        <SvgIcon name="qr-code" :size="36" />
      </div>
    </div>
    <div v-if="caption" class="qr-caption">{{ caption }}</div>
    <div v-if="showUrl" class="qr-url-row">
      <code class="qr-url-text" :title="url">{{ url }}</code>
      <button class="btn btn-sm" type="button" @click="copyUrl">
        <SvgIcon name="copy" :size="13" />
        <span>复制</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import QRCode from 'qrcode';
import SvgIcon from './SvgIcon.vue';
import { showToast } from '../stores/session';

const props = withDefaults(
  defineProps<{
    url: string;
    size?: number;
    caption?: string;
    showUrl?: boolean;
    compact?: boolean;
  }>(),
  {
    size: 200,
    caption: '',
    showUrl: true,
    compact: false,
  },
);

const svgHtml = ref('');

async function renderQr(targetUrl: string) {
  if (!targetUrl) {
    svgHtml.value = '';
    return;
  }
  try {
    svgHtml.value = await QRCode.toString(targetUrl, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
  } catch {
    svgHtml.value = '';
  }
}

watch(
  () => props.url,
  (val) => {
    renderQr(val);
  },
  { immediate: true },
);

async function copyUrl() {
  try {
    await navigator.clipboard.writeText(props.url);
    showToast('已复制完整访问地址', 'success');
  } catch {
    showToast('复制失败，请手动复制', 'error');
  }
}
</script>

<style scoped>
.qr-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.qr-frame {
  display: grid;
  place-items: center;
  background: #ffffff;
  border-radius: 18px;
  padding: 12px;
  box-shadow: 0 18px 40px rgba(2, 6, 23, 0.35), 0 0 0 1px rgba(148, 163, 184, 0.2);
}
.qr-svg-box {
  display: flex;
  align-items: center;
  justify-content: center;
}
.qr-svg-box :deep(svg) {
  width: 100%;
  height: 100%;
  display: block;
}
.qr-placeholder {
  display: grid;
  place-items: center;
  color: #64748b;
}
.qr-caption {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  text-align: center;
}
.qr-url-row {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 5px 8px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.qr-url-text {
  font-size: 11px;
  color: var(--text-muted);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qr-card.compact .qr-frame {
  border-radius: 14px;
  padding: 8px;
}
</style>
