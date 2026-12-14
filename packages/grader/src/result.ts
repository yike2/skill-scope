// Output and model-call types of the Grader (docs/tech/grader.md, section 3).

export interface GradeOptions {
  /** Passed to callModel and recorded in grader.model, e.g. 'haiku' or 'claude-sonnet-5-5'. */
  model: string;
  /** Default: callClaudeCli. */
  callModel?: ModelCall;
  /** Default 400_000. */
  maxSessionChars?: number;
  /** Called once for each model answer without a usable cost (`costUsd` absent), so the caller can report it. */
  onNoCost?: () => void;
}

/** One plain function per way of reaching a model. Rejects when the call fails. */
export type ModelCall = (request: ModelRequest) => Promise<ModelResponse>;

export interface ModelRequest {
  model: string;
  system: string;
  prompt: string;
  /** JSON Schema of the structured output. */
  schema: object;
}

export interface ModelResponse {
  /** Checked by the Grader, never trusted. */
  output: unknown;
  usage: ModelUsage[];
  /** Estimated cost of the call in US dollars, as the CLI or API reports it. Absent: the answer gave no usable cost; counted as 0. */
  costUsd?: number;
}

export interface ModelUsage {
  /** Full model name as the CLI or API reports it. */
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type GradeOutput = GradedSession | SkippedSession;

export interface GradedSession {
  status: 'graded';
  sessionId: string;
  grader: { model: string; promptVersion: string };
  /** Summed per model over every call that returned. */
  usage: ModelUsage[];
  /**
   * Estimated cost in US dollars, summed over every call that returned (the API price of the
   * tokens, not money charged with a subscription). The Grader always sets it; absent only in
   * outputs saved before it existed, and then read as 0.
   */
  estimatedCostUsd?: number;
  results: EvaluationResult[];
}

export interface SkippedSession {
  status: 'skipped';
  sessionId: string;
  reason: 'session_too_long';
  /** Rendered length at the last shortening level. */
  chars: number;
  limit: number;
}

export type EvaluationResult = SkillResult | SubagentResult | RuleFileResult;

/** [12], [14, 3] */
export type EventPath = number[];

export type Invocation =
  'used_as_needed' | 'missed' | 'unwarranted' | 'not_relevant' | 'cannot_judge';

export type CannotJudgeCause = 'grader_failed' | 'insufficient_evidence';

export interface Suggestion {
  /** At most 1,000 characters. */
  change: string;
  /** At most 1,000 characters. */
  reason: string;
}

export interface SkillResult {
  target: { kind: 'skill'; name: string };
  /** At most 1,000 characters. */
  reason: string;
  invocation: Invocation;
  /** Only when used. */
  execution?: 'followed' | 'not_followed' | 'cannot_judge';
  evidence: EventPath[];
  /** When any label is cannot_judge. */
  cannotJudgeCause?: CannotJudgeCause;
  /** Only with grader_failed: what went wrong (docs/tech/grader.md 1.6). */
  failure?: string;
  /**
   * Only when a problem is found: the model's copy of the part of its body or description the
   * problem concerns, not checked against it. At most 1,000 characters.
   */
  quote?: string;
  /** Only when a problem is found: the likely reason. At most 1,000 characters. */
  cause?: string;
  /** Only when a problem is found. */
  suggestion?: Suggestion;
}

export interface SubagentResult {
  target: { kind: 'subagent'; name: string };
  reason: string;
  invocation: Invocation;
  /** Only when used. */
  execution?: 'done_well' | 'done_poorly' | 'cannot_judge';
  evidence: EventPath[];
  cannotJudgeCause?: CannotJudgeCause;
  /** Only with grader_failed. */
  failure?: string;
  /**
   * Only when a problem is found: the model's copy of the part of its description the problem
   * concerns, not checked against it. At most 1,000 characters.
   */
  quote?: string;
  cause?: string;
  suggestion?: Suggestion;
}

export interface RuleFileResult {
  /** contentHash: SHA-256 hex of the first load's content after line-ending normalisation. */
  target: { kind: 'rule_file'; path: string; contentHash: string };
  /** Overall reason, or the fixed text when the call failed. */
  reason: string;
  /** [] only when the call failed. */
  instructions: InstructionResult[];
  cannotJudgeCause?: 'grader_failed';
  /** Only with grader_failed. */
  failure?: string;
}

export interface InstructionResult {
  /**
   * The model's copy of the instruction's wording in the Rule File content, not checked against
   * it. At most 1,000 characters.
   */
  quote: string;
  reason: string;
  adherence: 'followed' | 'violated' | 'not_applicable' | 'cannot_judge';
  evidence: EventPath[];
  cannotJudgeCause?: 'insufficient_evidence';
  /** Only when violated. */
  cause?: string;
  /** Only when violated. */
  suggestion?: Suggestion;
}
