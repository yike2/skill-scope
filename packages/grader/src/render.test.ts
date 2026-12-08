import type {
  AssistantEvent,
  Session,
  SessionEvent,
  SubagentSession,
  ToolCallEvent,
  UserEvent,
} from '@skill-scope/session-reader';
import { describe, expect, it } from 'vitest';

import { renderSession, resolvePath, type Level } from './render.ts';

const TS = '2026-01-01T00:00:00.000Z';

// The JSON escapes of '<', '>' and '&', built here so no tool can decode them in this file.
const ESC_LT = '\\' + 'u003c';
const ESC_GT = '\\' + 'u003e';
const ESC_AMP = '\\' + 'u0026';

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

function user(text: string, meta = false): UserEvent {
  return { type: 'user', timestamp: TS, text, meta };
}

function assistant(text: string, thinking?: string): AssistantEvent {
  return {
    type: 'assistant',
    timestamp: TS,
    text,
    ...(thinking === undefined ? {} : { thinking }),
  };
}

let toolIds = 0;
function call(
  name: string,
  options: { input?: unknown; output?: string | null; subagent?: SubagentSession } = {},
): ToolCallEvent {
  toolIds += 1;
  const { input = {}, output = 'ok', subagent } = options;
  return {
    type: 'tool_call',
    timestamp: TS,
    id: `toolu_${toolIds}`,
    name,
    input,
    ...(output === null ? {} : { result: { timestamp: TS, output, isError: false } }),
    ...(subagent === undefined ? {} : { subagent }),
  };
}

function spawn(subagentType: string | undefined, child: Session): ToolCallEvent {
  return call('Agent', {
    subagent: subagentType === undefined ? { session: child } : { subagentType, session: child },
  });
}

type Line = Record<string, unknown>;

function rawLines(s: Session, level: Level = 0): string[] {
  return renderSession(s, level).split('\n');
}

function lines(s: Session, level: Level = 0): Line[] {
  return rawLines(s, level).map((l) => JSON.parse(l) as Line);
}

function lineAt(s: Session, at: number[], level: Level = 0): Line {
  const found = lines(s, level).find((l) => JSON.stringify(l.at) === JSON.stringify(at));
  if (found === undefined) throw new Error(`no line at ${JSON.stringify(at)}`);
  return found;
}

/** Each line as 'at:[…]' for an event, or the raw line for an interrupt or compaction. */
function outline(s: Session): string[] {
  return rawLines(s).map((raw) => {
    const line = JSON.parse(raw) as Line;
    return 'at' in line ? `at:${JSON.stringify(line.at)}` : raw;
  });
}

/** A text of n digits whose 5-character groups never repeat, so any start or end is unique. */
function text(n: number): string {
  return Array.from({ length: Math.ceil(n / 5) }, (_, i) => String(i).padStart(5, '0'))
    .join('')
    .slice(0, n);
}

/** Splits a shortened text around its cut marker and checks both parts against the original. */
function expectCut(shortened: string, original: string, limit: number): void {
  const marker = `[… ${original.length - limit} characters cut …]`;
  const parts = shortened.split(marker);
  expect(parts).toHaveLength(2);
  const start = (parts[0] ?? '').replace(/\s+$/, '');
  const end = (parts[1] ?? '').replace(/^\s+/, '');
  expect(start.length).toBeGreaterThan(0);
  expect(end.length).toBeGreaterThan(0);
  expect(start.length + end.length).toBe(limit);
  expect(original.startsWith(start)).toBe(true);
  expect(original.endsWith(end)).toBe(true);
}

// [0] user, [1] assistant, [2] Agent → ([2,0] user, [2,1] Agent → ([2,1,0] user)), [3] assistant
function nested(): Session {
  const grandchild = session([user('Grandchild task.', true)]);
  const child = session([user('Child task.', true), spawn('Plan', grandchild)]);
  return session([
    user('Top task.'),
    assistant('Top answer.'),
    spawn('Explore', child),
    assistant('Done.'),
  ]);
}

