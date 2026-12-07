import type {
  EventPath,
  GradeOutput,
  InstructionResult,
  Invocation,
  SkillResult,
  SkippedSession,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';

// Merged Evaluation Results per Skill, Subagent and Rule File (docs/tech/report.md 1, 3).

export interface Report {
  conditions: Conditions;
  skills: ObjectSummary[];
  subagents: ObjectSummary[];
  ruleFiles: RuleFileSummary[];
}

export interface Conditions {
  /** Distinct grader.model of the graded Sessions, first seen first. */
  graderModels: string[];
  /** Distinct grader.promptVersion of the graded Sessions, first seen first. */
  promptVersions: string[];
  /** In input order, repeats kept. */
  gradedSessionIds: string[];
  /** In input order, repeats kept. */
  skippedSessions: Omit<SkippedSession, 'status'>[];
}

export type Execution = NonNullable<SkillResult['execution'] | SubagentResult['execution']>;
export type Adherence = InstructionResult['adherence'];

/** A Skill or a Subagent, merged by name within its kind. */
export interface ObjectSummary {
  name: string;
  /** Results merged. */
  sessions: number;
  /** Every result, problems included; only labels above 0. */
  invocation: Partial<Record<Invocation, number>>;
  execution: Partial<Record<Execution, number>>;
  /** Results with cannotJudgeCause 'grader_failed'. */
  graderFailed: number;
  problems: Problem[];
}

/** A Rule File, merged by path; contentHash is not used. */
export interface RuleFileSummary {
  path: string;
  sessions: number;
  /** Every instruction of every result; only labels above 0. */
  adherence: Partial<Record<Adherence, number>>;
  /** Rule File results with cannotJudgeCause 'grader_failed' (no instructions). */
  graderFailed: number;
  problems: Problem[];
}

export interface Problem {
  /** The merge key; absent = problems without a quote. */
  quote?: string;
  occurrences: Occurrence[];
}

export interface Occurrence {
  sessionId: string;
  /** [invocation, execution?] or [adherence]. */
  labels: (Invocation | Execution | Adherence)[];
  /** What the agent did. */
  reason: string;
  evidence: EventPath[];
  cause?: string;
  suggestion?: Suggestion;
}

/** Merges the Evaluation Results of the given Grader outputs (docs/tech/report.md 2). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function buildReport(outputs: GradeOutput[]): Report {
  throw new Error('not implemented');
}
