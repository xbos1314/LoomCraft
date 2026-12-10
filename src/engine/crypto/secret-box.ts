import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveLoomCraftDataDir } from '../../config/env.js';
import { logger } from '../../util/logger.js';

/**
 * AES-256-GCM static encryption for provider API keys (decision D3).
 *
 * Ciphertext format: `v1:<iv_b64>:<auth_tag_b64>:<ciphertext_b64>`
 *
 * Master key resolution order:
 * 1. explicit key passed to `deriveMasterKey()` (tests / CLI migration),
 * 2. `LOOMCRAFT_MASTER_KEY` (64 hex chars or arbitrary passphrase),
 * 3. HKDF-SHA256(`LOOMCRAFT_TOKEN_SECRET`, salt="loomcraft-secret-box-v1", info="api-key"),
 * 4. a machine-local key file `<DATA_DIR>/.loomcraft-secret-key` (generated once, mode 0600).
 *
 * Plaintext keys must never be logged, persisted or returned over HTTP.
 */

const CIPHER_VERSION = 'v1';
const HKDF_SALT = 'loomcraft-secret-box-v1';
const HKDF_INFO = 'api-key';
const KEY_FILE_NAME = '.loomcraft-secret-key';

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretBoxError';
  }
}

function normalizeToKeyBuffer(raw: string): Buffer {
  const value = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  // Deterministic 32-byte key from an arbitrary passphrase.
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function deriveFromTokenSecret(tokenSecret: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(tokenSecret, 'utf8'),
      Buffer.from(HKDF_SALT, 'utf8'),
      Buffer.from(HKDF_INFO, 'utf8'),
      32,
    ),
  );
}

function readOrCreateLocalKeyFile(dataDir?: string): Buffer {
  const dir = dataDir || resolveLoomCraftDataDir();
  const keyPath = path.join(dir, KEY_FILE_NAME);
  try {
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(raw)) {
        return Buffer.from(raw, 'hex');
      }
    }
  } catch {
    // fall through to regenerate
  }
  const key = crypto.randomBytes(32);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    logger.warn(`Generated a local machine key at ${keyPath} (set LOOMCRAFT_MASTER_KEY for production)`);
  } catch (err) {
    logger.warn(`Failed to persist local secret-box key: ${String(err)}`);
  }
  return key;
}

export function deriveMasterKey(explicit?: string | Buffer, dataDir?: string): Buffer {
  if (Buffer.isBuffer(explicit)) {
    if (explicit.length !== 32) {
      throw new SecretBoxError('Master key buffer must be 32 bytes');
    }
    return explicit;
  }
  if (explicit && explicit.trim()) return normalizeToKeyBuffer(explicit);

  const envMaster = (process.env.LOOMCRAFT_MASTER_KEY || '').trim();
  if (envMaster) return normalizeToKeyBuffer(envMaster);

  const envToken = (process.env.LOOMCRAFT_TOKEN_SECRET || '').trim();
  if (envToken) return deriveFromTokenSecret(envToken);

  return readOrCreateLocalKeyFile(dataDir);
}

export function maskSecret(raw: string | null | undefined): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.length <= 8) return `${value.slice(0, 2)}••••`;
  return `${value.slice(0, 4)}••••••${value.slice(-4)}`;
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  const raw = String(value || '').trim();
  if (!raw) return false;
  const parts = raw.split(':');
  return parts.length === 4 && parts[0] === CIPHER_VERSION;
}

export class SecretBox {
  private readonly key: Buffer;

  constructor(key?: Buffer | string, dataDir?: string) {
    this.key = deriveMasterKey(key, dataDir);
  }

  encrypt(plaintext: string): string {
    const value = String(plaintext ?? '');
    if (!value) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      CIPHER_VERSION,
      iv.toString('base64'),
      tag.toString('base64'),
      ciphertext.toString('base64'),
    ].join(':');
  }

  decrypt(payload: string): string {
    const raw = String(payload ?? '').trim();
    if (!raw) return '';
    const parts = raw.split(':');
    if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
      throw new SecretBoxError('Unsupported secret payload format');
    }
    const [, ivB64, tagB64, cipherB64] = parts;
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(ivB64, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(cipherB64, 'base64')),
        decipher.final(),
      ]);
      return plaintext.toString('utf8');
    } catch {
      // Never leak key material or ciphertext details in the error message.
      throw new SecretBoxError('Failed to decrypt secret (tampered payload or wrong master key)');
    }
  }

  mask(plaintext: string): string {
    return maskSecret(plaintext);
  }
}

let cachedBox: SecretBox | null = null;
let cachedBoxFingerprint = '';

function currentFingerprint(): string {
  return [
    process.env.LOOMCRAFT_MASTER_KEY || '',
    process.env.LOOMCRAFT_TOKEN_SECRET || '',
    resolveLoomCraftDataDir(),
  ].join('|');
}

export function getSecretBox(): SecretBox {
  const fingerprint = currentFingerprint();
  if (!cachedBox || cachedBoxFingerprint !== fingerprint) {
    cachedBox = new SecretBox();
    cachedBoxFingerprint = fingerprint;
  }
  return cachedBox;
}

export function resetSecretBoxForTests(): void {
  cachedBox = null;
  cachedBoxFingerprint = '';
}
