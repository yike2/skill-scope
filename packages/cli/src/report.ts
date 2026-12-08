import type { SqliteStorage } from '@skill-scope/store';

import type { CliIo } from './main.ts';

/** Lists the store and prints the Markdown report or the empty-store message. Returns 0. Throws on fatal errors. */
export async function runReportCommand(storage: SqliteStorage, io: CliIo): Promise<number> {
  void storage;
  void io;
  throw new Error('not implemented');
}
