import { buildReport, renderMarkdown } from '@skill-scope/report';
import type { SqliteStorage } from '@skill-scope/store';

import type { CliIo } from './main.ts';

/** Lists the store and prints the Markdown report or the empty-store message. Returns 0. Throws on fatal errors. */
export async function runReportCommand(storage: SqliteStorage, io: CliIo): Promise<number> {
  const outputs = await storage.list();
  if (outputs.length === 0) {
    io.stdout('No graded Sessions yet. Run "skill-scope grade" first.\n');
    return 0;
  }
  io.stdout(renderMarkdown(buildReport(outputs)));
  return 0;
}
