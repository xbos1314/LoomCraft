<template>
  <div class="auth-split">
    <!-- Left Architectural Brand Canvas -->
    <aside class="auth-visual mesh-bg">
      <!-- Subtle Swiss-style woven hairline artwork harmonized with platform indigo/cyan tokens -->
      <svg class="loom-art" viewBox="0 0 720 900" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="loomWarpStroke" x1="200" y1="330" x2="520" y2="490" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#818CF8" stop-opacity="0.42" />
            <stop offset="100%" stop-color="#6366F1" stop-opacity="0.16" />
          </linearGradient>
          <linearGradient id="loomWeftStroke" x1="200" y1="330" x2="520" y2="490" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.38" />
            <stop offset="100%" stop-color="#06B6D4" stop-opacity="0.14" />
          </linearGradient>
          <radialGradient id="artFade" cx="50%" cy="46%" r="54%">
            <stop offset="0%" stop-color="#6366F1" stop-opacity="0.14" />
            <stop offset="60%" stop-color="#06B6D4" stop-opacity="0.05" />
            <stop offset="100%" stop-color="#06B6D4" stop-opacity="0" />
          </radialGradient>
        </defs>
        <!-- Precision architectural grid -->
        <g stroke="currentColor" stroke-opacity="0.06" stroke-width="1">
          <line x1="120" y1="0" x2="120" y2="900" />
          <line x1="240" y1="0" x2="240" y2="900" />
          <line x1="360" y1="0" x2="360" y2="900" />
          <line x1="480" y1="0" x2="480" y2="900" />
          <line x1="600" y1="0" x2="600" y2="900" />
          <line x1="0" y1="150" x2="720" y2="150" />
          <line x1="0" y1="300" x2="720" y2="300" />
          <line x1="0" y1="450" x2="720" y2="450" />
          <line x1="0" y1="600" x2="720" y2="600" />
          <line x1="0" y1="750" x2="720" y2="750" />
        </g>
        <!-- Interwoven geometric rings & diagonal warp/weft axes -->
        <g stroke="currentColor" stroke-opacity="0.12" stroke-width="1">
          <circle cx="360" cy="410" r="140" />
          <circle cx="360" cy="410" r="220" stroke-dasharray="3 6" />
          <circle cx="360" cy="410" r="300" stroke-opacity="0.07" />
        </g>
        <g transform="rotate(-45 360 410)" stroke="url(#loomWarpStroke)" stroke-width="1.4">
          <rect x="200" y="330" width="320" height="160" rx="80" />
        </g>
        <g transform="rotate(45 360 410)" stroke="url(#loomWeftStroke)" stroke-width="1.4">
          <rect x="200" y="330" width="320" height="160" rx="80" />
        </g>
        <!-- Crisp coordinate crosshairs -->
        <g stroke="#818CF8" stroke-opacity="0.45" stroke-width="1">
          <line x1="360" y1="296" x2="360" y2="310" />
          <line x1="353" y1="303" x2="367" y2="303" />
          <line x1="360" y1="510" x2="360" y2="524" />
          <line x1="353" y1="517" x2="367" y2="517" />
          <line x1="246" y1="410" x2="260" y2="410" />
          <line x1="253" y1="403" x2="253" y2="417" />
          <line x1="460" y1="410" x2="474" y2="410" />
          <line x1="467" y1="403" x2="467" y2="417" />
        </g>
        <circle cx="360" cy="410" r="185" fill="url(#artFade)" />
      </svg>

      <div class="visual-top">
        <div class="brand-lockup">
          <BrandLogo :size="32" />
          <span class="brand-title">织机智造</span>
          <span class="brand-divider">/</span>
          <span class="brand-en">LoomCraft</span>
        </div>
      </div>

      <div class="visual-bottom">
        <h1 class="editorial-title">
          经纬有序，<br />
          让团队智造即刻成型。
        </h1>
        <p class="editorial-desc">
          面向研发与创作团队的 AI 智能体工作台。将模型路由、应用沙箱构建、文档交付与企业级权限治理收敛于同一套安静高效的工程界面。
        </p>

        <div class="spec-row">
          <div class="spec-item">
            <span class="spec-index">01</span>
            <span class="spec-name">智能体与模型编排</span>
          </div>
          <div class="spec-item">
            <span class="spec-index">02</span>
            <span class="spec-name">小程序与小游戏沙箱</span>
          </div>
          <div class="spec-item">
            <span class="spec-index">03</span>
            <span class="spec-name">知识库与云文件交付</span>
          </div>
        </div>
      </div>
    </aside>

    <!-- Right Minimal Form Surface -->
    <main class="auth-pane">
      <div class="pane-top">
        <div class="mobile-brand">
          <BrandLogo :size="30" />
          <span>织机智造</span>
        </div>
        <button class="theme-switch" type="button" @click="toggleTheme">
          <SvgIcon :name="sessionStore.theme === 'dark' ? 'sun' : 'moon'" :size="14" />
          <span>{{ sessionStore.theme === 'dark' ? '浅色' : '深色' }}</span>
        </button>
      </div>

      <div class="form-center">
        <div class="form-shell">
          <div class="form-header">
            <h2>登录控制台</h2>
            <p>输入您的账号与密码以进入工作台</p>
          </div>

          <form class="auth-form" novalidate @submit.prevent="handleSubmit">
            <div class="form-field">
              <label for="login-username">账号</label>
              <input
                id="login-username"
                v-model="username"
                class="auth-input"
                type="text"
                placeholder="用户名或手机号"
                autocomplete="username"
                autofocus
              />
            </div>

            <div class="form-field">
              <label for="login-password">密码</label>
              <div class="pwd-wrap">
                <input
                  id="login-password"
                  v-model="password"
                  class="auth-input pwd-input"
                  :type="showPassword ? 'text' : 'password'"
                  placeholder="输入密码"
                  autocomplete="current-password"
                />
                <button
                  type="button"
                  class="pwd-btn"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  @click="showPassword = !showPassword"
                >
                  {{ showPassword ? '隐藏' : '显示' }}
                </button>
              </div>
            </div>

            <div v-if="plaintextBlocked" class="auth-error">
              <SvgIcon name="x-circle" :size="14" />
              <span>{{ PLAINTEXT_BLOCKED_MESSAGE }}</span>
            </div>

            <div v-if="errorMsg" class="auth-error">
              <SvgIcon name="x-circle" :size="14" />
              <span>{{ errorMsg }}</span>
            </div>

            <button class="auth-submit" type="submit" :disabled="submitting || plaintextBlocked">
              {{ submitting ? '正在验证...' : '登录' }}
            </button>
          </form>
        </div>
      </div>

      <footer class="pane-foot">
        <span>平台统一认证</span>
        <span class="foot-dot"></span>
        <span>LoomCraft Workspace</span>
      </footer>
    </main>

    <Teleport to="body">
      <div v-if="captchaOpen" class="captcha-overlay" @click.self="closeCaptcha">
        <div class="captcha-modal" role="dialog" aria-modal="true" aria-labelledby="captcha-title">
          <div class="captcha-head">
            <div>
              <h3 id="captcha-title">安全验证</h3>
              <p>拖动拼图块或下方滑块，把它移入缺口后自动验证</p>
            </div>
            <button type="button" class="captcha-close" aria-label="关闭" @click="closeCaptcha">
              <SvgIcon name="x" :size="14" />
            </button>
          </div>

          <SliderCaptcha :key="captchaKey" @change="onSliderChange" />

          <p v-if="dialogError" class="captcha-modal-error">{{ dialogError }}</p>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { appendAuthTokenToUrl, applyTheme, loginWithPassword, sessionStore, showToast } from '../stores/session';
