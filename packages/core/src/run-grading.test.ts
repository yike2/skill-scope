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
import { pickDefaultModel } from '@skill-scope/grader';
import type { Session, Warning } from '@skill-scope/session-reader';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runGrading } from './run-grading.ts';
import type { GradingProgress, RunGradingOptions, SavedSession } from './run-grading.ts';
import { createMemoryStorage } from './storage.ts';
import type { StorageAdapter } from './storage.ts';

// No test may run the real claude CLI: the default model pick is replaced; only PIPE-39 sets it.
vi.mock('@skill-scope/grader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@skill-scope/grader')>();
  return {
    ...actual,
    pickDefaultModel: vi.fn(() => Promise.reject(new Error('real pickDefaultModel called'))),
  };
});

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
  /** The `estimatedCostUsd` of a graded output, per Session id; no key: no field. */
  cost?: Record<string, number>;
  /** How many times the fake Grader calls `options.onNoCost` for a Session id. */
  noCost?: Record<string, number>;
}

/** Fake list, read and grade steps that record their calls. */
function fakeSteps(paths: string[], fake: FakeOptions = {}) {
  const reads: string[] = [];
  const sessions: Session[] = [];
  const grades: { session: Session; options: GradeOptions }[] = [];
  const outputs: GradeOutput[] = [];
  /** `read:<id>` and `grade:<id>` in call order; `pick` is added by `picker`. */
  const events: string[] = [];
  const steps: Required<Pick<RunGradingOptions, 'listSessions' | 'readSession' | 'gradeSession'>> =
    {
      listSessions: () =>
        Promise.resolve({
          sessions: paths.map((path) => ({ sessionId: basename(path, '.jsonl'), path })),
          warnings: fake.listWarnings ?? [],
        }),
      readSession: (path) => {
        reads.push(path);
        events.push(`read:${basename(path, '.jsonl')}`);
        if (fake.failRead?.includes(path)) {
          return Promise.reject(new Error(`cannot read ${path}: ${ERROR_MARKER}`));
        }
        const read = session(basename(path, '.jsonl'));
        sessions.push(read);
        return Promise.resolve(read);
      },
      gradeSession: (read, options) => {
        grades.push({ session: read, options });
        events.push(`grade:${read.sessionId}`);
        if (fake.failGrade?.includes(read.sessionId)) {
          return Promise.reject(new Error(`grading failed: ${ERROR_MARKER}`));
        }
        for (let i = 0; i < (fake.noCost?.[read.sessionId] ?? 0); i++) options.onNoCost?.();
        const base = fake.output?.(read) ?? graded(read.sessionId);
        const cost = fake.cost?.[read.sessionId];
        const output =
          cost === undefined || base.status !== 'graded'
            ? base
            : { ...base, estimatedCostUsd: cost };
        outputs.push(output);
        return Promise.resolve(output);
      },
    };
  return { steps, reads, sessions, grades, outputs, events };
}

