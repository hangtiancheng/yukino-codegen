export class AsyncLock {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  drain(): Promise<void> {
    return this.tail;
  }
}

export class WorkspaceLockRegistry {
  private readonly locks = new Map<string, { lock: AsyncLock; pending: number }>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const entry = this.locks.get(key) ?? { lock: new AsyncLock(), pending: 0 };
    this.locks.set(key, entry);
    entry.pending++;
    try {
      return await entry.lock.run(task);
    } finally {
      if (--entry.pending === 0) this.locks.delete(key);
    }
  }
}
