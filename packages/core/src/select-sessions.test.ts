import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { selectSessions } from './select-sessions.js';
import type { SelectedSession } from './select-sessions.js';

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

/** Writes `<root>/<project>/<sessionId>.jsonl`, last changed `ageMs` before `now`. */
async function log(
  root: string,
  sessionId: string,
  ageMs: number,
  { project = 'project-a', now = NOW }: { project?: string; now?: Date } = {},
): Promise<string> {
  const dir = join(root, project);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await writeFile(path, `{"type":"user","text":"${MARKER}"}\n`);
  const mtime = new Date(now.getTime() - ageMs);
  await utimes(path, mtime, mtime);
  return path;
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
        sessions: selected(['recent', recent], ['edge', edge]),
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
        sessions: selected(['edge', edge], ['finished', finished]),
        warnings: [],
      });
    });

    it('SEL-03 skips a log whose last-modified time is after `now`', async () => {
      const root = await tempRoot();
      const future = await log(root, 'future', -HOUR);
      const finished = await log(root, 'finished', HOUR);

      const result = await selectSessions([future, finished], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({ sessions: selected(['finished', finished]), warnings: [] });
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

      expect(result).toEqual({ sessions: selected(['a', a], ['c', c]), warnings: [] });
    });

    it('SEL-05 accepts an `isGraded` that returns a Promise', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);

      const result = await selectSessions([a, b], {
        isGraded: (id) => Promise.resolve(id === 'a'),
        now: NOW,
      });

      expect(result).toEqual({ sessions: selected(['b', b]), warnings: [] });
    });

    it('SEL-06 does not call `isGraded` outside the time window or once `limit` is reached', async () => {
      const root = await tempRoot();
      const inUse = await log(root, 'in-use', MINUTE);
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);
      const c = await log(root, 'c', 3 * HOUR);
      const d = await log(root, 'd', 4 * HOUR);
      const old = await log(root, 'old', 8 * DAY);
      const calls: string[] = [];

      const result = await selectSessions([old, d, c, b, a, inUse], {
        isGraded: (id) => {
          calls.push(id);
          return id === 'b';
        },
        now: NOW,
        limit: 2,
      });

      expect(result.sessions).toEqual(selected(['a', a], ['c', c]));
      expect(calls).toEqual(['a', 'b', 'c']);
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

      expect(result).toEqual({ sessions: selected(['a', a], ['b', b]), warnings: [] });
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

      expect(result).toEqual({ sessions: selected(['b', b], ['c', c]), warnings: [] });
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
        sessions: selected(['a', a], ['c', c], ['b', b]),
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
        sessions: selected(['y', y], ['z', z], ['x', x]),
        warnings: [],
      });
    });
  });

  describe('repeats in the input', () => {
    it('SEL-12 selects a path given twice once', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const b = await log(root, 'b', 2 * HOUR);

      const result = await selectSessions([a, b, a], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({ sessions: selected(['a', a], ['b', b]), warnings: [] });
    });

    it('SEL-13 selects a Session id found at two paths once, at the newer log', async () => {
      const root = await tempRoot();
      const older = await log(root, 'same', 3 * HOUR, { project: 'project-a' });
      const newer = await log(root, 'same', HOUR, { project: 'project-b' });
      const other = await log(root, 'other', 2 * HOUR);

      const result = await selectSessions([older, other, newer], {
        isGraded: notGraded,
        now: NOW,
      });

      expect(result).toEqual({
        sessions: selected(['same', newer], ['other', other]),
        warnings: [],
      });
    });
  });

  describe('unreadable logs', () => {
    it('SEL-14 skips a missing log with a warning and still selects the others', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const missing = join(root, 'project-a', 'missing.jsonl');

      const result = await selectSessions([missing, a], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({
        sessions: selected(['a', a]),
        warnings: [{ path: missing, reason: 'cannot read last-modified time (ENOENT)' }],
      });
    });

    it.skipIf(process.getuid?.() === 0)(
      'SEL-15 skips a log in a folder without permission with a warning that holds no Session content',
      async () => {
        const root = await tempRoot();
        const locked = await log(root, 'locked', HOUR, { project: 'locked-project' });
        const a = await log(root, 'a', 2 * HOUR);
        const lockedDir = join(root, 'locked-project');
        await chmod(lockedDir, 0o000);

        try {
          const result = await selectSessions([locked, a], { isGraded: notGraded, now: NOW });

          expect(result).toEqual({
            sessions: selected(['a', a]),
            warnings: [{ path: locked, reason: 'cannot read last-modified time (EACCES)' }],
          });
          expect(JSON.stringify(result)).not.toContain(MARKER);
        } finally {
          await chmod(lockedDir, 0o700);
        }
      },
    );

    it('SEL-16 never puts log content in the result', async () => {
      const root = await tempRoot();
      const a = await log(root, 'a', HOUR);
      const inUse = await log(root, 'in-use', MINUTE);
      const old = await log(root, 'old', 30 * DAY);
      const missing = join(root, 'project-a', 'missing.jsonl');

      const result = await selectSessions([a, inUse, old, missing], {
        isGraded: notGraded,
        now: NOW,
      });

      expect(result.sessions).toEqual(selected(['a', a]));
      expect(JSON.stringify(result)).not.toContain(MARKER);
    });
  });

  describe('defaults', () => {
    it('SEL-17 keeps logs from the last 7 days and skips logs changed in the last 30 minutes, measured from the current time', async () => {
      const root = await tempRoot();
      const now = new Date();
      const inUse = await log(root, 'in-use', 10 * MINUTE, { now });
      const finished = await log(root, 'finished', 2 * HOUR, { now });
      const sixDays = await log(root, 'six-days', 6 * DAY, { now });
      const eightDays = await log(root, 'eight-days', 8 * DAY, { now });

      const result = await selectSessions([inUse, finished, sixDays, eightDays], {
        isGraded: notGraded,
      });

      expect(result).toEqual({
        sessions: selected(['finished', finished], ['six-days', sixDays]),
        warnings: [],
      });
    });

    it('SEL-18 returns at most 20 Sessions, the newest ones', async () => {
      const root = await tempRoot();
      const paths: string[] = [];
      for (let i = 1; i <= 22; i++) {
        paths.push(await log(root, `s${String(i).padStart(2, '0')}`, i * HOUR));
      }

      const result = await selectSessions(paths, { isGraded: notGraded, now: NOW });

      expect(result.sessions).toHaveLength(20);
      expect(result.sessions.map((s) => s.sessionId)).toEqual(
        Array.from({ length: 20 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`),
      );
    });

    it('SEL-19 returns no Sessions and no warnings for no paths', async () => {
      const result = await selectSessions([], { isGraded: notGraded, now: NOW });

      expect(result).toEqual({ sessions: [], warnings: [] });
    });
  });
});
