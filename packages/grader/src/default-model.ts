import { callClaudeCli } from './claude-cli.ts';
import type { ModelCall } from './result.ts';

/** The default Grader models, in the order they are tried (docs/tech/grader.md 1.10). */
export const DEFAULT_MODELS = ['haiku', 'sonnet'] as const;

/** Picks the first default model the user's Claude Code accepts, with one check call per model. */
export async function pickDefaultModel(
  callModel: ModelCall = (request) => callClaudeCli(request, { timeoutMs: 60_000 }),
): Promise<string> {
  void callModel;
  throw new Error('not implemented');
}