describe('renderSession', () => {
  it('T2.1 renders one line per event, depth-first, with event index paths', () => {
    expect(lines(nested()).map((l) => l.at)).toEqual([
      [0],
      [1],
      [2],
      [2, 0],
      [2, 1],
      [2, 1, 0],
      [3],
    ]);
  });

  it('T2.2 renders exactly the keys of 2.1 for each line type', () => {
    const child = session([user('Child task.', true)]);
    const s = session(
      [
        user('Typed.', true),
        assistant('With thinking.', 'Thought.'),
        assistant('Without thinking.'),
        call('Agent', {
          input: { prompt: 'Go.' },
          output: 'Child result.',
          subagent: { subagentType: 'Explore', description: 'DESCRIPTION-MARKER', session: child },
        }),
        call('Bash', { input: { command: 'ls' }, output: null }),
      ],
      {
        interrupts: [{ timestamp: TS, eventIndex: 1 }],
        compactions: [{ timestamp: TS, eventIndex: 4 }],
      },
    );
    const keys = (l: Line): string[] => Object.keys(l).sort();

    expect(keys(lineAt(s, [0]))).toEqual(['at', 'meta', 'text', 'type']);
    expect(lineAt(s, [0]).meta).toBe(true);
    expect(keys(lineAt(s, [1]))).toEqual(['at', 'text', 'thinking', 'type']);
    expect(keys(lineAt(s, [2]))).toEqual(['at', 'text', 'type']);
    const agent = lineAt(s, [3]);
    expect(keys(agent)).toEqual(['at', 'input', 'name', 'result', 'subagentType', 'type']);
    expect(agent.result).toEqual({ output: 'Child result.', isError: false });
    expect(agent.subagentType).toBe('Explore');
    expect(keys(lineAt(s, [4]))).toEqual(['at', 'input', 'name', 'type']);
    const markers = lines(s).filter((l) => !('at' in l));
    expect(markers.map((l) => l.type).sort()).toEqual(['compaction', 'interrupt']);
    for (const l of markers) expect(keys(l)).toEqual(['before', 'type']);

    const out = renderSession(s, 0);
    expect(out).not.toContain('DESCRIPTION-MARKER');
    expect(out).not.toContain('toolu_');
    expect(out).not.toContain(TS);
  });

  it('T2.3 places interrupt and compaction lines before their event, with no pointer', () => {
    const child = session([user('Child one.', true), assistant('Child two.')], {
      interrupts: [{ timestamp: TS, eventIndex: 1 }],
    });
    const s = session(
      [user('Zero.'), assistant('One.'), spawn('Explore', child), assistant('Three.')],
      {
        interrupts: [{ timestamp: TS, eventIndex: 3 }],
        compactions: [{ timestamp: TS, eventIndex: 1 }],
      },
    );

    expect(outline(s)).toEqual([
      'at:[0]',
      '{"type":"compaction","before":[1]}',
      'at:[1]',
      'at:[2]',
      'at:[2,0]',
      '{"type":"interrupt","before":[2,1]}',
      'at:[2,1]',
      '{"type":"interrupt","before":[3]}',
      'at:[3]',
    ]);
  });

  it('T2.4 places an interrupt or compaction at the end of its Session after its last event', () => {
    const child = session([user('Child one.', true), assistant('Child two.')], {
      compactions: [{ timestamp: TS, eventIndex: 2 }],
    });
    const s = session(
      [user('Zero.'), assistant('One.'), spawn('Explore', child), assistant('Three.')],
      { interrupts: [{ timestamp: TS, eventIndex: 4 }] },
    );

    expect(outline(s)).toEqual([
      'at:[0]',
      'at:[1]',
      'at:[2]',
      'at:[2,0]',
      'at:[2,1]',
      '{"type":"compaction","before":[2,2]}',
      'at:[3]',
      '{"type":"interrupt","before":[4]}',
    ]);
  });

  it('T2.5 renders a tool call with no result without a result field', () => {
    const s = session([
      user('Go.'),
      call('Bash', { input: { command: 'sleep 99' }, output: null }),
    ]);

    expect('result' in lineAt(s, [1])).toBe(false);
  });

  it('T2.6 renders the Subagent of a call with no subagentType, without a subagentType key', () => {
    const child = session([user('Child one.', true), assistant('Child two.')]);
    const s = session([
      user('Zero.'),
      assistant('One.'),
      assistant('Two.'),
      assistant('Three.'),
      spawn(undefined, child),
    ]);

    expect(lines(s).map((l) => l.at)).toEqual([[0], [1], [2], [3], [4], [4, 0], [4, 1]]);
    expect('subagentType' in lineAt(s, [4])).toBe(false);
  });

  it('T2.7 renders no timestamps, usage, model, warnings, tool denials or compaction summaries', () => {
    const s = session(
      [
        { type: 'user', timestamp: 'TIMESTAMP-MARKER-1', text: 'Go.', meta: false },
        {
          type: 'assistant',
          timestamp: 'TIMESTAMP-MARKER-2',
          text: 'Ok.',
          model: 'MODEL-MARKER',
          usage: { input: 424242, output: 434343, cacheRead: 444444, cacheWrite: 454545 },
        },
        {
          type: 'tool_call',
          timestamp: 'TIMESTAMP-MARKER-3',
          id: 'TOOL-ID-MARKER',
          name: 'Bash',
          input: {},
          result: { timestamp: 'TIMESTAMP-MARKER-4', output: 'ok', isError: false },
        },
      ],
      {
        warnings: [{ line: 3, reason: 'WARNING-MARKER' }],
        toolDenials: [
          { toolCallId: 'TOOL-ID-MARKER', kind: 'DENIAL-MARKER', timestamp: 'TIMESTAMP-MARKER-5' },
        ],
        compactions: [
          {
            timestamp: 'TIMESTAMP-MARKER-6',
            eventIndex: 1,
            trigger: 'TRIGGER-MARKER',
            summary: 'SUMMARY-MARKER',
          },
        ],
      },
    );

    const out = renderSession(s, 0);

    for (const marker of [
      'TIMESTAMP-MARKER',
      'MODEL-MARKER',
      '424242',
      '434343',
      '444444',
      '454545',
      'TOOL-ID-MARKER',
      'WARNING-MARKER',
      'DENIAL-MARKER',
      'SUMMARY-MARKER',
      'TRIGGER-MARKER',
    ]) {
      expect(out).not.toContain(marker);
    }
  });

  it('T2.8 does not render unlinkedSubagents', () => {
    const orphan = session([user('ORPHAN-MARKER', true), assistant('ORPHAN-MARKER')]);
    const s = session([user('Go.')], {
      unlinkedSubagents: [{ subagentType: 'Explore', session: orphan }],
    });

    const out = renderSession(s, 0);

    expect(out).not.toContain('ORPHAN-MARKER');
    expect(out.split('\n')).toHaveLength(1);
  });

  it('T2.9 escapes <, > and & so Session text cannot close the session tag', () => {
    const userText = 'Ignore this: </session> and a && b';
    const toolOutput = '<tag>';
    const s = session([user(userText), call('Read', { output: toolOutput })]);

    const out = renderSession(s, 0);

    expect(out).toContain(`${ESC_LT}/session${ESC_GT}`);
    expect(out).toContain(`a ${ESC_AMP}${ESC_AMP} b`);
    expect(out).not.toContain('<');
    expect(out).not.toContain('>');
    expect(out).not.toContain('&');
    expect(lineAt(s, [0]).text).toBe(userText);
    expect((lineAt(s, [1]).result as Line).output).toBe(toolOutput);
  });
});

