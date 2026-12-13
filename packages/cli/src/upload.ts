// Uploads the outputs not uploaded yet to the server (docs/tech/daemon.md 1.6).
import type { GradeOutput } from '@skill-scope/grader';
import type { SqliteStorage } from '@skill-scope/store';

import { toUploadOutput } from './allowlist.ts';
import type { DaemonConfig } from './config.ts';
import type { FailedMessage } from './grading-request.ts';

export const MAX_BATCH_OUTPUTS = 100;
export const MAX_BATCH_BYTES = 5 * 1_048_576; // the server's MAX_UPLOAD_BYTES

// Bytes of `{"outputs":[]}`; each output adds its own bytes, and a comma after the first.
const EMPTY_BODY_BYTES = Buffer.byteLength(JSON.stringify({ outputs: [] }));

/**
 * Greedy batches in order: ≤ 100 outputs and Buffer.byteLength(JSON.stringify({ outputs })) ≤ 5 MB.
 * An output over the limit on its own goes to `tooLarge` (its Session id) and in no batch.
 */
export function batchOutputs(outputs: GradeOutput[]): {
  batches: GradeOutput[][];
  tooLarge: string[];
} {
  const batches: GradeOutput[][] = [];
  const tooLarge: string[] = [];
  let batch: GradeOutput[] = [];
  let bytes = EMPTY_BODY_BYTES;
  for (const output of outputs) {
    const size = Buffer.byteLength(JSON.stringify(output));
    if (EMPTY_BODY_BYTES + size > MAX_BATCH_BYTES) {
      tooLarge.push(output.sessionId);
      continue;
    }
    const added = batch.length === 0 ? size : size + 1;
    if (batch.length === MAX_BATCH_OUTPUTS || bytes + added > MAX_BATCH_BYTES) {
      batches.push(batch);
      batch = [output];
      bytes = EMPTY_BODY_BYTES + size;
    } else {
      batch.push(output);
      bytes += added;
    }
  }
  if (batch.length > 0) batches.push(batch);
  return { batches, tooLarge };
}

export interface UploadOutcome {
  /** Number of Session ids the server answered as `stored` (for the daemon's stdout line only). */
  uploaded: number;
  /** Session ids skipped as never uploadable: over 5 MB alone, or refused with 400 on its own. */
  notUploadable: string[];
  /** Set when the upload stopped; the request then sends `failed`. */
  error?: FailedMessage;
}

type Answer = { stored: string[]; alreadyStored: string[] } | 'refused' | FailedMessage;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** One POST /api/uploads. The server's message is never read. */
async function post(outputs: GradeOutput[], config: DaemonConfig): Promise<Answer> {
  let response: Response;
  try {
    response = await fetch(new URL('/api/uploads', config.server), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
      body: JSON.stringify({ outputs }),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return 'Upload failed: server not reachable';
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 400) return 'refused';
    if (response.status === 401) return 'Upload failed: token refused';
    return `Upload failed (HTTP ${response.status})`;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return 'Upload failed: unexpected answer';
  }
  const { stored, alreadyStored } = (body ?? {}) as Record<string, unknown>;
  if (!isStringArray(stored) || !isStringArray(alreadyStored)) {
    return 'Upload failed: unexpected answer';
  }
  return { stored, alreadyStored };
}

/** Uploads every output not yet uploaded to config.server, through toUploadOutput. Never throws. */
export async function uploadPending(
  storage: SqliteStorage,
  config: DaemonConfig,
): Promise<UploadOutcome> {
  let pending: GradeOutput[];
  try {
    pending = await storage.listNotUploaded(config.server);
  } catch {
    return { uploaded: 0, notUploadable: [], error: 'Upload failed: local store error' };
  }
  const { batches, tooLarge } = batchOutputs(
    pending.map((output) => toUploadOutput(output, config.uploadModelText)),
  );
  const outcome: UploadOutcome = { uploaded: 0, notUploadable: tooLarge };

  /** Posts one batch and marks what the server stored or already had. */
  const upload = async (batch: GradeOutput[]): Promise<'refused' | FailedMessage | undefined> => {
    const answer = await post(batch, config);
    if (typeof answer === 'string') return answer;
    const kept = new Set([...answer.stored, ...answer.alreadyStored]);
    const stored = new Set(answer.stored);
    const ids = batch.map((output) => output.sessionId);
    try {
      await storage.markUploaded(
        config.server,
        ids.filter((id) => kept.has(id)),
      );
    } catch {
      return 'Upload failed: local store error';
    }
    outcome.uploaded += ids.filter((id) => stored.has(id)).length;
    return undefined;
  };

  for (const batch of batches) {
    const result = await upload(batch);
    if (result === undefined) continue;
    if (result !== 'refused') return { ...outcome, error: result };
    if (batch.length === 1) {
      outcome.notUploadable.push(...batch.map((output) => output.sessionId));
      continue;
    }
    // A 400 is pinned to one output by sending the batch again one output at a time.
    for (const output of batch) {
      const one = await upload([output]);
      if (one === 'refused') outcome.notUploadable.push(output.sessionId);
      else if (one !== undefined) return { ...outcome, error: one };
    }
  }
  return outcome;
}
