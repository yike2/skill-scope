import { createHash } from 'node:crypto';

import type {
  RuleFileLoad,
  Session,
  SessionEvent,
  SkillInvocation,
  SubagentSession,
  ToolCallEvent,
} from '@skill-scope/session-reader';
import { describe, expect, it } from 'vitest';

import { pickTargets } from './targets.js';

const TS = '2026-01-01T00:00:00.000Z';

function session(events: SessionEvent[], extra: Partial<Session> = {}): Session {
  return {
    agent: 'claude-code',
    sessionId: 'session-1',
    metadata: {},
    events,
    unlinkedSubagents: [],
    warnings: [],
    ...extra,
  };
}

function user(text = 'Placeholder text.'): SessionEvent {
  return { type: 'user', timestamp: TS, text, meta: false };
}

let toolIds = 0;
function call(name: string, subagent?: SubagentSession): ToolCallEvent {
  toolIds += 1;
  return {
    type: 'tool_call',
    timestamp: TS,
    id: `toolu_${toolIds}`,
    name,
    input: {},
    result: { timestamp: TS, output: 'ok', isError: false },
    ...(subagent === undefined ? {} : { subagent }),
  };
}

function spawn(subagentType: string | undefined, child: Session): ToolCallEvent {
  return call(
    'Agent',
    subagentType === undefined ? { session: child } : { subagentType, session: child },
  );
}

/** `count` filler events; the ones at the given indexes are replaced. */
function events(count: number, at: Record<number, SessionEvent> = {}): SessionEvent[] {
  return Array.from({ length: count }, (_, i) => at[i] ?? user(`Event ${i}.`));
}

function invoked(
  name: string,
  eventIndex: number,
  source: SkillInvocation['source'] = 'model',
): SkillInvocation {
  return { name, source, timestamp: TS, eventIndex };
}

