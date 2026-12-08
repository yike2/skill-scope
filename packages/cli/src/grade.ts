import type { SqliteStorage } from '@skill-scope/store';

import type { GradeArgs } from './args.ts';
import type { CliIo } from './main.ts';

/** Takes the grading lock, runs one grading run, prints the summary. Returns 0, 1 or 3. Throws on fatal errors. */
export async function runGradeCommand(
  options: GradeArgs,
  storage: SqliteStorage,
  io: CliIo,
): Promise<number> {
  void options;
  void storage;
  void io;
  throw new Error('not implemented');
}
