import { stat } from 'node:fs/promises';

import type { ListedSession } from '@skill-scope/session-reader';

export interface SelectOptions {
  /** Whether this Session id was already graded. */
  isGraded: (sessionId: string) => boolean | Promise<boolean>;
  /** The time the window is measured from. Default: the current time. */
  now?: Date;
  /** Skip logs last changed more than this many days before `now`. Default 7. */
  days?: number;
  /** Skip logs changed less than this many minutes before `now`. Default 30. */
  skipChangedWithinMinutes?: number;
  /** Return at most this many Sessions. Default 20. */
  limit?: number;
}

export interface SelectedSession {
  sessionId: string;
  path: string;
}

export interface SelectionWarning {
  path: string;
  reason: string;
}

export interface Selection {
  /** Newest first. */
  sessions: SelectedSession[];
  warnings: SelectionWarning[];
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

interface Log {
  sessionId: string;
  path: string;
  modifiedMs: number;
}

/**
 * Selects the Sessions to grade from the listed main Session logs. Reads only each log's
 * last-modified time, never its content.
 */
export async function selectSessions(
  listed: ListedSession[],
  options: SelectOptions,
): Promise<Selection> {
  const {
    isGraded,
    now = new Date(),
    days = 7,
    skipChangedWithinMinutes = 30,
    limit = 20,
  } = options;
  const warnings: SelectionWarning[] = [];
  const logs: Log[] = [];

  for (const { sessionId, path } of listed) {
    try {
      logs.push({ sessionId, path, modifiedMs: (await stat(path)).mtimeMs });
    } catch (error) {
      warnings.push({ path, reason: `cannot read last-modified time (${errorCode(error)})` });
    }
  }

  const inWindow = logs
    .filter(({ modifiedMs }) => {
      const ageMs = now.getTime() - modifiedMs;
      return ageMs <= days * DAY_MS && ageMs >= skipChangedWithinMinutes * MINUTE_MS;
    })
    .sort((a, b) => b.modifiedMs - a.modifiedMs);

  const sessions: SelectedSession[] = [];
  for (const { sessionId, path } of inWindow) {
    if (sessions.length >= limit) break;
    if (!(await isGraded(sessionId))) sessions.push({ sessionId, path });
  }

  return { sessions, warnings };
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'unknown';
}
