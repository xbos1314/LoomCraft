import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  __resetCredentialKeysForTests,
  decryptCredential,
  describeCredentialPublicKeys,
  findCredentialKey,
  getDefaultCredentialKey,
} from './credential-key.js';

/**
 * Keys come from the environment so these cases never touch the real data
 * directory; `LOOMCRAFT_DATA_DIR` is pointed at a temp dir for the same reason.
 */

let tempDir: string;
let activePem: string;
let legacyPem: string;

function makePem(bits = 3072): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 0x10001 });
  return privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
}

function seal(publicPem: string, plaintext: string): Buffer {
  return crypto.publicEncrypt(
    { key: crypto.createPublicKey(publicPem), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(plaintext, 'utf8'),
  );
}

beforeAll(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-credkey-'));
  process.env.LOOMCRAFT_DATA_DIR = tempDir;
  activePem = makePem();
  legacyPem = makePem();
});

afterAll(() => {
  delete process.env.LOOMCRAFT_CREDENTIAL_KEY;
  delete process.env.LOOMCRAFT_CREDENTIAL_KEY_LEGACY;
  delete process.env.LOOMCRAFT_DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  delete process.env.LOOMCRAFT_CREDENTIAL_KEY;
  delete process.env.LOOMCRAFT_CREDENTIAL_KEY_LEGACY;
  __resetCredentialKeysForTests();
});

describe('credential keys', () => {
  it('exposes only the public half', () => {
    process.env.LOOMCRAFT_CREDENTIAL_KEY = activePem;
    __resetCredentialKeysForTests();

    const set = describeCredentialPublicKeys();
    expect(set.keys).toHaveLength(1);
    expect(set.keys[0].alg).toBe('RSA-OAEP-256');
    expect(set.keys[0].status).toBe('active');
    expect(set.default_kid).toBe(set.keys[0].kid);
    // SPKI base64url, and nothing that smells like a private key.
    expect(set.keys[0].key).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(set.keys[0].key).not.toContain('PRIVATE');
    expect(JSON.stringify(set)).not.toContain('BEGIN');
  });

  it('derives a stable kid from the key itself', () => {
    process.env.LOOMCRAFT_CREDENTIAL_KEY = activePem;
    __resetCredentialKeysForTests();
    const first = getDefaultCredentialKey().kid;

    __resetCredentialKeysForTests();
    const second = getDefaultCredentialKey().kid;

    expect(second).toBe(first);
  });

  it('opens what the public key sealed', () => {
    process.env.LOOMCRAFT_CREDENTIAL_KEY = activePem;
    __resetCredentialKeysForTests();

    const key = getDefaultCredentialKey();
    const publicPem = crypto.createPublicKey(key.privateKey).export({ type: 'spki', format: 'pem' }) as string;
    const sealed = seal(publicPem, '{"u":"admin","p":"hunter2"}');

    expect(decryptCredential(key, sealed).toString('utf8')).toBe('{"u":"admin","p":"hunter2"}');
  });

  it('keeps the previous key addressable during a rotation', () => {
    process.env.LOOMCRAFT_CREDENTIAL_KEY = activePem;
    process.env.LOOMCRAFT_CREDENTIAL_KEY_LEGACY = legacyPem;
    __resetCredentialKeysForTests();

    const set = describeCredentialPublicKeys();
    expect(set.keys).toHaveLength(2);
    expect(set.keys.map((key) => key.status)).toEqual(['active', 'legacy']);
    expect(set.default_kid).toBe(set.keys[0].kid);

    const legacy = findCredentialKey(set.keys[1].kid);
    expect(legacy?.status).toBe('legacy');
  });

  it('accepts PEM with escaped newlines, as docker-compose and k8s secrets deliver it', () => {
    process.env.LOOMCRAFT_CREDENTIAL_KEY = activePem.replace(/\n/g, '\\n');
    __resetCredentialKeysForTests();

    expect(getDefaultCredentialKey().kid).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('refuses a key that is too short to be safe', () => {
    process.env.LOOMCRAFT_CREDENTIAL_KEY = makePem(2048);
    __resetCredentialKeysForTests();

    expect(() => getDefaultCredentialKey()).toThrow(/3072/);
  });

  it('refuses a non-RSA key instead of failing later at decrypt time', () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    process.env.LOOMCRAFT_CREDENTIAL_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    __resetCredentialKeysForTests();

    expect(() => getDefaultCredentialKey()).toThrow(/RSA/);
  });
});
