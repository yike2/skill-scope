import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { GradedSession, GradeOutput, SkippedSession } from '@skill-scope/grader';
import { buildReport, renderMarkdown } from '@skill-scope/report';
import { openSqliteStorage } from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main } from './main.ts';
import type { CliIo } from './main.ts';

const EMPTY = 'No graded Sessions yet. Run "skill-scope grade" first.\n';

// Text that must never be printed.
// In every failure of a grader_failed result; shown only by renderMarkdown with { dev: true }.
const FAILURE_MARKER = 'GRADER-FAILURE-MARKER';
// In the corrupt row's text and its Session id.
const ROW_MARKER = 'CORRUPT-ROW-MARKER';

const GRADER = { model: 'haiku', promptVersion: '1' };
const HASH = 'a'.repeat(64);

// Escape sequences that must not reach the terminal: erase screen, and an OSC 52 clipboard write
// ended by BEL. Their forms with the control characters removed by hand.
const CSI = '\x1b[2J';
const OSC = '\x1b]52;c;aGk=\x07';
const CSI_CLEAN = '[2J';
const OSC_CLEAN = ']52;c;aGk=';
// Any control character other than \n and \t.
const CONTROL = /[^\P{Cc}\t\n]/u;

// Temp folders and extra stores the tests create; closed and removed after each test.
const roots: string[] = [];
const stores: SqliteStorage[] = [];
// The temp folder for the store.
let root: string;
// The temp folder HOME points to, so no code path can open the real ~/.skill-scope.
let home: string;
// `<root>/store/skill-scope.db`: the folder does not exist until the store is opened.
let dbPath: string;

beforeEach(async () => {
  root = await tempRoot();
  home = await tempRoot();
  dbPath = join(root, 'store', 'skill-scope.db');
  vi.stubEnv('HOME', home);
});

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Already closed by the test.
    }
  }
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cli-report-'));
  roots.push(path);
  return path;
}

/** Opens an extra store on `path`, closed after the test. */
function open(path: string): SqliteStorage {
  const store = openSqliteStorage(path);
  stores.push(store);
  return store;
}

/** Calls `main` without steps and returns its exit code and everything it printed. */
async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (text) => out.push(text), stderr: (text) => err.push(text) };
  const code = await main(args, io);
  return { code, stdout: out.join(''), stderr: err.join('') };
}

/** Saves the outputs in the store at `dbPath`. */
async function seed(outputs: GradeOutput[]): Promise<void> {
  const store = open(dbPath);
  for (const output of outputs) await store.save(output);
  store.close();
}

/** The outputs in the store at `dbPath`. */
async function stored(): Promise<GradeOutput[]> {
  const store = open(dbPath);
  const outputs = await store.list();
  store.close();
  return outputs;
}

/** The Markdown the report command must print for the store at `dbPath` (no options). */
async function expected(): Promise<string> {
  return renderMarkdown(buildReport(await stored()));
}

/** Graded, with a Skill problem, a never-relevant Skill, a violated and a not-applicable instruction. */
const withProblem: GradedSession = {
  status: 'graded',
  sessionId: 's-problem',
  grader: GRADER,
  usage: [],
  results: [
    {
      target: { kind: 'skill', name: 'tdd' },
      reason: 'Wrote code before a failing test.',
      invocation: 'missed',
      evidence: [[2]],
      quote: 'Write the failing test first.',
      cause: 'The description does not say when to use it.',
      suggestion: { change: 'Say when to use it.', reason: 'So the agent loads it.' },
    },
    {
      target: { kind: 'skill', name: 'grilling' },
      reason: 'No design question came up.',
      invocation: 'not_relevant',
      evidence: [],
    },
    {
      target: { kind: 'rule_file', path: 'CLAUDE.md', contentHash: HASH },
      reason: 'One instruction was violated.',
      instructions: [
        {
          quote: 'Run pnpm lint before committing.',
          reason: 'Committed without running lint.',
          adherence: 'violated',
          evidence: [[4]],
          cause: 'The instruction is far from the commit steps.',
          suggestion: { change: 'Move it next to the commit steps.', reason: 'So it is seen.' },
        },
        {
          quote: 'Use Playwright for apps/web.',
          reason: 'apps/web was not touched.',
          adherence: 'not_applicable',
          evidence: [],
        },
      ],
    },
  ],
};

