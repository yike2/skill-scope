import { grade, pickDefaultModel } from '@skill-scope/grader';
import type { GradeOptions, GradeOutput } from '@skill-scope/grader';
import { listClaudeCodeSessions, readClaudeCodeSession } from '@skill-scope/session-reader';
import type { ListedSession, Session, Warning } from '@skill-scope/session-reader';

import { selectSessions } from './select-sessions.ts';
import type { SelectOptions, SelectedSession, SelectionWarning } from './select-sessions.ts';
import type { StorageAdapter } from './storage.ts';

/** How far a run is: `done` of the `total` distinct selected Sessions are finished (docs/tech/core.md 1.4). */
export interface GradingProgress {
  done: number;
  total: number;
}

/** `now`, `days`, `skipChangedWithinMinutes` and `limit` are passed to `selectSessions` as is. */
export interface RunGradingOptions extends Omit<SelectOptions, 'isGraded'> {
  /** Passed to the Grader as `{ model, onNoCost }`. Absent: picked once per run by `pickModel`, right before the first `grade`. */
  model?: string;
  storage: StorageAdapter;
  /** Spending cap of this run in US dollars. Absent: no cap. */
  maxCostUsd?: number;
  /** The steps, replaceable in tests. Default: `listClaudeCodeSessions()`. */
  listSessions?: () => Promise<{ sessions: ListedSession[]; warnings: Warning[] }>;
  /** Default: `readClaudeCodeSession`. */
  readSession?: (path: string) => Promise<Session>;
  /** Default: `grade`. */
  gradeSession?: (session: Session, options: GradeOptions) => Promise<GradeOutput>;
  /** Default: `pickDefaultModel()`. Used only when `model` is absent. */
  pickModel?: () => Promise<string>;
  /** Called before each Session is read and once after the last one; must not throw. */
  onProgress?: (progress: GradingProgress) => void;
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
  /** Selected Sessions not started because the cap was reached, newest first; left for a later run. */
  notStarted: SelectedSession[];
  /** Estimated cost of every output `grade` returned in this run, saved or not, in US dollars. */
  estimatedCostUsd: number;
  /** Model answers in this run that gave no usable cost (counted as 0), from the Grader's onNoCost. */
  answersWithoutCost: number;
  /** Listing warnings, then selection warnings, as they are. */
  warnings: (Warning | SelectionWarning)[];
  /** The picked model; set only when `model` was absent and a Session reached `grade`. */
  model?: string;
}

/**
 * Lists the Claude Code Session logs, selects the Sessions to grade, then reads, grades and
 * saves each one through the storage adapter.
 */
export async function runGrading(options: RunGradingOptions): Promise<GradingRun> {
  const {
    model,
    storage,
    maxCostUsd,
    listSessions = () => listClaudeCodeSessions(),
    readSession = readClaudeCodeSession,
    gradeSession = grade,
    pickModel = () => pickDefaultModel(),
    onProgress,
  } = options;
  // Absent model: picked once, right before the first grade; a rejected pick rejects the run.
  let runModel = model;
  let picked: string | undefined;
  const listing = await listSessions();
  const selection = await selectSessions(listing.sessions, {
    isGraded: (sessionId) => storage.isGraded(sessionId),
    now: options.now,
    days: options.days,
    skipChangedWithinMinutes: options.skipChangedWithinMinutes,
    limit: options.limit,
  });

  const saved: SavedSession[] = [];
  const failed: FailedSession[] = [];
  const notStarted: SelectedSession[] = [];
  let spent = 0;
  let answersWithoutCost = 0;
  const onNoCost = () => {
    answersWithoutCost += 1;
  };
  const total = new Set(selection.sessions.map((selected) => selected.sessionId)).size;
  const seen = new Set<string>();
  for (const { sessionId, path } of selection.sessions) {
    if (seen.has(sessionId)) continue;
    seen.add(sessionId);

    // Whole cents, so a float sum such as 0.7 + 0.1 reaches a 0.8 cap.
    if (maxCostUsd !== undefined && Math.round(spent * 100) >= Math.round(maxCostUsd * 100)) {
      notStarted.push({ sessionId, path });
      continue;
    }

    onProgress?.({ done: saved.length + failed.length, total });
    let session: Session;
    try {
      session = await readSession(path);
    } catch {
      failed.push({ sessionId, path, reason: 'read_failed' });
      continue;
    }

    if (runModel === undefined) {
      picked = await pickModel();
      runModel = picked;
    }

    let output: GradeOutput;
    try {
      output = await gradeSession(session, { model: runModel, onNoCost });
    } catch {
      failed.push({ sessionId, path, reason: 'grade_failed' });
      continue;
    }
    spent += output.status === 'graded' ? (output.estimatedCostUsd ?? 0) : 0;
    if (allGraderFailed(output)) {
      failed.push({ sessionId, path, reason: 'grade_failed' });
      continue;
    }

    await storage.save(output);
    saved.push({ sessionId, path, status: output.status });
  }
  // Sessions left out by the cap count as done for this run, so the last report is always full.
  if (total > 0) onProgress?.({ done: total, total });

  return {
    saved,
    failed,
    notStarted,
    estimatedCostUsd: spent,
    answersWithoutCost,
    warnings: [...listing.warnings, ...selection.warnings],
    ...(picked === undefined ? {} : { model: picked }),
  };
}

/** No model call gave a usable answer: every result, and at least one, is `grader_failed`. */
function allGraderFailed(output: GradeOutput): boolean {
  return (
    output.status === 'graded' &&
    output.results.length > 0 &&
    output.results.every((result) => result.cannotJudgeCause === 'grader_failed')
  );
}