/** A `pickModel` step answering `answer` (or rejecting with it), adding `pick` to `events`. */
function picker(answer: string | Error, events: string[] = []) {
  let calls = 0;
  const pickModel = (): Promise<string> => {
    calls += 1;
    events.push('pick');
    return typeof answer === 'string' ? Promise.resolve(answer) : Promise.reject(answer);
  };
  return { pickModel, calls: () => calls };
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

    it('PIPE-32 uses the listed Session id', async () => {
      const root = await tempRoot();
      const path = await log(root, 'file-name', HOUR);
      const storage = createMemoryStorage();
      const fake = fakeSteps([]);
      const reads: string[] = [];
      const steps = {
        ...fake.steps,
        listSessions: () =>
          Promise.resolve({ sessions: [{ sessionId: 'listed-id', path }], warnings: [] }),
        // storage.save keys on output.sessionId, so the read Session carries the listed id.
        readSession: (read: string) => {
          reads.push(read);
          return Promise.resolve(session('listed-id'));
        },
      };

      const first = await runGrading({ model: MODEL, storage, now: NOW, ...steps });
      const second = await runGrading({ model: MODEL, storage, now: NOW, ...steps });

      expect(first.saved).toEqual(saved(['listed-id', path]));
      expect(second.saved).toEqual([]);
      expect(reads).toEqual([path]);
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

  describe('spending cap', () => {
    /** Logs `session-<id>` for each id, newest first, an hour apart. */
    async function logs(root: string, ids: string[]): Promise<string[]> {
      const paths: string[] = [];
      for (const [i, id] of ids.entries())
        paths.push(await log(root, `session-${id}`, (i + 1) * HOUR));
      return paths;
    }

    /** `{ 'session-<id>': cost }` from `{ <id>: cost }`. */
    function costs(byId: Record<string, number>): Record<string, number> {
      return Object.fromEntries(Object.entries(byId).map(([id, c]) => [`session-${id}`, c]));
    }

    it('PIPE-19 grades every selected Session without maxCostUsd, whatever the costs', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
      const fake = fakeSteps([a, b, c], { cost: costs({ a: 2, b: 2, c: 2 }) });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        ...fake.steps,
      });

      expect(fake.reads).toEqual([a, b, c]);
      expect(result.saved).toEqual(saved(['session-a', a], ['session-b', b], ['session-c', c]));
      expect(result.estimatedCostUsd).toBe(6);
      expect(result.notStarted).toEqual([]);
      expect(result.answersWithoutCost).toBe(0);
    });

    it('PIPE-20 lets the Session in progress finish over the cap and starts no later Session', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = '', d = ''] = await logs(root, ['a', 'b', 'c', 'd']);
      const fake = fakeSteps([a, b, c, d], { cost: costs({ a: 2, b: 2, c: 2, d: 2 }) });
      const storage = createMemoryStorage();

      const result = await runGrading({
        model: MODEL,
        storage,
        now: NOW,
        maxCostUsd: 3,
        ...fake.steps,
      });

      expect(result.saved).toEqual(saved(['session-a', a], ['session-b', b]));
      expect(result.notStarted).toEqual([
        { sessionId: 'session-c', path: c },
        { sessionId: 'session-d', path: d },
      ]);
      expect(result.failed).toEqual([]);
      expect(result.estimatedCostUsd).toBe(4);
      expect(fake.reads).toEqual([a, b]);
      expect(fake.grades.map((g) => g.session.sessionId)).toEqual(['session-a', 'session-b']);
      expect(await storage.isGraded('session-c')).toBe(false);
    });

    it('PIPE-21 starts no further Session once the cost reaches the cap exactly', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
      const fake = fakeSteps([a, b, c], { cost: costs({ a: 1, b: 2, c: 1 }) });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 3,
        ...fake.steps,
      });

      expect(result.saved).toEqual(saved(['session-a', a], ['session-b', b]));
      expect(result.notStarted).toEqual([{ sessionId: 'session-c', path: c }]);
      expect(result.estimatedCostUsd).toBe(3);
      expect(fake.reads).toEqual([a, b]);
    });

    it('PIPE-22 with maxCostUsd 0 reads nothing and leaves every selected Session not started', async () => {
      const root = await tempRoot();
      const [a = '', b = ''] = await logs(root, ['a', 'b']);
      const done = await log(root, 'session-done', 3 * HOUR);
      const inUse = await log(root, 'session-in-use', 10 * MINUTE);
      const old = await log(root, 'session-old', 8 * DAY);
      const storage = createMemoryStorage();
      await storage.save(graded('session-done'));
      const fake = fakeSteps([old, b, done, inUse, a], { cost: costs({ a: 1, b: 1 }) });

      const result = await runGrading({
        model: MODEL,
        storage,
        now: NOW,
        maxCostUsd: 0,
        ...fake.steps,
      });

      expect(result.notStarted).toEqual([
        { sessionId: 'session-a', path: a },
        { sessionId: 'session-b', path: b },
      ]);
      expect(result.saved).toEqual([]);
      expect(result.failed).toEqual([]);
      expect(result.estimatedCostUsd).toBe(0);
      expect(fake.reads).toEqual([]);
      expect(fake.grades).toEqual([]);
    });

    it('PIPE-23 counts the cost of a grade_failed output toward the cap', async () => {
      const root = await tempRoot();
      const [a = '', b = ''] = await logs(root, ['a', 'b']);
      const fake = fakeSteps([a, b], {
        output: (s) =>
          s.sessionId === 'session-a'
            ? graded(s.sessionId, [failedSkillResult(), failedRuleFileResult()])
            : graded(s.sessionId),
        cost: costs({ a: 2, b: 1 }),
      });
      const storage = createMemoryStorage();

      const result = await runGrading({
        model: MODEL,
        storage,
        now: NOW,
        maxCostUsd: 2,
        ...fake.steps,
      });

      expect(result.failed).toEqual([{ sessionId: 'session-a', path: a, reason: 'grade_failed' }]);
      expect(result.saved).toEqual([]);
      expect(result.notStarted).toEqual([{ sessionId: 'session-b', path: b }]);
      expect(result.estimatedCostUsd).toBe(2);
      expect(await storage.isGraded('session-a')).toBe(false);
    });

    it('PIPE-24 adds nothing for a read failure or a rejected gradeSession', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = '', d = ''] = await logs(root, ['a', 'b', 'c', 'd']);
      const fake = fakeSteps([a, b, c, d], {
        failRead: [a],
        failGrade: ['session-b'],
        cost: costs({ b: 5, c: 1, d: 1 }),
      });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 1,
        ...fake.steps,
      });

      expect(result.saved).toEqual(saved(['session-c', c]));
      expect(result.notStarted).toEqual([{ sessionId: 'session-d', path: d }]);
      expect(result.estimatedCostUsd).toBe(1);
      expect(result.failed).toEqual([
        { sessionId: 'session-a', path: a, reason: 'read_failed' },
        { sessionId: 'session-b', path: b, reason: 'grade_failed' },
      ]);
    });

    it('PIPE-25 sums the onNoCost calls across Sessions into answersWithoutCost', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
      const fake = fakeSteps([a, b, c], {
        output: (s) =>
          s.sessionId === 'session-b'
            ? graded(s.sessionId, [failedSkillResult()])
            : graded(s.sessionId),
        noCost: costs({ a: 2, b: 1 }),
      });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        ...fake.steps,
      });

      expect(result.saved).toEqual(saved(['session-a', a], ['session-c', c]));
      expect(result.failed).toEqual([{ sessionId: 'session-b', path: b, reason: 'grade_failed' }]);
      expect(result.answersWithoutCost).toBe(3);
    });

    it('PIPE-26 adds nothing for an output without estimatedCostUsd or a skipped output', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = '', d = ''] = await logs(root, ['a', 'b', 'c', 'd']);
      const fake = fakeSteps([a, b, c, d], {
        output: (s) => (s.sessionId === 'session-a' ? skipped(s.sessionId) : graded(s.sessionId)),
        cost: costs({ c: 1, d: 1 }),
      });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 1,
        ...fake.steps,
      });

      expect(result.saved).toEqual([
        { sessionId: 'session-a', path: a, status: 'skipped' },
        ...saved(['session-b', b], ['session-c', c]),
      ]);
      expect(result.notStarted).toEqual([{ sessionId: 'session-d', path: d }]);
      expect(result.estimatedCostUsd).toBe(1);
    });

    it('PIPE-27 lists a Session id found in two project folders once when the cap is reached', async () => {
      const root = await tempRoot();
      const a = await log(root, 'session-a', HOUR);
      const newerCopy = await log(root, 'session-x', 2 * HOUR, { project: 'project-b' });
      const olderCopy = await log(root, 'session-x', 3 * HOUR, { project: 'project-c' });
      const fake = fakeSteps([olderCopy, a, newerCopy], { cost: costs({ a: 3, x: 1 }) });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 3,
        ...fake.steps,
      });

      expect(result.notStarted).toEqual([{ sessionId: 'session-x', path: newerCopy }]);
      expect(result.failed).toEqual([]);
      expect(result.saved).toEqual(saved(['session-a', a]));
      expect(fake.reads).toEqual([a]);
    });

    it('PIPE-28 grades a Session left not started in a later run on the same storage', async () => {
      const root = await tempRoot();
      const [a = '', b = ''] = await logs(root, ['a', 'b']);
      const storage = createMemoryStorage();
      const first = fakeSteps([a, b], { cost: costs({ a: 1, b: 1 }) });

      const run1 = await runGrading({
        model: MODEL,
        storage,
        now: NOW,
        maxCostUsd: 1,
        ...first.steps,
      });

      expect(run1.saved).toEqual(saved(['session-a', a]));
      expect(run1.notStarted).toEqual([{ sessionId: 'session-b', path: b }]);
      expect(await storage.isGraded('session-b')).toBe(false);

      const second = fakeSteps([a, b], { cost: costs({ a: 1, b: 1 }) });
      const run2 = await runGrading({ model: MODEL, storage, now: NOW, ...second.steps });

      expect(second.reads).toEqual([b]);
      expect(run2.saved).toEqual(saved(['session-b', b]));
      expect(run2.notStarted).toEqual([]);
      expect(await storage.isGraded('session-b')).toBe(true);
    });

    it('PIPE-29 puts only Session ids and paths in notStarted', async () => {
      const root = await tempRoot();
      const [a = '', b = ''] = await logs(root, ['a', 'b']);
      const fake = fakeSteps([a, b], { cost: costs({ a: 1, b: 1 }) });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 1,
        ...fake.steps,
      });

      expect(result.notStarted).toHaveLength(1);
      expect(Object.keys(result.notStarted[0] ?? {}).sort()).toEqual(['path', 'sessionId']);
      const text = JSON.stringify(result);
      expect(text).not.toContain(LOG_MARKER);
      expect(text).not.toContain(MODEL_MARKER);
      expect(text).not.toContain(ERROR_MARKER);
    });

    it('PIPE-30 compares the cap in whole cents, so 0.7 + 0.1 reaches a 0.8 cap', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
      const fake = fakeSteps([a, b, c], { cost: costs({ a: 0.7, b: 0.1, c: 0.01 }) });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 0.8,
        ...fake.steps,
      });

      expect(result.saved).toEqual(saved(['session-a', a], ['session-b', b]));
      expect(result.notStarted).toEqual([{ sessionId: 'session-c', path: c }]);
    });

    it('PIPE-31 compares the cap in whole cents, so 79 cents does not reach a 0.8 cap', async () => {
      const root = await tempRoot();
      const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
      const fake = fakeSteps([a, b, c], { cost: costs({ a: 0.7, b: 0.094, c: 0.01 }) });

      const result = await runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        maxCostUsd: 0.8,
        ...fake.steps,
      });

      expect(result.saved).toEqual(saved(['session-a', a], ['session-b', b], ['session-c', c]));
      expect(result.notStarted).toEqual([]);
      expect(result.estimatedCostUsd).toBeCloseTo(0.804, 10);
    });
  });
});

