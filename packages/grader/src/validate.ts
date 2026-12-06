/* eslint-disable @typescript-eslint/no-unused-vars -- stub parameters until the feat(grader) commit */
import type { Session } from '@skill-scope/session-reader';

import type { RuleFileResult, SkillResult, SubagentResult } from './result.js';
import type { RuleFileTarget, UnusedTarget, UsedTarget } from './targets.js';

/** The fixed reason of a grader_failed result. */
export const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';

/** A used Skill or Subagent call's output as a result, or undefined when it is invalid. */
export function validateUsed(
  output: unknown,
  target: Pick<UsedTarget, 'kind' | 'name'>,
  session: Session,
): SkillResult | SubagentResult | undefined {
  throw new Error('not implemented');
}

/** One result per requested object, in requested order; grader_failed for each invalid one. */
export function validateUnused(
  output: unknown,
  targets: readonly Pick<UnusedTarget, 'kind' | 'name'>[],
  session: Session,
): (SkillResult | SubagentResult)[] {
  throw new Error('not implemented');
}

/** A Rule File call's output as a result, or undefined when it is invalid. */
export function validateRuleFile(
  output: unknown,
  target: RuleFileTarget,
  session: Session,
): RuleFileResult | undefined {
  throw new Error('not implemented');
}
