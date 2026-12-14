import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ListedSession } from '@skill-scope/session-reader';
import { afterEach, describe, expect, it } from 'vitest';

import { selectSessions } from './select-sessions.ts';
import type { SelectedSession } from './select-sessions.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-01T12:00:00Z');

// Log content that must never show up in a result or a warning.
const MARKER = 'SESSION-CONTENT-MARKER';

const notGraded = (): boolean => false;

// Temp dirs the tests create; removed after each test.
const roots: string[] = [];

afterEach(() => Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))));

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'core-select-sessions-'));
  roots.push(dir);
  return dir;
}

/**
 * Writes `<root>/<project>/<sessionId>.jsonl`, last changed `ageMs` before `now`, and returns it as
 * the Session Reader lists it.
 */
async function log(
  root: string,
  sessionId: string,
  ageMs: number,
  { project = 'project-a', now = NOW }: { project?: string; now?: Date } = {},
): Promise<ListedSession> {
  const dir = join(root, project);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await writeFile(path, `{"type":"user","text":"${MARKER}"}\n`);
  const mtime = new Date(now.getTime() - ageMs);
  await utimes(path, mtime, mtime);
  return { sessionId, path };
}

function selected(...entries: [sessionId: string, path: string][]): SelectedSession[] {
  return entries.map(([sessionId, path]) => ({ sessionId, path }));
}