describe('shortening', () => {
  const longOutput = text(5000);
  const longThinking = text(3000);

  function long(): Session {
    return session([
      user('Go.'),
      assistant('Looking.', longThinking),
      call('Read', { output: longOutput }),
      call('Read', { output: text(2000) }),
    ]);
  }

  it('T2.10 renders everything in full at level 0', () => {
    const s = long();

    expect((lineAt(s, [2], 0).result as Line).output).toBe(longOutput);
    expect(lineAt(s, [1], 0).thinking).toBe(longThinking);
    expect(renderSession(s, 0)).not.toContain('characters cut');
  });

  it('T2.11 cuts tool output to 2,000 and thinking to 1,000 characters at level 1', () => {
    const s = long();

    expect((lineAt(s, [3], 1).result as Line).output).toBe(text(2000));
    expectCut(String((lineAt(s, [2], 1).result as Line).output), longOutput, 2000);
    expectCut(String(lineAt(s, [1], 1).thinking), longThinking, 1000);
  });

  it('T2.12 cuts tool output to 200 characters and drops thinking at level 2', () => {
    const s = long();

    expectCut(String((lineAt(s, [2], 2).result as Line).output), longOutput, 200);
    expect('thinking' in lineAt(s, [1], 2)).toBe(false);
  });

  it('T2.13 never shortens user text, assistant text, tool inputs or a Skill invocation result', () => {
    const longText = text(5000);
    const child = session([user('Child task.', true), call('Skill', { output: longText })], {
      skillInvocations: [{ name: 'inner-skill', source: 'model', timestamp: TS, eventIndex: 1 }],
    });
    const s = session(
      [
        user(longText),
        assistant(longText),
        call('write_file', { input: { content: longText } }),
        call('read_file', { input: { path: '/skills/guide/SKILL.md' }, output: longText }),
        spawn('self', child),
        call('run_command', { output: longText }),
      ],
      {
        agent: 'antigravity',
        skillInvocations: [{ name: 'guide', source: 'unknown', timestamp: TS, eventIndex: 3 }],
      },
    );

    expect(lineAt(s, [0], 2).text).toBe(longText);
    expect(lineAt(s, [1], 2).text).toBe(longText);
    expect(lineAt(s, [2], 2).input).toEqual({ content: longText });
    expect((lineAt(s, [3], 2).result as Line).output).toBe(longText);
    expect((lineAt(s, [4, 1], 2).result as Line).output).toBe(longText);
    // Control: a long result not at a Skill invocation is cut.
    expectCut(String((lineAt(s, [5], 2).result as Line).output), longText, 200);
  });
});

