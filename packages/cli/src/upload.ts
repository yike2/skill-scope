import type { GradeOutput } from '@skill-scope/grader';
import type { SqliteStorage } from '@skill-scope/store';

import type { DaemonConfig } from './config.ts';
import type { FailedMessage } from './grading-request.ts';

export const MAX_BATCH_OUTPUTS = 100;
export const MAX_BATCH_BYTES = 5 * 1_048_576; // the server's MAX_UPLOAD_BYTES

/**
 * Greedy batches in order: ≤ 100 outputs and Buffer.byteLength(JSON.stringify({ outputs })) ≤ 5 MB.
 * An output over the limit on its own goes to `tooLarge` (its Session id) and in no batch.
 */
export function batchOutputs(outputs: GradeOutput[]): {
  batches: GradeOutput[][];
  tooLarge: string[];
} {
  void outputs;
  throw new Error('not implemented');
}

export interface UploadOutcome {
  /** Number of Session ids the server answered as `stored` (for the daemon's stdout line only). */
  uploaded: number;
  /** Session ids skipped as never uploadable: over 5 MB alone, or refused with 400 on its own. */
  notUploadable: string[];
  /** Set when the upload stopped; the request then sends `failed`. */
  error?: FailedMessage;
}

/** Uploads every output not yet uploaded to config.server, through toUploadOutput. Never throws. */
export async function uploadPending(
  storage: SqliteStorage,
  config: DaemonConfig,
): Promise<UploadOutcome> {
  void storage;
  void config;
  throw new Error('not implemented');
}
