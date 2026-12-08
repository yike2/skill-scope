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
export const USAGE = '';

/** Parses argv (without node and the script). Never throws; opens and reads nothing. */
export function parseCliArgs(args: string[]): ParsedArgs {
  void args;
  throw new Error('not implemented');
}
