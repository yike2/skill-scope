// The daemon's grading request and its messages (docs/tech/web.md 3.2, docs/tech/daemon.md 1.5).
import { runGrading } from '@skill-scope/core';
import type { GradingProgress, GradingRun } from '@skill-scope/core';
import { formatUsd } from '@skill-scope/report';
import { defaultStorePath, openSqliteStorage } from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';

import { DEFAULT_MAX_COST_USD } from './args.ts';
import type { DaemonConfig } from './config.ts';
import type { CliIo } from './main.ts';
import { uploadPending } from './upload.ts';

export interface GradingOptions {
  /** Absent: the default, haiku or else sonnet. */
  model?: string;
  days: number;
  skipChangedWithinMinutes: number;
  limit: number;
}

export type DaemonMessage =
  | { type: 'started'; requestId: string }
  | {
      type: 'done';
      requestId: string;
      counts: { graded: number; skipped: number; failed: number; estimatedCostUsd: number };
    }
  | { type: 'failed'; requestId: string; error: FailedMessage }
  | { type: 'progress'; requestId: string; done: number; total: number };

/** Every `failed` error the daemon sends: fixed, 1 to 200 characters. */
export const FAILED_MESSAGES = [
  'Invalid grading options',
  'Another grading run is using this database',
  'Could not open the local store',
  'Grading failed',
  'No model available: haiku and sonnet were refused',
  'Upload failed: server not reachable',
  'Upload failed: token refused',
  'Upload failed: unexpected answer',
  'Upload failed: local store error',
  'Local store error',
] as const;
export type FailedMessage = (typeof FAILED_MESSAGES)[number] | `Upload failed (HTTP ${number})`;

/** A `grade` message: `{ type: 'grade', requestId: string of 1–100 chars, options }`; else undefined (ignored). */
export function parseServerMessage(
  text: string,
): { requestId: string; options: unknown } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { type, requestId, options } = value as Record<string, unknown>;
  if (type !== 'grade' || typeof requestId !== 'string') return undefined;
  if (requestId.length < 1 || requestId.length > 100) return undefined;
  return { requestId, options };
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/** A safe integer of at least `min` (a string is refused). */
function isCount(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

const LIMIT_KEYS = ['days', 'limit', 'skipChangedWithinMinutes'];

/** Exactly the keys days, skipChangedWithinMinutes and limit, plus an optional model matching /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/; days ≥ 1, skipChangedWithinMinutes ≥ 0, limit ≥ 1, each a safe integer. */
export function checkGradingOptions(value: unknown): GradingOptions | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  const keys = Object.keys(fields)
    .filter((key) => key !== 'model')
    .sort();
  if (keys.join() !== LIMIT_KEYS.join()) return undefined;
  const { model, days, skipChangedWithinMinutes, limit } = fields;
  if (!isCount(days, 1) || !isCount(skipChangedWithinMinutes, 0) || !isCount(limit, 1)) {
    return undefined;
  }
  if (!('model' in fields)) return { days, skipChangedWithinMinutes, limit };
  if (typeof model !== 'string' || !MODEL_RE.test(model)) return undefined;
  return { model, days, skipChangedWithinMinutes, limit };
}

type DoneCounts = Extract<DaemonMessage, { type: 'done' }>['counts'];

type Ending =
  { failed: FailedMessage } | { counts: DoneCounts; uploaded: number; notStarted: number };

/** Runs one grading request. Never throws: a lock release or store close that throws sends `Local store error`. The lock is released whenever this request took it, and the store is always closed. */
export async function runGradeRequest(
  request: { requestId: string; options: unknown },
  config: DaemonConfig,
  send: (message: DaemonMessage) => void,
  io: Pick<CliIo, 'stdout' | 'stderr' | 'steps'>,
): Promise<void> {
  const { requestId } = request;
  let ending: Ending;
  try {
    const started = () => send({ type: 'started', requestId });
    const progress = ({ done, total }: GradingProgress) =>
      send({ type: 'progress', requestId, done, total });
    ending = await grade(request.options, config, started, progress, io);
  } catch {
    // The lock release or the store close threw; its message is never sent or printed.
    ending = { failed: 'Local store error' };
  }
  if ('failed' in ending) {
    send({ type: 'failed', requestId, error: ending.failed });
    io.stdout(`Grading request ${requestId}: failed (${ending.failed}).\n`);
    return;
  }
  send({ type: 'done', requestId, counts: ending.counts });
  const { graded, skipped, failed } = ending.counts;
  const { notStarted } = ending;
  const leftOut =
    notStarted === 0
      ? ''
      : `; ${notStarted} ${notStarted === 1 ? 'Session' : 'Sessions'} not started at the ` +
        `${formatUsd(DEFAULT_MAX_COST_USD)} cap, left for a later run`;
  io.stdout(
    `Grading request ${requestId}: done (${graded} graded, ${skipped} skipped, ` +
      `${failed} failed, ${ending.uploaded} uploaded)${leftOut}.\n`,
  );
}

/** Checks the options, opens the store, takes the lock, grades (reporting progress) and uploads. */
async function grade(
  rawOptions: unknown,
  config: DaemonConfig,
  started: () => void,
  progress: (progress: GradingProgress) => void,
  io: Pick<CliIo, 'stderr' | 'steps'>,
): Promise<Ending> {
  const options = checkGradingOptions(rawOptions);
  if (options === undefined) return { failed: 'Invalid grading options' };
  let storage: SqliteStorage;
  try {
    storage = openSqliteStorage(defaultStorePath());
  } catch {
    return { failed: 'Could not open the local store' };
  }
  try {
    let acquired: boolean;
    try {
      acquired = storage.acquireGradingLock();
    } catch {
      return { failed: 'Could not open the local store' };
    }
    // A refused request never releases: it shares this process's pid with the running one.
    if (!acquired) return { failed: 'Another grading run is using this database' };
    try {
      started();
      let run: GradingRun;
      try {
        run = await runGrading({
          ...options,
          maxCostUsd: DEFAULT_MAX_COST_USD,
          storage,
          onProgress: progress,
          ...io.steps,
        });
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        return {
          failed:
            code === 'NO_DEFAULT_MODEL'
              ? 'No model available: haiku and sonnet were refused'
              : 'Grading failed',
        };
      }
      const upload = await uploadPending(storage, config);
      for (const sessionId of upload.notUploadable) {
        io.stderr(
          `skill-scope: could not upload the output of Session ${sessionId}; it stays local\n`,
        );
      }
      if (upload.error !== undefined) return { failed: upload.error };
      return {
        counts: {
          graded: run.saved.filter((s) => s.status === 'graded').length,
          skipped: run.saved.filter((s) => s.status === 'skipped').length,
          failed: run.failed.length,
          estimatedCostUsd: run.estimatedCostUsd,
        },
        uploaded: upload.uploaded,
        notStarted: run.notStarted.length,
      };
    } finally {
      storage.releaseGradingLock();
    }
  } finally {
    storage.close();
  }
}
