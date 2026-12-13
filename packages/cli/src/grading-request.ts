// The daemon's grading request and its messages (docs/tech/web.md 3.2, docs/tech/daemon.md 1.5).
import type { DaemonConfig } from './config.ts';
import type { CliIo } from './main.ts';

export interface GradingOptions {
  model: string;
  days: number;
  skipChangedWithinMinutes: number;
  limit: number;
}

export type DaemonMessage =
  | { type: 'started'; requestId: string }
  | {
      type: 'done';
      requestId: string;
      counts: { graded: number; skipped: number; failed: number };
    }
  | { type: 'failed'; requestId: string; error: FailedMessage };

/** Every `failed` error the daemon sends: fixed, 1 to 200 characters. */
export const FAILED_MESSAGES = [
  'Invalid grading options',
  'Another grading run is using this database',
  'Could not open the local store',
  'Grading failed',
  'Upload failed: server not reachable',
  'Upload failed: token refused',
  'Upload failed: unexpected answer',
  'Upload failed: local store error',
] as const;
export type FailedMessage = (typeof FAILED_MESSAGES)[number] | `Upload failed (HTTP ${number})`;

/** A `grade` message: `{ type: 'grade', requestId: string of 1–100 chars, options }`; else undefined (ignored). */
export function parseServerMessage(
  text: string,
): { requestId: string; options: unknown } | undefined {
  void text;
  throw new Error('not implemented');
}

/** Exactly the four keys; model matches /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/; days ≥ 1, skipChangedWithinMinutes ≥ 0, limit ≥ 1, each a safe integer. */
export function checkGradingOptions(value: unknown): GradingOptions | undefined {
  void value;
  throw new Error('not implemented');
}

/** Runs one grading request. Never throws; the lock is released whenever this request took it, and the store is always closed. */
export async function runGradeRequest(
  request: { requestId: string; options: unknown },
  config: DaemonConfig,
  send: (message: DaemonMessage) => void,
  io: Pick<CliIo, 'stdout' | 'stderr' | 'steps'>,
): Promise<void> {
  void request;
  void config;
  void send;
  void io;
  throw new Error('not implemented');
}