describe('runGrading: the model', () => {
  it('PIPE-33 an explicit model is used as given and never picked, haiku included', async () => {
    const root = await tempRoot();
    const older = await log(root, 'session-a', 2 * HOUR);
    const newer = await log(root, 'session-b', HOUR);
    const fake = fakeSteps([older, newer]);
    const pick = picker('sonnet');

    const run = await runGrading({
      model: 'haiku',
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      pickModel: pick.pickModel,
    });

    expect(pick.calls()).toBe(0);
    expect(fake.grades.map((g) => g.options.model)).toEqual(['haiku', 'haiku']);
    expect('model' in run).toBe(false);
  });

  it('PIPE-34 without a model, it picks once after the first read and before the first grade', async () => {
    const root = await tempRoot();
    const older = await log(root, 'session-a', 2 * HOUR);
    const newer = await log(root, 'session-b', HOUR);
    const fake = fakeSteps([older, newer]);
    const pick = picker('sonnet', fake.events);

    const run = await runGrading({
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      pickModel: pick.pickModel,
    });

    expect(fake.events).toEqual([
      'read:session-b',
      'pick',
      'grade:session-b',
      'read:session-a',
      'grade:session-a',
    ]);
    expect(fake.grades.map((g) => g.options)).toEqual([
      { model: 'sonnet', onNoCost: expect.any(Function) },
      { model: 'sonnet', onNoCost: expect.any(Function) },
    ]);
    expect(run.model).toBe('sonnet');
    expect(run.saved).toEqual(saved(['session-b', newer], ['session-a', older]));
  });

  it('PIPE-35 the picked model serves every Session of the run, around a failed grade', async () => {
    const root = await tempRoot();
    const a = await log(root, 'session-a', 3 * HOUR);
    const b = await log(root, 'session-b', 2 * HOUR);
    const c = await log(root, 'session-c', HOUR);
    const fake = fakeSteps([a, b, c], { failGrade: ['session-b'] });
    const pick = picker('haiku', fake.events);

    const run = await runGrading({
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      pickModel: pick.pickModel,
    });

    expect(pick.calls()).toBe(1);
    expect(fake.grades.map((g) => g.options.model)).toEqual(['haiku', 'haiku', 'haiku']);
    expect(run.failed).toEqual([{ sessionId: 'session-b', path: b, reason: 'grade_failed' }]);
    expect(run.saved).toEqual(saved(['session-c', c], ['session-a', a]));
    expect(run.model).toBe('haiku');
  });

  it.each([
    ['nothing is listed', 'none'],
    ['every Session is already graded', 'graded'],
    ['every Session is older than 7 days', 'old'],
    ['every Session changed in the last 30 minutes', 'fresh'],
    ['every read fails', 'unreadable'],
    ['the cap is 0', 'cap'],
  ] as const)('PIPE-36 without a model, no pick when %s', async (_name, kind) => {
    const root = await tempRoot();
    const storage = createMemoryStorage();
    const age = kind === 'old' ? 8 * DAY : kind === 'fresh' ? 10 * MINUTE : HOUR;
    const paths =
      kind === 'none'
        ? []
        : [await log(root, 'session-a', age), await log(root, 'session-b', age + MINUTE)];
    if (kind === 'graded') {
      await storage.save(graded('session-a'));
      await storage.save(graded('session-b'));
    }
    const fake = fakeSteps(paths, kind === 'unreadable' ? { failRead: paths } : {});
    const pick = picker('haiku', fake.events);

    const run = await runGrading({
      storage,
      now: NOW,
      ...(kind === 'cap' ? { maxCostUsd: 0 } : {}),
      ...fake.steps,
      pickModel: pick.pickModel,
    });

    expect(pick.calls()).toBe(0);
    expect(fake.grades).toEqual([]);
    expect('model' in run).toBe(false);
    expect(run.saved).toEqual([]);
    if (kind === 'unreadable')
      expect(run.failed.map((f) => f.reason)).toEqual(['read_failed', 'read_failed']);
    if (kind === 'cap') expect(run.notStarted).toHaveLength(2);
  });

  it('PIPE-37 a rejected pick rejects the run; the read Session is selected again later', async () => {
    const root = await tempRoot();
    const path = await log(root, 'session-a', HOUR);
    const storage = createMemoryStorage();
    const fake = fakeSteps([path]);
    const failure = Object.assign(new Error(ERROR_MARKER), { code: 'NO_DEFAULT_MODEL' });

    await expect(
      runGrading({ storage, now: NOW, ...fake.steps, pickModel: picker(failure).pickModel }),
    ).rejects.toBe(failure);

    expect(fake.reads).toEqual([path]);
    expect(fake.grades).toEqual([]);
    expect(storage.outputs.size).toBe(0);
    expect(await storage.isGraded('session-a')).toBe(false);

    const later = await runGrading({
      storage,
      now: NOW,
      ...fake.steps,
      pickModel: picker('haiku').pickModel,
    });
    expect(later.saved).toEqual(saved(['session-a', path]));
    expect(fake.reads).toEqual([path, path]);
  });

  it('PIPE-38 a failed first read moves the pick to just before the first grade', async () => {
    const root = await tempRoot();
    const older = await log(root, 'session-a', 2 * HOUR);
    const newer = await log(root, 'session-b', HOUR);
    const fake = fakeSteps([older, newer], { failRead: [newer] });
    const pick = picker('haiku', fake.events);

    const run = await runGrading({
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      pickModel: pick.pickModel,
    });

    expect(fake.events).toEqual(['read:session-b', 'read:session-a', 'pick', 'grade:session-a']);
    expect(run.failed).toEqual([{ sessionId: 'session-b', path: newer, reason: 'read_failed' }]);
    expect(run.model).toBe('haiku');
  });

  it("PIPE-39 by default the pick is the Grader's pickDefaultModel", async () => {
    const root = await tempRoot();
    const path = await log(root, 'session-a', HOUR);
    const fake = fakeSteps([path]);
    const mocked = vi.mocked(pickDefaultModel);
    mocked.mockClear();
    mocked.mockImplementationOnce(() => Promise.resolve('haiku'));

    const run = await runGrading({ storage: createMemoryStorage(), now: NOW, ...fake.steps });

    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked.mock.calls[0]).toEqual([]);
    expect(fake.grades.map((g) => g.options.model)).toEqual(['haiku']);
    expect(run.model).toBe('haiku');
  });
});

