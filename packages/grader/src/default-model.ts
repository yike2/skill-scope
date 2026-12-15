import { callClaudeCli, MODEL_NOT_AVAILABLE } from './claude-cli.ts';
import type { ModelCall, ModelRequest } from './result.ts';

/** The default Grader models, in the order they are tried (docs/tech/grader.md 1.10). */
export const DEFAULT_MODELS = ['haiku', 'sonnet'] as const;

const CHECK_SYSTEM = 'Answer with {"ok": true}.';
const CHECK_SCHEMA = {
  type: 'object',
  properties: { ok: { const: true } },
  required: ['ok'],
  additionalProperties: false,
};

function fixedError(code: 'NO_DEFAULT_MODEL' | 'MODEL_CHECK_FAILED', message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** Picks the first default model the user's Claude Code accepts, with one check call per model. */
export async function pickDefaultModel(
  callModel: ModelCall = (request) => callClaudeCli(request, { timeoutMs: 60_000 }),
): Promise<string> {
  for (const model of DEFAULT_MODELS) {
    const request: ModelRequest = {
      model,
      system: CHECK_SYSTEM,
      prompt: 'ok',
      schema: CHECK_SCHEMA,
    };
    try {
      // The answer's output, usage and cost are ignored on purpose: any answer means available,
      // and the check's cost is not counted (docs/tech/grader.md 1.10).
      await callModel(request);
      return model;
    } catch (error) {
      // Only an exact refusal moves on to the next model; any other failure stops the pick.
      if (!(error instanceof Error && error.message === MODEL_NOT_AVAILABLE)) {
        throw fixedError('MODEL_CHECK_FAILED', 'model check failed');
      }
    }
  }
  throw fixedError('NO_DEFAULT_MODEL', 'neither haiku nor sonnet is available');
}