import { api } from '../api/client';
import { encryptCredentials, isCredentialEncryptionAvailable, refreshCredentialKeys } from '../api/credential';
import BrandLogo from '../components/BrandLogo.vue';
import SvgIcon from '../components/SvgIcon.vue';
import SliderCaptcha from '../components/SliderCaptcha.vue';

const emit = defineEmits<{ (e: 'logged-in'): void }>();

const username = ref('');
const password = ref('');
const showPassword = ref(false);
const submitting = ref(false);
const errorMsg = ref('');

const captchaMode = ref<'off' | 'slider'>('off');
const captchaOpen = ref(false);
/** Bumped on every open so the puzzle remounts and fetches a new challenge. */
const captchaKey = ref(0);
const dialogError = ref('');

/**
 * Credential envelope state.
 *
 * `encryptionAvailable` is a browser fact (secure context + Web Crypto);
 * `encryptionRequired` is a server policy. Both matter: a page that cannot
 * encrypt must not submit plaintext to a server that refuses it, and it must
 * say why instead of failing on submit.
 */
const encryptionAvailable = ref(isCredentialEncryptionAvailable());
const encryptionRequired = ref(false);
const plaintextBlocked = computed(() => encryptionRequired.value && !encryptionAvailable.value);

function toggleTheme() {
  applyTheme(sessionStore.theme === 'dark' ? 'light' : 'dark');
}

