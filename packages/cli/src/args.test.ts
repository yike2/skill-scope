import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MAX_COST_USD, parseCliArgs, UPDATE_HINT, USAGE } from './args.ts';
import { fakeInput, TOKEN } from './daemon-test-helpers.ts';
import type { FakeInput } from './daemon-test-helpers.ts';
import { main } from './main.ts';
import type { CliIo } from './main.ts';

// A rejected argument value; it must never be printed.
const VALUE_MARKER = 'REJECTED-VALUE-MARKER';

// Temp folders the tests create; removed after each test.
const roots: string[] = [];
// The temp folder HOME points to, so no code path can open the real ~/.skill-scope or ~/.claude.
let home: string;
// A temp folder for --db paths.
let dir: string;

beforeEach(async () => {
  home = await tempRoot();
  dir = await tempRoot();
  vi.stubEnv('HOME', home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cli-args-'));
  roots.push(path);
  return path;
}

/** Calls `main` without steps and returns its exit code and everything it printed. */
async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (text) => out.push(text), stderr: (text) => err.push(text) };
  const code = await main(args, io);
  return { code, stdout: out.join(''), stderr: err.join('') };
}

/** A usage error: exit 2, nothing on stdout, the problem line and the usage on stderr. */
async function expectUsageError(args: string[], problem: string): Promise<string> {
  const { code, stdout, stderr } = await run(args);
  expect(code).toBe(2);
  expect(stdout).toBe('');
  expect(stderr).toBe(`skill-scope: ${problem}\n${USAGE}`);
  return stdout + stderr;
}

/** Adds `--db <temp>/x.db` right after the command, so a later `--db` still wins. */
function withDb(args: string[]): string[] {
  return [...args.slice(0, 1), '--db', join(dir, 'x.db'), ...args.slice(1)];
}

describe('parseCliArgs: parsed values', () => {
  it('ARGS-01 grade --model gives the defaults and the default store path', () => {
    expect(parseCliArgs(['grade', '--model', 'haiku'])).toEqual({
      kind: 'grade',
      options: {
        model: 'haiku',
        days: 7,
        skipChangedWithinMinutes: 30,
        limit: 20,
        maxCostUsd: 5,
        db: join(home, '.skill-scope', 'skill-scope.db'),
      },
    });
  });

  it.each([
    [
      'separate values',
      (db: string) => [
        'grade',
        '--model',
        'sonnet',
        '--days',
        '3',
        '--skip-changed-within',
        '45',
        '--limit',
        '5',
        '--max-cost',
        '2.5',
        '--db',
        db,
      ],
    ],
    [
      'inline values',
      (db: string) => [
        'grade',
        '--model=sonnet',
        '--days=3',
        '--skip-changed-within=45',
        '--limit=5',
        '--max-cost=2.5',
        `--db=${db}`,
      ],
    ],
  ])('ARGS-02 each option overrides its default (%s)', (_form, args) => {
    const db = join(dir, 'a.db');
    expect(parseCliArgs(args(db))).toEqual({
      kind: 'grade',
      options: {
        model: 'sonnet',
        days: 3,
        skipChangedWithinMinutes: 45,
        limit: 5,
        maxCostUsd: 2.5,
        db,
      },
    });
  });

  it('ARGS-05 the lowest accepted values', () => {
    const parsed = parseCliArgs([
      'grade',
      '--model',
      'haiku',
      '--days',
      '1',
      '--skip-changed-within',
      '0',
      '--limit',
      '1',
    ]);
    expect(parsed).toMatchObject({
      kind: 'grade',
      options: { days: 1, skipChangedWithinMinutes: 0, limit: 1 },
    });
  });

  it('ARGS-06 the largest accepted integer', () => {
    const parsed = parseCliArgs(['grade', '--model', 'haiku', '--limit', '9007199254740991']);
    expect(parsed).toMatchObject({ kind: 'grade', options: { limit: 9007199254740991 } });
  });

  it('ARGS-07 a relative --db is passed as given', () => {
    const parsed = parseCliArgs(['grade', '--model', 'haiku', '--db', 'rel/x.db']);
    expect(parsed).toMatchObject({ kind: 'grade', options: { db: 'rel/x.db' } });
  });
});

