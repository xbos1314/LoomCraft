import { describe, it, expect, beforeEach } from 'vitest';
import {
  KeyedMutex,
  KeyedMutexTimeoutError,
  projectLockKey,
  workspaceLockKey,
} from '../keyed-mutex.js';

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('KeyedMutex', () => {
  let mutex: KeyedMutex;

  beforeEach(() => {
    mutex = new KeyedMutex();
  });

  it('serialises work on the same key in FIFO order', async () => {
    const order: string[] = [];
    const first = deferred();

    const a = mutex.runExclusive('project:p1', async () => {
      order.push('a:start');
      await first.promise;
      order.push('a:end');
    });
    const b = mutex.runExclusive('project:p1', async () => {
      order.push('b:start');
      order.push('b:end');
    });
    const c = mutex.runExclusive('project:p1', async () => {
      order.push('c:start');
      order.push('c:end');
    });

    await sleep(10);
    // Everything is queued behind `a`: nothing else may have started yet.
    expect(order).toEqual(['a:start']);
    expect(mutex.waitingCount('project:p1')).toBe(2);

    first.resolve();
    await Promise.all([a, b, c]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
    expect(mutex.isBusy('project:p1')).toBe(false);
  });

  it('runs different keys in parallel', async () => {
    const order: string[] = [];
    const gate = deferred();

    const a = mutex.runExclusive(projectLockKey('p1'), async () => {
      order.push('p1:start');
      await gate.promise;
      order.push('p1:end');
    });
    const b = mutex.runExclusive(projectLockKey('p2'), async () => {
      order.push('p2:start');
      order.push('p2:end');
    });

    await b; // p2 must not wait for p1
    expect(order).toEqual(['p1:start', 'p2:start', 'p2:end']);
    gate.resolve();
    await a;
    expect(order).toEqual(['p1:start', 'p2:start', 'p2:end', 'p1:end']);
  });

  it('keeps the queue moving when the holder throws', async () => {
    await expect(
      mutex.runExclusive('workspace:milo', async () => {
        throw new Error('tool exploded');
      }),
    ).rejects.toThrow('tool exploded');

    expect(mutex.isBusy('workspace:milo')).toBe(false);
    await expect(mutex.runExclusive('workspace:milo', async () => 'next')).resolves.toBe('next');
  });

  it('rejects the waiter with a timeout error and never wedges the key', async () => {
    const gate = deferred();
    const holder = mutex.runExclusive(projectLockKey('p9'), async () => {
      await gate.promise;
    });

    await expect(
      mutex.runExclusive(projectLockKey('p9'), async () => 'never', {
        timeoutMs: 30,
        label: '项目「p9」',
      }),
    ).rejects.toBeInstanceOf(KeyedMutexTimeoutError);

    gate.resolve();
    await holder;

    // The timed-out waiter released its own gate, so the key is usable again.
    expect(mutex.isBusy(projectLockKey('p9'))).toBe(false);
    expect(mutex.waitingCount(projectLockKey('p9'))).toBe(0);
    await expect(mutex.runExclusive(projectLockKey('p9'), async () => 'ok')).resolves.toBe('ok');
  });

  it('surfaces a readable message for the user on timeout', async () => {
    const gate = deferred();
    const holder = mutex.runExclusive('project:p3', async () => {
      await gate.promise;
    });
    const error = await mutex
      .runExclusive('project:p3', async () => 'x', { timeoutMs: 20, label: '项目「p3」' })
      .catch((err: unknown) => err);
    gate.resolve();
    await holder;

    expect(error).toBeInstanceOf(KeyedMutexTimeoutError);
    expect((error as Error).message).toContain('项目「p3」');
    expect((error as KeyedMutexTimeoutError).code).toBe('LOCK_TIMEOUT');
  });

  it('namespaces project and workspace keys', () => {
    expect(projectLockKey(' app_1 ')).toBe('project:app_1');
    expect(workspaceLockKey('milo')).toBe('workspace:milo');
    // A project called "milo" must never collide with milo's workspace.
    expect(projectLockKey('milo')).not.toBe(workspaceLockKey('milo'));
  });
});
