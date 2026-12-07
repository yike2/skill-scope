import { describe, expect, it } from 'vitest';

import type {
  AssistantEvent,
  Session,
  SessionEvent,
  ToolCallEvent,
  ToolResult,
  TokenUsage,
  UserEvent,
} from './session.js';
import { sessionTokenUsage } from './usage.js';

// Hand-built Sessions with placeholder text; no fixtures.
const TS = '2026-01-01T00:00:00.000Z';

function session(events: SessionEvent[], unlinked: Session[] = []): Session {
  return {
    agent: 'claude-code',
    sessionId: 'placeholder-session',
    metadata: {},
    events,
    unlinkedSubagents: unlinked.map((s) => ({ session: s })),
    warnings: [],
  };
}

function assistant(usage?: TokenUsage): AssistantEvent {
  return usage === undefined
    ? { type: 'assistant', timestamp: TS, text: 'placeholder' }
    : { type: 'assistant', timestamp: TS, text: 'placeholder', usage };
}

function user(meta = false): UserEvent {
  return { type: 'user', timestamp: TS, text: 'placeholder', meta };
}

function toolCall(subagent?: Session, result?: ToolResult): ToolCallEvent {
  const call: ToolCallEvent = {
    type: 'tool_call',
    timestamp: TS,
    id: 'placeholder-call',
    name: 'Placeholder',
    input: {},
  };
  if (result !== undefined) call.result = result;
  if (subagent !== undefined) call.subagent = { session: subagent };
  return call;
}

function expectNoCacheKeys(usage: TokenUsage): void {
  expect(usage).not.toHaveProperty('cacheRead');
  expect(usage).not.toHaveProperty('cacheWrite');
}

describe('sessionTokenUsage', () => {
  it('TU-01 returns zero input and output and no cache keys for a Session with no responses and no Subagents', () => {
    const usage = sessionTokenUsage(session([]));

    expect(usage).toEqual({ input: 0, output: 0 });
    expectNoCacheKeys(usage);
  });

  it('TU-02 skips responses without usage', () => {
    const usage = sessionTokenUsage(session([assistant(), assistant()]));

    expect(usage).toEqual({ input: 0, output: 0 });
    expectNoCacheKeys(usage);
  });

  it('TU-03 counts only responses; user events and tool calls without a Subagent add nothing', () => {
    const usage = sessionTokenUsage(
      session([
        user(),
        assistant({ input: 10, output: 2 }),
        toolCall(undefined, { timestamp: TS, output: 'placeholder', isError: false }),
        user(true),
        assistant({ input: 5, output: 1 }),
      ]),
    );

    expect(usage).toEqual({ input: 15, output: 3 });
    expectNoCacheKeys(usage);
  });

  it('TU-04 sums input and output and leaves the cache fields absent when no response recorded them', () => {
    const usage = sessionTokenUsage(
      session([assistant({ input: 1, output: 2 }), assistant({ input: 30, output: 40 })]),
    );

    expect(usage).toEqual({ input: 31, output: 42 });
    expectNoCacheKeys(usage);
  });

  it('TU-05 keeps cache fields recorded as 0 in the total as 0', () => {
    const usage = sessionTokenUsage(
      session([
        assistant({ input: 7, output: 3, cacheRead: 0 }),
        assistant({ input: 1, output: 1, cacheWrite: 0 }),
      ]),
    );

    expect(usage).toEqual({ input: 8, output: 4, cacheRead: 0, cacheWrite: 0 });
  });

  it('TU-06 sums each cache field over only the responses that recorded it, independently of the other', () => {
    const usage = sessionTokenUsage(
      session([
        assistant({ input: 10, output: 1, cacheRead: 100 }),
        assistant({ input: 20, output: 2 }),
        assistant({ input: 30, output: 3, cacheRead: 5, cacheWrite: 50 }),
      ]),
    );

    expect(usage).toEqual({ input: 60, output: 6, cacheRead: 105, cacheWrite: 50 });
  });

  it('TU-07 counts a linked Subagent and an unlinked Subagent exactly once each', () => {
    const linked = session([assistant({ input: 10, output: 20 })]);
    const unlinked = session([assistant({ input: 100, output: 200 })]);

    const usage = sessionTokenUsage(
      session([assistant({ input: 1, output: 2 }), toolCall(linked)], [unlinked]),
    );

    expect(usage).toEqual({ input: 111, output: 222 });
    expectNoCacheKeys(usage);
  });

  it('TU-08 adds nothing for Subagents with no usage next to one with usage', () => {
    const emptyLinked = session([user(), assistant()]);
    const linked = session([assistant({ input: 10, output: 20 })]);
    const emptyUnlinked = session([]);

    const usage = sessionTokenUsage(
      session(
        [assistant({ input: 1, output: 2 }), toolCall(emptyLinked), toolCall(linked)],
        [emptyUnlinked],
      ),
    );

    expect(usage).toEqual({ input: 11, output: 22 });
    expectNoCacheKeys(usage);
  });

  it('TU-09 sums nested Subagents at any depth and keeps a cache field recorded only at the deepest level', () => {
    const sc = session([assistant({ input: 1000, output: 2000, cacheRead: 9 })]);
    const sb = session([assistant({ input: 100, output: 200 }), toolCall(sc)]);
    const sa = session([assistant({ input: 10, output: 20 })], [sb]);
    const se = session([assistant({ input: 10000, output: 20000 })]);
    const sd = session([toolCall(se)]);

    const usage = sessionTokenUsage(
      session([assistant({ input: 1, output: 2 }), toolCall(sa)], [sd]),
    );

    expect(usage).toEqual({ input: 11111, output: 22222, cacheRead: 9 });
    expect(usage).not.toHaveProperty('cacheWrite');
  });
});
