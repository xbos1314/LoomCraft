import { reactive } from 'vue';
import { api, getStoredToken, setStoredToken } from '../api/client';

export interface ToastItem {
  id: number;
  text: string;
  type: 'info' | 'success' | 'error';
}

export interface AgentActivity {
  agent_id: string;
  session_id?: string;
  phase: string;
  status: string;
  label: string;
  tool_name?: string;
  at?: string;
}

type WsListener = (msg: any) => void;
const wsListeners = new Set<WsListener>();
let ws: WebSocket | null = null;
let reconnectTimer: number | null = null;
let downloadTokenTimer: number | null = null;
let downloadTokenInFlight: Promise<string> | null = null;
let toastSeq = 1;

const PUBLIC_ORIGIN_KEY = 'loomcraft_public_origin';
const initialToken = getStoredToken();

export const sessionStore = reactive({
  token: initialToken,
  downloadToken: '',
  downloadTokenExpiresAt: 0,
  user: null as any,
  loadingUser: Boolean(initialToken),
  authChecked: !initialToken,
  theme: (localStorage.getItem('loomcraft_theme') || 'dark') as 'dark' | 'light',
  wsStatus: 'disconnected' as 'disconnected' | 'connecting' | 'connected',
  activeActivities: [] as AgentActivity[],
  toasts: [] as ToastItem[],
  publicShareOrigin: (localStorage.getItem(PUBLIC_ORIGIN_KEY) || '').trim(),
  keynoteMode: false,
  previousSession: null as { token: string; username: string; displayName: string } | null,
});

