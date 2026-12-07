import type { GradeOutput } from '@skill-scope/grader';

/** Where a grading run keeps the Grader's output. The real storage is built against this. */
export interface StorageAdapter {
  /** Whether a `GradeOutput` with this Session id was saved. */
  isGraded(sessionId: string): Promise<boolean>;
  /** Stores the output as it is and marks `output.sessionId` graded. */
  save(output: GradeOutput): Promise<void>;
  /** Every saved output, one per Session id, for a report. No order is promised. */
  list(): Promise<GradeOutput[]>;
}

/** The in-memory storage adapter, for tests. */
export interface MemoryStorage extends StorageAdapter {
  /** The saved outputs, by Session id. */
  outputs: ReadonlyMap<string, GradeOutput>;
}

export function createMemoryStorage(): MemoryStorage {
  const outputs = new Map<string, GradeOutput>();
  return {
    outputs,
    isGraded: (sessionId) => Promise.resolve(outputs.has(sessionId)),
    save: (output) => {
      outputs.set(output.sessionId, output);
      return Promise.resolve();
    },
    list: () => Promise.reject(new Error('not implemented')),
  };
}
