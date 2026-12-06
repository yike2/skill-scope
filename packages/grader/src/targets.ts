import { createHash } from 'node:crypto';

import type { OfferedItem, Session, SkillInvocation } from '@skill-scope/session-reader';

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

/** Adds a use to the object of that name, creating it on first use. */
function addUse(
  list: UsedTarget[],
  kind: UsedTarget['kind'],
  name: string,
  use: Use,
  offered: OfferedItem[] | undefined,
): void {
  const found = list.find((t) => t.name === name);
  if (found !== undefined) {
    found.uses.push(use);
    return;
  }
  const description = offered?.find((o) => o.name === name)?.description;
  list.push({ kind, name, ...(description === undefined ? {} : { description }), uses: [use] });
}

/** The Skills, Subagents and Rule Files to grade from one Session (docs/tech/grader.md 1.2). */
export function pickTargets(session: Session): Targets {
  const usedSkills: UsedTarget[] = [];
  const usedSubagents: UsedTarget[] = [];

  // One depth-first walk over the Session and its linked Subagent Sessions at every depth.
  const walk = (current: Session, prefix: EventPath): void => {
    current.events.forEach((event, index) => {
      const at = [...prefix, index];
      for (const invocation of current.skillInvocations ?? []) {
        if (invocation.eventIndex === index) {
          const use = { at, source: invocation.source };
          addUse(usedSkills, 'skill', invocation.name, use, session.skillsOffered);
        }
      }
      if (event.type === 'tool_call' && event.subagent !== undefined) {
        const { subagentType } = event.subagent;
        if (subagentType !== undefined) {
          addUse(usedSubagents, 'subagent', subagentType, { at }, session.subagentsOffered);
        }
        walk(event.subagent.session, at);
      }
    });
  };
  walk(session, []);

  const unusedOf = (kind: UnusedTarget['kind'], offered: OfferedItem[], used: UsedTarget[]) =>
    offered
      .filter((o) => !used.some((t) => t.name === o.name))
      .map(({ name, description }) => ({
        kind,
        name,
        ...(description === undefined ? {} : { description }),
      }));

  return {
    usedSkills,
    usedSubagents,
    unused: [
      ...unusedOf('skill', session.skillsOffered ?? [], usedSkills),
      ...unusedOf('subagent', session.subagentsOffered ?? [], usedSubagents),
    ],
    ruleFiles: pickRuleFiles(session),
  };
}

/** The first load of each Rule File path, unless blank, with its boundary (1.2, 1.8). */
function pickRuleFiles(session: Session): RuleFileTarget[] {
  const byPath = new Map<string, { content: string; boundary?: number }>();
  for (const load of session.ruleFiles ?? []) {
    const content = load.content.replaceAll('\r\n', '\n');
    const first = byPath.get(load.path);
    if (first === undefined) byPath.set(load.path, { content });
    else if (first.boundary === undefined && content !== first.content) {
      first.boundary = load.eventIndex;
    }
  }
  return [...byPath]
    .filter(([, { content }]) => content.trim() !== '')
    .map(([path, { content, boundary }]) => ({
      path,
      content,
      contentHash: createHash('sha256').update(content).digest('hex'),
      ...(boundary === undefined ? {} : { boundary }),
    }));
}
