/* eslint-disable @typescript-eslint/no-unused-vars -- stub parameters until the feat(grader) commit */
import type { Session } from '@skill-scope/session-reader';

import type { GradeOptions, GradeOutput } from './result.js';

/** Grades every Skill, Subagent and Rule File of one Session (docs/tech/grader.md 2). */
export async function grade(session: Session, options: GradeOptions): Promise<GradeOutput> {
  throw new Error('not implemented');
}
