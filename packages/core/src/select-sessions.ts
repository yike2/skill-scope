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

/**
 * Selects the Sessions to grade from the listed main Session logs. Reads only each log's
 * last-modified time, never its content.
 */
export async function selectSessions(
  listed: ListedSession[],
  options: SelectOptions,
): Promise<Selection> {
  void listed;
  void options;
  throw new Error('not implemented');
}
