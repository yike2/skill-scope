import { runGrading } from '@skill-scope/core';
import type { GradingRun } from '@skill-scope/core';
import type { SqliteStorage } from '@skill-scope/store';

import type { GradeArgs } from './args.ts';
import type { CliIo } from './main.ts';

function sessions(n: number): string {
  return n === 1 ? `${n} Session` : `${n} Sessions`;
}

/** The stdout summary: only counts, Session ids and fixed reasons. */
function formatSummary(run: GradingRun): string {
  let text: string;
  if (run.saved.length === 0) {
    text = 'Saved 0 Sessions.\n';
  } else {
    const graded = run.saved.filter((s) => s.status === 'graded').length;
    const skipped = run.saved.filter((s) => s.status === 'skipped').length;
    text = `Saved ${sessions(run.saved.length)} (${graded} graded, ${skipped} skipped).\n`;
  }
  if (run.failed.length > 0) {
    text += `Failed ${sessions(run.failed.length)}:\n`;
    for (const f of run.failed) text += `- ${f.sessionId} ${f.reason}\n`;
  }
  return text;
}

/** The stderr warnings: a path when the warning has one, and its fixed reason. */
function formatWarnings(warnings: GradingRun['warnings']): string {
  let text = `Warnings (${warnings.length}):\n`;
  for (const w of warnings) text += 'path' in w ? `- ${w.path}: ${w.reason}\n` : `- ${w.reason}\n`;
  return text;
}

/** Takes the grading lock, runs one grading run, prints the summary. Returns 0, 1 or 3. Throws on fatal errors. */
export async function runGradeCommand(
  options: GradeArgs,
  storage: SqliteStorage,
  io: CliIo,
): Promise<number> {
  if (!storage.acquireGradingLock()) {
    io.stderr('skill-scope: another grading run is using this database\n');
    return 3;
  }
  try {
    const run = await runGrading({
      model: options.model,
      days: options.days,
      skipChangedWithinMinutes: options.skipChangedWithinMinutes,
      limit: options.limit,
      storage,
      ...io.steps,
    });
    io.stdout(formatSummary(run));
    if (run.warnings.length > 0) io.stderr(formatWarnings(run.warnings));
    return run.failed.length > 0 ? 1 : 0;
  } finally {
    storage.releaseGradingLock();
  }
}
