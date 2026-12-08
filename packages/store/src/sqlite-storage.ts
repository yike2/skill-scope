import type { StorageAdapter } from '@skill-scope/core';

/** The SQLite storage adapter, with the grading lock of its database (docs/tech/store.md 3). */
export interface SqliteStorage extends StorageAdapter {
  /** Takes the grading lock of this database. `false` when a live process holds it. */
  acquireGradingLock(): boolean;
  /** Releases the grading lock if this process holds it. */
  releaseGradingLock(): void;
  close(): void;
}

/** Opens (and creates when missing) the SQLite store at `path`. Throws when it cannot. */
export function openSqliteStorage(path: string): SqliteStorage {
  void path;
  throw new Error('not implemented');
}

/** `join(os.homedir(), '.skill-scope', 'skill-scope.db')`. */
export function defaultStorePath(): string {
  throw new Error('not implemented');
}
