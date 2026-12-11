import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  __resetLoginThrottleForTests,
  clearLoginFailures,
  getLoginThrottle,
  recordLoginFailure,
} from './login-throttle.js';

const KEYS = ['ip:10.0.0.1', 'pair:10.0.0.1|alice'];

beforeAll(() => {
  process.env.LOOMCRAFT_LOGIN_MAX_FAILS = '5';
  process.env.LOOMCRAFT_LOGIN_MAX_FAILS_IP = '5';
  process.env.LOOMCRAFT_LOGIN_LOCK_MS = '60000';
});

afterEach(() => {
  __resetLoginThrottleForTests();
});

describe('login throttle', () => {
  it('does not lock below the failure threshold', () => {
    for (let i = 0; i < 4; i += 1) {
      const result = recordLoginFailure(KEYS);
      expect(result.locked).toBe(false);
    }
    expect(getLoginThrottle(KEYS).locked).toBe(false);
    expect(recordLoginFailure(KEYS).remaining).toBe(0);
  });

  it('locks once the threshold is reached', () => {
    for (let i = 0; i < 5; i += 1) recordLoginFailure(KEYS);

    const state = getLoginThrottle(KEYS);
    expect(state.locked).toBe(true);
    expect(state.retryAfterMs).toBeGreaterThan(0);
  });

  it('locks a shared IP even when the attacker rotates usernames', () => {
    for (let i = 0; i < 5; i += 1) recordLoginFailure(['ip:10.0.0.1', `pair:10.0.0.1|bot-${i}`]);
    expect(getLoginThrottle(['ip:10.0.0.1', 'pair:10.0.0.1|alice']).locked).toBe(true);
  });

  it('does not let one IP lock out a victim reaching the account from elsewhere', () => {
    // Attacker on 10.0.0.1 burns its own pair bucket for alice.
    for (let i = 0; i < 5; i += 1) recordLoginFailure(['ip:10.0.0.1', 'pair:10.0.0.1|alice']);
    expect(getLoginThrottle(['ip:10.0.0.1', 'pair:10.0.0.1|alice']).locked).toBe(true);
    // Alice from her own address is unaffected.
    expect(getLoginThrottle(['ip:10.0.0.9', 'pair:10.0.0.9|alice']).locked).toBe(false);
  });

  it('doubles the lock window on further failures', () => {
    for (let i = 0; i < 5; i += 1) recordLoginFailure(KEYS);
    const first = getLoginThrottle(KEYS).retryAfterMs;

    recordLoginFailure(KEYS);
    const second = getLoginThrottle(KEYS).retryAfterMs;

    expect(second).toBeGreaterThan(first);
  });

  it('releases the lock once it expires', () => {
    for (let i = 0; i < 5; i += 1) recordLoginFailure(KEYS, 1_000_000);
    expect(getLoginThrottle(KEYS, 1_000_000).locked).toBe(true);
    expect(getLoginThrottle(KEYS, 1_000_000 + 61_000).locked).toBe(false);
  });

  it('clears the counter after a successful login', () => {
    for (let i = 0; i < 4; i += 1) recordLoginFailure(KEYS);
    clearLoginFailures(KEYS);
    expect(recordLoginFailure(KEYS).remaining).toBe(4);
  });

  it('starts a fresh streak after the decay window', () => {
    const t0 = 1_000_000;
    // Ratchet past the threshold: the lock is now several hours long.
    for (let i = 0; i < 7; i += 1) recordLoginFailure(KEYS, t0);
    expect(getLoginThrottle(KEYS, t0).locked).toBe(true);

    // Quiet for longer than the decay window (max(2 * lockMs, 1h) = 1h here)
    // resets the streak, so the next mistake is counted as the first one again
    // instead of extending an already long lock.
    const result = recordLoginFailure(KEYS, t0 + 60 * 60 * 1000);
    expect(result.locked).toBe(false);
    expect(result.remaining).toBe(4);
  });

  it('escalates when the attacker resumes right after the lock lifts', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i += 1) recordLoginFailure(KEYS, t0);
    const firstLock = getLoginThrottle(KEYS, t0).retryAfterMs;

    // The decay window is longer than the lock, so this still counts as the
    // same streak and must produce a longer lock rather than a reset.
    const next = recordLoginFailure(KEYS, t0 + firstLock);
    expect(next.locked).toBe(true);
    expect(next.retryAfterMs).toBeGreaterThan(firstLock);
  });

  it('keeps the lock while it is still active', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i += 1) recordLoginFailure(KEYS, t0);

    const during = recordLoginFailure(KEYS, t0 + 30_000);
    expect(during.locked).toBe(true);
    expect(getLoginThrottle(KEYS, t0 + 30_000).retryAfterMs).toBeGreaterThan(0);
  });

  it('gives the shared IP key more room than the pair key', () => {
    // A single desk mistyping its password must not take the whole office
    // offline, while the pair counter still caps that one account.
    process.env.LOOMCRAFT_LOGIN_MAX_FAILS_IP = '20';
    try {
      for (let i = 0; i < 5; i += 1) {
        recordLoginFailure(['ip:10.0.0.7', `pair:10.0.0.7|desk-${i}`]);
      }
      expect(getLoginThrottle(['ip:10.0.0.7', 'pair:10.0.0.7|someone-else']).locked).toBe(false);

      // Same address hammering one account still trips the tighter pair budget.
      for (let i = 0; i < 5; i += 1) recordLoginFailure(['ip:10.0.0.7', 'pair:10.0.0.7|target']);
      expect(getLoginThrottle(['ip:10.0.0.7', 'pair:10.0.0.7|target']).locked).toBe(true);
    } finally {
      process.env.LOOMCRAFT_LOGIN_MAX_FAILS_IP = '5';
    }
  });
});
