import { describe, expect, it } from 'vitest';
import { normalizeClientIp, resolveClientIp } from './client-ip.js';

const SOCKET = '127.0.0.1';

describe('resolveClientIp', () => {
  it('ignores forwarded headers when the proxy is not trusted', () => {
    expect(
      resolveClientIp({
        socketIp: SOCKET,
        realIp: '8.8.8.8',
        forwardedFor: '8.8.8.8',
        trustProxy: false,
      }),
    ).toBe(SOCKET);
  });

  it('prefers X-Real-IP over X-Forwarded-For', () => {
    // nginx overwrites X-Real-IP, so it is the one a client cannot set.
    expect(
      resolveClientIp({
        socketIp: SOCKET,
        realIp: '203.0.113.7',
        forwardedFor: '1.2.3.4, 203.0.113.7',
        trustProxy: true,
      }),
    ).toBe('203.0.113.7');
  });

  it('takes the right-most X-Forwarded-For hop, not the client-supplied one', () => {
    // `$proxy_add_x_forwarded_for` appends, so the left-most value is whatever
    // the caller sent. Trusting it would let anyone pick their own throttle key.
    expect(
      resolveClientIp({
        socketIp: SOCKET,
        forwardedFor: '9.9.9.9, 198.51.100.4',
        trustProxy: true,
      }),
    ).toBe('198.51.100.4');
  });

  it('falls back to the socket address when every header is malformed', () => {
    expect(
      resolveClientIp({
        socketIp: SOCKET,
        realIp: 'not-an-ip',
        forwardedFor: 'also-not-an-ip',
        trustProxy: true,
      }),
    ).toBe(SOCKET);
  });

  it('skips a malformed X-Real-IP but still uses a valid X-Forwarded-For', () => {
    expect(
      resolveClientIp({
        socketIp: SOCKET,
        realIp: 'garbage',
        forwardedFor: '198.51.100.4',
        trustProxy: true,
      }),
    ).toBe('198.51.100.4');
  });

  it('reads the first entry of a repeated header', () => {
    expect(
      resolveClientIp({
        socketIp: SOCKET,
        realIp: ['203.0.113.7', '203.0.113.99'],
        trustProxy: true,
      }),
    ).toBe('203.0.113.7');
  });

  it('rejects an oversized header instead of using it as a bucket key', () => {
    const huge = '1'.repeat(200);
    expect(
      resolveClientIp({ socketIp: SOCKET, realIp: huge, trustProxy: true }),
    ).toBe(SOCKET);
  });
});

describe('normalizeClientIp', () => {
  it('folds IPv4-mapped IPv6 down to IPv4', () => {
    // A dual-stack listener reports peers this way; keeping both spellings would
    // split one client across two throttle buckets.
    expect(normalizeClientIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });

  it('strips the zone id from a link-local IPv6 address', () => {
    expect(normalizeClientIp('fe80::1%en0')).toBe('fe80::1');
  });

  it('lower-cases IPv6', () => {
    expect(normalizeClientIp('2001:DB8::1')).toBe('2001:db8::1');
  });

  it('returns null for anything that is not an address', () => {
    expect(normalizeClientIp('')).toBeNull();
    expect(normalizeClientIp('localhost')).toBeNull();
    expect(normalizeClientIp('999.1.1.1')).toBeNull();
  });
});