describe('selectSessions', () => {
  describe('time window', () => {
    it('SEL-01 skips a log changed more than `days` days ago and keeps one exactly `days` old', async () => {
      const root = await tempRoot();
      const recent = await log(root, 'recent', DAY);
      const edge = await log(root, 'edge', 3 * DAY);
      const old = await log(root, 'old', 3 * DAY + MINUTE);

      const result = await selectSessions([old, edge, recent], {
        isGraded: notGraded,
        now: NOW,
        days: 3,
      });

      expect(result).toEqual({
        sessions: selected(['recent', recent.path], ['edge', edge.path]),
        warnings: [],
      });
    });

    it('SEL-02 skips a log changed less than `skipChangedWithinMinutes` ago and keeps one exactly that old', async () => {
      const root = await tempRoot();
      const inUse = await log(root, 'in-use', 9 * MINUTE);
      const edge = await log(root, 'edge', 10 * MINUTE);
      const finished = await log(root, 'finished', HOUR);

      const result = await selectSessions([inUse, edge, finished], {
        isGraded: notGraded,
        now: NOW,
        skipChangedWithinMinutes: 10,
      });

      expect(result).toEqual({
        sessions: selected(['edge', edge.path], ['finished', finished.path]),
        warnings: [],
      });
    });

    it('SEL-03 skips a log whose last-modified time is after `now`', async () => {
      const root = await tempRoot();
      const future = await log(root, 'future', -HOUR);
      const finished = await log(root, 'finished', HOUR);

      const result = await selectSessions([future, finished], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({ sessions: selected(['finished', finished.path]), warnings: [] });
    });
  });

  describe('already graded', () => {
    it('SEL-04 skips Sessions that a boolean `isGraded` reports as graded', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);
      const c = await log(root, 'c', 3 * HOUR);
      const graded = new Set(['b']);

      const result = await selectSessions([a, b, c], {
        isGraded: (id) => graded.has(id),
        now: NOW,
      });

      expect(result).toEqual({ sessions: selected(['a', a.path], ['c', c.path]), warnings: [] });
    });

    it('SEL-05 accepts an `isGraded` that returns a Promise', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);

      const result = await selectSessions([a, b], {
        isGraded: (id) => Promise.resolve(id === 'a'),
        now: NOW,
      });

      expect(result).toEqual({ sessions: selected(['b', b.path]), warnings: [] });
    });

    it('SEL-07 rejects with the error when `isGraded` rejects', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);

      await expect(
        selectSessions([a], {
          isGraded: () => Promise.reject(new Error('storage unavailable')),
          now: NOW,
        }),
      ).rejects.toThrow('storage unavailable');
    });
  });

  describe('limit', () => {
    it('SEL-08 returns only the newest `limit` Sessions', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);
      const c = await log(root, 'c', 3 * HOUR);
      const d = await log(root, 'd', 4 * HOUR);

      const result = await selectSessions([d, c, b, a], {
        isGraded: notGraded,
        now: NOW,
        limit: 2,
      });

      expect(result).toEqual({ sessions: selected(['a', a.path], ['b', b.path]), warnings: [] });
    });

    it('SEL-09 counts only Sessions that are not graded towards `limit`', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);
      const c = await log(root, 'c', 3 * HOUR);
      const d = await log(root, 'd', 4 * HOUR);

      const result = await selectSessions([a, b, c, d], {
        isGraded: (id) => id === 'a',
        now: NOW,
        limit: 2,
      });

      expect(result).toEqual({ sessions: selected(['b', b.path], ['c', c.path]), warnings: [] });
    });
  });

  describe('order', () => {
    it('SEL-10 returns Sessions newest first whatever the input order', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * DAY, { project: 'project-b' });
      const c = await log(root, 'c', 5 * HOUR);

      const result = await selectSessions([b, a, c], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({
        sessions: selected(['a', a.path], ['c', c.path], ['b', b.path]),
        warnings: [],
      });
    });

    it('SEL-11 keeps the input order for logs with the same last-modified time', async () => {
      const root = await tempRoot();
      const x = await log(root, 'x', HOUR);
      const y = await log(root, 'y', HOUR);
      const z = await log(root, 'z', HOUR);

      const result = await selectSessions([y, z, x], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({
        sessions: selected(['y', y.path], ['z', z.path], ['x', x.path]),
        warnings: [],
      });
    });
  });

  describe('unreadable logs', () => {
    it('SEL-14 skips a missing log with a warning and still selects the others', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const missing = { sessionId: 'missing', path: join(root, 'project-a', 'missing.jsonl') };

      const result = await selectSessions([missing, a], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({
        sessions: selected(['a', a.path]),
        warnings: [{ path: missing.path, reason: 'cannot read last-modified time (ENOENT)' }],
      });
    });

    it('SEL-16 never puts log content in the result', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const inUse = await log(root, 'in-use', MINUTE);
      const old = await log(root, 'old', 30 * DAY);
      const missing = { sessionId: 'missing', path: join(root, 'project-a', 'missing.jsonl') };

      const result = await selectSessions([a, inUse, old, missing], {
        isGraded: notGraded,
        now: NOW,
      });

      expect(result.sessions).toEqual(selected(['a', a.path]));
      expect(JSON.stringify(result)).not.toContain(MARKER);
    });
  });

  describe('defaults', () => {
    it('SEL-17 keeps logs from the last 7 days and skips logs changed in the last 30 minutes, measured from the current time', async () => {
      const root = await tempRoot();
      const now = new Date();
      const inUse = await log(root, 'in-use', 29 * MINUTE, { now });
      const finished = await log(root, 'finished', 31 * MINUTE, { now });
      const inWindow = await log(root, 'in-window', 6 * DAY + 23 * HOUR, { now });
      const tooOld = await log(root, 'too-old', 7 * DAY + HOUR, { now });

      const result = await selectSessions([inUse, finished, inWindow, tooOld], {
        isGraded: notGraded,
      });

      expect(result).toEqual({
        sessions: selected(['finished', finished.path], ['in-window', inWindow.path]),
        warnings: [],
      });
    });

    it('SEL-18 returns at most 20 Sessions, the newest ones', async () => {
      const root = await tempRoot();
      const listed: ListedSession[] = [];
      for (let i = 1; i <= 22; i++) {
        listed.push(await log(root, `s${String(i).padStart(2, '0')}`, i * HOUR));
      }

      const result = await selectSessions(listed, { isGraded: notGraded, now: NOW });

      expect(result.sessions).toHaveLength(20);
      expect(result.sessions.map((s) => s.sessionId)).toEqual(
        Array.from({ length: 20 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`),
      );
    });

    it('SEL-19 returns no Sessions and no warnings for an empty listing', async () => {
      const result = await selectSessions([], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({ sessions: [], warnings: [] });
    });
  });

  describe('Session ids', () => {
    it('SEL-20 takes each Session id from the listing, not the file name', async () => {
      const root = await tempRoot();
      const named = await log(root, 'file-name', HOUR);
      const stemGraded = await log(root, 'graded-stem', 2 * HOUR);
      const checked: string[] = [];

      const result = await selectSessions(
        [
          { sessionId: 'listed-id', path: named.path },
          { sessionId: 'other-id', path: stemGraded.path },
        ],
        {
          isGraded: (id) => {
            checked.push(id);
            return id === 'file-name' || id === 'graded-stem';
          },
          now: NOW,
        },
      );

      expect(checked).toEqual(['listed-id', 'other-id']);
      expect(result).toEqual({
        sessions: selected(['listed-id', named.path], ['other-id', stemGraded.path]),
        warnings: [],
      });
    });
  });
});
