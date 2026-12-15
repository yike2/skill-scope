// The grading request options of docs/tech/web.md 1.4, shared by the server, the mock route and the grading dialog.
import type { CheckedGradingOptions } from './api.ts';

export const MODEL_ALIASES = ['sonnet', 'opus', 'haiku'] as const; // Claude Code --model aliases
export const GRADING_DEFAULTS = { days: 7, skipChangedWithinMinutes: 30, limit: 20 } as const;
/** The CLI's default spending cap in US dollars, DEFAULT_MAX_COST_USD in packages/cli/src/args.ts (LAND-14 checks it); also the cap of every web-started run. */
export const DEFAULT_MAX_COST_USD = 5;

// The CLI's model rule (packages/cli/src/args.ts): no leading "-", no path or shell characters.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

// The limit as given, its default when undefined, or null when it is not a safe integer >= min.
function limitOf(value: unknown, fallback: number, min: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) return null;
  return value;
}

/** The options with defaults filled in, or a message naming the first field that fails (web.md 1.4). */
export function checkGradingOptions(value: unknown): CheckedGradingOptions | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'The body must be a JSON object';
  }
  const body = value as Record<string, unknown>;
  // An absent model is the default with fallback and is left out of the result.
  const { model } = body;
  if (model !== undefined && (typeof model !== 'string' || !MODEL_RE.test(model))) {
    return 'The model must be 1 to 100 letters, digits, dots, underscores, colons or hyphens, starting with a letter or digit';
  }
  const days = limitOf(body.days, GRADING_DEFAULTS.days, 1);
  if (days === null) return 'The days must be an integer of at least 1';
  const skipChangedWithinMinutes = limitOf(
    body.skipChangedWithinMinutes,
    GRADING_DEFAULTS.skipChangedWithinMinutes,
    0,
  );
  if (skipChangedWithinMinutes === null) {
    return 'The skipChangedWithinMinutes must be an integer of at least 0';
  }
  const limit = limitOf(body.limit, GRADING_DEFAULTS.limit, 1);
  if (limit === null) return 'The limit must be an integer of at least 1';
  const limits = { days, skipChangedWithinMinutes, limit };
  return model === undefined ? limits : { model, ...limits };
}
