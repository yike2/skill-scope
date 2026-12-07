import type { Session } from '@skill-scope/session-reader';

import { resolvePath } from './render.js';
import type {
  EventPath,
  InstructionResult,
  Invocation,
  RuleFileResult,
  SkillResult,
  SubagentResult,
  Suggestion,
} from './result.js';
import type { RuleFileTarget, UnusedTarget, UsedTarget } from './targets.js';

// Checks of every model output in code (docs/tech/grader.md 1.5, 1.6). Every function takes an
// `unknown` output, never throws on it, and copies only the fields of section 3 into results.

/** The fixed reason of a grader_failed result. */
export const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';

type Kind = UsedTarget['kind'];
type Obj = Record<string, unknown>;

const USED = ['used_as_needed', 'unwarranted', 'cannot_judge'] as const;
const UNUSED = ['missed', 'not_relevant', 'cannot_judge'] as const;
const SKILL_EXECUTION = ['followed', 'not_followed', 'cannot_judge'] as const;
const SUBAGENT_EXECUTION = ['done_well', 'done_poorly', 'cannot_judge'] as const;
const ADHERENCE = ['followed', 'violated', 'not_applicable', 'cannot_judge'] as const;
const PROBLEMS = ['missed', 'unwarranted', 'not_followed', 'done_poorly', 'violated'];
const NO_EVIDENCE_NEEDED = ['not_relevant', 'not_applicable', 'cannot_judge'];

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 1000;
}

function label<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.find((l) => l === value);
}

/** Pointers that resolve to events, all below the boundary when there is one. */
function evidenceOf(value: unknown, session: Session, boundary?: number): EventPath[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const paths: EventPath[] = [];
  for (const path of value) {
    if (!Array.isArray(path) || !path.every((n): n is number => Number.isInteger(n))) {
      return undefined;
    }
    const [first] = path;
    if (first === undefined || resolvePath(session, path) === undefined) return undefined;
    if (boundary !== undefined && first >= boundary) return undefined;
    paths.push([...path]);
  }
  return paths;
}

interface Checked {
  reason: string;
  evidence: EventPath[];
  cannotJudge: boolean;
  suggestion?: Suggestion;
}

/** The checks shared by a result and an instruction, given its labels already checked. */
function check(
  item: Obj,
  labels: string[],
  session: Session,
  boundary?: number,
): Checked | undefined {
  if (!isText(item.reason)) return undefined;
  const evidence = evidenceOf(item.evidence, session, boundary);
  if (evidence === undefined) return undefined;
  if (evidence.length === 0 && !labels.every((l) => NO_EVIDENCE_NEEDED.includes(l))) {
    return undefined;
  }
  // A suggestion is checked whenever present, and kept only on a problem.
  let suggestion: Suggestion | undefined;
  const value = item.suggestion;
  if (value !== undefined) {
    if (!isObj(value) || !isText(value.change) || !isText(value.reason)) return undefined;
    suggestion = { change: value.change, reason: value.reason };
  }
  const problem = labels.some((l) => PROBLEMS.includes(l));
  if (problem && suggestion === undefined) return undefined;
  return {
    reason: item.reason,
    evidence,
    cannotJudge: labels.includes('cannot_judge'),
    ...(problem && suggestion !== undefined ? { suggestion } : {}),
  };
}

/** The fields of a Skill or Subagent result other than target and a kind's own execution. */
type Body = Omit<SkillResult, 'target' | 'execution'> & { execution?: 'cannot_judge' };

function body(invocation: Invocation, checked: Checked): Body {
  return {
    reason: checked.reason,
    invocation,
    evidence: checked.evidence,
    ...(checked.cannotJudge ? { cannotJudgeCause: 'insufficient_evidence' as const } : {}),
    ...(checked.suggestion === undefined ? {} : { suggestion: checked.suggestion }),
  };
}

function withTarget(
  target: { kind: Kind; name: string },
  fields: Body,
): SkillResult | SubagentResult {
  const { name } = target;
  return target.kind === 'skill'
    ? { target: { kind: 'skill' as const, name }, ...fields }
    : { target: { kind: 'subagent' as const, name }, ...fields };
}

