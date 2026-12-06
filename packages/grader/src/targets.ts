/* eslint-disable @typescript-eslint/no-unused-vars -- stub parameters until the feat(grader) commit */
import type { Session, SkillInvocation } from '@skill-scope/session-reader';

import type { EventPath } from './result.js';

/** One use of a Skill (with its source) or one spawning call of a Subagent. */
export interface Use {
  at: EventPath;
  /** Skills only. */
  source?: SkillInvocation['source'];
}

export interface UsedTarget {
  kind: 'skill' | 'subagent';
  name: string;
  /** From the offered list, when offered. */
  description?: string;
  /** In depth-first walk order. */
  uses: Use[];
}

export interface UnusedTarget {
  kind: 'skill' | 'subagent';
  name: string;
  description?: string;
}

export interface RuleFileTarget {
  path: string;
  /** First load's content, '\r\n' normalised to '\n'. */
  content: string;
  /** SHA-256 hex of content. */
  contentHash: string;
  /** eventIndex of the first later load whose content differs. */
  boundary?: number;
}

export interface Targets {
  usedSkills: UsedTarget[];
  usedSubagents: UsedTarget[];
  unused: UnusedTarget[];
  ruleFiles: RuleFileTarget[];
}

export function pickTargets(session: Session): Targets {
  throw new Error('not implemented');
}
