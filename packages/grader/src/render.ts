import type { Session, SessionEvent } from '@skill-scope/session-reader';

import type { EventPath } from './result.ts';

/** Shortening level (docs/tech/grader.md 1.7). */
export type Level = 0 | 1 | 2;

/** Characters kept of a tool result output and of thinking at each level; null drops thinking. */
const LIMITS: Record<Level, { output: number; thinking: number | null }> = {
  0: { output: Infinity, thinking: Infinity },
  1: { output: 2000, thinking: 1000 },
  2: { output: 200, thinking: null },
};

/**
 * JSON for the model, with '<', '>' and '&' written as JSON escapes so data inside a tag such as
 * <session> can never close it (docs/tech/grader.md 1.8).
 */
export function toData(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Keeps the start and end of a text longer than max around a cut marker. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor((max * 3) / 4);
  return `${text.slice(0, head)}[… ${text.length - max} characters cut …]${text.slice(text.length - (max - head))}`;
}

function eventLine(event: SessionEvent, at: EventPath, level: Level, keepResult: boolean): object {
  const limits = LIMITS[level];
  switch (event.type) {
    case 'user':
      return { at, type: 'user', meta: event.meta, text: event.text };
    case 'assistant':
      return {
        at,
        type: 'assistant',
        text: event.text,
        ...(event.thinking === undefined || limits.thinking === null
          ? {}
          : { thinking: shorten(event.thinking, limits.thinking) }),
      };
    case 'tool_call': {
      const { result, subagent } = event;
      return {
        at,
        type: 'tool_call',
        name: event.name,
        input: event.input,
        ...(result === undefined
          ? {}
          : {
              result: {
                output: keepResult ? result.output : shorten(result.output, limits.output),
                isError: result.isError,
              },
            }),
        ...(subagent?.subagentType === undefined ? {} : { subagentType: subagent.subagentType }),
      };
    }
  }
}

function renderLines(session: Session, prefix: EventPath, level: Level, out: string[]): void {
  const skillAt = new Set(session.skillInvocations?.map((s) => s.eventIndex));
  const markers = (index: number): void => {
    const before = [...prefix, index];
    for (const i of session.interrupts ?? []) {
      if (i.eventIndex === index) out.push(toData({ type: 'interrupt', before }));
    }
    for (const c of session.compactions ?? []) {
      if (c.eventIndex === index) out.push(toData({ type: 'compaction', before }));
    }
  };
  session.events.forEach((event, index) => {
    markers(index);
    const at = [...prefix, index];
    out.push(toData(eventLine(event, at, level, skillAt.has(index))));
    if (event.type === 'tool_call' && event.subagent !== undefined) {
      renderLines(event.subagent.session, at, level, out);
    }
  });
  markers(session.events.length);
}

/** The rendered Session of 2.1: one JSON line per event, lines joined with '\n'. */
export function renderSession(session: Session, level: Level): string {
  const out: string[] = [];
  renderLines(session, [], level, out);
  return out.join('\n');
}

/** The event an evidence pointer names, or undefined when it names none. */
export function resolvePath(session: Session, path: readonly number[]): SessionEvent | undefined {
  let current: Session | undefined = session;
  let event: SessionEvent | undefined;
  for (const index of path) {
    if (current === undefined || !Number.isInteger(index) || index < 0) return undefined;
    event = current.events[index];
    if (event === undefined) return undefined;
    current = event.type === 'tool_call' ? event.subagent?.session : undefined;
  }
  return event;
}
