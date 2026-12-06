/* eslint-disable @typescript-eslint/no-unused-vars -- stub parameters until the feat(grader) commit */
import type { ModelRequest, ModelResponse } from './result.js';

/** Runs `claude -p` (docs/tech/grader.md 2.2). Rejects with a fixed message when the call fails. */
export async function callClaudeCli(
  request: ModelRequest,
  options: { command?: string; timeoutMs?: number } = {},
): Promise<ModelResponse> {
  throw new Error('not implemented');
}
