import type { GradeOutput } from '@skill-scope/grader';
import type { ReactNode } from 'react';

/** One stored Grader output, arranged per Skill, Subagent and Rule File (web.md 1.7, skill §20). */
export function UploadDetails({ output }: { output: GradeOutput }): ReactNode {
  void output;
  throw new Error('not implemented');
}
