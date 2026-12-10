import { describe, expect, it } from 'vitest';
import { parseIp } from './ip.js';

describe('parseIp', () => {
  it('parses IPv4', () => {
    expect(parseIp('192.168.1.5')).toEqual({ family: 4, value: 0xc0a80105n });
  });

  it('parses compressed IPv6', () => {
    expect(parseIp('::1')).toEqual({ family: 6, value: 1n });
    expect(parseIp('::')).toEqual({ family: 6, value: 0n });
  });

  it('normalises IPv4-mapped IPv6 down to IPv4', () => {
    // A dual-stack listener reports loopback peers in this form.
    expect(parseIp('::ffff:127.0.0.1')).toEqual({ family: 4, value: 0x7f000001n });
    expect(parseIp('::ffff:192.168.1.5')).toEqual({ family: 4, value: 0xc0a80105n });
  });

  it('strips a zone id', () => {
    expect(parseIp('fe80::1%en0')).toEqual(parseIp('fe80::1'));
  });

  it('rejects garbage', () => {
    expect(parseIp('unknown')).toBeNull();
    expect(parseIp('')).toBeNull();
    expect(parseIp('999.1.1.1')).toBeNull();
    expect(parseIp('1:2:3')).toBeNull();
  });
});
