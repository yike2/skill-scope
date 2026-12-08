import type { RunGradingOptions } from '@skill-scope/core';
import { openSqliteStorage } from '@skill-scope/store';

import { parseCliArgs, USAGE } from './args.ts';
import { runGradeCommand } from './grade.ts';
import { runReportCommand } from './report.ts';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Tests only: replace the grading run's steps and clock (docs/tech/core.md 3). */
  steps?: Pick<RunGradingOptions, 'listSessions' | 'readSession' | 'gradeSession' | 'now'>;
}

/** The error's string `code`, else its cause's string `code`, else `unknown`. Never the message. */
function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown';
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  if (typeof code === 'string') return code;
  if (typeof cause === 'object' && cause !== null) {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') return causeCode;
  }
  return 'unknown';
}

/** Runs one command and returns its exit code. Never throws. */
export async function main(args: string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(args);
  if (parsed.kind === 'help') {
    io.stdout(USAGE);
    return 0;
  }
  if (parsed.kind === 'usage_error') {
    io.stderr(`skill-scope: ${parsed.problem}\n${USAGE}`);
    return 2;
  }

  try {
    const storage = openSqliteStorage(parsed.options.db);
    try {
      return parsed.kind === 'grade'
        ? await runGradeCommand(parsed.options, storage, io)
        : await runReportCommand(storage, io);
    } finally {
      storage.close();
    }
  } catch (error) {
    io.stderr(`skill-scope: ${parsed.kind} failed (${errorCode(error)})\n`);
    return 1;
  }
}
