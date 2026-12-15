import { parseArgs } from 'node:util';

import { defaultStorePath } from '@skill-scope/store';

import cliPackage from '../package.json' with { type: 'json' };
import { checkServerUrl } from './config.ts';

export interface GradeArgs {
  /** Absent: the default, haiku or else sonnet (docs/tech/grader.md 1.10). */
  model?: string;
  days: number;
  skipChangedWithinMinutes: number;
  limit: number;
  /** Spending cap of the run in US dollars. */
  maxCostUsd: number;
  db: string;
}

export interface ReportArgs {
  db: string;
}

export interface ConnectArgs {
  server: string; // the origin from checkServerUrl
  withToken: boolean;
  name?: string; // --name as given; the server's rule decides
}

export type ParsedArgs =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'grade'; options: GradeArgs }
  | { kind: 'report'; options: ReportArgs }
  | { kind: 'connect'; options: ConnectArgs }
  | { kind: 'daemon' }
  | { kind: 'usage_error'; problem: string };

/** The CLI's version, from `packages/cli/package.json`; printed by `--version`. */
export const VERSION: string = cliPackage.version;

/** The spending cap of a grading run when none is given, in US dollars: the `--max-cost` default and the cap of every web-started run (docs/tech/daemon.md 1.5). */
export const DEFAULT_MAX_COST_USD = 5;

/** The fixed line `bin.ts` writes to stderr after every non-zero exit. */
export const UPDATE_HINT =
  'skill-scope: if this keeps failing, check your version with "skill-scope --version" and install the latest release: https://github.com/yike2/skill-scope/releases/latest';

/** Text printed for --help and after a usage error; ends with a newline. */
export const USAGE = `Usage:
  skill-scope grade [--model <name>] [--days <n>] [--skip-changed-within <minutes>] [--limit <n>] [--max-cost <usd>] [--db <path>]
  skill-scope report [--db <path>]
  skill-scope connect --server <url> [--name <name>] [--with-token]
  skill-scope daemon
  skill-scope <command> --help
  skill-scope --version

Options for grade:
  --model <name>                   Grader model, such as haiku or sonnet (default: haiku, or sonnet when haiku is not available; a given model never falls back)
  --days <n>                       Skip Sessions older than n days (default 7)
  --skip-changed-within <minutes>  Skip Sessions changed in the last n minutes (default 30)
  --limit <n>                      Grade at most n Sessions (default 20)
  --max-cost <usd>                 Stop starting Sessions once the run's estimated cost reaches this many US dollars (default ${DEFAULT_MAX_COST_USD})
  --db <path>                      Local store (default ~/.skill-scope/skill-scope.db)

The estimated cost is the API price of the tokens; with a Claude subscription it is not money charged. The Session in progress finishes, so a run can go over the cap by one Session's cost. Without --model, each run first makes one small check call (two if haiku is refused), not counted in the estimated cost.

Options for report:
  --db <path>                      Local store (default ~/.skill-scope/skill-scope.db)

Options for connect:
  --server <url>                   Server: https, or http for localhost, 127.0.0.1 or [::1] (required)
  --name <name>                    Runtime name for the browser authorization (default: this machine's host name)
  --with-token                     Read a token from the Runtimes page instead, from a prompt or from piped stdin
  On a terminal without --with-token, connect opens the browser to authorize this machine. Piped stdin is read as a token. The token is never an argument.
`;

