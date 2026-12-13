// The grading request options of docs/tech/web.md 1.4, shared by the mock route and the grading dialog.
import type { GradingOptions } from './api.ts';

export const MODEL_ALIASES = ['sonnet', 'opus', 'haiku'] as const; // Claude Code --model aliases
export const GRADING_DEFAULTS = { days: 7, skipChangedWithinMinutes: 30, limit: 20 } as const;

/** The options with defaults filled in, or a message naming the first field that fails (web.md 1.4). */
export function checkGradingOptions(value: unknown): Required<GradingOptions> | string {
  void value;
  throw new Error('not implemented');
}
