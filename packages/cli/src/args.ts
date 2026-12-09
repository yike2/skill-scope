import { parseArgs } from 'node:util';

import { defaultStorePath } from '@skill-scope/store';

export interface GradeArgs {
  model: string;
  days: number;
  skipChangedWithinMinutes: number;
  limit: number;
  db: string;
}

export type ParsedArgs =
  | { kind: 'help' }
  | { kind: 'grade'; options: GradeArgs }
  | { kind: 'usage_error'; problem: string };

/** Text printed for --help and after a usage error; ends with a newline. Lists only `grade`. */
export const USAGE = `Usage:
  skill-scope grade --model <name> [--days <n>] [--skip-changed-within <minutes>] [--limit <n>] [--db <path>]
  skill-scope <command> --help

Options for grade:
  --model <name>                   Grader model, such as haiku or sonnet (required)
  --days <n>                       Skip Sessions older than n days (default 7)
  --skip-changed-within <minutes>  Skip Sessions changed in the last n minutes (default 30)
  --limit <n>                      Grade at most n Sessions (default 20)
  --db <path>                      Local store (default ~/.skill-scope/skill-scope.db)
`;

const GRADE_OPTIONS = {
  model: { type: 'string' },
  days: { type: 'string' },
  'skip-changed-within': { type: 'string' },
  limit: { type: 'string' },
  db: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

// Fixed problems per parseArgs error code; the error message echoes the given text, so it is never used.
const PARSE_PROBLEMS: Record<string, string> = {
  ERR_PARSE_ARGS_UNKNOWN_OPTION: 'unknown option',
  ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: 'unexpected argument',
  ERR_PARSE_ARGS_INVALID_OPTION_VALUE: 'an option is missing its value or has an invalid one',
};

/** A plain decimal integer within the safe range and at least `min`, else `undefined`. */
function toInteger(value: string, min: number): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : undefined;
}

/** Parses argv (without node and the script). Never throws; opens and reads nothing. */
export function parseCliArgs(args: string[]): ParsedArgs {
  const command = args[0];
  if (command === undefined) return { kind: 'usage_error', problem: 'missing command' };
  if (command === '--help' || command === '-h') return { kind: 'help' };
  if (command !== 'grade') return { kind: 'usage_error', problem: 'unknown command' };

  let values;
  try {
    ({ values } = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: false,
      options: GRADE_OPTIONS,
    }));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const problem = (typeof code === 'string' && PARSE_PROBLEMS[code]) || 'invalid arguments';
    return { kind: 'usage_error', problem };
  }
  if (values.help === true) return { kind: 'help' };

  const usageError = (problem: string): ParsedArgs => ({ kind: 'usage_error', problem });
  if (values.model === undefined) return usageError('--model is required');
  if (values.model === '') return usageError('--model must not be empty');
  const days = toInteger(values.days ?? '7', 1);
  if (days === undefined) return usageError('--days must be an integer ≥ 1');
  const skip = toInteger(values['skip-changed-within'] ?? '30', 0);
  if (skip === undefined) return usageError('--skip-changed-within must be an integer ≥ 0');
  const limit = toInteger(values.limit ?? '20', 1);
  if (limit === undefined) return usageError('--limit must be an integer ≥ 1');
  if (values.db === '') return usageError('--db must not be empty');

  return {
    kind: 'grade',
    options: {
      model: values.model,
      days,
      skipChangedWithinMinutes: skip,
      limit,
      db: values.db ?? defaultStorePath(),
    },
  };
}
