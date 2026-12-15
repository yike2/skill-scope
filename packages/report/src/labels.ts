import type { Invocation } from '@skill-scope/grader';

import type { Adherence, Execution } from './build.ts';

export type LabelField = 'invocation' | 'execution' | 'adherence';

export interface LabelDescriptions {
  invocation: Record<Invocation, string>;
  execution: Record<Execution, string>;
  adherence: Record<Adherence, string>;
}

export const LABEL_DESCRIPTIONS = {} as LabelDescriptions;

export function labelDescription(
  field: LabelField,
  label: Invocation | Execution | Adherence,
): string | undefined {
  throw new Error(`not implemented: ${field} ${label}`);
}