function load(path: string, content: string, eventIndex: number): RuleFileLoad {
  return { path, content, timestamp: TS, eventIndex };
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('used Skills', () => {
  it('T1.1 lists each used Skill once, first use first, with every pointer and source', () => {
    const s = session(events(11), {
      skillInvocations: [
        invoked('A', 3, 'model'),
        invoked('B', 5, 'model'),
        invoked('A', 9, 'user'),
      ],
    });

    expect(pickTargets(s).usedSkills).toEqual([
      {
        kind: 'skill',
        name: 'A',
        uses: [
          { at: [3], source: 'model' },
          { at: [9], source: 'user' },
        ],
      },
      { kind: 'skill', name: 'B', uses: [{ at: [5], source: 'model' }] },
    ]);
  });

  it('T1.2 lists a Skill invoked inside a linked Subagent Session with a nested pointer', () => {
    const child = session(events(4), { skillInvocations: [invoked('inner', 2)] });
    const s = session(events(21, { 14: spawn('general-purpose', child) }), {
      skillInvocations: [invoked('late', 20)],
    });

    // One depth-first walk: the Skill at [14, 2] comes before the one at [20].
    expect(pickTargets(s).usedSkills).toEqual([
      { kind: 'skill', name: 'inner', uses: [{ at: [14, 2], source: 'model' }] },
      { kind: 'skill', name: 'late', uses: [{ at: [20], source: 'model' }] },
    ]);
  });

  it('T1.3 walks Subagent Sessions at every depth for Skills and Subagents', () => {
    const plan = session(events(2), { skillInvocations: [invoked('C', 1)] });
    const child = session(events(4, { 3: spawn('Plan', plan) }));
    const s = session(events(15, { 14: spawn('general-purpose', child) }));

    const targets = pickTargets(s);

    expect(targets.usedSkills).toEqual([
      { kind: 'skill', name: 'C', uses: [{ at: [14, 3, 1], source: 'model' }] },
    ]);
    expect(targets.usedSubagents).toEqual([
      { kind: 'subagent', name: 'general-purpose', uses: [{ at: [14] }] },
      { kind: 'subagent', name: 'Plan', uses: [{ at: [14, 3] }] },
    ]);
  });

  it('T1.4 does not list a Skill used only inside a linked Subagent Session as unused', () => {
    const child = session(events(3), { skillInvocations: [invoked('S', 1)] });
    const s = session(events(3, { 1: spawn('general-purpose', child) }), {
      skillsOffered: [{ name: 'S', description: 'S description.' }],
      skillInvocations: [],
    });

    const targets = pickTargets(s);

    expect(targets.usedSkills.map((t) => t.name)).toEqual(['S']);
    expect(targets.unused).toEqual([]);
  });

  it('T1.5 lists a Skill invoked but not offered with no description', () => {
    const s = session(events(4), {
      skillsOffered: [{ name: 'offered', description: 'Offered description.' }],
      skillInvocations: [invoked('offered', 1), invoked('not-offered', 2)],
    });

    const [offered, notOffered] = pickTargets(s).usedSkills;

    expect(offered).toEqual({
      kind: 'skill',
      name: 'offered',
      description: 'Offered description.',
      uses: [{ at: [1], source: 'model' }],
    });
    expect(notOffered?.name).toBe('not-offered');
    expect(notOffered?.description).toBeUndefined();
    expect(notOffered?.uses).toEqual([{ at: [2], source: 'model' }]);
  });
});

describe('used Subagents', () => {
  it('T1.6 groups Subagent calls by subagentType, first use first, with descriptions', () => {
    const s = session(
      events(9, {
        4: spawn('Explore', session(events(1))),
        6: spawn('Plan', session(events(1))),
        8: spawn('Explore', session(events(1))),
      }),
      {
        subagentsOffered: [
          { name: 'Plan', description: 'Plan description.' },
          { name: 'Explore', description: 'Explore description.' },
        ],
      },
    );

    expect(pickTargets(s).usedSubagents).toEqual([
      {
        kind: 'subagent',
        name: 'Explore',
        description: 'Explore description.',
        uses: [{ at: [4] }, { at: [8] }],
      },
      { kind: 'subagent', name: 'Plan', description: 'Plan description.', uses: [{ at: [6] }] },
    ]);
  });

  it('T1.7 grades no Subagent from a call with no subagentType', () => {
    const s = session(events(3, { 1: spawn(undefined, session(events(2))) }), {
      subagentsOffered: [{ name: 'Explore', description: 'Explore description.' }],
    });

    const targets = pickTargets(s);

    expect(targets.usedSubagents).toEqual([]);
    expect(targets.unused).toEqual([
      { kind: 'subagent', name: 'Explore', description: 'Explore description.' },
    ]);
  });
});

describe('offered but unused', () => {
  it('T1.8 lists unused Skills in skillsOffered order, then unused Subagents', () => {
    const s = session(events(4, { 2: spawn('Y', session(events(1))) }), {
      skillsOffered: [
        { name: 'A', description: 'A description.' },
        { name: 'B', description: 'B description.' },
        { name: 'C', description: 'C description.' },
      ],
      subagentsOffered: [
        { name: 'X', description: 'X description.' },
        { name: 'Y', description: 'Y description.' },
      ],
      skillInvocations: [invoked('A', 1)],
    });

    expect(pickTargets(s).unused).toEqual([
      { kind: 'skill', name: 'B', description: 'B description.' },
      { kind: 'skill', name: 'C', description: 'C description.' },
      { kind: 'subagent', name: 'X', description: 'X description.' },
    ]);
  });

  it('T1.9 picks no unused objects and no Rule Files when the lists are absent or empty', () => {
    const skillUse = { skillInvocations: [invoked('A', 1, 'unknown')] };
    const absent = session(events(3), { agent: 'antigravity', ...skillUse });
    const empty = session(events(3), {
      skillsOffered: [],
      subagentsOffered: [],
      ruleFiles: [],
      ...skillUse,
    });

    for (const s of [absent, empty]) {
      const targets = pickTargets(s);
      expect(targets.unused).toEqual([]);
      expect(targets.ruleFiles).toEqual([]);
      expect(targets.usedSkills.map((t) => t.name)).toEqual(['A']);
    }
  });

  it('T1.10 ignores offered lists and Rule Files set only on a linked Subagent Session', () => {
    const child = session(events(2), {
      skillsOffered: [{ name: 'Z', description: 'Z description.' }],
      subagentsOffered: [{ name: 'W', description: 'W description.' }],
      ruleFiles: [load('/repo/CHILD.md', 'Child rule.', 0)],
    });
    const s = session(events(2, { 1: spawn('general-purpose', child) }));

    const targets = pickTargets(s);

    expect(targets.unused).toEqual([]);
    expect(targets.ruleFiles).toEqual([]);
  });

  it('T1.15 ignores unlinkedSubagents for used Skills and used Subagents', () => {
    const orphan = session(events(2), { skillInvocations: [invoked('S', 1)] });
    const s = session(events(2), {
      skillsOffered: [{ name: 'S', description: 'S description.' }],
      subagentsOffered: [{ name: 'X', description: 'X description.' }],
      skillInvocations: [],
      unlinkedSubagents: [{ subagentType: 'X', session: orphan }],
    });

    const targets = pickTargets(s);

    expect(targets.usedSkills).toEqual([]);
    expect(targets.usedSubagents).toEqual([]);
    expect(targets.unused).toEqual([
      { kind: 'skill', name: 'S', description: 'S description.' },
      { kind: 'subagent', name: 'X', description: 'X description.' },
    ]);
  });
});

describe('Rule Files', () => {
  it('T1.11 picks each Rule File in first-load order with normalised content and its hash', () => {
    const s = session(events(3), {
      ruleFiles: [
        load('/repo/CLAUDE.md', '# Rules\n\n- Use pnpm.', 0),
        load('/home/u/MEMORY.md', '- Prefer small commits.\r\n- Keep it short.\r\n', 0),
      ],
    });

    const targets = pickTargets(s);

    expect(targets.ruleFiles).toEqual([
      {
        path: '/repo/CLAUDE.md',
        content: '# Rules\n\n- Use pnpm.',
        contentHash: sha256('# Rules\n\n- Use pnpm.'),
      },
      {
        path: '/home/u/MEMORY.md',
        content: '- Prefer small commits.\n- Keep it short.\n',
        contentHash: sha256('- Prefer small commits.\n- Keep it short.\n'),
      },
    ]);
    expect(targets.ruleFiles.every((r) => r.boundary === undefined)).toBe(true);
  });

  it('T1.12 grades a Rule File reloaded with new content on its first load, with a boundary', () => {
    const s = session(events(14), {
      ruleFiles: [load('/repo/CLAUDE.md', 'v1 rules', 0), load('/repo/CLAUDE.md', 'v2 rules', 12)],
    });

    expect(pickTargets(s).ruleFiles).toEqual([
      {
        path: '/repo/CLAUDE.md',
        content: 'v1 rules',
        contentHash: sha256('v1 rules'),
        boundary: 12,
      },
    ]);
  });

  it('T1.13 ignores identical reloads, also after line-ending normalisation', () => {
    const v1 = '- Rule one.\n- Rule two.\n';
    const s = session(events(14), {
      ruleFiles: [
        load('/repo/CLAUDE.md', v1, 0),
        load('/repo/MEMORY.md', '- Memory.', 0),
        load('/repo/CLAUDE.md', v1.replaceAll('\n', '\r\n'), 7),
        load('/repo/MEMORY.md', '- Memory.', 7),
        load('/repo/CLAUDE.md', '- Rule one, edited.\n', 12),
      ],
    });

    const [claude, memory, ...rest] = pickTargets(s).ruleFiles;

    expect(claude?.path).toBe('/repo/CLAUDE.md');
    expect(claude?.content).toBe(v1);
    expect(claude?.boundary).toBe(12);
    expect(memory?.path).toBe('/repo/MEMORY.md');
    expect(memory?.boundary).toBeUndefined();
    expect(rest).toEqual([]);
  });

  it('T1.14 skips a Rule File whose first load is blank, even if a later load is not', () => {
    const s = session(events(10), {
      ruleFiles: [
        load('/repo/EMPTY.md', '', 0),
        load('/repo/SPACES.md', '  \n\t\r\n  ', 0),
        load('/repo/LATER.md', '\n', 0),
        load('/repo/LATER.md', '- Now with a rule.', 9),
      ],
    });

    expect(pickTargets(s).ruleFiles).toEqual([]);
  });
});
