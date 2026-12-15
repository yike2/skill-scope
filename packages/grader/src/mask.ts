import type { EvaluationResult, InstructionResult, Suggestion } from './result.ts';

// Masking of fixed secret formats in the model-written text (docs/tech/grader.md 1.9).

/**
 * Applied in order, each match replaced whole. Used only with replace, which resets lastIndex.
 * The email rule is quadratic on a long run of local-part characters without `@`; it relies on
 * the 1,000-character cap of every masked field (docs/tech/grader.md 1.5).
 */
const MASKED: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{32,}/g,
  /(?<![A-Za-z0-9_-])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}/g,
  /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{22,}/g,
  /(?<![A-Za-z0-9])AKIA[A-Z0-9]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9_-])xox[bpar]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9_-])ssr_[A-Za-z0-9_-]{43,}/g,
  /[A-Za-z0-9._%+-]+@(?!\d+x[.-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g,
];

/** Replaces each match of the fixed formats, in order, with '****'. Same input, same output. */
export function mask(text: string): string {
  return MASKED.reduce((masked, pattern) => masked.replace(pattern, '****'), text);
}

function maskSuggestion(suggestion: Suggestion): Suggestion {
  return { ...suggestion, change: mask(suggestion.change), reason: mask(suggestion.reason) };
}

// Spreading keeps the key order of the input; absent optional fields stay absent.
function maskInstruction(instruction: InstructionResult): InstructionResult {
  return {
    ...instruction,
    quote: mask(instruction.quote),
    reason: mask(instruction.reason),
    ...(instruction.cause !== undefined && { cause: mask(instruction.cause) }),
    ...(instruction.suggestion !== undefined && {
      suggestion: maskSuggestion(instruction.suggestion),
    }),
  };
}

/** A copy of the result with quote, reason, cause, suggestion.change and suggestion.reason masked at every level. */
export function maskResult(result: EvaluationResult): EvaluationResult {
  if ('instructions' in result) {
    return {
      ...result,
      reason: mask(result.reason),
      instructions: result.instructions.map(maskInstruction),
    };
  }
  return {
    ...result,
    reason: mask(result.reason),
    ...(result.quote !== undefined && { quote: mask(result.quote) }),
    ...(result.cause !== undefined && { cause: mask(result.cause) }),
    ...(result.suggestion !== undefined && { suggestion: maskSuggestion(result.suggestion) }),
  };
}
