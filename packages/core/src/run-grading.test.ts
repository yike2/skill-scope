import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import type {
  EvaluationResult,
  GradedSession,
  GradeOptions,
  GradeOutput,
  RuleFileResult,
  SkillResult,
  SkippedSession,
} from '@skill-scope/grader';
import type { Session, Warning } from '@skill-scope/session-reader';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runGrading } from './run-grading.ts';
import type { RunGradingOptions, SavedSession } from './run-grading.ts';
import { createMemoryStorage } from './storage.ts';
import type { StorageAdapter } from './storage.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Far in the past, so a test that passes `now` selects nothing if `now` were dropped.
const NOW = new Date('2020-06-01T12:00:00Z');
const MODEL = 'haiku';

// Text that must never show up in a grading run's result.
const LOG_MARKER = 'SESSION-CONTENT-MARKER';
const MODEL_MARKER = 'MODEL-OUTPUT-MARKER';
const ERROR_MARKER = 'ERROR-MESSAGE-MARKER';

// Temp dirs the tests create; removed after each test.
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'core-run-grading-'));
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
  await writeFile(path, `{"type":"user","text":"${LOG_MARKER}"}\n`);
  const mtime = new Date(now.getTime() - ageMs);
  await utimes(path, mtime, mtime);
  return path;
}

/** A read Session carrying log text in an event and in a warning, as real ones can. */
function session(sessionId: string): Session {
  return {
    agent: 'claude-code',
    sessionId,
    metadata: {},
    events: [
      {
        type: 'user',
        timestamp: '2020-06-01T10:00:00Z',
        text: `${LOG_MARKER} prompt`,
        meta: false,
      },
    ],
    unlinkedSubagents: [],
    warnings: [{ line: 1, reason: `unknown record type ${LOG_MARKER}` }],
  };
}

function skillResult(): SkillResult {
  return {
    target: { kind: 'skill', name: 'tdd' },
    reason: `The agent wrote the tests first. ${MODEL_MARKER}`,
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[0]],
  };
}

// Grader-made results for a call that failed (grader.md 1.6).
function failedSkillResult(): SkillResult {
  return {
    target: { kind: 'skill', name: 'grilling' },
    reason: 'The Grader could not judge this Skill.',
    invocation: 'cannot_judge',
    execution: 'cannot_judge',
    evidence: [],
    cannotJudgeCause: 'grader_failed',
  };
}

function failedRuleFileResult(): RuleFileResult {
  return {
    target: {
      kind: 'rule_file',
      path: '/home/user/project/CLAUDE.md',
      contentHash: '0'.repeat(64),
    },
    reason: 'The Grader could not judge this Rule File.',
    instructions: [],
    cannotJudgeCause: 'grader_failed',
  };
}

function graded(sessionId: string, results: EvaluationResult[] = [skillResult()]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: MODEL, promptVersion: '0123456789ab' },
    usage: [{ model: 'claude-haiku-4-5', input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }],
    results,
  };
}

