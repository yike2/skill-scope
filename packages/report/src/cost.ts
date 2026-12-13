import type { GradeOutput } from '@skill-scope/grader';

// The estimated cost of Grader outputs and its format (docs/tech/report.md 3). The estimated cost
// is the API price of the tokens; with a Claude subscription it is not money charged.

/** The estimated cost of one Grader output: estimatedCostUsd of a graded one, else 0. */
export function estimatedCostUsd(output: GradeOutput): number {
  void output;
  throw new Error('not implemented');
}

/** `$` and the amount with two decimals, no grouping: 0.4 → "$0.40", 5 → "$5.00". */
export function formatUsd(usd: number): string {
  void usd;
  throw new Error('not implemented');
}
