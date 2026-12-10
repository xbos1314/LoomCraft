import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { __resetCredentialKeysForTests, getDefaultCredentialKey } from './credential-key.js';
import {
  ENVELOPE_MAX_AGE_MS,
  openCredentialEnvelope,
} from './credential-envelope.js';
import { __resetNonceStoreForTests } from './nonce-store.js';

let tempDir: string;
let privatePem: string;
let kid: string;

function makePem(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072, publicExponent: 0x10001 });
  return privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
}

function seal(payload: unknown): string {
  const publicKey = crypto.createPublicKey(getDefaultCredentialKey().privateKey);
  const ciphertext = crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(JSON.stringify(payload), 'utf8'),
  );
  return ciphertext.toString('base64url');
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    u: 'admin',
    p: 'hunter2',
    ts: Date.now(),
    n: crypto.randomBytes(12).toString('base64url'),
    ...overrides,
  };
}

beforeAll(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-envelope-'));
  process.env.LOOMCRAFT_DATA_DIR = tempDir;
  privatePem = makePem();
  process.env.LOOMCRAFT_CREDENTIAL_KEY = privatePem;
  __resetCredentialKeysForTests();
  kid = getDefaultCredentialKey().kid;
});

afterAll(() => {
  delete process.env.LOOMCRAFT_CREDENTIAL_KEY;
  delete process.env.LOOMCRAFT_DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  __resetNonceStoreForTests();
});

describe('openCredentialEnvelope', () => {
  it('returns the credentials the client sealed', () => {
    const result = openCredentialEnvelope({ kid, credential: seal(validPayload()) });
    expect(result).toMatchObject({ ok: true, username: 'admin', password: 'hunter2', kid });
  });

  it('trims surrounding whitespace on the username', () => {
    const result = openCredentialEnvelope({ kid, credential: seal(validPayload({ u: '  admin  ' })) });
    expect(result).toMatchObject({ ok: true, username: 'admin' });
  });

  it('refuses a replayed envelope, which is the whole point of the nonce', () => {
    const credential = seal(validPayload());
    expect(openCredentialEnvelope({ kid, credential }).ok).toBe(true);

    const replay = openCredentialEnvelope({ kid, credential });
    expect(replay).toEqual({ ok: false, reason: 'replayed' });
  });

  it('allows a fresh nonce from the same client', () => {
    expect(openCredentialEnvelope({ kid, credential: seal(validPayload()) }).ok).toBe(true);
    expect(openCredentialEnvelope({ kid, credential: seal(validPayload()) }).ok).toBe(true);
  });

  it('rejects a timestamp outside the freshness window', () => {
    const old = seal(validPayload({ ts: Date.now() - ENVELOPE_MAX_AGE_MS - 5_000 }));
    expect(openCredentialEnvelope({ kid, credential: old })).toEqual({
      ok: false,
      reason: 'stale_timestamp',
    });

    const future = seal(validPayload({ ts: Date.now() + ENVELOPE_MAX_AGE_MS + 5_000 }));
    expect(openCredentialEnvelope({ kid, credential: future })).toEqual({
      ok: false,
      reason: 'stale_timestamp',
    });
  });

  it('does not burn the nonce when only the timestamp was wrong', () => {
    const nonce = crypto.randomBytes(12).toString('base64url');
    const stale = seal(validPayload({ n: nonce, ts: Date.now() - ENVELOPE_MAX_AGE_MS - 1_000 }));
    expect(openCredentialEnvelope({ kid, credential: stale }).ok).toBe(false);

    const fresh = seal(validPayload({ n: nonce }));
    expect(openCredentialEnvelope({ kid, credential: fresh }).ok).toBe(true);
  });

  it('rejects an unknown kid rather than guessing a key', () => {
    expect(openCredentialEnvelope({ kid: 'nope', credential: seal(validPayload()) })).toEqual({
      ok: false,
      reason: 'unknown_kid',
    });
  });

  it('reports a missing or non-string envelope', () => {
    expect(openCredentialEnvelope({})).toEqual({ ok: false, reason: 'missing' });
    expect(openCredentialEnvelope({ kid, credential: 42 })).toEqual({ ok: false, reason: 'missing' });
  });

  it('rejects malformed ciphertext without leaking why', () => {
    expect(openCredentialEnvelope({ kid, credential: 'not base64 !!' })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(openCredentialEnvelope({ kid, credential: 'AAAA' })).toEqual({
      ok: false,
      reason: 'decrypt_failed',
    });
  });

  it('rejects a payload with the wrong version or missing fields', () => {
    expect(openCredentialEnvelope({ kid, credential: seal(validPayload({ v: 2 })) })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(openCredentialEnvelope({ kid, credential: seal(validPayload({ u: '' })) })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(openCredentialEnvelope({ kid, credential: seal(validPayload({ p: '' })) })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(openCredentialEnvelope({ kid, credential: seal(validPayload({ n: '' })) })).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('rejects a body that decrypts to something other than JSON', () => {
    const publicKey = crypto.createPublicKey(getDefaultCredentialKey().privateKey);
    const ciphertext = crypto
      .publicEncrypt(
        { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        Buffer.from('not json', 'utf8'),
      )
      .toString('base64url');

    expect(openCredentialEnvelope({ kid, credential: ciphertext })).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });
});
