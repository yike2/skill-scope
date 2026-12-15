import { runGrading } from '@skill-scope/core';
import type { GradingProgress, GradingRun } from '@skill-scope/core';
import { formatUsd } from '@skill-scope/report';
import type { SqliteStorage } from '@skill-scope/store';

import type { GradeArgs } from './args.ts';
import type { CliIo } from './main.ts';

function sessions(n: number): string {
  return n === 1 ? `${n} Session` : `${n} Sessions`;
}

/** The stdout summary: only counts, Session ids, fixed reasons and amounts. */
function formatSummary(run: GradingRun, maxCostUsd: number): string {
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
  if (run.notStarted.length > 0) {
    text += `Not started ${sessions(run.notStarted.length)}, left for a later run:\n`;
    for (const s of run.notStarted) text += `- ${s.sessionId}\n`;
  }
  if (run.model === 'haiku') text += 'Grader model: haiku.\n';
  else if (run.model !== undefined) {
    text += `Grader model: ${run.model} (haiku is not available to your Claude Code).\n`;
  }
  text += `Estimated cost: ${formatUsd(run.estimatedCostUsd)} of the ${formatUsd(maxCostUsd)} cap.`;
  if (run.notStarted.length > 0) {
    text +=
      ' The run stopped at the cap; the Session in progress finished, so the cost can go over the cap by one Session.';
  }
  text += '\n';
  if (run.answersWithoutCost > 0) {
    const answers = run.answersWithoutCost === 1 ? 'answer' : 'answers';
    text += `${run.answersWithoutCost} model ${answers} gave no cost; counted as ${formatUsd(0)}.\n`;
  }
  return text;
}

/** One progress line without its newline: a 10-character bar of floor(done * 10 / total) `#`, then `-`, and `done of total`. */
export function progressLine(progress: GradingProgress): string {
  const filled = Math.floor((progress.done * 10) / progress.total);
  return `[${'#'.repeat(filled)}${'-'.repeat(10 - filled)}] ${progress.done} of ${progress.total}`;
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
      ...(options.model === undefined ? {} : { model: options.model }),
      days: options.days,
      skipChangedWithinMinutes: options.skipChangedWithinMinutes,
      limit: options.limit,
      maxCostUsd: options.maxCostUsd,
      storage,
      ...(io.stderrIsTTY === true
        ? { onProgress: (progress: GradingProgress) => io.stderr(`${progressLine(progress)}\n`) }
        : {}),
      ...io.steps,
    });
    io.stdout(formatSummary(run, options.maxCostUsd));
    if (run.warnings.length > 0) io.stderr(formatWarnings(run.warnings));
    return run.failed.length > 0 ? 1 : 0;
  } finally {
    storage.releaseGradingLock();
  }
}