const GRADE_OPTIONS = {
  model: { type: 'string' },
  days: { type: 'string' },
  'skip-changed-within': { type: 'string' },
  limit: { type: 'string' },
  'max-cost': { type: 'string' },
  db: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

const CONNECT_OPTIONS = {
  server: { type: 'string' },
  name: { type: 'string' },
  'with-token': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

const HELP_ONLY = {
  help: { type: 'boolean', short: 'h' },
} as const;

const REPORT_OPTIONS = {
  db: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

// Fixed problems per parseArgs error code; the error message echoes the given text, so it is never used.
const PARSE_PROBLEMS: Record<string, string> = {
  ERR_PARSE_ARGS_UNKNOWN_OPTION: 'unknown option',
  ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: 'unexpected argument',
  ERR_PARSE_ARGS_INVALID_OPTION_VALUE: 'an option is missing its value or has an invalid one',
};

/** The fixed problem for an error thrown by parseArgs. */
function parseProblem(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return (typeof code === 'string' && PARSE_PROBLEMS[code]) || 'invalid arguments';
}

function usageError(problem: string): ParsedArgs {
  return { kind: 'usage_error', problem };
}

/** A plain decimal integer within the safe range and at least `min`, else `undefined`. */
function toInteger(value: string, min: number): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : undefined;
}

/** A positive number of US dollars with at most two decimals, else `undefined`. */
function toUsd(value: string): number | undefined {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Parses argv (without node and the script). Never throws; opens and reads nothing. */
export function parseCliArgs(args: string[]): ParsedArgs {
  const command = args[0];
  if (command === undefined) return usageError('missing command');
  if (command === '--help' || command === '-h') return { kind: 'help' };
  if (command === '--version') return { kind: 'version' };
  if (command === 'connect') return parseConnect(args.slice(1));
  if (command === 'daemon') {
    let daemonValues;
    try {
      ({ values: daemonValues } = parseArgs({
        args: args.slice(1),
        strict: true,
        allowPositionals: false,
        options: HELP_ONLY,
      }));
    } catch (error) {
      return usageError(parseProblem(error));
    }
    return daemonValues.help === true ? { kind: 'help' } : { kind: 'daemon' };
  }
  if (command === 'report') {
    let reportValues;
    try {
      ({ values: reportValues } = parseArgs({
        args: args.slice(1),
        strict: true,
        allowPositionals: false,
        options: REPORT_OPTIONS,
      }));
    } catch (error) {
      return usageError(parseProblem(error));
    }
    if (reportValues.help === true) return { kind: 'help' };
    if (reportValues.db === '') return usageError('--db must not be empty');
    return { kind: 'report', options: { db: reportValues.db ?? defaultStorePath() } };
  }
  if (command !== 'grade') return usageError('unknown command');

  let values;
  try {
    ({ values } = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: false,
      options: GRADE_OPTIONS,
    }));
  } catch (error) {
    return usageError(parseProblem(error));
  }
  if (values.help === true) return { kind: 'help' };

  if (values.model === '') return usageError('--model must not be empty');
  const days = toInteger(values.days ?? '7', 1);
  if (days === undefined) return usageError('--days must be an integer ≥ 1');
  const skip = toInteger(values['skip-changed-within'] ?? '30', 0);
  if (skip === undefined) return usageError('--skip-changed-within must be an integer ≥ 0');
  const limit = toInteger(values.limit ?? '20', 1);
  if (limit === undefined) return usageError('--limit must be an integer ≥ 1');
  const maxCostUsd =
    values['max-cost'] === undefined ? DEFAULT_MAX_COST_USD : toUsd(values['max-cost']);
  if (maxCostUsd === undefined) {
    return usageError(
      '--max-cost must be a positive number of US dollars with at most two decimals',
    );
  }
  if (values.db === '') return usageError('--db must not be empty');

  const options: GradeArgs = {
    days,
    skipChangedWithinMinutes: skip,
    limit,
    maxCostUsd,
    db: values.db ?? defaultStorePath(),
  };
  if (values.model !== undefined) options.model = values.model;
  return { kind: 'grade', options };
}

/** `connect --server <url> [--name <name>] [--with-token]`: the token is never an argument, so any other option or positional is refused. */
function parseConnect(args: string[]): ParsedArgs {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: CONNECT_OPTIONS,
    }));
  } catch (error) {
    return usageError(parseProblem(error));
  }
  if (values.help === true) return { kind: 'help' };
  if (values.server === undefined) return usageError('--server is required');
  // The value is never echoed.
  const server = checkServerUrl(values.server);
  if (server === undefined) {
    return usageError(
      '--server must be an https URL with no path (http only for localhost, 127.0.0.1 or [::1])',
    );
  }
  const options: ConnectArgs = { server, withToken: values['with-token'] === true };
  // The mode check is connect's (docs/tech/daemon.md 1.2).
  if (values.name !== undefined) options.name = values.name;
  return { kind: 'connect', options };
}