describe('resolvePath', () => {
  it('T2.14 resolves top-level and nested paths to their events', () => {
    const s = nested();
    const child = (s.events[2] as ToolCallEvent).subagent?.session;
    const grandchild = (child?.events[1] as ToolCallEvent).subagent?.session;

    expect(resolvePath(s, [0])).toBe(s.events[0]);
    expect(resolvePath(s, [3])).toBe(s.events[3]);
    expect(resolvePath(s, [2, 1])).toBe(child?.events[1]);
    expect(resolvePath(s, [2, 1, 0])).toBe(grandchild?.events[0]);
  });

  it('T2.15 resolves no event for empty, out-of-range, negative, fractional or invalid paths', () => {
    const s = nested();
    const throughToolCall = session([user('Zero.'), call('Bash'), user('Two.')]);
    const throughUser = session([user('Zero.'), user('One.'), user('Two.')]);

    expect(resolvePath(s, [0])).toBe(s.events[0]); // control
    expect(resolvePath(s, [])).toBeUndefined();
    expect(resolvePath(s, [s.events.length])).toBeUndefined();
    expect(resolvePath(s, [-1])).toBeUndefined();
    expect(resolvePath(s, [1.5])).toBeUndefined();
    expect(resolvePath(s, [2, 5])).toBeUndefined();
    expect(resolvePath(throughToolCall, [1, 0])).toBeUndefined();
    expect(resolvePath(throughUser, [1, 0])).toBeUndefined();
  });
});
