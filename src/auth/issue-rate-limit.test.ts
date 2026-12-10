import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { __resetIssueLimitForTests, takeIssueToken } from './issue-rate-limit.js';

beforeEach(() => {
  delete process.env.LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE;
  __resetIssueLimitForTests();
});

afterEach(() => {
  __resetIssueLimitForTests();
});

describe('captcha issuance rate limit', () => {
  it('allows the configured burst and then refuses', () => {
    const now = 1_000_000;
    for (let i = 0; i < 30; i += 1) {
      expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(true);
    }
    const blocked = takeIssueToken('ip:1.2.3.4', now);
    expect(blocked.ok).toBe(false);
    // 30/min refills one token every two seconds.
    expect(blocked.retryAfterMs).toBe(2_000);
  });

  it('recovers as tokens refill', () => {
    const now = 1_000_000;
    for (let i = 0; i < 30; i += 1) takeIssueToken('ip:1.2.3.4', now);
    expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(false);
    expect(takeIssueToken('ip:1.2.3.4', now + 2_000).ok).toBe(true);
  });

  it('never hands out more than one token per refill window', () => {
    const now = 1_000_000;
    for (let i = 0; i < 30; i += 1) takeIssueToken('ip:1.2.3.4', now);
    expect(takeIssueToken('ip:1.2.3.4', now + 1_900).ok).toBe(false);
    expect(takeIssueToken('ip:1.2.3.4', now + 2_000).ok).toBe(true);
    expect(takeIssueToken('ip:1.2.3.4', now + 2_000).ok).toBe(false);
  });

  it('keeps buckets per key', () => {
    const now = 1_000_000;
    for (let i = 0; i < 30; i += 1) takeIssueToken('ip:1.2.3.4', now);
    expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(false);
    expect(takeIssueToken('ip:5.6.7.8', now).ok).toBe(true);
  });

  it('treats 0 as disabled', () => {
    process.env.LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE = '0';
    const now = 1_000_000;
    for (let i = 0; i < 500; i += 1) {
      expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(true);
    }
  });

  it('honours a configured limit', () => {
    process.env.LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE = '3';
    const now = 1_000_000;
    expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(true);
    expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(true);
    expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(true);
    const blocked = takeIssueToken('ip:1.2.3.4', now);
    expect(blocked.ok).toBe(false);
    // 3/min means one token every 20 seconds.
    expect(blocked.retryAfterMs).toBe(20_000);
  });

  it('ignores out-of-range values and falls back to the default', () => {
    process.env.LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE = '99999';
    const now = 1_000_000;
    for (let i = 0; i < 30; i += 1) expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(true);
    expect(takeIssueToken('ip:1.2.3.4', now).ok).toBe(false);
  });
});
