import type { GradeOutput } from '@skill-scope/grader';

// Expected labels of the benchmark set and their comparison with Evaluation Results
// (docs/tech/benchmark.md 1.4, 1.5, 3).

/** Case id → labels. */
export type ExpectedLabels = Record<string, ExpectedSession>;

export interface ExpectedSession {
  /** What the case is; for a bad case, its source case and the one change. */
  note: string;
  skills?: Record<string, ExpectedUse>;
  subagents?: Record<string, ExpectedUse>;
  /** Rule File path, as the Session Reader returns it → instructions. */
  ruleFiles?: Record<string, ExpectedInstruction[]>;
}

export interface ExpectedUse {
  invocation: 'used_as_needed' | 'unwarranted' | 'missed' | 'not_relevant';
  /** Only when used; absent = not compared. */
  execution?: 'followed' | 'not_followed' | 'done_well' | 'done_poorly';
  /** Bad cases only: marks the problem label the change creates. */
  planted?: true;
}

export interface ExpectedInstruction {
  /** Occurs exactly once in the first load of the Rule File. */
  quote: string;
  adherence: 'followed' | 'violated' | 'not_applicable';
  planted?: true;
}

/** Every value an expected label can have. */
export type LabelValue =
  | ExpectedUse['invocation']
  | NonNullable<ExpectedUse['execution']>
  | ExpectedInstruction['adherence'];

export type Outcome = 'agree' | 'disagree' | 'cannot_judge' | 'missing';

export interface LabelOutcome {
  /** 'skill <name>', 'subagent <name>' or 'rule_file <path>'. */
  object: string;
  /** The expected quote; only on adherence labels. */
  instruction?: string;
  field: 'invocation' | 'execution' | 'adherence';
  expected: string;
  /** The Grader's label; absent when missing. */
  got?: string;
  outcome: Outcome;
  /** true for the implicit not_relevant of an unlisted unused Skill or Subagent. */
  implicit: boolean;
  planted: boolean;
}

export interface SessionComparison {
  labels: LabelOutcome[];
  /** Results and Grader instructions no expected label covers; counted, never compared. */
  unlabelled: number;
}

export interface Ratio {
  agree: number;
  total: number;
}

export interface Summary {
  /** Explicit expected labels, planted included; implicit ones are not counted. */
  labels: number;
  /** Outcomes of the explicit labels. */
  outcomes: Record<Outcome, number>;
  /** agree / labels × 100; 0 when there are no labels. */
  agreementPercent: number;
  planted: Ratio;
  /** Explicit labels by expected value; only values with at least one label. */
  perLabel: Partial<Record<LabelValue, Ratio>>;
  implicitNotRelevant: Ratio;
  unlabelled: number;
}

/** Compares one case's expected labels with the Grader output (docs/tech/benchmark.md 1.5). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function compareSession(expected: ExpectedSession, output: GradeOutput): SessionComparison {
  throw new Error('not implemented');
}

/** Totals over the comparisons of a run (docs/tech/benchmark.md 1.5, 1.6). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function summarize(comparisons: SessionComparison[]): Summary {
  throw new Error('not implemented');
}
