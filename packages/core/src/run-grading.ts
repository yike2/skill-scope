import type { GradeOptions, GradeOutput } from '@skill-scope/grader';
import type { Session, Warning } from '@skill-scope/session-reader';

import type { SelectOptions, SelectionWarning } from './select-sessions.js';
import type { StorageAdapter } from './storage.js';

/** `now`, `days`, `skipChangedWithinMinutes` and `limit` are passed to `selectSessions` as is. */
export interface RunGradingOptions extends Omit<SelectOptions, 'isGraded'> {
  /** Passed to the Grader as `{ model }`. */
  model: string;
  storage: StorageAdapter;
  /** The steps, replaceable in tests. Default: `listClaudeCodeSessions()`. */
  listSessions?: () => Promise<{ paths: string[]; warnings: Warning[] }>;
  /** Default: `readClaudeCodeSession`. */
  readSession?: (path: string) => Promise<Session>;
  /** Default: `grade`. */
  gradeSession?: (session: Session, options: GradeOptions) => Promise<GradeOutput>;
}

export interface SavedSession {
  sessionId: string;
  path: string;
  /** The status of the saved `GradeOutput`. */
  status: GradeOutput['status'];
}

export interface FailedSession {
  sessionId: string;
  path: string;
  reason: 'read_failed' | 'grade_failed';
}

export interface GradingRun {
  /** Newest first. */
  saved: SavedSession[];
  /** Newest first. */
  failed: FailedSession[];
  /** Listing warnings, then selection warnings, as they are. */
  warnings: (Warning | SelectionWarning)[];
}

/**
 * Lists the Claude Code Session logs, selects the Sessions to grade, then reads, grades and
 * saves each one through the storage adapter.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function runGrading(options: RunGradingOptions): Promise<GradingRun> {
  throw new Error('not implemented');
}
