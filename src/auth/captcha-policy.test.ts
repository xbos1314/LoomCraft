import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  describeLoginCaptchaPolicy,
  isLoginCaptchaRequired,
} from './captcha-policy.js';

const TOUCHED = [
  'LOOMCRAFT_CAPTCHA_MODE',
  'LOOMCRAFT_LOGIN_MAX_FAILS',
  'LOOMCRAFT_LOGIN_LOCK_MS',
] as const;

const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const key of TOUCHED) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of TOUCHED) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
});

describe('captcha mode resolution', () => {
  it('defaults to slider', () => {
    expect(describeLoginCaptchaPolicy().mode).toBe('slider');
  });

  it.each(['slider', 'slide', 'puzzle', 'on', 'true', '1', 'YES', 'enabled'])(
    'treats %s as enabled',
    (value) => {
      process.env.LOOMCRAFT_CAPTCHA_MODE = value;
      expect(describeLoginCaptchaPolicy().mode).toBe('slider');
    },
  );

  it.each(['off', 'none', 'false', '0', 'no', 'disabled'])('treats %s as disabled', (value) => {
    process.env.LOOMCRAFT_CAPTCHA_MODE = value;
    expect(describeLoginCaptchaPolicy().mode).toBe('off');
  });

  it('falls back to slider and warns on an unrecognised value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.LOOMCRAFT_CAPTCHA_MODE = 'pwo';
    expect(describeLoginCaptchaPolicy().mode).toBe('slider');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('pwo');
  });
});

describe('isLoginCaptchaRequired', () => {
  it('requires a challenge whenever the mode is on', () => {
    expect(isLoginCaptchaRequired()).toBe(true);
  });

  it('never requires a challenge when the mode is off', () => {
    process.env.LOOMCRAFT_CAPTCHA_MODE = 'off';
    expect(isLoginCaptchaRequired()).toBe(false);
  });
});

describe('describeLoginCaptchaPolicy', () => {
  it('summarises the enforced posture', () => {
    process.env.LOOMCRAFT_LOGIN_MAX_FAILS = '3';
    process.env.LOOMCRAFT_LOGIN_LOCK_MS = '60000';
    const policy = describeLoginCaptchaPolicy();
    expect(policy.summary).toContain('slider');
    expect(policy.summary).toContain('every login needs a challenge');
    expect(policy.summary).toContain('3 failures -> 1m lock');
  });

  it('warns loudly when the captcha is off', () => {
    process.env.LOOMCRAFT_CAPTCHA_MODE = 'off';
    const policy = describeLoginCaptchaPolicy();
    expect(policy.summary).toContain('OFF');
    expect(policy.hints.join(' ')).toContain('throttle alone');
  });
});
