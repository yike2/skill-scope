import type { RunGradingOptions } from '@skill-scope/core';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Tests only: replace the grading run's steps and clock (docs/tech/core.md 3). */
  steps?: Pick<RunGradingOptions, 'listSessions' | 'readSession' | 'gradeSession' | 'now'>;
}

/** Runs one command and returns its exit code. Never throws. */
export async function main(args: string[], io: CliIo): Promise<number> {
  void args;
  void io;
  throw new Error('not implemented');
}
