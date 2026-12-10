<template>
  <Teleport to="body">
    <Transition name="dispatch-fade">
      <div v-if="show" class="dispatch-mask" role="status" aria-live="polite" aria-busy="true">
        <div class="dispatch-box">
          <div class="dispatch-spinner" aria-hidden="true">
            <span class="ring"></span>
            <span class="core"></span>
          </div>
          <div class="dispatch-title">{{ title }}</div>
          <div class="dispatch-desc">{{ description }}</div>
          <div class="dispatch-track" aria-hidden="true"><span class="dispatch-bar"></span></div>
          <div v-if="tip" class="dispatch-tip">{{ tip }}</div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    show: boolean;
    title?: string;
    description?: string;
    tip?: string;
  }>(),
  {
    title: '正在提交任务',
    description: '服务端正在创建作品与会话，完成后会自动跳转到 AI 智造工坊并接管该会话。',
    tip: '请保持页面打开，不要重复提交。',
  },
);
</script>

<style scoped>
.dispatch-mask {
  position: fixed;
  inset: 0;
  z-index: 4200;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(2, 6, 23, 0.56);
  backdrop-filter: blur(6px);
}
.dispatch-box {
  width: min(420px, 100%);
  padding: 26px 26px 22px;
  border-radius: 16px;
  background: var(--bg-surface-solid);
  border: 1px solid var(--border-strong);
  box-shadow: 0 24px 70px rgba(2, 6, 23, 0.55);
  text-align: center;
}
.dispatch-spinner {
  position: relative;
  width: 46px;
  height: 46px;
  margin: 0 auto 16px;
}
.dispatch-spinner .ring {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 3px solid var(--border-subtle);
  border-top-color: var(--brand, #6366f1);
  animation: dispatch-spin 0.9s linear infinite;
}
.dispatch-spinner .core {
  position: absolute;
  inset: 14px;
  border-radius: 50%;
  background: var(--brand-grad);
  opacity: 0.85;
  animation: dispatch-pulse 1.6s ease-in-out infinite;
}
@keyframes dispatch-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes dispatch-pulse {
  0%, 100% {
    transform: scale(0.82);
    opacity: 0.55;
  }
  50% {
    transform: scale(1);
    opacity: 0.95;
  }
}
.dispatch-title {
  font-size: 15px;
  font-weight: 800;
  margin-bottom: 8px;
  color: var(--text-primary);
}
.dispatch-desc {
  font-size: 12.8px;
  line-height: 1.65;
  color: var(--text-secondary);
}
.dispatch-track {
  height: 4px;
  margin: 18px 0 12px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.dispatch-bar {
  display: block;
  width: 40%;
  height: 100%;
  border-radius: 999px;
  background: var(--brand-grad);
  animation: dispatch-slide 1.15s ease-in-out infinite;
}
@keyframes dispatch-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(250%);
  }
}
.dispatch-tip {
  font-size: 11.5px;
  color: var(--text-muted);
}
.dispatch-fade-enter-active,
.dispatch-fade-leave-active {
  transition: opacity 0.18s ease;
}
.dispatch-fade-enter-from,
.dispatch-fade-leave-to {
  opacity: 0;
}
</style>