onMounted(async () => {
  try {
    const config = await api.captchaConfig();
    captchaMode.value = config?.mode === 'slider' ? 'slider' : 'off';
    encryptionRequired.value = config?.credential_encryption === 'required';
  } catch {
    // Config is advisory: if it cannot be read, keep the password-only form and
    // let the server reject the request if it actually requires a challenge.
    captchaMode.value = 'off';
  }
});

/** Open the puzzle with a freshly issued challenge. */
function openCaptcha(message = '') {
  dialogError.value = message;
  captchaKey.value += 1;
  captchaOpen.value = true;
}

function closeCaptcha() {
  captchaOpen.value = false;
  dialogError.value = '';
}

/**
 * The puzzle emits a signed solution as soon as the slider is released, so a
 * finished drag continues straight into the login request — no second click.
 */
function onSliderChange(payload: string) {
  if (!payload) return;
  captchaOpen.value = false;
  void submitLogin(payload);
}

async function handleSubmit() {
  errorMsg.value = '';
  if (plaintextBlocked.value) {
    errorMsg.value = PLAINTEXT_BLOCKED_MESSAGE;
    return;
  }
  const trimmedUser = username.value.trim();
  if (!trimmedUser) {
    errorMsg.value = '请输入用户名或手机号';
    return;
  }
  if (!password.value) {
    errorMsg.value = '请输入登录密码';
    return;
  }
  if (captchaMode.value === 'slider') {
    openCaptcha();
    return;
  }
  await submitLogin();
}

/** A few server errors are plain English strings; show them in the UI language. */
const LOGIN_ERROR_TEXT: Record<string, string> = {
  'Invalid username or password': '账号或密码错误',
  'Missing username or password': '请输入账号与密码',
};

function describeLoginError(err: unknown): string {
  const raw = String((err as { message?: string })?.message || '').trim();
  return LOGIN_ERROR_TEXT[raw] || raw || '账号或密码错误，请重试';
}

const PLAINTEXT_BLOCKED_MESSAGE =
  '当前页面通过明文连接打开，浏览器不提供加密能力。请改用 https:// 或 localhost 访问后重试。';

