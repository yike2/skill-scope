import type { EvaluationResult } from './result.ts';

// Masking of fixed secret formats in the model-written text (docs/tech/grader.md 1.9).

/** Replaces each match of the fixed formats, in order, with '****'. Same input, same output. */
export function mask(text: string): string {
  void text;
  throw new Error('not implemented');
}

/** A copy of the result with quote, reason, cause, suggestion.change and suggestion.reason masked at every level. */
export function maskResult(result: EvaluationResult): EvaluationResult {
  void result;
  throw new Error('not implemented');
}
