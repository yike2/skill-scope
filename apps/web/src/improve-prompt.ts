// The copy prompt for the coding agent (docs/tech/web.md 1.6). Client-safe.
import type { Report } from '@skill-scope/report';
import type { MachineNode } from './report-tree.ts';
import type { ObjectKind } from './report-view.ts';

/**
 * The prompt that asks the coding agent to fix the Skills, Subagents and Rule Files with problems
 * in these Reports (docs/tech/web.md 1.6); '' when none in scope has a problem.
 */
export function improvePrompt(
  runtime: MachineNode['runtime'],
  reports: Report[],
  only?: { kind: ObjectKind; key: string },
): string {
  void runtime;
  void reports;
  void only;
  throw new Error('not implemented');
}
