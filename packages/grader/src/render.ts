/* eslint-disable @typescript-eslint/no-unused-vars -- stub parameters until the feat(grader) commit */
import type { Session, SessionEvent } from '@skill-scope/session-reader';

/** Shortening level (docs/tech/grader.md 1.7). */
export type Level = 0 | 1 | 2;

/** The rendered Session of 2.1: one JSON line per event, lines joined with '\n'. */
export function renderSession(session: Session, level: Level): string {
  throw new Error('not implemented');
}

/** The event an evidence pointer names, or undefined when it names none. */
export function resolvePath(session: Session, path: readonly number[]): SessionEvent | undefined {
  throw new Error('not implemented');
}