function skipped(sessionId: string): SkippedSession {
  return {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
}

function saved(...entries: [sessionId: string, path: string][]): SavedSession[] {
  return entries.map(([sessionId, path]) => ({ sessionId, path, status: 'graded' }));
}

interface FakeOptions {
  listWarnings?: Warning[];
  /** Paths whose read rejects. */
  failRead?: string[];
  /** Session ids whose grading rejects. */
  failGrade?: string[];
  /** The Grader output for a Session. Default: a graded Session with one result. */
  output?: (session: Session) => GradeOutput;
}

/** Fake list, read and grade steps that record their calls. */
function fakeSteps(paths: string[], fake: FakeOptions = {}) {
  const reads: string[] = [];
  const sessions: Session[] = [];
  const grades: { session: Session; options: GradeOptions }[] = [];
  const outputs: GradeOutput[] = [];
  const steps: Required<Pick<RunGradingOptions, 'listSessions' | 'readSession' | 'gradeSession'>> =
    {
      listSessions: () => Promise.resolve({ paths, warnings: fake.listWarnings ?? [] }),
      readSession: (path) => {
        reads.push(path);
        if (fake.failRead?.includes(path)) {
          return Promise.reject(new Error(`cannot read ${path}: ${ERROR_MARKER}`));
        }
        const read = session(basename(path, '.jsonl'));
        sessions.push(read);
        return Promise.resolve(read);
      },
      gradeSession: (read, options) => {
        grades.push({ session: read, options });
        if (fake.failGrade?.includes(read.sessionId)) {
          return Promise.reject(new Error(`grading failed: ${ERROR_MARKER}`));
        }
        const output = fake.output?.(read) ?? graded(read.sessionId);
        outputs.push(output);
        return Promise.resolve(output);
      },
    };
  return { steps, reads, sessions, grades, outputs };
}

describe('runGrading', () => {
  describe('steps', () => {
    it('PIPE-01 reads, grades with the model and saves each selected Session newest first, storing the Grader output as is', async () => {
      const root = await tempRoot();
      const older = await log(root, 'session-a', 2 * HOUR);
      const newer = await log(root, 'session-b', HOUR);
      const fake = fakeSteps([older, newer]);
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-b', newer], ['session-a', older]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.reads).toEqual([newer, older]);
      expect(fake.grades).toHaveLength(2);
      expect(fake.grades[0]?.session).toBe(fake.sessions[0]);
      expect(fake.grades[1]?.session).toBe(fake.sessions[1]);
      expect(fake.grades.map((g) => g.options)).toEqual([
        { model: MODEL, onNoCost: expect.any(Function) },
        { model: MODEL, onNoCost: expect.any(Function) },
      ]);
      expect(storage.outputs.get('session-b')).toBe(fake.outputs[0]);
      expect(storage.outputs.get('session-a')).toBe(fake.outputs[1]);
    });

    it('PIPE-14 by default lists the Claude Code projects folder under HOME and reads with the Claude Code Session Reader', async () => {
      const home = await tempRoot();
      // POSIX only: os.homedir() reads HOME there.
      vi.stubEnv('HOME', home);
      const path = await log(join(home, '.claude', 'projects'), 'session-a', HOUR);
      const fake = fakeSteps([]);
      const storage = createMemoryStorage();

      const result = await runGrading({
        model: MODEL,
        storage,
        now: NOW,
        gradeSession: fake.steps.gradeSession,
      });

      expect(result).toEqual({
        saved: saved(['session-a', path]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.grades).toHaveLength(1);
      expect(fake.grades[0]?.session.agent).toBe('claude-code');
      expect(fake.grades[0]?.session.sessionId).toBe('session-a');
      expect(JSON.stringify(result)).not.toContain(LOG_MARKER);
    });
  });

  describe('dedupe', () => {
    it('PIPE-02 does not read, grade or save again a Session the storage adapter reports as graded', async () => {
      const root = await tempRoot();
      const done = await log(root, 'session-a', HOUR);
      const fresh = await log(root, 'session-b', 2 * HOUR);
      const storage = createMemoryStorage();
      const earlier = graded('session-a');
      await storage.save(earlier);
      const fake = fakeSteps([done, fresh]);

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-b', fresh]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.reads).toEqual([fresh]);
      expect(fake.grades.map((g) => g.session.sessionId)).toEqual(['session-b']);
      expect(storage.outputs.get('session-a')).toBe(earlier);
    });

    it('PIPE-03 reads, grades and saves a Session id found in two project folders once, from the newest copy', async () => {
      const root = await tempRoot();
      const olderCopy = await log(root, 'session-a', 2 * HOUR, { project: 'project-a' });
      const newerCopy = await log(root, 'session-a', HOUR, { project: 'project-b' });
      const fake = fakeSteps([olderCopy, newerCopy]);
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-a', newerCopy]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.reads).toEqual([newerCopy]);
      expect(fake.grades).toHaveLength(1);
      expect(storage.outputs.size).toBe(1);
    });

    it('PIPE-18 does not read the older copy of a repeated Session id when the newest copy fails to read', async () => {
      const root = await tempRoot();
      const olderCopy = await log(root, 'session-a', 2 * HOUR, { project: 'project-a' });
      const newerCopy = await log(root, 'session-a', HOUR, { project: 'project-b' });
      const fake = fakeSteps([olderCopy, newerCopy], { failRead: [newerCopy] });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: [],
        failed: [{ sessionId: 'session-a', path: newerCopy, reason: 'read_failed' }],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.reads).toEqual([newerCopy]);
      expect(fake.grades).toEqual([]);
    });
  });

  describe('failures', () => {
    it('PIPE-04 reports a Session that fails to read, does not grade or save it, and saves the others', async () => {
      const root = await tempRoot();
      const a = await log(root, 'session-a', 3 * HOUR);
      const b = await log(root, 'session-b', 2 * HOUR);
      const c = await log(root, 'session-c', HOUR);
      const fake = fakeSteps([a, b, c], { failRead: [b] });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-c', c], ['session-a', a]),
        failed: [{ sessionId: 'session-b', path: b, reason: 'read_failed' }],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.grades.map((g) => g.session.sessionId)).toEqual(['session-c', 'session-a']);
      expect(await storage.isGraded('session-b')).toBe(false);
    });

    it('PIPE-05 reports a Session that fails to grade, does not save it, and saves the others', async () => {
      const root = await tempRoot();
      const a = await log(root, 'session-a', 3 * HOUR);
      const b = await log(root, 'session-b', 2 * HOUR);
      const c = await log(root, 'session-c', HOUR);
      const fake = fakeSteps([a, b, c], { failGrade: ['session-b'] });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-c', c], ['session-a', a]),
        failed: [{ sessionId: 'session-b', path: b, reason: 'grade_failed' }],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(fake.grades.map((g) => g.session.sessionId)).toEqual([
        'session-c',
        'session-b',
        'session-a',
      ]);
      expect(await storage.isGraded('session-b')).toBe(false);
      expect(storage.outputs.has('session-b')).toBe(false);
    });

    it('PIPE-12 rejects when the storage adapter cannot save, and reads no later Session', async () => {
      const root = await tempRoot();
      const older = await log(root, 'session-a', 2 * HOUR);
      const newer = await log(root, 'session-b', HOUR);
      const fake = fakeSteps([older, newer]);
      const saveError = new Error('storage is full');
      const storage: StorageAdapter = {
        isGraded: () => Promise.resolve(false),
        save: () => Promise.reject(saveError),
        list: () => Promise.resolve([]),
      };

      await expect(runGrading({ model: MODEL, storage, now: NOW, ...fake.steps })).rejects.toBe(
        saveError,
      );
      expect(fake.reads).toEqual([newer]);
    });

    it('PIPE-17 rejects when the storage adapter cannot tell whether a Session is graded, and reads nothing', async () => {
      const root = await tempRoot();
      const path = await log(root, 'session-a', HOUR);
      const fake = fakeSteps([path]);
      const isGradedError = new Error('storage is locked');
      const storage: StorageAdapter = {
        isGraded: () => Promise.reject(isGradedError),
        save: () => Promise.resolve(),
        list: () => Promise.resolve([]),
      };

      await expect(runGrading({ model: MODEL, storage, now: NOW, ...fake.steps })).rejects.toBe(
        isGradedError,
      );
      expect(fake.reads).toEqual([]);
    });

    it('PIPE-15 reports a Session whose Evaluation Results are all grader_failed as grade_failed, does not save it, and saves the others', async () => {
      const root = await tempRoot();
      const a = await log(root, 'session-a', 3 * HOUR);
      const b = await log(root, 'session-b', 2 * HOUR);
      const c = await log(root, 'session-c', HOUR);
      const fake = fakeSteps([a, b, c], {
        output: (s) =>
          s.sessionId === 'session-b'
            ? graded(s.sessionId, [failedSkillResult(), failedRuleFileResult()])
            : graded(s.sessionId),
      });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-c', c], ['session-a', a]),
        failed: [{ sessionId: 'session-b', path: b, reason: 'grade_failed' }],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(await storage.isGraded('session-b')).toBe(false);
      expect(storage.outputs.has('session-b')).toBe(false);
    });

    it('PIPE-13 rejects when listing rejects, and reads nothing', async () => {
      const fake = fakeSteps([]);
      const listError = new Error(
        'cannot read projects folder /home/user/.claude/projects: ENOTDIR',
      );

      await expect(
        runGrading({
          model: MODEL,
          storage: createMemoryStorage(),
          now: NOW,
          ...fake.steps,
          listSessions: () => Promise.reject(listError),
        }),
      ).rejects.toBe(listError);
      expect(fake.reads).toEqual([]);
    });
  });

  describe('outputs saved', () => {
    it('PIPE-06 saves a skipped (too long) Grader output as is and reports it as skipped', async () => {
      const root = await tempRoot();
      const path = await log(root, 'session-a', HOUR);
      const fake = fakeSteps([path], { output: (s) => skipped(s.sessionId) });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: [{ sessionId: 'session-a', path, status: 'skipped' }],
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(storage.outputs.get('session-a')).toBe(fake.outputs[0]);
      expect(await storage.isGraded('session-a')).toBe(true);
    });

    it('PIPE-07 saves a graded Session with no Evaluation Results, so it is graded', async () => {
      const root = await tempRoot();
      const path = await log(root, 'session-a', HOUR);
      const fake = fakeSteps([path], { output: (s) => graded(s.sessionId, []) });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-a', path]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(storage.outputs.get('session-a')).toBe(fake.outputs[0]);
      expect(await storage.isGraded('session-a')).toBe(true);
    });

    it('PIPE-16 saves a graded Session with one grader_failed result and one normal result as is', async () => {
      const root = await tempRoot();
      const path = await log(root, 'session-a', HOUR);
      const fake = fakeSteps([path], {
        output: (s) => graded(s.sessionId, [failedSkillResult(), skillResult()]),
      });
      const storage = createMemoryStorage();

      const result = await runGrading({ model: MODEL, storage, now: NOW, ...fake.steps });

      expect(result).toEqual({
        saved: saved(['session-a', path]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
      expect(storage.outputs.get('session-a')).toBe(fake.outputs[0]);
      expect(await storage.isGraded('session-a')).toBe(true);
    });
  });

  describe('selection', () => {
    it('PIPE-08 passes listing warnings and selection warnings back as they are, listing first', async () => {
      const root = await tempRoot();
      const path = await log(root, 'session-a', HOUR);
      const gone = join(root, 'project-a', 'session-gone.jsonl');
      const listWarning: Warning = { reason: `cannot read project folder ${root}/locked: EACCES` };
      const fake = fakeSteps([path, gone], { listWarnings: [listWarning] });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        ...fake.steps,
      });

      expect(result).toEqual({
        saved: saved(['session-a', path]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [listWarning, { path: gone, reason: 'cannot read last-modified time (ENOENT)' }],
      });
    });

    it('PIPE-09 passes now, days, skipChangedWithinMinutes and limit to selection', async () => {
      const root = await tempRoot();
      const inUse = await log(root, 'in-use', 3 * MINUTE);
      const finished = await log(root, 'finished', 10 * MINUTE);
      const tenDays = await log(root, 'ten-days', 10 * DAY);
      const overLimit = await log(root, 'twelve-days', 12 * DAY);
      const tooOld = await log(root, 'twenty-days', 20 * DAY);
      const fake = fakeSteps([inUse, finished, tenDays, overLimit, tooOld]);

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        days: 14,
        skipChangedWithinMinutes: 5,
        limit: 2,
        ...fake.steps,
      });

      expect(result).toEqual({
        saved: saved(['finished', finished], ['ten-days', tenDays]),
        failed: [],
        notStarted: [],
        estimatedCostUsd: 0,
        answersWithoutCost: 0,
        warnings: [],
      });
    });

    it('PIPE-10 keeps the selection defaults for omitted options: 7 days, 30 minutes and 20 Sessions from the current time', async () => {
      const root = await tempRoot();
      const now = new Date();
      const inUse = await log(root, 'in-use', 10 * MINUTE, { now });
      const tooOld = await log(root, 'too-old', 8 * DAY, { now });
      const recent: string[] = [];
      for (let i = 0; i < 21; i++) {
        recent.push(
          await log(root, `recent-${String(i).padStart(2, '0')}`, HOUR + i * MINUTE, { now }),
        );
      }
      const fake = fakeSteps([inUse, tooOld, ...recent]);

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        ...fake.steps,
      });

      expect(result.saved.map((s) => s.path)).toEqual(recent.slice(0, 20));
      expect(result.failed).toEqual([]);
    });
  });

  describe('privacy', () => {
    it('PIPE-11 puts no Session content, model output or error message in the result', async () => {
      const root = await tempRoot();
      const unreadable = await log(root, 'session-a', 3 * HOUR);
      const ungradable = await log(root, 'session-b', 2 * HOUR);
      const good = await log(root, 'session-c', HOUR);
      const fake = fakeSteps([unreadable, ungradable, good], {
        failRead: [unreadable],
        failGrade: ['session-b'],
      });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        ...fake.steps,
      });

      expect(result.saved.map((s) => s.sessionId)).toEqual(['session-c']);
      expect(result.failed.map((f) => f.reason)).toEqual(['grade_failed', 'read_failed']);
      const text = JSON.stringify(result);
      expect(text).not.toContain(LOG_MARKER);
      expect(text).not.toContain(MODEL_MARKER);
      expect(text).not.toContain(ERROR_MARKER);
    });
  });
});
