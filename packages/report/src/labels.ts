import type { Invocation } from '@skill-scope/grader';

import type { Adherence, Execution } from './build.ts';

// One short description per label and field, in the Grader prompt's words
// (packages/grader/src/prompts.ts), shared by the report legend, the web badges' tooltips and the
// /docs Labels page (docs/tech/report.md 1.8). Keys are in label order.

export type LabelField = 'invocation' | 'execution' | 'adherence';

export interface LabelDescriptions {
  invocation: Record<Invocation, string>;
  execution: Record<Execution, string>;
  adherence: Record<Adherence, string>;
}

const CANNOT_JUDGE = 'The Session does not show enough to judge.';

export const LABEL_DESCRIPTIONS: LabelDescriptions = {
  invocation: {
    used_as_needed: 'Used, and the task called for it.',
    unwarranted: 'Used, but the task did not call for it.',
    missed: 'Not used, but the task called for it.',
    not_relevant: 'Not used, and the task did not call for it.',
    cannot_judge: CANNOT_JUDGE,
  },
  execution: {
    followed: "The agent followed the Skill's content.",
    not_followed: "The agent did not follow the Skill's content.",
    done_well: 'The delegated subtask was done well.',
    done_poorly: 'The delegated subtask was done poorly.',
    cannot_judge: CANNOT_JUDGE,
  },
  adherence: {
    followed: 'The agent followed the instruction.',
    violated: 'The agent broke the instruction.',
    not_applicable: 'The instruction never applied.',
    cannot_judge: CANNOT_JUDGE,
  },
};

/** The description of the label in that field; undefined for a label of another field. */
export function labelDescription(
  field: LabelField,
  label: Invocation | Execution | Adherence,
): string | undefined {
  const descriptions: Partial<Record<string, string>> = LABEL_DESCRIPTIONS[field];
  return Object.hasOwn(descriptions, label) ? descriptions[label] : undefined;
}