export function getEffectiveShareOrigin(): string {
  const custom = (sessionStore.publicShareOrigin || '').trim().replace(/\/+$/, '');
  if (custom && /^https?:\/\//i.test(custom)) return custom;
  return location.origin.replace(/\/+$/, '');
}

export function setPublicShareOrigin(origin: string): void {
  const normalized = origin.trim().replace(/\/+$/, '');
  sessionStore.publicShareOrigin = normalized;
  if (normalized) {
    localStorage.setItem(PUBLIC_ORIGIN_KEY, normalized);
  } else {
    localStorage.removeItem(PUBLIC_ORIGIN_KEY);
  }
}

export function buildPublicShareUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${getEffectiveShareOrigin()}${cleanPath}`;
}

export function appendAuthTokenToUrl(rawUrl?: string | null): string {
  const url = String(rawUrl || '').trim();
  const token = sessionStore.token || getStoredToken();
  if (!url || !token) return url;
  if (/[?&]_token=/.test(url)) return url;
  const hashIdx = url.indexOf('#');
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  const main = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const sep = main.includes('?') ? '&' : '?';
  return `${main}${sep}_token=${encodeURIComponent(token)}${hash}`;
}

export function setKeynoteMode(enabled: boolean): void {
  sessionStore.keynoteMode = enabled;
  try {
    if (enabled && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else if (!enabled && document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  } catch {
    // ignore fullscreen permission restrictions
  }
}

function clearDownloadTokenTimer(): void {
  if (downloadTokenTimer !== null) {
    window.clearTimeout(downloadTokenTimer);
    downloadTokenTimer = null;
  }
}

function setDownloadToken(token: string, expiresInSeconds = 3600): void {
  sessionStore.downloadToken = String(token || '').trim();
  sessionStore.downloadTokenExpiresAt = sessionStore.downloadToken
    ? Date.now() + Math.max(60, Number(expiresInSeconds || 3600)) * 1000
    : 0;
  clearDownloadTokenTimer();
  if (sessionStore.downloadToken && sessionStore.token) {
    const delay = Math.max(60_000, sessionStore.downloadTokenExpiresAt - Date.now() - 5 * 60 * 1000);
    downloadTokenTimer = window.setTimeout(() => {
      void ensureDownloadToken(true);
    }, delay);
  }
}

export async function ensureDownloadToken(force = false): Promise<string> {
  if (!sessionStore.token) return '';
  if (
    !force &&
    sessionStore.downloadToken &&
    sessionStore.downloadTokenExpiresAt > Date.now() + 60_000
  ) {
    return sessionStore.downloadToken;
  }
  if (downloadTokenInFlight) return downloadTokenInFlight;
  downloadTokenInFlight = api
    .refreshDownloadToken()
    .then((res) => {
      setDownloadToken(res?.download_token || '', res?.expires_in || 3600);
      return sessionStore.downloadToken;
    })
    .catch(() => sessionStore.downloadToken || '')
    .finally(() => {
      downloadTokenInFlight = null;
    });
  return downloadTokenInFlight;
}

export function resolveMediaUrl(rawUrl?: string | null): string {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  const needsToken =
    (url.includes('/files/download/') && !url.includes('/files/download/public/')) ||
    url.includes('/voices/download/') ||
    url.includes('/files/local/view');
  if (!needsToken || !sessionStore.downloadToken) return url;
  const hashIdx = url.indexOf('#');
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  let main = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  main = main.replace(/([?&])token=[^&#]*(&)?/, (_m, prefix, tail) => (tail ? prefix : ''));
  main = main.replace(/[?&]$/, '');
  const sep = main.includes('?') ? '&' : '?';
  return `${main}${sep}token=${encodeURIComponent(sessionStore.downloadToken)}${hash}`;
}

export function buildLocalFileViewUrl(localPath?: string | null): string {
  const p = String(localPath || '').trim();
  const accountId = String(sessionStore.user?.accountId || sessionStore.user?.account_id || '').trim();
  if (!p || !accountId) return '';
  return resolveMediaUrl(
    `/files/local/view?account_id=${encodeURIComponent(accountId)}&path=${encodeURIComponent(p)}`,
  );
}

export async function switchToAccount(username: string, password: string, rememberCurrent = true): Promise<void> {
  if (rememberCurrent && sessionStore.token && sessionStore.user && !sessionStore.previousSession) {
    sessionStore.previousSession = {
      token: sessionStore.token,
      username: sessionStore.user.username,
      displayName: sessionStore.user.displayName || sessionStore.user.username,
    };
  }
  disconnectWs();
  const res = await api.login(username, password);
  sessionStore.token = res.token;
  setStoredToken(res.token);
  if (res.download_token) {
    setDownloadToken(res.download_token, res.download_token_expires_in || 3600);
  }
  await loadSessionProfile();
}

export async function restorePreviousSession(): Promise<boolean> {
  const prev = sessionStore.previousSession;
  if (!prev?.token) return false;
  disconnectWs();
  sessionStore.token = prev.token;
  setStoredToken(prev.token);
  const ok = await loadSessionProfile();
  if (ok) {
    sessionStore.previousSession = null;
  }
  return ok;
}

export function showToast(text: string, type: 'info' | 'success' | 'error' = 'info'): void {
  const id = toastSeq++;
  sessionStore.toasts.push({ id, text, type });
  window.setTimeout(() => {
    const idx = sessionStore.toasts.findIndex((t) => t.id === id);
    if (idx >= 0) sessionStore.toasts.splice(idx, 1);
  }, 3200);
}

export function applyTheme(theme: 'dark' | 'light'): void {
  sessionStore.theme = theme;
  localStorage.setItem('loomcraft_theme', theme);
  document.documentElement.setAttribute('data-theme', theme);
}

export function hasPerm(code: string): boolean {
  const u = sessionStore.user;
  if (!u) return false;
  if (u.isSuperAdmin || (u.permissions || []).includes('*')) return true;
  return (u.permissions || []).includes(code);
}

export async function loadSessionProfile(options: { strict?: boolean; token?: string } = {}): Promise<boolean> {
  const activeToken = options.token || sessionStore.token || getStoredToken();
  if (!activeToken) {
    sessionStore.user = null;
    sessionStore.loadingUser = false;
    sessionStore.authChecked = true;
    if (options.strict) {
      throw new Error('登录令牌为空，请重新登录');
    }
    return false;
  }
  sessionStore.token = activeToken;
  setStoredToken(activeToken);
  sessionStore.loadingUser = true;
  try {
    const me = await api.me(activeToken);
    sessionStore.user = me;
    void ensureDownloadToken();
    connectWs();
    return true;
  } catch (err: any) {
    clearDownloadTokenTimer();
    sessionStore.token = '';
    sessionStore.downloadToken = '';
    sessionStore.downloadTokenExpiresAt = 0;
    setStoredToken('');
    sessionStore.user = null;
    if (options.strict) {
      throw new Error(err?.message || '获取当前用户信息失败，请刷新页面后重试');
    }
    return false;
  } finally {
    sessionStore.loadingUser = false;
    sessionStore.authChecked = true;
  }
}

export async function loginWithPassword(
  username: string,
  password: string,
  captcha?: string,
  envelope?: { kid: string; credential: string },
): Promise<void> {
  const res = await api.login(username, password, captcha, envelope);
  const token = String(res?.token || '').trim();
  if (!token) {
    throw new Error('服务端未返回有效登录凭证，请稍后重试');
  }
  sessionStore.token = token;
  setStoredToken(token);
  if (res.download_token) {
    setDownloadToken(res.download_token, res.download_token_expires_in || 3600);
  }
  await loadSessionProfile({ strict: true, token });
}

export async function logoutSession(): Promise<void> {
  try {
    await api.logout();
  } catch {
    // ignore
  }
  disconnectWs();
  clearDownloadTokenTimer();
  sessionStore.token = '';
  sessionStore.downloadToken = '';
  sessionStore.downloadTokenExpiresAt = 0;
  sessionStore.previousSession = null;
  setStoredToken('');
  sessionStore.user = null;
  sessionStore.loadingUser = false;
  sessionStore.authChecked = true;
}

export function onWsMessage(listener: WsListener): () => void {
  wsListeners.add(listener);
  return () => wsListeners.delete(listener);
}

export function sendWsMessage(payload: Record<string, unknown>): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(payload));
  return true;
}

export function connectWs(): void {
  if (!sessionStore.token) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws`;
  sessionStore.wsStatus = 'connecting';
  // The token rides in the subprotocol list: browsers cannot set headers on a
  // WebSocket handshake, and a query string would land in every access log.
  // `lc.v1` is the marker the server echoes back on the 101 response.
  try {
    ws = new WebSocket(url, ['lc.v1', `lc.token.${sessionStore.token}`]);
  } catch {
    // A token containing characters outside the subprotocol token set would
    // throw here; fall back rather than leaving the console without a socket.
    ws = new WebSocket(`${url}?token=${encodeURIComponent(sessionStore.token)}`);
  }

  ws.onopen = () => {
    sessionStore.wsStatus = 'connected';
  };
  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'agent_activity_overview_snapshot') {
        sessionStore.activeActivities = Array.isArray(msg.activities) ? msg.activities : [];
      } else if (msg.type === 'agent_activity' || msg.type === 'agent_activity_snapshot') {
        // Activities are per conversation: two sessions of one agent run in
        // parallel, so the old agent-only key would overwrite each other.
        const key = (item: any) => `${item.agent_id}::${item.session_id || ''}`;
        const list = sessionStore.activeActivities.filter((a) => key(a) !== key(msg));
        if (msg.status === 'running') {
          list.unshift(msg);
        }
        sessionStore.activeActivities = list;
      }
      wsListeners.forEach((fn) => fn(msg));
    } catch {
      // ignore
    }
  };
  ws.onclose = () => {
    sessionStore.wsStatus = 'disconnected';
    ws = null;
    if (sessionStore.token && !reconnectTimer) {
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connectWs();
      }, 3000);
    }
  };
  ws.onerror = () => {
    ws?.close();
  };
}

export function disconnectWs(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
  sessionStore.wsStatus = 'disconnected';
  sessionStore.activeActivities = [];
}