/** Graded, with grader_failed results only. */
const withGraderFailed: GradedSession = {
  status: 'graded',
  sessionId: 's-failed',
  grader: GRADER,
  usage: [],
  results: [
    {
      target: { kind: 'skill', name: 'tdd' },
      reason: 'The Grader could not judge this Skill.',
      invocation: 'cannot_judge',
      execution: 'cannot_judge',
      evidence: [],
      cannotJudgeCause: 'grader_failed',
      failure: `invalid output ${FAILURE_MARKER}`,
    },
    {
      target: { kind: 'rule_file', path: 'CLAUDE.md', contentHash: HASH },
      reason: 'The Grader could not judge this Rule File.',
      instructions: [],
      cannotJudgeCause: 'grader_failed',
      failure: `timeout ${FAILURE_MARKER}`,
    },
  ],
};

const skipped: SkippedSession = {
  status: 'skipped',
  sessionId: 's-skipped',
  reason: 'session_too_long',
  chars: 500_000,
  limit: 400_000,
};

describe('report: empty store', () => {
  it('REP-01 an empty store gives the message, not an empty report', async () => {
    open(dbPath).close();
    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    expect(stdout).toBe(EMPTY);
    expect(stderr).toBe('');
  });

  it('REP-02 a missing file in a missing folder is created and gives the message', async () => {
    expect(existsSync(join(root, 'store'))).toBe(false);
    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    expect(stdout).toBe(EMPTY);
    expect(stderr).toBe('');
    expect(existsSync(dbPath)).toBe(true);
  });

  it('REP-03 no --db uses the default store under HOME', async () => {
    const { code, stdout, stderr } = await run(['report']);
    expect(code).toBe(0);
    expect(stdout).toBe(EMPTY);
    expect(stderr).toBe('');
    expect(existsSync(join(home, '.skill-scope', 'skill-scope.db'))).toBe(true);
  });
});

describe('report: store with outputs', () => {
  it('REP-04 graded with a problem, graded with grader_failed results, and skipped', async () => {
    await seed([withProblem, withGraderFailed, skipped]);
    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    expect(stdout).toBe(await expected());
    expect(stderr).toBe('');

    // Sanity checks, so the equality is not against an empty text.
    expect(stdout.startsWith('# Evaluation Results\n')).toBe(true);
    for (const text of [
      '#### Problem 1',
      '`s-problem`',
      '`s-failed`',
      '`s-skipped`',
      '`grilling`',
    ]) {
      expect(stdout).toContain(text);
    }
    // The default (non-dev) text.
    for (const text of ['cannot_judge', 'Grader failed', 'Grader Failures', FAILURE_MARKER]) {
      expect(stdout).not.toContain(text);
    }

    // Fixture guard: the fixture does exercise the dev-only text the CLI must leave out.
    const dev = renderMarkdown(buildReport(await stored()), { dev: true });
    for (const text of ['cannot_judge', 'Grader failed', 'Grader Failures', FAILURE_MARKER]) {
      expect(dev).toContain(text);
    }
  });

  it('REP-05 a store holding only a skipped output prints the report, not the empty message', async () => {
    await seed([skipped]);
    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    const report = await expected();
    expect(stdout).toBe(report);
    expect(stderr).toBe('');
    expect(report).toContain('Skipped Sessions (1)');
  });

  it('REP-06 report works while another store holds the grading lock and leaves the lock alone', async () => {
    await seed([withProblem]);
    const holder = open(dbPath);
    expect(holder.acquireGradingLock()).toBe(true);

    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    expect(stdout).toBe(await expected());
    expect(stderr).toBe('');

    // Same pid in-process: a release by report would have removed the row, giving true here.
    expect(open(dbPath).acquireGradingLock()).toBe(false);
    holder.releaseGradingLock();
  });
});

describe('report: estimated cost', () => {
  it('REP-11 prints the estimated cost of each graded Session and the total', async () => {
    const withCost: GradedSession = {
      status: 'graded',
      sessionId: 's-cost',
      grader: GRADER,
      usage: [],
      estimatedCostUsd: 0.3,
      results: [],
    };
    const withoutCost: GradedSession = {
      status: 'graded',
      sessionId: 's-nocost',
      grader: GRADER,
      usage: [],
      results: [],
    };
    await seed([withCost, withoutCost, skipped]);

    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);

    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toBe(await expected());
    expect(stdout).toContain('`s-cost` (`$0.30`)');
    expect(stdout).toContain('`s-nocost` (`$0.00`)');
    expect(stdout).toContain('- Estimated cost: `$0.30`');
    expect(stdout).not.toContain('`s-skipped` (`$');
  });
});

