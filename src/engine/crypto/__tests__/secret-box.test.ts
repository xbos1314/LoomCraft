import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SecretBox,
  SecretBoxError,
  deriveMasterKey,
  isEncryptedSecret,
  maskSecret,
  resetSecretBoxForTests,
} from '../secret-box.js';

describe('secret-box (AES-256-GCM)', () => {
  let tmpDir = '';
  const envKeys = ['LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_TOKEN_SECRET', 'LOOMCRAFT_DATA_DIR'] as const;
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-secretbox-'));
    for (const key of envKeys) {
      prevEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    resetSecretBoxForTests();
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key];
    }
    resetSecretBoxForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('encrypts and decrypts a provider key losslessly', () => {
    const box = new SecretBox('unit-test-master-key');
    const plaintext = 'sk-unit-test-1234567890abcdef';
    const cipher = box.encrypt(plaintext);
    expect(cipher).not.toContain(plaintext);
    expect(isEncryptedSecret(cipher)).toBe(true);
    expect(cipher.split(':')).toHaveLength(4);
    expect(box.decrypt(cipher)).toBe(plaintext);
  });

  it('produces different ciphertexts for the same plaintext (random IV)', () => {
    const box = new SecretBox('unit-test-master-key');
    const a = box.encrypt('sk-same-value');
    const b = box.encrypt('sk-same-value');
    expect(a).not.toBe(b);
    expect(box.decrypt(a)).toBe('sk-same-value');
    expect(box.decrypt(b)).toBe('sk-same-value');
  });

  it('rejects tampered ciphertext and tampered auth tag', () => {
    const box = new SecretBox('unit-test-master-key');
    const cipher = box.encrypt('sk-tamper-target');
    const [version, iv, tag, body] = cipher.split(':');

    const flipped = Buffer.from(body, 'base64');
    flipped[0] ^= 0xff;
    const tamperedBody = [version, iv, tag, flipped.toString('base64')].join(':');
    expect(() => box.decrypt(tamperedBody)).toThrow(SecretBoxError);

    const tagBytes = Buffer.from(tag, 'base64');
    tagBytes[0] ^= 0xff;
    const tamperedTag = [version, iv, tagBytes.toString('base64'), body].join(':');
    expect(() => box.decrypt(tamperedTag)).toThrow(SecretBoxError);
  });

  it('rejects decryption with a different master key', () => {
    const cipher = new SecretBox('key-a').encrypt('sk-cross-key');
    expect(() => new SecretBox('key-b').decrypt(cipher)).toThrow(SecretBoxError);
  });

  it('derives a stable key from LOOMCRAFT_TOKEN_SECRET via HKDF when no master key is set', () => {
    process.env.LOOMCRAFT_TOKEN_SECRET = 'token-secret-for-hkdf';
    const first = deriveMasterKey(undefined, tmpDir);
    const second = deriveMasterKey(undefined, tmpDir);
    expect(first).toHaveLength(32);
    expect(first.equals(second)).toBe(true);

    const cipher = new SecretBox(first).encrypt('sk-hkdf-value');
    expect(new SecretBox(second).decrypt(cipher)).toBe('sk-hkdf-value');
  });

  it('falls back to a persisted machine-local key file when no secret is configured', () => {
    const key = deriveMasterKey(undefined, tmpDir);
    const keyPath = path.join(tmpDir, '.loomcraft-secret-key');
    expect(fs.existsSync(keyPath)).toBe(true);
    expect(fs.readFileSync(keyPath, 'utf8').trim()).toHaveLength(64);
    expect(deriveMasterKey(undefined, tmpDir).equals(key)).toBe(true);
  });

  it('masks secrets without leaking their middle', () => {
    expect(maskSecret('')).toBe('');
    expect(maskSecret('123456')).toBe('12••••');
    expect(maskSecret('sk-1234567890abcd')).toBe('sk-1••••••abcd');
  });
});
