/**
 * FIFO async mutex keyed by an arbitrary string.
 *
 * Two sessions of the same agent can now run turns in parallel (per-session
 * inbox), so the resources they share must be serialised explicitly:
 *
 *   `project:<appId>`   — one turn at a time may edit/build a project
 *   `workspace:<agentId>` — short critical section around workspace writes
 *
 * Callers wait instead of failing on purpose: a project edit that arrives while
 * another session is building should queue, not error out in the user's face.
 */
export interface KeyedMutexOptions {
  /** How long a waiter may block before giving up (default: 10 minutes). */
  timeoutMs?: number;
  /** Human label used in the timeout message. */
  label?: string;
}

export class KeyedMutexTimeoutError extends Error {
  readonly code = 'LOCK_TIMEOUT';
  constructor(message: string) {
    super(message);
    this.name = 'KeyedMutexTimeoutError';
  }
}

export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly waiting = new Map<string, number>();

  isBusy(key: string): boolean {
    return this.tails.has(key);
  }

  waitingCount(key: string): number {
    return this.waiting.get(key) ?? 0;
  }

  /** Runs `fn` while holding `key`. Re-entrant calls on the same key deadlock on purpose. */
  async runExclusive<T>(key: string, fn: () => Promise<T>, options: KeyedMutexOptions = {}): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const tail = previous.then(() => gate);
    this.tails.set(key, tail);
    this.waiting.set(key, (this.waiting.get(key) ?? 0) + 1);

    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new KeyedMutexTimeoutError(
            `${options.label || key} 正在被另一个会话占用，等待超过 ${Math.round(timeoutMs / 1000)} 秒，请稍后重试`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      await Promise.race([previous, timeout]);
    } catch (err) {
      // Never leave the queue wedged: release the gate we enqueued and rethrow.
      releaseGate();
      if (this.tails.get(key) === tail) this.tails.delete(key);
      this.decrementWaiting(key);
      throw err;
    }
    if (timer) clearTimeout(timer);
    this.decrementWaiting(key);

    try {
      return await fn();
    } finally {
      releaseGate();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  /** Test helper. */
  reset(): void {
    this.tails.clear();
    this.waiting.clear();
  }

  private decrementWaiting(key: string): void {
    const next = (this.waiting.get(key) ?? 0) - 1;
    if (next <= 0) this.waiting.delete(key);
    else this.waiting.set(key, next);
  }
}

/** Process-wide locks shared by every engine instance. */
export const sharedMutex = new KeyedMutex();

export function projectLockKey(appId: string): string {
  return `project:${String(appId || '').trim()}`;
}

export function workspaceLockKey(agentId: string): string {
  return `workspace:${String(agentId || '').trim()}`;
}