describe('report: fatal errors', () => {
  it('REP-07 a corrupt row prints only the error code', async () => {
    await seed([withProblem]);
    const db = new DatabaseSync(dbPath);
    db.prepare('INSERT INTO grade_outputs (session_id, output) VALUES (?, ?)').run(
      `s-${ROW_MARKER}`,
      `{not json ${ROW_MARKER}`,
    );
    db.close();

    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe('skill-scope: report failed (unknown)\n');
    expect(stdout + stderr).not.toContain(ROW_MARKER);
  });

  it('REP-08 a store that cannot be opened names report in the fatal line', async () => {
    const dir = join(root, 'dir');
    await mkdir(dir);
    const { code, stdout, stderr } = await run(['report', '--db', dir]);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe('skill-scope: report failed (EISDIR)\n');
  });
});

describe('report: control characters', () => {
  /** A graded output shaped like `withProblem`'s `tdd` result only. */
  function tddOnly(sessionId: string, reason: string, quote: string): GradedSession {
    return {
      status: 'graded',
      sessionId,
      grader: GRADER,
      usage: [],
      results: [
        {
          target: { kind: 'skill', name: 'tdd' },
          reason,
          invocation: 'missed',
          evidence: [[2]],
          quote,
          cause: 'The description does not say when to use it.',
          suggestion: { change: 'Say when to use it.', reason: 'So the agent loads it.' },
        },
      ],
    };
  }

  it('REP-09 escape sequences in a reason, a quote and a Session id are stripped; plain text and Markdown escaping unchanged', async () => {
    await seed([
      tddOnly(
        `s-${CSI}${OSC}`,
        `Wrote code ${CSI}before${OSC} a test.`,
        `Write ${OSC}the failing${CSI} test first.`,
      ),
    ]);
    const clean = tddOnly(
      `s-${CSI_CLEAN}${OSC_CLEAN}`,
      `Wrote code ${CSI_CLEAN}before${OSC_CLEAN} a test.`,
      `Write ${OSC_CLEAN}the failing${CSI_CLEAN} test first.`,
    );

    // Fixture guard: the report package itself prints the control characters as given.
    const raw = await expected();
    expect(raw).toMatch(CONTROL);
    expect(raw).toContain('\x1b');
    expect(raw).toContain('\x07');

    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toBe(renderMarkdown(buildReport([clean])));
    expect(stdout).not.toMatch(CONTROL);
    expect(stdout).toContain('\n');
    for (const text of [
      '`s-[2J]52;c;aGk=`',
      'Wrote code \\[2Jbefore\\]52;c;aGk= a test.',
      '```text\nWrite ]52;c;aGk=the failing[2J test first.\n```',
    ]) {
      expect(stdout).toContain(text);
    }
  });

  it('REP-10 range edges in a quote: which characters are removed and which are kept', async () => {
    const quote =
      'A\x00B\x08C\x0bD\x0cE\x0dF\x0eG\x1bH\x1fI\x7fJ\x80K\x9fL' + // removed
      '\tM\nN O~P\xa0Qé R\u{10348}S'; // kept: \t, \n, space, ~, \xa0, é, a non-BMP character
    await seed([tddOnly('s-edges', 'Edges.', quote)]);

    // Fixture guard: the store round-trip keeps every edge character, \x00 included.
    const [output] = await stored();
    expect(output).toMatchObject({ status: 'graded', results: [{ quote }] });

    const { code, stdout, stderr } = await run(['report', '--db', dbPath]);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('```text\nABCDEFGHIJKL\tM\nN O~P\xa0Qé R\u{10348}S\n```');
    expect(stdout).not.toMatch(CONTROL);
    for (const char of [
      '\x00',
      '\x08',
      '\x0b',
      '\x0c',
      '\x0d',
      '\x0e',
      '\x1b',
      '\x1f',
      '\x7f',
      '\x80',
      '\x9f',
    ]) {
      expect(stdout).not.toContain(char);
    }
  });
});