/** A used Skill or Subagent call's output as a result, or undefined when it is invalid. */
export function validateUsed(
  output: unknown,
  target: Pick<UsedTarget, 'kind' | 'name' | 'description' | 'uses'>,
  session: Session,
): SkillResult | SubagentResult | undefined {
  if (!isObj(output)) return undefined;
  const invocation = label(output.invocation, USED);
  if (invocation === undefined) return undefined;
  const { name } = target;
  if (target.kind === 'skill') {
    const execution = label(output.execution, SKILL_EXECUTION);
    const checked = execution && check(output, [invocation, execution], session);
    return checked && { target: { kind: 'skill', name }, ...body(invocation, checked), execution };
  }
  const execution = label(output.execution, SUBAGENT_EXECUTION);
  const checked = execution && check(output, [invocation, execution], session);
  return checked && { target: { kind: 'subagent', name }, ...body(invocation, checked), execution };
}

/** One result per requested object, in requested order; grader_failed for each invalid one. */
export function validateUnused(
  output: unknown,
  targets: readonly Pick<UnusedTarget, 'kind' | 'name' | 'description'>[],
  session: Session,
): (SkillResult | SubagentResult)[] {
  const items = isObj(output) && Array.isArray(output.items) ? output.items : [];
  return targets.map((target) => {
    const matches = items.filter(
      (item): item is Obj => isObj(item) && item.kind === target.kind && item.name === target.name,
    );
    return (
      (matches.length === 1 && unusedResult(matches[0], target, session)) ||
      failedObject(target, false)
    );
  });
}

function unusedResult(
  item: Obj | undefined,
  target: Pick<UnusedTarget, 'kind' | 'name' | 'description'>,
  session: Session,
): SkillResult | SubagentResult | undefined {
  const invocation = label(item?.invocation, UNUSED);
  if (item === undefined || invocation === undefined) return undefined;
  const checked = check(item, [invocation], session);
  return checked && withTarget(target, body(invocation, checked));
}

/** A Rule File call's output as a result, or undefined when it is invalid. */
export function validateRuleFile(
  output: unknown,
  target: RuleFileTarget,
  session: Session,
): RuleFileResult | undefined {
  if (!isObj(output) || !isText(output.reason)) return undefined;
  const { instructions } = output;
  if (!Array.isArray(instructions) || instructions.length === 0) return undefined;
  const results: InstructionResult[] = [];
  for (const item of instructions) {
    if (!isObj(item)) return undefined;
    const { quote } = item;
    if (typeof quote !== 'string' || quote === '' || !target.content.includes(quote)) {
      return undefined;
    }
    const adherence = label(item.adherence, ADHERENCE);
    if (adherence === undefined) return undefined;
    const checked = check(item, [adherence], session, target.boundary);
    if (checked === undefined) return undefined;
    results.push({
      quote,
      reason: checked.reason,
      adherence,
      evidence: checked.evidence,
      ...(checked.cannotJudge ? { cannotJudgeCause: 'insufficient_evidence' as const } : {}),
      ...(checked.suggestion === undefined ? {} : { suggestion: checked.suggestion }),
    });
  }
  return { target: ruleFileTarget(target), reason: output.reason, instructions: results };
}

function ruleFileTarget(target: RuleFileTarget): RuleFileResult['target'] {
  return { kind: 'rule_file', path: target.path, contentHash: target.contentHash };
}

/** The grader_failed result of a Skill or Subagent; a used one also gets execution. */
export function failedObject(
  target: { kind: Kind; name: string },
  used: boolean,
): SkillResult | SubagentResult {
  return withTarget(target, {
    reason: GRADER_FAILED_REASON,
    invocation: 'cannot_judge',
    ...(used ? { execution: 'cannot_judge' as const } : {}),
    evidence: [],
    cannotJudgeCause: 'grader_failed',
  });
}

/** The grader_failed result of a Rule File. */
export function failedRuleFile(target: RuleFileTarget): RuleFileResult {
  return {
    target: ruleFileTarget(target),
    reason: GRADER_FAILED_REASON,
    instructions: [],
    cannotJudgeCause: 'grader_failed',
  };
}