describe('runGrading: progress', () => {
  /** Logs `session-<id>` for each id, newest first, an hour apart. */
  async function logs(root: string, ids: string[]): Promise<string[]> {
    const paths: string[] = [];
    for (const [i, id] of ids.entries())
      paths.push(await log(root, `session-${id}`, (i + 1) * HOUR));
    return paths;
  }

  /** An `onProgress` that records each report and adds `progress:<done>/<total>` to `events`. */
  function recorder(events: string[] = []) {
    const calls: GradingProgress[] = [];
    const onProgress = (progress: GradingProgress): void => {
      calls.push(progress);
      events.push(`progress:${progress.done}/${progress.total}`);
    };
    return { onProgress, calls };
  }

  it('PIPE-40 reports before each read and once after the last Session, with only two counts', async () => {
    const root = await tempRoot();
    const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
    const fake = fakeSteps([c, a, b]);
    const progress = recorder(fake.events);

    await runGrading({
      model: MODEL,
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(fake.events).toEqual([
      'progress:0/3',
      'read:session-a',
      'grade:session-a',
      'progress:1/3',
      'read:session-b',
      'grade:session-b',
      'progress:2/3',
      'read:session-c',
      'grade:session-c',
      'progress:3/3',
    ]);
    for (const call of progress.calls) expect(Object.keys(call).sort()).toEqual(['done', 'total']);
    const text = JSON.stringify(progress.calls);
    for (const part of ['session-', root, LOG_MARKER]) expect(text).not.toContain(part);
  });

  it('PIPE-41 a read_failed, a grade_failed and an all-grader_failed Session each advance done', async () => {
    const root = await tempRoot();
    const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
    const fake = fakeSteps([a, b, c], {
      failRead: [a],
      failGrade: ['session-b'],
      output: (s) => graded(s.sessionId, [failedSkillResult(), failedRuleFileResult()]),
    });
    const progress = recorder(fake.events);

    const run = await runGrading({
      model: MODEL,
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(run.failed.map((f) => f.reason)).toEqual([
      'read_failed',
      'grade_failed',
      'grade_failed',
    ]);
    expect(fake.events).toEqual([
      'progress:0/3',
      'read:session-a',
      'progress:1/3',
      'read:session-b',
      'grade:session-b',
      'progress:2/3',
      'read:session-c',
      'grade:session-c',
      'progress:3/3',
    ]);
  });

  it('PIPE-42 a skipped (too long) Session advances done', async () => {
    const root = await tempRoot();
    const [a = '', b = ''] = await logs(root, ['a', 'b']);
    const fake = fakeSteps([a, b], {
      output: (s) => (s.sessionId === 'session-a' ? skipped(s.sessionId) : graded(s.sessionId)),
    });
    const progress = recorder();

    await runGrading({
      model: MODEL,
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(progress.calls).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
  });

  it('PIPE-43 a Session id listed in two project folders counts once in total', async () => {
    const root = await tempRoot();
    const olderCopy = await log(root, 'session-a', 2 * HOUR, { project: 'project-a' });
    const newerCopy = await log(root, 'session-a', HOUR, { project: 'project-b' });
    const other = await log(root, 'session-b', 3 * HOUR);
    const fake = fakeSteps([olderCopy, newerCopy, other]);
    const progress = recorder();

    await runGrading({
      model: MODEL,
      storage: createMemoryStorage(),
      now: NOW,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(fake.reads).toEqual([newerCopy, other]);
    expect(progress.calls).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
  });

  it.each([
    ['nothing is listed', 'none'],
    ['every Session is already graded', 'graded'],
    ['every Session is older than 7 days', 'old'],
    ['every Session changed in the last 30 minutes', 'fresh'],
  ] as const)('PIPE-44 no report when nothing is selected: %s', async (_name, kind) => {
    const root = await tempRoot();
    const storage = createMemoryStorage();
    const age = kind === 'old' ? 8 * DAY : kind === 'fresh' ? 10 * MINUTE : HOUR;
    const paths =
      kind === 'none'
        ? []
        : [await log(root, 'session-a', age), await log(root, 'session-b', age + MINUTE)];
    if (kind === 'graded') {
      await storage.save(graded('session-a'));
      await storage.save(graded('session-b'));
    }
    const fake = fakeSteps(paths);
    const progress = recorder();

    const run = await runGrading({
      model: MODEL,
      storage,
      now: NOW,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(progress.calls).toEqual([]);
    expect(run.saved).toEqual([]);
    expect(fake.reads).toEqual([]);
  });

  it('PIPE-45 a cap reached after the first of 3 reports 0/3, then 3/3, and nothing for the Sessions not started', async () => {
    const root = await tempRoot();
    const [a = '', b = '', c = ''] = await logs(root, ['a', 'b', 'c']);
    const fake = fakeSteps([a, b, c], { cost: { 'session-a': 2, 'session-b': 2, 'session-c': 2 } });
    const progress = recorder(fake.events);

    const run = await runGrading({
      model: MODEL,
      storage: createMemoryStorage(),
      now: NOW,
      maxCostUsd: 1,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(run.notStarted).toHaveLength(2);
    expect(fake.events).toEqual([
      'progress:0/3',
      'read:session-a',
      'grade:session-a',
      'progress:3/3',
    ]);
  });

  it('PIPE-46 with maxCostUsd 0 and 2 selected, the only report is 2/2', async () => {
    const root = await tempRoot();
    const [a = '', b = ''] = await logs(root, ['a', 'b']);
    const fake = fakeSteps([a, b]);
    const progress = recorder();

    await runGrading({
      model: MODEL,
      storage: createMemoryStorage(),
      now: NOW,
      maxCostUsd: 0,
      ...fake.steps,
      onProgress: progress.onProgress,
    });

    expect(fake.reads).toEqual([]);
    expect(progress.calls).toEqual([{ done: 2, total: 2 }]);
  });

  it('PIPE-47 a save that rejects ends the reports with no final one and rejects the run', async () => {
    const root = await tempRoot();
    const [a = '', b = ''] = await logs(root, ['a', 'b']);
    const fake = fakeSteps([a, b]);
    const saveError = new Error('storage is full');
    const storage: StorageAdapter = {
      isGraded: () => Promise.resolve(false),
      save: () => Promise.reject(saveError),
      list: () => Promise.resolve([]),
    };
    const progress = recorder();

    await expect(
      runGrading({
        model: MODEL,
        storage,
        now: NOW,
        ...fake.steps,
        onProgress: progress.onProgress,
      }),
    ).rejects.toBe(saveError);
    expect(progress.calls).toEqual([{ done: 0, total: 2 }]);
  });

  it('PIPE-48 a rejected pick leaves only the first report and rejects the run', async () => {
    const root = await tempRoot();
    const [a = '', b = ''] = await logs(root, ['a', 'b']);
    const fake = fakeSteps([a, b]);
    const failure = Object.assign(new Error(ERROR_MARKER), { code: 'NO_DEFAULT_MODEL' });
    const progress = recorder();

    await expect(
      runGrading({
        storage: createMemoryStorage(),
        now: NOW,
        ...fake.steps,
        pickModel: picker(failure).pickModel,
        onProgress: progress.onProgress,
      }),
    ).rejects.toBe(failure);
    expect(progress.calls).toEqual([{ done: 0, total: 2 }]);
  });

  it('PIPE-49 a listing that rejects gives no report and rejects the run', async () => {
    const listError = new Error('cannot list');
    const progress = recorder();

    await expect(
      runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        ...fakeSteps([]).steps,
        listSessions: () => Promise.reject(listError),
        onProgress: progress.onProgress,
      }),
    ).rejects.toBe(listError);
    expect(progress.calls).toEqual([]);
  });

  it('PIPE-50 an onProgress that throws rejects the run before any read', async () => {
    const root = await tempRoot();
    const [a = ''] = await logs(root, ['a']);
    const fake = fakeSteps([a]);
    const thrown = new Error('progress failed');

    await expect(
      runGrading({
        model: MODEL,
        storage: createMemoryStorage(),
        now: NOW,
        ...fake.steps,
        onProgress: () => {
          throw thrown;
        },
      }),
    ).rejects.toBe(thrown);
    expect(fake.reads).toEqual([]);
  });
});
