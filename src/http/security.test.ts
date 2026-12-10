import { afterEach, describe, expect, it } from 'vitest';
import type { IncomingMessage } from 'node:http';

import {
  buildAuthCookie,
  buildClearedAuthCookie,
  isLoopbackAddress,
  isPlaintextLoginRejected,
  isSecureRequest,
  isTransportSecure,
} from './security.js';

function fakeRequest(options: {
  remoteAddress?: string;
  encrypted?: boolean;
  headers?: Record<string, string>;
}): IncomingMessage {
  return {
    socket: { remoteAddress: options.remoteAddress, encrypted: options.encrypted },
    headers: options.headers ?? {},
  } as unknown as IncomingMessage;
}

afterEach(() => {
  delete process.env.LOOMCRAFT_REQUIRE_HTTPS;
  delete process.env.LOOMCRAFT_TRUST_PROXY;
});

describe('isLoopbackAddress', () => {
  it('recognises every spelling Node reports for the local machine', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('127.0.1.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('localhost')).toBe(true);
  });

  it('does not treat a private LAN address as local', () => {
    // The whole point: a LAN address is exactly where sniffing happens.
    expect(isLoopbackAddress('192.168.1.20')).toBe(false);
    expect(isLoopbackAddress('10.0.0.5')).toBe(false);
    expect(isLoopbackAddress('172.16.3.4')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});

describe('isSecureRequest', () => {
  it('accepts a TLS socket', () => {
    expect(isSecureRequest(fakeRequest({ remoteAddress: '203.0.113.9', encrypted: true }))).toBe(true);
  });

  it('accepts loopback, which is how local development runs', () => {
    expect(isSecureRequest(fakeRequest({ remoteAddress: '127.0.0.1' }))).toBe(true);
  });

  it('rejects plain HTTP from a remote address', () => {
    expect(isSecureRequest(fakeRequest({ remoteAddress: '203.0.113.9' }))).toBe(false);
  });

  it('honours X-Forwarded-Proto only when the proxy is trusted', () => {
    const behindProxy = fakeRequest({
      remoteAddress: '10.0.0.2',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(isSecureRequest(behindProxy)).toBe(false);

    process.env.LOOMCRAFT_TRUST_PROXY = '1';
    expect(isSecureRequest(behindProxy)).toBe(true);
  });
});

describe('isTransportSecure', () => {
  it('does not treat loopback as transport-secure', () => {
    // Loopback may encrypt, but nothing was actually encrypted on the wire, so
    // a `Secure` cookie would only ever be a liability.
    expect(isSecureRequest(fakeRequest({ remoteAddress: '127.0.0.1' }))).toBe(true);
    expect(isTransportSecure(fakeRequest({ remoteAddress: '127.0.0.1' }))).toBe(false);
  });

  it('accepts a TLS socket and a trusted https forward', () => {
    expect(isTransportSecure(fakeRequest({ remoteAddress: '203.0.113.9', encrypted: true }))).toBe(true);

    process.env.LOOMCRAFT_TRUST_PROXY = '1';
    expect(
      isTransportSecure(fakeRequest({ remoteAddress: '10.0.0.2', headers: { 'x-forwarded-proto': 'https' } })),
    ).toBe(true);
  });
});

describe('isPlaintextLoginRejected', () => {
  it('never rejects while the requirement is off', () => {
    expect(isPlaintextLoginRejected(fakeRequest({ remoteAddress: '203.0.113.9' }))).toBe(false);
  });

  it('rejects remote plaintext once required', () => {
    process.env.LOOMCRAFT_REQUIRE_HTTPS = '1';
    expect(isPlaintextLoginRejected(fakeRequest({ remoteAddress: '203.0.113.9' }))).toBe(true);
    expect(isPlaintextLoginRejected(fakeRequest({ remoteAddress: '192.168.1.20' }))).toBe(true);
  });

  it('always exempts loopback so local development keeps working', () => {
    process.env.LOOMCRAFT_REQUIRE_HTTPS = '1';
    expect(isPlaintextLoginRejected(fakeRequest({ remoteAddress: '127.0.0.1' }))).toBe(false);
    expect(isPlaintextLoginRejected(fakeRequest({ remoteAddress: '::1' }))).toBe(false);
  });
});

describe('session cookie', () => {
  it('marks the cookie Secure only when the request was secure', () => {
    expect(buildAuthCookie('t', true)).toContain('; Secure');
    expect(buildAuthCookie('t', false)).not.toContain('Secure');
  });

  it('keeps the attributes that stop script access and cross-site sends', () => {
    const cookie = buildAuthCookie('t', true);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=604800');
  });

  it('encodes the token so a stray character cannot break the header', () => {
    expect(buildAuthCookie('a b;c', false)).toContain('loomcraft_auth_token=a%20b%3Bc');
  });

  it('clears with an empty value and zero age, keeping the same flags', () => {
    const cleared = buildClearedAuthCookie(true);
    expect(cleared).toContain('loomcraft_auth_token=;');
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Secure');
    expect(cleared).toContain('HttpOnly');
  });
});
