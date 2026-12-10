import { apiRequest } from './client';

/**
 * Client half of the login credential envelope.
 *
 * The browser seals `{u, p, ts, n}` to the server's RSA key; the server is the
 * only party that can open it. This is a defence-in-depth layer on top of TLS,
 * not a replacement for it: it keeps the password out of proxy logs, browser
 * extensions and crash reports *after* TLS has been terminated.
 *
 * It depends on `crypto.subtle`, which browsers expose only in a secure context
 * (HTTPS, localhost, 127.0.0.1). When it is missing this module reports that
 * plainly instead of shipping a weaker pure-JS RSA — PKCS#1 v1.5 padding has a
 * known attack surface and would be worse than no application-layer encryption.
 */

export interface CredentialPublicKey {
  kid: string;
  alg: string;
  /** SPKI, base64url. */
  key: string;
  status?: 'active' | 'legacy';
}

export interface CredentialKeySet {
  keys: CredentialPublicKey[];
  default_kid: string;
  ttl?: number;
}

export interface CredentialEnvelope {
  kid: string;
  credential: string;
}

const INJECTED_ELEMENT_ID = 'lc-cred-key';
const RSA_OAEP = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;
const ENVELOPE_VERSION = 1;
const NONCE_BYTES = 16;

let keySetCache: CredentialKeySet | null = null;
const importedKeys = new Map<string, Promise<CryptoKey>>();

/** Whether this page can encrypt at all. */
export function isCredentialEncryptionAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext !== true) return false;
  return Boolean(globalThis.crypto && globalThis.crypto.subtle);
}

function base64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The snapshot the server inlined into the page, if it is usable. */
function readInjectedKeySet(): CredentialKeySet | null {
  try {
    const element = document.getElementById(INJECTED_ELEMENT_ID);
    if (!element) return null;
    const parsed = JSON.parse(element.textContent || '{}') as CredentialKeySet;
    if (!parsed || !Array.isArray(parsed.keys) || parsed.keys.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Keys for this page.
 *
 * The injected snapshot is tried first — it costs nothing and cannot fail on a
 * flaky network — and `GET /auth/pubkey` is the fallback and the refresh path
 * after a key rotation.
 */
export async function loadCredentialKeys(force = false): Promise<CredentialKeySet | null> {
  if (!force) {
    if (keySetCache) return keySetCache;
    const injected = readInjectedKeySet();
    if (injected) {
      keySetCache = injected;
      return injected;
    }
  }

  try {
    const fetched = await apiRequest<CredentialKeySet>('/auth/pubkey', { skipAuth: true });
    if (fetched && Array.isArray(fetched.keys) && fetched.keys.length > 0) {
      keySetCache = fetched;
      return fetched;
    }
  } catch {
    // Fall through to whatever we already had.
  }
  return keySetCache;
}

/** Drop the cache so the next call re-reads the server's current keys. */
export async function refreshCredentialKeys(): Promise<CredentialKeySet | null> {
  keySetCache = null;
  importedKeys.clear();
  return loadCredentialKeys(true);
}

function pickKey(set: CredentialKeySet): CredentialPublicKey {
  const byKid = set.keys.find((key) => key.kid === set.default_kid);
  if (byKid) return byKid;
  const active = set.keys.find((key) => key.status !== 'legacy');
  return active || set.keys[0];
}

function importKey(info: CredentialPublicKey): Promise<CryptoKey> {
  const cached = importedKeys.get(info.kid);
  if (cached) return cached;
  const pending = crypto.subtle.importKey('spki', base64urlToBytes(info.key), RSA_OAEP, false, ['encrypt']);
  importedKeys.set(info.kid, pending);
  pending.catch(() => importedKeys.delete(info.kid));
  return pending;
}

/**
 * Seal the credentials for transport.
 *
 * `ts` and `n` travel inside the ciphertext so they cannot be tampered with: the
 * server rejects anything older than a minute or reusing a nonce, which is what
 * stops a captured request from being replayed verbatim.
 */
export async function encryptCredentials(username: string, password: string): Promise<CredentialEnvelope> {
  if (!isCredentialEncryptionAvailable()) {
    throw new Error('当前连接无法加密登录凭证，请通过 HTTPS 访问');
  }

  const keySet = await loadCredentialKeys();
  if (!keySet) throw new Error('无法获取加密公钥，请刷新页面后重试');

  const info = pickKey(keySet);
  const key = await importKey(info);

  const nonce = new Uint8Array(NONCE_BYTES);
  crypto.getRandomValues(nonce);

  const payload = JSON.stringify({
    v: ENVELOPE_VERSION,
    u: username,
    p: password,
    ts: Date.now(),
    n: bytesToBase64url(nonce),
  });

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'RSA-OAEP' },
    key,
    new TextEncoder().encode(payload),
  );

  return { kid: info.kid, credential: bytesToBase64url(new Uint8Array(ciphertext)) };
}