const HELP_INPUTS: string[][] = [
  ['--help'],
  ['-h'],
  ['grade', '--help'],
  ['grade', '-h'],
  ['--help', 'anything'],
  ['grade', '--days', '0', '--help'],
  ['report', '--help'],
  ['report', '-h'],
];

describe('help', () => {
  it.each(HELP_INPUTS.map((args) => [args]))('ARGS-08 parseCliArgs gives help for %j', (args) => {
    expect(parseCliArgs(args)).toEqual({ kind: 'help' });
  });

  it.each(HELP_INPUTS.map((args) => [args]))(
    'ARGS-09 main prints the usage to stdout and exits 0 for %j',
    async (args) => {
      const { code, stdout, stderr } = await run(args);
      expect(code).toBe(0);
      expect(stdout).toBe(USAGE);
      expect(stderr).toBe('');
    },
  );

  it('ARGS-10 USAGE lists grade, report and their options, and ends with a newline', () => {
    expect(USAGE.endsWith('\n')).toBe(true);
    for (const text of [
      'skill-scope grade',
      '--model',
      '--days',
      '--skip-changed-within',
      '--limit',
      '--db',
    ]) {
      expect(USAGE).toContain(text);
    }
    expect(USAGE).toContain('skill-scope report [--db <path>]');
  });
});