async function submitLogin(captcha?: string) {
  submitting.value = true;
  errorMsg.value = '';
  const trimmedUser = username.value.trim();
  try {
    let envelope: { kid: string; credential: string } | undefined;
    if (encryptionAvailable.value) {
      try {
        envelope = await encryptCredentials(trimmedUser, password.value);
      } catch (err) {
        // Encryption is the point of this path: if it fails there is nothing
        // safe to send, so stop here instead of falling back to plaintext.
        errorMsg.value = String((err as Error)?.message || PLAINTEXT_BLOCKED_MESSAGE);
        return;
      }
    }

    try {
      await loginWithPassword(trimmedUser, password.value, captcha, envelope);
    } catch (err: any) {
      // A rotated key leaves this page holding a stale `kid`. Refresh once and
      // retry: the server rejected the envelope before touching the captcha
      // ticket, so that ticket is still unused.
      if (envelope && err?.code === 'CREDENTIAL_ENVELOPE_INVALID' && err?.reason === 'unknown_kid') {
        await refreshCredentialKeys();
        const retried = await encryptCredentials(trimmedUser, password.value);
        await loginWithPassword(trimmedUser, password.value, captcha, retried);
      } else {
        throw err;
      }
    }

    if (!sessionStore.user) {
      throw new Error('登录状态未就绪，请刷新页面后重试');
    }
    showToast('欢迎回到织机智造平台', 'success');
    const hashQuery = location.hash.split('?')[1] || '';
    const redirect = new URLSearchParams(hashQuery).get('redirect') || '';
    const isSelfLoginLoop = /^\/web\/?(?:#\/login|login)(?:$|[?#])/.test(redirect);
    if (redirect && redirect.startsWith('/') && !redirect.startsWith('//') && !isSelfLoginLoop) {
      location.href = appendAuthTokenToUrl(redirect);
      return;
    }
    emit('logged-in');
  } catch (err: any) {
    const message = describeLoginError(err);
    errorMsg.value = message;
    // A solved challenge is single-use on the server, so the next attempt needs
    // a new one — reopen the puzzle and say why it came back.
    if (captchaMode.value === 'slider') openCaptcha(message);
  } finally {
    submitting.value = false;
  }
}

</script>

<style scoped>
.auth-split {
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(420px, 0.88fr);
  background: var(--bg-app);
  color: var(--text-primary);
}

/* Left Architectural Canvas */
.auth-visual {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 40px 56px 48px;
  color: var(--text-primary);
  overflow: hidden;
  border-right: 1px solid var(--border-subtle);
}

.loom-art {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  color: var(--text-secondary);
}

.visual-top,
.visual-bottom {
  position: relative;
  z-index: 2;
}

.brand-lockup {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.brand-title {
  font-size: 15.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.brand-divider {
  color: var(--text-muted);
  font-size: 13px;
}

.brand-en {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.visual-bottom {
  max-width: 520px;
}

.editorial-title {
  margin: 0 0 18px;
  font-size: clamp(30px, 3.2vw, 42px);
  font-weight: 700;
  line-height: 1.22;
  letter-spacing: -0.03em;
  color: var(--text-primary);
}

.editorial-desc {
  margin: 0 0 36px;
  font-size: 14px;
  line-height: 1.8;
  color: var(--text-secondary);
}

.spec-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
  padding-top: 22px;
  border-top: 1px solid var(--border-subtle);
}

.spec-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.spec-index {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  font-weight: 700;
  color: var(--brand-1);
  letter-spacing: 0.04em;
}

.spec-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

/* Right Minimal Form Surface (unified with console surface tokens) */
.auth-pane {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 32px 44px 36px;
  background: var(--bg-surface-solid);
}

.pane-top {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.mobile-brand {
  display: none;
  align-items: center;
  gap: 10px;
  font-size: 15px;
  font-weight: 700;
}

.theme-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}

.theme-switch:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.form-center {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 0;
}

.form-shell {
  width: 100%;
  max-width: 360px;
}

.form-header {
  margin-bottom: 30px;
}

.form-header h2 {
  margin: 0 0 8px;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.025em;
  color: var(--text-primary);
}

.form-header p {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-secondary);
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.form-field label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.auth-input {
  width: 100%;
  height: 44px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 14px;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.auth-input::placeholder {
  color: var(--text-muted);
  opacity: 0.8;
}

.auth-input:focus {
  border-color: var(--brand-1);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.18);
}

.pwd-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.pwd-input {
  padding-right: 54px;
}

.pwd-btn {
  position: absolute;
  right: 10px;
  padding: 4px 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.pwd-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.auth-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  background: rgba(244, 63, 94, 0.12);
  border: 1px solid rgba(244, 63, 94, 0.34);
  color: #fb7185;
}

[data-theme='light'] .auth-error {
  color: #e11d48;
}

.auth-submit {
  width: 100%;
  height: 44px;
  margin-top: 4px;
  border: none;
  border-radius: var(--radius-sm);
  background: var(--brand-grad);
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.01em;
  box-shadow: var(--shadow-glow);
  cursor: pointer;
  transition: filter 0.15s ease, transform 0.12s ease, opacity 0.15s ease;
}

.auth-submit:hover:not(:disabled) {
  filter: brightness(1.07);
}

.auth-submit:active:not(:disabled) {
  transform: scale(0.99);
}

.auth-submit:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.pane-foot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-muted);
}

.foot-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.45;
}

/* Verification dialog */
.captcha-overlay {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(8, 10, 18, 0.58);
  backdrop-filter: blur(6px);
  animation: captcha-fade 0.16s ease;
}

.captcha-modal {
  width: 100%;
  max-width: 384px;
  padding: 20px;
  border-radius: 14px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface-solid);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.42);
  animation: captcha-rise 0.18s ease;
}

.captcha-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.captcha-head h3 {
  margin: 0 0 5px;
  font-size: 15.5px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.captcha-head p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.captcha-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-muted);
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}

.captcha-close:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.captcha-modal-error {
  margin: 12px 0 0;
  font-size: 12.5px;
  color: #fb7185;
}

[data-theme='light'] .captcha-modal-error {
  color: #e11d48;
}

@keyframes captcha-fade {
  from {
    opacity: 0;
  }
}

@keyframes captcha-rise {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.99);
  }
}

@media (prefers-reduced-motion: reduce) {
  .captcha-overlay,
  .captcha-modal {
    animation: none;
  }
}

@media (max-width: 920px) {
  .auth-split {
    grid-template-columns: 1fr;
  }
  .auth-visual {
    display: none;
  }
  .auth-pane {
    padding: 24px 24px 30px;
  }
  .pane-top {
    justify-content: space-between;
  }
  .mobile-brand {
    display: inline-flex;
  }
}
</style>