describe('the default model and the update hint', () => {
  it('ARGS-56 grade without --model parses, with no model and the other defaults', () => {
    const parsed = parseCliArgs(['grade']);

    expect(parsed).toEqual({
      kind: 'grade',
      options: {
        days: 7,
        skipChangedWithinMinutes: 30,
        limit: 20,
        maxCostUsd: 5,
        db: join(home, '.skill-scope', 'skill-scope.db'),
      },
    });
    if (parsed.kind !== 'grade') throw new Error('not a grade');
    expect('model' in parsed.options).toBe(false);
  });

  it('ARGS-57 USAGE shows --model as optional, with the default and no fallback for a given model', () => {
    const lines = USAGE.split('\n');
    const gradeLine = lines.find((line) => line.trim().startsWith('skill-scope grade'));
    expect(gradeLine?.trim().startsWith('skill-scope grade [--model <name>] [--days <n>]')).toBe(
      true,
    );
    const modelLine = lines.find((line) => line.trim().startsWith('--model <name>'));
    expect(modelLine?.trim()).toBe(
      '--model <name>                   Grader model, such as haiku or sonnet (default: haiku, or sonnet when haiku is not available; a given model never falls back)',
    );
  });

  it('ARGS-58 UPDATE_HINT is one fixed ASCII line naming --version and the latest release', () => {
    expect(UPDATE_HINT).toBe(
      'skill-scope: if this keeps failing, check your version with "skill-scope --version" and install the latest release: https://github.com/yike2/skill-scope/releases/latest',
    );
    expect(UPDATE_HINT).not.toContain('\n');
    expect(UPDATE_HINT).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('rejected: command', () => {
  it('ARGS-11 no command', async () => {
    await expectUsageError([], 'missing command');
  });

  it('ARGS-12 an unknown command, whose name is not echoed', async () => {
    const output = await expectUsageError([VALUE_MARKER], 'unknown command');
    expect(output).not.toContain(VALUE_MARKER);
  });

  it('ARGS-14 an option before the command is not a command', async () => {
    await expectUsageError(['--model', 'haiku', 'grade'], 'unknown command');
  });
});

describe('rejected: parseArgs errors', () => {
  it('ARGS-15 an unknown option, whose name is not echoed', async () => {
    const output = await expectUsageError(
      ['grade', '--model', 'haiku', `--${VALUE_MARKER}`],
      'unknown option',
    );
    expect(output).not.toContain(VALUE_MARKER);
  });

  it('ARGS-16 an undefined short option', async () => {
    await expectUsageError(['grade', '-m', 'haiku'], 'unknown option');
  });

  it('ARGS-17 --help does not skip strict parsing', async () => {
    await expectUsageError(['grade', '--help', '--bogus'], 'unknown option');
  });

  it('ARGS-18 a positional, which is not echoed', async () => {
    const output = await expectUsageError(
      ['grade', '--model', 'haiku', VALUE_MARKER],
      'unexpected argument',
    );
    expect(output).not.toContain(VALUE_MARKER);
  });

  it.each([
    [['grade', '--model']],
    [['grade', '--model', 'haiku', '--days']],
    [['grade', '--model', 'haiku', '--db']],
    [['grade', '--model', '--days', '3']],
    [['grade', '--model', 'haiku', '--days', '-1']],
    [['grade', '--model', 'haiku', '--skip-changed-within', '-5']],
    [['grade', '--help=x']],
  ])('ARGS-19 a missing or invalid option value: %j', async (args) => {
    await expectUsageError(args, 'an option is missing its value or has an invalid one');
  });
});

describe('rejected: value checks', () => {
  it.each([[['grade', '--model', '']], [['grade', '--model=']]])(
    'ARGS-21 an empty --model: %j',
    async (args) => {
      await expectUsageError(withDb(args), '--model must not be empty');
    },
  );

  it.each([
    '0',
    '1.5',
    'abc',
    '1e3',
    '0x10',
    ' 7',
    '7 ',
    '+7',
    '',
    '-1',
    '9007199254740992',
    VALUE_MARKER,
  ])('ARGS-22 an invalid --days=%j', async (value) => {
    const output = await expectUsageError(
      withDb(['grade', '--model', 'haiku', `--days=${value}`]),
      '--days must be an integer ≥ 1',
    );
    for (const echoed of [VALUE_MARKER, 'abc', '0x10', '1e3']) {
      expect(output).not.toContain(echoed);
    }
  });

  it.each(['-5', '1.5', 'abc', '1e3', '', VALUE_MARKER])(
    'ARGS-23 an invalid --skip-changed-within=%j',
    async (value) => {
      const output = await expectUsageError(
        withDb(['grade', '--model', 'haiku', `--skip-changed-within=${value}`]),
        '--skip-changed-within must be an integer ≥ 0',
      );
      expect(output).not.toContain(VALUE_MARKER);
    },
  );

  it.each([
    ...['0', '1.5', 'abc', '1e3', VALUE_MARKER].flatMap((value) => [
      [[`--limit=${value}`]],
      [['--limit', value]],
    ]),
    [['--limit=']],
    [['--limit=-1']],
  ])('ARGS-24 an invalid --limit: %j', async (limitArgs) => {
    const output = await expectUsageError(
      withDb(['grade', '--model', 'haiku', ...limitArgs]),
      '--limit must be an integer ≥ 1',
    );
    expect(output).not.toContain(VALUE_MARKER);
  });

  it.each([[['grade', '--model', 'haiku', '--db', '']], [['grade', '--model', 'haiku', '--db=']]])(
    'ARGS-25 an empty --db: %j',
    async (args) => {
      await expectUsageError(args, '--db must not be empty');
    },
  );

  it.each([
    [['grade', '--model', '', '--days', '0'], '--model must not be empty'],
    [['grade', '--days', '0', '--limit', '0'], '--days must be an integer ≥ 1'],
    [
      [
        'grade',
        '--model',
        'haiku',
        '--days',
        '0',
        '--skip-changed-within',
        'x',
        '--limit',
        '0',
        '--db=',
      ],
      '--days must be an integer ≥ 1',
    ],
    [
      ['grade', '--model', 'haiku', '--skip-changed-within', 'x', '--limit', '0', '--db='],
      '--skip-changed-within must be an integer ≥ 0',
    ],
    [['grade', '--model', 'haiku', '--limit', '0', '--db='], '--limit must be an integer ≥ 1'],
  ])('ARGS-26 the first failing check wins: %j', async (args, problem) => {
    await expectUsageError(withDb(args), problem);
  });
});

describe('--max-cost', () => {
  const PROBLEM = '--max-cost must be a positive number of US dollars with at most two decimals';

  it.each([
    ['12.34', 12.34],
    ['5', 5],
    ['0.01', 0.01],
    ['5.5', 5.5],
    ['007', 7],
  ])('ARGS-34 accepts --max-cost=%s', (value, usd) => {
    expect(parseCliArgs(['grade', '--model', 'haiku', `--max-cost=${value}`])).toMatchObject({
      kind: 'grade',
      options: { maxCostUsd: usd },
    });
  });

  it.each([
    '0',
    '0.00',
    '-1',
    '1e3',
    '.5',
    '5.',
    '5.123',
    '$5',
    '+5',
    ' 5',
    '5 ',
    '0x10',
    'Infinity',
    'NaN',
    '1,5',
    '',
    '9'.repeat(400),
    VALUE_MARKER,
  ])('ARGS-35 rejects --max-cost=%j without echoing it', async (value) => {
    const output = await expectUsageError(
      withDb(['grade', '--model', 'haiku', `--max-cost=${value}`]),
      PROBLEM,
    );
    for (const echoed of [VALUE_MARKER, '0x10', '1e3', '5.123']) {
      expect(output).not.toContain(echoed);
    }
  });

  it.each([[['--max-cost', '-1']], [['--max-cost']]])(
    'ARGS-36 a missing or invalid --max-cost value: %j',
    async (costArgs) => {
      await expectUsageError(
        withDb(['grade', '--model', 'haiku', ...costArgs]),
        'an option is missing its value or has an invalid one',
      );
    },
  );

  it('ARGS-48 the default spending cap is one exported constant of 5', () => {
    expect(DEFAULT_MAX_COST_USD).toBe(5);
    expect(parseCliArgs(['grade', '--model', 'haiku'])).toMatchObject({
      kind: 'grade',
      options: { maxCostUsd: DEFAULT_MAX_COST_USD },
    });
  });

  it('ARGS-37 USAGE names --max-cost, its default and the estimate note', () => {
    for (const text of [
      '[--max-cost <usd>]',
      '--max-cost <usd>',
      'default 5',
      "The estimated cost is the API price of the tokens; with a Claude subscription it is not money charged. The Session in progress finishes, so a run can go over the cap by one Session's cost.",
    ]) {
      expect(USAGE).toContain(text);
    }
  });
});

describe('report: parsed values', () => {
  it('ARGS-27 report gives the default store path', () => {
    expect(parseCliArgs(['report'])).toEqual({
      kind: 'report',
      options: { db: join(home, '.skill-scope', 'skill-scope.db') },
    });
  });

  it.each([
    [
      'separate absolute',
      (d: string) => ['report', '--db', join(d, 'r.db')],
      (d: string) => join(d, 'r.db'),
    ],
    [
      'inline absolute',
      (d: string) => ['report', `--db=${join(d, 'r.db')}`],
      (d: string) => join(d, 'r.db'),
    ],
    ['separate relative', () => ['report', '--db', 'rel/x.db'], () => 'rel/x.db'],
    ['inline relative', () => ['report', '--db=rel/x.db'], () => 'rel/x.db'],
  ])('ARGS-28 --db is passed as given (%s)', (_form, args, db) => {
    expect(parseCliArgs(args(dir))).toEqual({ kind: 'report', options: { db: db(dir) } });
  });
});

describe('report: rejected', () => {
  /** A report usage error that opens nothing: no `<dir>/x.db` and no default store folder. */
  async function expectReportUsageError(args: string[], problem: string): Promise<string> {
    const output = await expectUsageError(args, problem);
    expect(existsSync(join(dir, 'x.db'))).toBe(false);
    expect(existsSync(join(home, '.skill-scope'))).toBe(false);
    return output;
  }

  it.each([
    ['grade option --model', () => ['report', '--db', join(dir, 'x.db'), '--model', 'haiku']],
    ['grade option --limit', () => ['report', '--db', join(dir, 'x.db'), '--limit', '5']],
    ['unknown long option', () => ['report', `--${VALUE_MARKER}`]],
    ['short -m', () => ['report', '-m', 'haiku']],
  ])(
    'ARGS-29 an option report does not take, whose name is not echoed (%s)',
    async (_name, args) => {
      const output = await expectReportUsageError(args(), 'unknown option');
      expect(output).not.toContain(VALUE_MARKER);
    },
  );

  it.each([
    [() => ['report', VALUE_MARKER]],
    [() => ['report', '--db', join(dir, 'x.db'), VALUE_MARKER]],
  ])('ARGS-30 a positional, which is not echoed (case %#)', async (args) => {
    const output = await expectReportUsageError(args(), 'unexpected argument');
    expect(output).not.toContain(VALUE_MARKER);
  });

  it.each([[['report', '--db']], [['report', '--help=x']]])(
    'ARGS-31 a missing or invalid option value: %j',
    async (args) => {
      await expectReportUsageError(args, 'an option is missing its value or has an invalid one');
    },
  );

  it.each([[['report', '--db', '']], [['report', '--db=']]])(
    'ARGS-32 an empty --db: %j',
    async (args) => {
      await expectReportUsageError(args, '--db must not be empty');
    },
  );

  it('ARGS-33 --help does not skip strict parsing', async () => {
    await expectReportUsageError(['report', '--help', '--bogus'], 'unknown option');
  });
});

describe('connect and daemon: parsed values', () => {
  it.each([
    [['connect', '--server', 'https://scope.example.com'], 'https://scope.example.com'],
    [['connect', '--server', 'https://scope.example.com/'], 'https://scope.example.com'],
    [['connect', '--server', 'https://Scope.Example.com:8443'], 'https://scope.example.com:8443'],
    [['connect', '--server', 'http://localhost:3000'], 'http://localhost:3000'],
    [['connect', '--server', 'http://127.0.0.1:3000'], 'http://127.0.0.1:3000'],
    [['connect', '--server', 'http://[::1]:3000'], 'http://[::1]:3000'],
    [['connect', '--server=https://scope.example.com'], 'https://scope.example.com'],
  ])('ARGS-34 parseCliArgs %j gives connect with the origin', (args, server) => {
    expect(parseCliArgs(args)).toStrictEqual({
      kind: 'connect',
      options: { server, withToken: false },
    });
  });

  it('ARGS-49 --with-token gives withToken true', () => {
    expect(
      parseCliArgs(['connect', '--server', 'https://scope.example.com', '--with-token']),
    ).toStrictEqual({
      kind: 'connect',
      options: { server: 'https://scope.example.com', withToken: true },
    });
  });

  it.each([
    [['--name', 'my-box'], 'my-box'],
    [['--name=my-box'], 'my-box'],
    [['--name', '  my box  '], '  my box  '],
    [['--name', ''], ''],
  ])('ARGS-50 %j gives the name as given', (extra, name) => {
    expect(
      parseCliArgs(['connect', '--server', 'https://scope.example.com', ...extra]),
    ).toStrictEqual({
      kind: 'connect',
      options: { server: 'https://scope.example.com', withToken: false, name },
    });
  });

  it.each([[['--name', 'x', '--with-token']], [['--with-token', '--name', 'x']]])(
    'ARGS-51 %j parses both (connect refuses the pair later)',
    (extra) => {
      expect(
        parseCliArgs(['connect', '--server', 'https://scope.example.com', ...extra]),
      ).toStrictEqual({
        kind: 'connect',
        options: { server: 'https://scope.example.com', withToken: true, name: 'x' },
      });
    },
  );

  it('ARGS-35 parseCliArgs daemon gives daemon', () => {
    expect(parseCliArgs(['daemon'])).toEqual({ kind: 'daemon' });
  });
});

/** Calls `main` with a fake connect input; returns the exit code, the output and the input. */
async function runWithInput(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string; input: FakeInput }> {
  const out: string[] = [];
  const err: string[] = [];
  const input = fakeInput(true, [TOKEN, 'y'], `${TOKEN}\n`);
  const code = await main(args, {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    input,
  });
  return { code, stdout: out.join(''), stderr: err.join(''), input };
}

function nothingUnderHome(): void {
  expect(existsSync(join(home, '.skill-scope', 'config.json'))).toBe(false);
  expect(existsSync(join(home, '.skill-scope', 'skill-scope.db'))).toBe(false);
  expect(existsSync(join(home, '.skill-scope'))).toBe(false);
}

const SERVER_PROBLEM =
  '--server must be an https URL with no path (http only for localhost, 127.0.0.1 or [::1])';

// The connect and daemon usage errors of ARGS-38 to ARGS-42: [args, problem].
const CONNECT_ERRORS: [string[], string][] = [
  [['connect'], '--server is required'],
  ...[
    `http://${VALUE_MARKER}.example.com`,
    `http://localhost.${VALUE_MARKER}.example`,
    `ftp://${VALUE_MARKER}.example.com`,
    `wss://${VALUE_MARKER}.example.com`,
    `https://example.com/${VALUE_MARKER}`,
    `https://example.com/?q=${VALUE_MARKER}`,
    `https://example.com/#${VALUE_MARKER}`,
    `https://${VALUE_MARKER}:pw@example.com`,
    `https://${VALUE_MARKER}@example.com`,
    `${VALUE_MARKER}.example.com`,
    `not a url ${VALUE_MARKER}`,
    '',
  ].map((server): [string[], string] => [['connect', '--server', server], SERVER_PROBLEM]),
  [['connect', '--server', 'https://scope.example.com', '--token', TOKEN], 'unknown option'],
  [['connect', '--server', 'https://scope.example.com', `--token=${TOKEN}`], 'unknown option'],
  [['connect', '--server', 'https://scope.example.com', TOKEN], 'unexpected argument'],
  [['connect', '--server'], 'an option is missing its value or has an invalid one'],
  [['daemon', '--server', 'https://scope.example.com'], 'unknown option'],
  [['daemon', '--db', 'x.db'], 'unknown option'],
  [['daemon', '-x'], 'unknown option'],
  [['daemon', `--${VALUE_MARKER}`], 'unknown option'],
  [['daemon', VALUE_MARKER], 'unexpected argument'],
];

describe('connect and daemon: help', () => {
  it.each([
    [['connect', '--help']],
    [['connect', '--server', 'https://scope.example.com', '--help']],
    [['daemon', '--help']],
  ])('ARGS-36 %j prints the usage, reads no input and writes no config', async (args) => {
    const { code, stdout, stderr, input } = await runWithInput(args);

    expect(code).toBe(0);
    expect(stdout).toBe(USAGE);
    expect(stderr).toBe('');
    expect(input.readLineCalls).toEqual([]);
    expect(input.readAllCalls).toBe(0);
    nothingUnderHome();
  });

  it('ARGS-55 USAGE holds the connect lines of --name and --with-token', () => {
    const lines = USAGE.split('\n');
    expect(lines).toContain('  skill-scope connect --server <url> [--name <name>] [--with-token]');
    expect(lines).toContain(
      "  --name <name>                    Runtime name for the browser authorization (default: this machine's host name)",
    );
    expect(lines).toContain(
      '  --with-token                     Read a token from the Runtimes page instead, from a prompt or from piped stdin',
    );
    expect(lines).toContain(
      '  On a terminal without --with-token, connect opens the browser to authorize this machine. Piped stdin is read as a token. The token is never an argument.',
    );
  });

  it('ARGS-37 USAGE lists connect and daemon and says where the token comes from', () => {
    expect(USAGE).toContain('skill-scope connect --server <url>');
    expect(USAGE).toContain('skill-scope daemon');
    expect(USAGE).toContain('skill-scope grade');
    expect(USAGE).toContain('skill-scope report');
    const block = USAGE.slice(USAGE.indexOf('Options for connect'));
    expect(USAGE).toContain('Options for connect');
    expect(block).toMatch(/token/i);
    expect(block).toMatch(/prompt/i);
    expect(block).toMatch(/stdin/i);
    expect(USAGE.endsWith('\n')).toBe(true);
  });
});

describe('connect and daemon: rejected', () => {
  it('ARGS-38 connect without --server', async () => {
    await expectUsageError(['connect'], '--server is required');
  });

  it.each(CONNECT_ERRORS.filter(([, problem]) => problem === SERVER_PROBLEM))(
    'ARGS-39 a bad --server is refused without echo: %j',
    async (args) => {
      const output = await expectUsageError(args, SERVER_PROBLEM);
      expect(output).not.toContain(VALUE_MARKER);
    },
  );

  it.each([
    [['connect', '--server', 'https://scope.example.com', '--token', TOKEN], 'unknown option'],
    [['connect', '--server', 'https://scope.example.com', `--token=${TOKEN}`], 'unknown option'],
    [['connect', '--server', 'https://scope.example.com', TOKEN], 'unexpected argument'],
  ])(
    'ARGS-40 a token on the command line is refused and never echoed: %j',
    async (args, problem) => {
      const { code, stdout, stderr, input } = await runWithInput(args);

      expect(code).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toBe(`skill-scope: ${problem}\n${USAGE}`);
      expect(stdout + stderr).not.toContain(TOKEN);
      expect(input.readLineCalls).toEqual([]);
      expect(input.readAllCalls).toBe(0);
      nothingUnderHome();
    },
  );

  it.each([[['--with-token=x']], [[`--with-token=${TOKEN}`]]])(
    'ARGS-52 --with-token takes no value: %j',
    async (extra) => {
      const { code, stdout, stderr, input } = await runWithInput([
        'connect',
        '--server',
        'https://scope.example.com',
        ...extra,
      ]);

      expect(code).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toBe(
        `skill-scope: an option is missing its value or has an invalid one\n${USAGE}`,
      );
      expect(stdout + stderr).not.toContain(TOKEN);
      expect(input.readLineCalls).toEqual([]);
      expect(input.readAllCalls).toBe(0);
      nothingUnderHome();
    },
  );

  it('ARGS-53 connect --name with no value', async () => {
    await expectUsageError(
      ['connect', '--server', 'https://scope.example.com', '--name'],
      'an option is missing its value or has an invalid one',
    );
  });

  it.each([
    [['--with-token', '--token', TOKEN], 'unknown option'],
    [['--with-token', `--token=${TOKEN}`], 'unknown option'],
    [['--with-token', TOKEN], 'unexpected argument'],
  ])(
    'ARGS-54 a token on the command line stays refused with --with-token: %j',
    async (extra, problem) => {
      const { code, stdout, stderr, input } = await runWithInput([
        'connect',
        '--server',
        'https://scope.example.com',
        ...extra,
      ]);

      expect(code).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toBe(`skill-scope: ${problem}\n${USAGE}`);
      expect(stdout + stderr).not.toContain(TOKEN);
      expect(input.readLineCalls).toEqual([]);
      expect(input.readAllCalls).toBe(0);
      nothingUnderHome();
    },
  );

  it('ARGS-41 connect --server with no value', async () => {
    await expectUsageError(
      ['connect', '--server'],
      'an option is missing its value or has an invalid one',
    );
  });

  it.each(CONNECT_ERRORS.filter(([args]) => args[0] === 'daemon'))(
    'ARGS-42 daemon takes only --help: %j',
    async (args, problem) => {
      const output = await expectUsageError(args, problem);
      expect(output).not.toContain(VALUE_MARKER);
    },
  );

  it.each(CONNECT_ERRORS)('ARGS-43 %j opens nothing under HOME', async (args, problem) => {
    const { code, stderr, input } = await runWithInput(args);

    expect(code).toBe(2);
    expect(stderr).toBe(`skill-scope: ${problem}\n${USAGE}`);
    expect(input.readLineCalls).toEqual([]);
    nothingUnderHome();
  });
});

describe('--version', () => {
  it.each([
    [['--version']],
    [['--version', 'anything']],
    [['--version', '--bogus']],
    [['--version', '--help']],
  ])('ARGS-44 parseCliArgs gives version for %j', (args) => {
    expect(parseCliArgs(args)).toEqual({ kind: 'version' });
  });

  it.each([[['-v']], [['-V']], [['--version=1']], [['version']]])(
    'ARGS-45 %j is an unknown command (no short flag, no version command)',
    async (args) => {
      await expectUsageError(args, 'unknown command');
    },
  );

  it.each([
    [['grade', '--model', 'm', '--version']],
    [['report', '--version']],
    [['connect', '--server', 'https://scope.example.com', '--version']],
    [['daemon', '--version']],
  ])('ARGS-46 --version is not an option of a command: %j', async (args) => {
    await expectUsageError(args, 'unknown option');
  });

  it('ARGS-47 USAGE lists skill-scope --version right after the --help line', () => {
    const lines = USAGE.split('\n');
    const help = lines.indexOf('  skill-scope <command> --help');
    expect(help, 'the --help line').toBeGreaterThanOrEqual(0);
    expect(lines[help + 1]).toBe('  skill-scope --version');
    expect(USAGE.endsWith('\n')).toBe(true);
  });
});
