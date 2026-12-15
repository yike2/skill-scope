import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type * as NodeOs from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { USAGE } from './args.ts';
import { runConnectCommand } from './connect.ts';
import {
  fakeInput,
  OTHER_TOKEN,
  startFakeServer,
  TOKEN,
  VALUE_MARKER,
} from './daemon-test-helpers.ts';
import type {
  FakeInput,
  FakeServer,
  RecordedAuthorization,
  UploadAnswer,
} from './daemon-test-helpers.ts';
import { main } from './main.ts';

// The host name connect sends by default; undefined answers the real one.
const host = vi.hoisted(() => ({ name: undefined as string | undefined }));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>();
  const hostname = (): string => host.name ?? actual.hostname();
  // Also on default, so an implementation that default-imports node:os gets it too.
  return { ...actual, hostname, default: { ...actual, hostname } };
});

const ORIGIN = 'https://scope.example.com';
const NOT_A_TOKEN =
  'skill-scope: the input is not a Runtime token; copy it from the Runtimes page\n';
const CONSENT_PROMPT = /^[^\n]*\[y\/N\] $/;
const CONSENT =
  'Upload the model-written text of Evaluation Results (quote, reason, cause, suggestion)? ' +
  'It can hold text from your Sessions. ' +
  'This also covers results saved by earlier "skill-scope grade" runs: ' +
  'the daemon uploads every result not uploaded yet. [y/N] ';

// Made-up codes of the browser authorization; the device code is distinct from any token.
const DEVICE_CODE = 'Dv' + 'Q'.repeat(20) + '-_' + 'k'.repeat(19);
const USER_CODE = 'WDJB-MJHT';
const EMAIL = 'a@example.com';
const T = Date.parse('2026-12-14T00:00:00.000Z');
const ABORT = Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });

const UNREACHABLE = 'skill-scope: could not reach the server\n';
const NAME_REFUSED =
  'skill-scope: the server refused the Runtime name; give one of 1 to 100 characters with --name\n';
const UNEXPECTED = 'skill-scope: unexpected answer from the server\n';
const DENIED = 'skill-scope: the request was denied on the web page; nothing was saved\n';
const NAME_ONLY_IN_BROWSER =
  'skill-scope: --name is only for the browser authorization; leave it out with --with-token or piped stdin\n';

function unexpectedHttp(status: number): string {
  return `skill-scope: unexpected answer from the server (HTTP ${status})\n`;
}

function expiredMessage(server: string): string {
  return `skill-scope: the request expired; run "skill-scope connect --server ${server}" again\n`;
}

function usedMessage(server: string): string {
  return (
    'skill-scope: the token of this request was already collected; ' +
    `run "skill-scope connect --server ${server}" again\n`
  );
}

/** The three lines printed after the create answer. */
function printed(server: string): string {
  return (
    `To connect this machine, open ${server}/authorize and enter the code ${USER_CODE}.\n` +
    'Authorize only if the page shows this same code.\n' +
    'Waiting for authorization...\n'
  );
}

const roots: string[] = [];
let home: string;
let fetchSpy: MockInstance<typeof fetch>;
/** `sleep`, `create` and `poll`, in the order they happened. */
let events: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cli-connect-'));
  roots.push(home);
  vi.stubEnv('HOME', home);
  // Calls through to the real fetch: only records whether connect made any request.
  fetchSpy = vi.spyOn(globalThis, 'fetch');
  host.name = undefined;
  events = [];
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

function configPath(): string {
  return join(home, '.skill-scope', 'config.json');
}

function readSaved(): unknown {
  return JSON.parse(readFileSync(configPath(), 'utf8'));
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

/** Writes a config before the run; answers its text. */
function writeBefore(): string {
  mkdirSync(join(home, '.skill-scope'), { recursive: true, mode: 0o700 });
  const before = JSON.stringify({ server: ORIGIN, token: OTHER_TOKEN, uploadModelText: true });
  writeFileSync(configPath(), before, { mode: 0o600 });
  chmodSync(configPath(), 0o600);
  return before;
}

function expectUnchanged(before: string): void {
  expect(readFileSync(configPath(), 'utf8')).toBe(before);
  expect(mode(configPath())).toBe(0o600);
}

interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** The ms of each sleep call. */
  sleeps: number[];
}

/** A clock starting at T whose sleep moves it forward at once. */
function fakeClock(): Clock {
  let now = T;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      events.push('sleep');
      now += ms;
    },
    sleeps,
  };
}

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  /** stderr as written, one entry per call. */
  stderrCalls: string[];
  /** Every URL handed to openBrowser. */
  opened: string[];
  sleeps: number[];
}

function saved(uploadModelText: boolean, server = ORIGIN): string {
  return (
    `Saved the connection to ${server}. Model-written text will ` +
    `${uploadModelText ? 'be uploaded' : 'not be uploaded'}.\n` +
    'Run "skill-scope daemon" to connect.\n'
  );
}

function expectNoToken(result: Result, token = TOKEN): void {
  expect(result.stdout).not.toContain(token);
  expect(result.stderr).not.toContain(token);
}

/** Token mode never opens a browser and makes no request. */
function expectNoBrowserNorRequest(result: Result): void {
  expect(result.opened).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
}

/** runConnectCommand directly; `withToken: true` keeps today's prompt on a TTY. */
async function connect(input: FakeInput, server = ORIGIN, withToken = true): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const clock = fakeClock();
  const code = await runConnectCommand(
    { server, withToken },
    {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      input,
      sleep: clock.sleep,
      now: clock.now,
      openBrowser: (url) => opened.push(url),
    },
  );
  return {
    code,
    stdout: out.join(''),
    stderr: err.join(''),
    stderrCalls: err,
    opened,
    sleeps: clock.sleeps,
  };
}

interface MainOptions {
  /** Called with stdout so far whenever the input's readLine is called. */
  onReadLine?: (stdoutSoFar: string) => void;
}

async function connectViaMain(
  args: string[],
  input: FakeInput,
  options: MainOptions = {},
): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const clock = fakeClock();
  const { onReadLine } = options;
  if (onReadLine !== undefined) {
    const readLine = input.readLine;
    input.readLine = (hidden) => {
      onReadLine(out.join(''));
      return readLine(hidden);
    };
  }
  const code = await main(args, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    input,
    sleep: clock.sleep,
    now: clock.now,
    openBrowser: (url) => opened.push(url),
  });
  return {
    code,
    stdout: out.join(''),
    stderr: err.join(''),
    stderrCalls: err,
    opened,
    sleeps: clock.sleeps,
  };
}

describe('runConnectCommand on a TTY', () => {
  it('CONN-01 a valid token and consent y saves the config and prints no token', async () => {
    const result = await connect(fakeInput(true, [TOKEN, 'y']));

    expect(result.code).toBe(0);
    expect(readSaved()).toStrictEqual({ server: ORIGIN, token: TOKEN, uploadModelText: true });
    expect(result.stdout).toBe(saved(true));
    expect(result.stderr.startsWith('Runtime token: \n')).toBe(true);
    expect(result.stderr.slice('Runtime token: \n'.length)).toMatch(CONSENT_PROMPT);
    expectNoToken(result);
    expectNoBrowserNorRequest(result);
  });

  it('CONN-02 the token is read hidden and the consent visible; readAll is not called', async () => {
    const input = fakeInput(true, [TOKEN, 'n']);

    const result = await connect(input);

    expect(input.readLineCalls).toEqual([true, false]);
    expect(input.readAllCalls).toBe(0);
    expectNoBrowserNorRequest(result);
  });

  it('CONN-15 the consent prompt says it also covers results of earlier local grade runs', async () => {
    const result = await connect(fakeInput(true, [TOKEN, 'n']));

    expect(result.stderr).toBe(`Runtime token: \n${CONSENT}`);
    expectNoBrowserNorRequest(result);
  });

  it.each(['yes', ' YES ', 'Y', 'Yes'])('CONN-03 consent %j means yes', async (answer) => {
    const result = await connect(fakeInput(true, [TOKEN, answer]));

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ uploadModelText: true });
    expectNoBrowserNorRequest(result);
  });

  it.each(['', 'n', 'no', 'yep', 'y es', 'sure', '1'])(
    'CONN-04 consent %j means no',
    async (answer) => {
      const result = await connect(fakeInput(true, [TOKEN, answer]));

      expect(result.code).toBe(0);
      expect(readSaved()).toMatchObject({ uploadModelText: false });
      expect(result.stdout).toContain('Model-written text will not be uploaded.');
      expectNoBrowserNorRequest(result);
    },
  );

  it('CONN-05 a token with surrounding spaces and a trailing \\r is trimmed', async () => {
    const result = await connect(fakeInput(true, [`  ${TOKEN}  \r`, 'n']));

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ token: TOKEN });
    expectNoBrowserNorRequest(result);
  });
});

describe('runConnectCommand with piped stdin', () => {
  it('CONN-06 the first line is the token and consent is no, with no prompt', async () => {
    const input = fakeInput(false, [], `${TOKEN}\ny\nmore\n`);

    const result = await connect(input, ORIGIN, false);

    expect(result.code).toBe(0);
    expect(readSaved()).toStrictEqual({ server: ORIGIN, token: TOKEN, uploadModelText: false });
    expect(result.stderr).toBe('');
    expect(input.readLineCalls).toEqual([]);
    expect(input.readAllCalls).toBe(1);
  });

  it('CONN-07 a CRLF line is saved trimmed', async () => {
    const result = await connect(fakeInput(false, [], `${TOKEN}\r\n`), ORIGIN, false);

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ token: TOKEN });
  });
});

describe('runConnectCommand refusals', () => {
  const BAD = ['ssr_short', VALUE_MARKER, TOKEN + VALUE_MARKER, ''];
  const cases = BAD.flatMap((bad) => [
    { tty: true, bad },
    { tty: false, bad },
  ]);

  it.each(cases)(
    'CONN-08 a malformed token is refused without echo (tty $tty, $bad)',
    async ({ tty, bad }) => {
      const make = (): FakeInput =>
        tty ? fakeInput(true, [bad, 'y']) : fakeInput(false, [], `${bad}\n`);

      // No config before the run: none after.
      const input = make();
      const first = await connect(input, ORIGIN, tty);
      expect(first.code).toBe(2);
      expect(first.stderr).toBe(tty ? `Runtime token: \n${NOT_A_TOKEN}` : NOT_A_TOKEN);
      expect(first.stdout).toBe('');
      expect(first.stdout + first.stderr).not.toContain(VALUE_MARKER);
      if (tty) expect(input.readLineCalls).toEqual([true]);
      expect(existsSync(configPath())).toBe(false);
      if (tty) expectNoBrowserNorRequest(first);

      // A config before the run: unchanged after.
      const before = writeBefore();
      const second = await connect(make(), ORIGIN, tty);
      expect(second.code).toBe(2);
      expectUnchanged(before);
      expect(second.stdout + second.stderr).not.toContain(VALUE_MARKER);
    },
  );

  it('CONN-09 a second connect replaces the config', async () => {
    const first = await connect(fakeInput(true, [TOKEN, 'y']), 'https://a.example');
    expect(first.code).toBe(0);
    const second = await connect(fakeInput(true, [OTHER_TOKEN, 'n']), 'https://b.example');
    expect(second.code).toBe(0);

    expect(readSaved()).toStrictEqual({
      server: 'https://b.example',
      token: OTHER_TOKEN,
      uploadModelText: false,
    });
    expectNoBrowserNorRequest(first);
    expectNoBrowserNorRequest(second);
  });
});

describe('connect via main', () => {
  it('CONN-10 saves the origin in a 0600 file in a 0700 folder', async () => {
    const result = await connectViaMain(
      ['connect', '--server', 'https://Scope.Example.com/', '--with-token'],
      fakeInput(true, [TOKEN, 'y']),
    );

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ server: 'https://scope.example.com' });
    expect(mode(configPath())).toBe(0o600);
    expect(mode(join(home, '.skill-scope'))).toBe(0o700);
  });

  it('CONN-11 a 0644 file in a 0755 folder is 0600 in 0700 afterwards', async () => {
    mkdirSync(join(home, '.skill-scope'));
    chmodSync(join(home, '.skill-scope'), 0o755);
    writeFileSync(configPath(), '{}');
    chmodSync(configPath(), 0o644);

    const result = await connectViaMain(
      ['connect', '--server', ORIGIN, '--with-token'],
      fakeInput(true, [TOKEN, 'n']),
    );

    expect(result.code).toBe(0);
    expect(mode(configPath())).toBe(0o600);
    expect(mode(join(home, '.skill-scope'))).toBe(0o700);
  });

  it('CONN-12 Ctrl-C at the prompt exits 1 with the code only and writes nothing', async () => {
    const result = await connectViaMain(
      ['connect', '--server', ORIGIN, '--with-token'],
      fakeInput(true, [ABORT]),
    );

    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(
      /^Runtime token: \n?skill-scope: connect failed \(ABORT_ERR\)\n$/,
    );
    expect(existsSync(configPath())).toBe(false);
  });

  it('CONN-13 a config that cannot be written exits 1 with the error code only', async () => {
    writeFileSync(join(home, '.skill-scope'), 'a regular file');

    const result = await connectViaMain(
      ['connect', '--server', ORIGIN, '--with-token'],
      fakeInput(true, [TOKEN, 'y']),
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/(^|\n| )skill-scope: connect failed \(E[A-Z]+\)\n$/);
    expectNoToken(result);
  });

  it.each([
    ['CONN-16', ['connect', '--server', ORIGIN]],
    ['CONN-17', ['connect', '--server', ORIGIN, '--with-token']],
  ])(
    '%s piped stdin reads the first line as the token, asks nothing and makes no request: %j',
    async (_id, args) => {
      const input = fakeInput(false, [], `${TOKEN}\ny\n`);

      const result = await connectViaMain(args, input);

      expect(result.code).toBe(0);
      expect(readSaved()).toStrictEqual({ server: ORIGIN, token: TOKEN, uploadModelText: false });
      expect(result.stdout).toBe(saved(false));
      expect(result.stderr).toBe('');
      expect(input.readLineCalls).toEqual([]);
      expect(input.readAllCalls).toBe(1);
      expectNoBrowserNorRequest(result);
    },
  );
});

describe('the token is never printed', () => {
  it.each([
    ['CONN-01', 0, () => connect(fakeInput(true, [TOKEN, 'y']))],
    ['CONN-06', 0, () => connect(fakeInput(false, [], `${TOKEN}\ny\nmore\n`), ORIGIN, false)],
    ['CONN-08 tty', 2, () => connect(fakeInput(true, [TOKEN + VALUE_MARKER]))],
    [
      'CONN-08 piped',
      2,
      () => connect(fakeInput(false, [], `${TOKEN + VALUE_MARKER}\n`), ORIGIN, false),
    ],
    [
      'CONN-12',
      1,
      () =>
        connectViaMain(['connect', '--server', ORIGIN, '--with-token'], fakeInput(true, [ABORT])),
    ],
    [
      'CONN-13',
      1,
      () => {
        writeFileSync(join(home, '.skill-scope'), 'a regular file');
        return connectViaMain(
          ['connect', '--server', ORIGIN, '--with-token'],
          fakeInput(true, [TOKEN, 'y']),
        );
      },
    ],
  ] as const)('CONN-14 %s prints no token on stdout or stderr', async (_name, code, run) => {
    const result = await run();

    // The scenario ran its course, with the exit code of its own case.
    expect(result.code).toBe(code);
    expectNoToken(result);
  });
});

// --- Browser mode via main on a TTY, against the fake server ---

describe('browser authorization', () => {
  let fake: FakeServer;

  beforeEach(async () => {
    fake = await startFakeServer();
  });

  afterEach(async () => {
    await fake.close();
  });

  function json(status: number, body: unknown): UploadAnswer {
    return { status, body: typeof body === 'string' ? body : JSON.stringify(body) };
  }

  const PENDING = (): UploadAnswer => json(200, { status: 'pending' });
  const AUTHORIZED = (): UploadAnswer =>
    json(200, { status: 'authorized', token: TOKEN, email: EMAIL });

  /** The created answer's body; a key set to undefined is left out. */
  function createdBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      deviceCode: DEVICE_CODE,
      userCode: USER_CODE,
      verificationUri: `${fake.url}/authorize`,
      verificationUriComplete: `${fake.url}/authorize?code=${USER_CODE}`,
      expiresIn: 600,
      interval: 5,
      ...overrides,
    };
  }

  function created(overrides: Record<string, unknown> = {}): UploadAnswer {
    return json(201, createdBody(overrides));
  }

  /** Answers the create with `create`, then the polls in order, then `rest` for every later poll. */
  function script(
    create: UploadAnswer,
    polls: UploadAnswer[],
    rest: UploadAnswer = PENDING(),
  ): void {
    fake.authorizations.length = 0;
    const queue = [...polls];
    fake.onAuthorization = (request: RecordedAuthorization) => {
      if (request.path === '/api/authorizations') {
        events.push('create');
        return create;
      }
      events.push('poll');
      return queue.shift() ?? rest;
    };
  }

  function creates(): RecordedAuthorization[] {
    return fake.authorizations.filter((r) => r.path === '/api/authorizations');
  }

  function polls(): RecordedAuthorization[] {
    return fake.authorizations.filter((r) => r.path === '/api/authorizations/token');
  }

  interface RunOptions extends MainOptions {
    input?: FakeInput;
    server?: string;
  }

  function browser(args: string[] = [], options: RunOptions = {}): Promise<Result> {
    return connectViaMain(
      ['connect', '--server', options.server ?? fake.url, ...args],
      options.input ?? fakeInput(true, ['n']),
      options,
    );
  }

  /** Runs once with no config (none afterwards), then with one (unchanged afterwards). */
  async function withoutAndWithConfig(
    setup: () => void,
    check: (result: Result) => void,
    args: string[] = [],
  ): Promise<void> {
    setup();
    check(await browser(args));
    expect(existsSync(configPath())).toBe(false);

    const before = writeBefore();
    setup();
    check(await browser(args));
    expectUnchanged(before);
  }

  // Create request

  it('CONN-18 the first request creates the authorization with the host name', async () => {
    host.name = 'dev-box';
    script(created(), [AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(0);
    const [first] = fake.authorizations;
    expect(first?.method).toBe('POST');
    expect(first?.path).toBe('/api/authorizations');
    expect(first?.headers['content-type']).toBe('application/json');
    expect(first?.headers.authorization).toBeUndefined();
    expect(first?.raw).toBe('{"name":"dev-box"}');
  });

  it.each([
    ['dev\u0007\u202ebox', 'devbox'],
    ['', 'skill-scope machine'],
  ])('CONN-19 the host name %j is sent as %j', async (hostname, name) => {
    host.name = hostname;
    script(created(), [AUTHORIZED()]);

    await browser();

    expect(creates()[0]?.raw).toBe(JSON.stringify({ name }));
  });

  it('CONN-20 --name is sent as given, not the host name', async () => {
    host.name = 'dev-box';
    script(created(), [AUTHORIZED()]);

    const result = await browser(['--name', '  my box  ']);

    expect(result.code).toBe(0);
    expect(creates()[0]?.raw).toBe('{"name":"  my box  "}');
  });

  // Printing and opening

  it('CONN-21 the code and the page are printed on stderr, before the consent prompt', async () => {
    script(created(), [AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(0);
    expect(result.stderr).toBe(printed(fake.url) + CONSENT);
    expect(result.stdout).not.toContain('To connect this machine');
    expect(result.stdout).not.toContain('Authorize only');
    expect(result.stdout).not.toContain('Waiting for authorization');
  });

  it('CONN-22 the page is opened once, over several pending rounds', async () => {
    script(created(), [PENDING(), PENDING(), PENDING(), AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(0);
    expect(polls()).toHaveLength(4);
    expect(result.opened).toEqual([`${fake.url}/authorize?code=${USER_CODE}`]);
  });

  it('CONN-23 the opened URL is the normalised href, with no space, tab or newline', async () => {
    script(created({ verificationUriComplete: ` ${fake.url}/auth\torize?code=WDJB\n-MJHT` }), [
      AUTHORIZED(),
    ]);

    const result = await browser();

    expect(result.opened).toEqual([`${fake.url}/authorize?code=${USER_CODE}`]);
    for (const url of result.opened) expect(url).not.toMatch(/[ \t\n]/);
  });

  it.each([
    ['another origin', (): string => `https://evil.example/authorize?code=${USER_CODE}`],
    [
      'another port',
      (): string =>
        `http://127.0.0.1:${fake.port === 65535 ? fake.port - 1 : fake.port + 1}/authorize?code=${USER_CODE}`,
    ],
    ['another host', (): string => `http://localhost:${fake.port}/authorize?code=${USER_CODE}`],
    ['another path', (): string => `${fake.url}/login?code=${USER_CODE}`],
  ])(
    'CONN-24 a page on %s is never opened, and the flow goes on',
    async (_what, verificationUriComplete) => {
      script(created({ verificationUriComplete: verificationUriComplete() }), [AUTHORIZED()]);

      const result = await browser();

      expect(result.opened).toEqual([]);
      expect(result.stderr).toBe(printed(fake.url) + CONSENT);
      expect(result.code).toBe(0);
      expect(readSaved()).toMatchObject({ token: TOKEN });
    },
  );

  it('CONN-25 control and bidi characters in the verification URI are stripped when printed', async () => {
    script(created({ verificationUri: `${fake.url}/auth\u001b[31morize\r\u202e` }), [AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(0);
    expect(result.stderr).toContain(
      `To connect this machine, open ${fake.url}/auth[31morize and enter the code ${USER_CODE}.\n`,
    );
    for (const char of ['\u001b', '\r', '\u202e']) expect(result.stderr).not.toContain(char);
  });

  // Polling and success

  it('CONN-26 pending, pending, authorized: the token is saved and the account is shown', async () => {
    script(created(), [PENDING(), PENDING(), AUTHORIZED()]);

    const result = await browser([], { input: fakeInput(true, ['y']) });

    expect(result.code).toBe(0);
    expect(readSaved()).toStrictEqual({ server: fake.url, token: TOKEN, uploadModelText: true });
    expect(mode(configPath())).toBe(0o600);
    expect(mode(join(home, '.skill-scope'))).toBe(0o700);
    expect(polls()).toHaveLength(3);
    for (const poll of polls()) {
      expect(poll.method).toBe('POST');
      expect(poll.headers['content-type']).toBe('application/json');
      expect(poll.headers.authorization).toBeUndefined();
      expect(poll.raw).toBe(`{"deviceCode":"${DEVICE_CODE}"}`);
    }
    expect(result.stdout).toBe(`Connected to the account ${EMAIL}.\n` + saved(true, fake.url));
  });

  it('CONN-27 every round sleeps interval seconds, once before each poll', async () => {
    script(created({ interval: 7 }), [PENDING(), PENDING(), AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(0);
    expect(result.sleeps).toEqual([7000, 7000, 7000]);
    expect(result.sleeps).toHaveLength(polls().length);
    expect(events).toEqual(['create', 'sleep', 'poll', 'sleep', 'poll', 'sleep', 'poll']);
  });

  it.each([
    ['y', true],
    ['n', false],
  ])('CONN-28 consent %j saves uploadModelText %s; one visible readLine', async (answer, yes) => {
    script(created(), [AUTHORIZED()]);
    const input = fakeInput(true, [answer]);

    const result = await browser([], { input });

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ uploadModelText: yes });
    expect(input.readLineCalls).toEqual([false]);
    expect(input.readAllCalls).toBe(0);
  });

  it('CONN-29 the account is on stdout before the consent prompt reads', async () => {
    script(created(), [AUTHORIZED()]);
    const seen: string[] = [];

    const result = await browser([], { onReadLine: (stdout) => seen.push(stdout) });

    expect(result.code).toBe(0);
    expect(seen).toEqual([`Connected to the account ${EMAIL}.\n`]);
  });

  it('CONN-30 Ctrl-C at the consent prompt exits 1 and writes nothing', async () => {
    script(created(), [AUTHORIZED()]);

    const result = await browser([], { input: fakeInput(true, [ABORT]) });

    expect(result.code).toBe(1);
    expect(result.stderr.endsWith('skill-scope: connect failed (ABORT_ERR)\n')).toBe(true);
    expect(result.stdout).toContain(`Connected to the account ${EMAIL}.\n`);
    expect(existsSync(configPath())).toBe(false);
  });

  it('CONN-31 a config that cannot be written after collection exits 1 with the code only', async () => {
    writeFileSync(join(home, '.skill-scope'), 'a regular file');
    script(created(), [AUTHORIZED()]);

    const result = await browser([], { input: fakeInput(true, ['y']) });

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/(^|\n| )skill-scope: connect failed \(E[A-Z]+\)\n$/);
    expectNoToken(result);
  });

  // Poll endings

  it.each([
    ['CONN-33', 'denied', (): string => DENIED],
    ['CONN-34', 'expired', (): string => expiredMessage(fake.url)],
    ['CONN-36', 'used', (): string => usedMessage(fake.url)],
  ])('%s a poll answering %s stops with its message', async (_id, status, message) => {
    await withoutAndWithConfig(
      () => script(created(), [PENDING(), json(200, { status })]),
      (result) => {
        expect(result.code).toBe(1);
        expect(result.stderr).toBe(printed(fake.url) + message());
        expect(result.stdout).toBe('');
        expect(polls()).toHaveLength(2);
      },
    );
  });

  it("CONN-37 the CLI's own clock ends a request that stays pending", async () => {
    await withoutAndWithConfig(
      () => script(created({ expiresIn: 20, interval: 5 }), [], PENDING()),
      (result) => {
        expect(result.code).toBe(1);
        expect(polls()).toHaveLength(3);
        expect(result.stderr).toBe(printed(fake.url) + expiredMessage(fake.url));
      },
    );
  });

  it.each([
    ['a network error', (): UploadAnswer => 'destroy'],
    ['500', (): UploadAnswer => json(500, '')],
    ['503', (): UploadAnswer => json(503, '')],
    [
      'a redirect',
      (): UploadAnswer => ({ status: 302, headers: { location: '/elsewhere' }, body: '' }),
    ],
  ])(
    'CONN-38 every poll failing with %s is retried until the CLI clock expires',
    async (_what, failure) => {
      await withoutAndWithConfig(
        () => script(created({ expiresIn: 20, interval: 5 }), [], failure()),
        (result) => {
          expect(result.code).toBe(1);
          expect(polls()).toHaveLength(3);
          expect(result.stderr).toBe(printed(fake.url) + expiredMessage(fake.url));
        },
      );
      expect(fake.otherRequests.filter((r) => r.includes('/elsewhere'))).toEqual([]);
    },
  );

  it('CONN-39 failures then a success: the token is saved', async () => {
    script(created(), [json(503, ''), 'destroy', AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(0);
    expect(polls()).toHaveLength(3);
    expect(readSaved()).toMatchObject({ server: fake.url, token: TOKEN });
  });

  it.each([400, 404, 429])(
    'CONN-40 a poll answering %i stops at once with its status',
    async (status) => {
      await withoutAndWithConfig(
        () =>
          script(created(), [json(status, { error: { code: 'made_up', message: VALUE_MARKER } })]),
        (result) => {
          expect(result.code).toBe(1);
          expect(polls()).toHaveLength(1);
          expect(result.stderr).toBe(printed(fake.url) + unexpectedHttp(status));
          expect(result.stdout + result.stderr).not.toContain(VALUE_MARKER);
        },
      );
    },
  );

  const authorizedWith = (fields: Record<string, unknown>): string =>
    JSON.stringify({ status: 'authorized', ...fields });

  it.each([
    ['not JSON', 'not json'],
    ['an array', '[]'],
    ['an empty object', '{}'],
    ['slow_down', JSON.stringify({ status: 'slow_down' })],
    ['a short token', authorizedWith({ token: 'ssr_short', email: EMAIL })],
    ['a token that is not a Runtime token', authorizedWith({ token: VALUE_MARKER, email: EMAIL })],
    ['no token', authorizedWith({ email: EMAIL })],
    ['no email', authorizedWith({ token: TOKEN })],
    ['an empty email', authorizedWith({ token: TOKEN, email: '' })],
    ['a numeric email', authorizedWith({ token: TOKEN, email: 42 })],
    ['an email holding \\n', authorizedWith({ token: TOKEN, email: `${EMAIL}\n${VALUE_MARKER}` })],
    [
      'an email holding U+200B',
      authorizedWith({ token: TOKEN, email: `a\u200b${VALUE_MARKER}@example.com` }),
    ],
    [
      'an email holding ESC [2J',
      authorizedWith({ token: TOKEN, email: `\u001b[2J${VALUE_MARKER}@example.com` }),
    ],
    [
      'an email holding U+202E',
      authorizedWith({ token: TOKEN, email: `\u202e${VALUE_MARKER}@example.com` }),
    ],
  ])('CONN-41 a malformed 200 poll answer stops at once: %s', async (_what, body) => {
    await withoutAndWithConfig(
      () => script(created(), [{ status: 200, body }]),
      (result) => {
        expect(result.code).toBe(1);
        expect(polls()).toHaveLength(1);
        expect(result.stderr).toBe(printed(fake.url) + UNEXPECTED);
        const output = result.stdout + result.stderr + result.opened.join('');
        for (const secret of [VALUE_MARKER, TOKEN, 'ssr_short', DEVICE_CODE]) {
          expect(output).not.toContain(secret);
        }
      },
    );
  });

  // Create refusals

  /** No poll, no page opened, nothing written. */
  function expectStoppedAtCreate(result: Result): void {
    expect(polls()).toEqual([]);
    expect(result.opened).toEqual([]);
    expect(result.stdout).toBe('');
    expect(existsSync(configPath())).toBe(false);
  }

  it('CONN-42 a server that cannot be reached: a closed port', async () => {
    const closed = await startFakeServer();
    const server = closed.url;
    await closed.close();

    const result = await browser([], { server });

    expect(result.code).toBe(1);
    expect(result.stderr).toBe(UNREACHABLE);
    expectStoppedAtCreate(result);
  });

  it('CONN-42 a server that cannot be reached: the create socket is destroyed, no retry', async () => {
    script('destroy', []);

    const result = await browser();

    expect(result.code).toBe(1);
    expect(result.stderr).toBe(UNREACHABLE);
    expect(creates()).toHaveLength(1);
    expectStoppedAtCreate(result);
  });

  it.each([[['--name', 'x']], [['--name', VALUE_MARKER]]])(
    'CONN-43 a create answering 400 is the Runtime name, exit 2, never echoed: %j',
    async (args) => {
      script(json(400, { error: { code: 'bad_request', message: VALUE_MARKER } }), []);

      const result = await browser(args);

      expect(result.code).toBe(2);
      expect(result.stderr).toBe(NAME_REFUSED);
      expect(result.stdout + result.stderr).not.toContain(VALUE_MARKER);
      expectStoppedAtCreate(result);
    },
  );

  it.each([404, 500, 503])(
    'CONN-44 a create answering %i is unexpected, with one request only',
    async (status) => {
      script(json(status, ''), []);

      const result = await browser();

      expect(result.code).toBe(1);
      expect(result.stderr).toBe(unexpectedHttp(status));
      expect(creates()).toHaveLength(1);
      expectStoppedAtCreate(result);
    },
  );

  it('CONN-45 a create answering a redirect is not followed', async () => {
    script({ status: 302, headers: { location: '/elsewhere' }, body: '' }, []);

    const result = await browser();

    expect(result.code).toBe(1);
    expect(result.stderr).toBe(UNREACHABLE);
    expect(creates()).toHaveLength(1);
    expect(fake.otherRequests.filter((r) => r.includes('/elsewhere'))).toEqual([]);
    expectStoppedAtCreate(result);
  });

  it.each([
    ['not JSON', (): string => 'not json'],
    ['null', (): string => 'null'],
    ['no deviceCode', (): string => JSON.stringify(createdBody({ deviceCode: undefined }))],
    [
      'a deviceCode of 42 characters',
      (): string => JSON.stringify(createdBody({ deviceCode: 'A'.repeat(42) })),
    ],
    [
      'a deviceCode holding +',
      (): string => JSON.stringify(createdBody({ deviceCode: `${DEVICE_CODE.slice(0, 42)}+` })),
    ],
    [
      'a userCode in lower case',
      (): string => JSON.stringify(createdBody({ userCode: 'wdjb-mjht' })),
    ],
    [
      'a userCode without the hyphen',
      (): string => JSON.stringify(createdBody({ userCode: 'WDJBMJHT' })),
    ],
    ['a short userCode', (): string => JSON.stringify(createdBody({ userCode: 'WDJB-MJH' }))],
    [
      'a userCode holding ESC',
      (): string => JSON.stringify(createdBody({ userCode: 'WDJB-MJH\u001b' })),
    ],
    [
      'a numeric verificationUri',
      (): string => JSON.stringify(createdBody({ verificationUri: 42 })),
    ],
    [
      'no verificationUriComplete',
      (): string => JSON.stringify(createdBody({ verificationUriComplete: undefined })),
    ],
    ['interval 0', (): string => JSON.stringify(createdBody({ interval: 0 }))],
    ['interval 61', (): string => JSON.stringify(createdBody({ interval: 61 }))],
    ['interval 1.5', (): string => JSON.stringify(createdBody({ interval: 1.5 }))],
    ['interval "5"', (): string => JSON.stringify(createdBody({ interval: '5' }))],
    ['expiresIn 0', (): string => JSON.stringify(createdBody({ expiresIn: 0 }))],
    ['expiresIn 3601', (): string => JSON.stringify(createdBody({ expiresIn: 3601 }))],
    ['expiresIn "600"', (): string => JSON.stringify(createdBody({ expiresIn: '600' }))],
  ])('CONN-46 a created answer with %s is unexpected', async (_what, body) => {
    script({ status: 201, body: body() }, [AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(1);
    expect(result.stderr).toBe(UNEXPECTED);
    expectStoppedAtCreate(result);
  });

  it.each([
    [1, 1000],
    [60, 60_000],
  ])(
    'CONN-47 interval %i with expiresIn 3600 is accepted: the first sleep is %i ms',
    async (interval, ms) => {
      script(created({ interval, expiresIn: 3600 }), [AUTHORIZED()]);

      const result = await browser();

      expect(result.code).toBe(0);
      expect(result.sleeps[0]).toBe(ms);
      expect(polls()).toHaveLength(1);
    },
  );

  it('CONN-47 expiresIn 1 with interval 1 ends expired after no poll', async () => {
    script(created({ interval: 1, expiresIn: 1 }), [AUTHORIZED()]);

    const result = await browser();

    expect(result.code).toBe(1);
    expect(polls()).toEqual([]);
    expect(result.stderr).toBe(printed(fake.url) + expiredMessage(fake.url));
    expect(existsSync(configPath())).toBe(false);
  });

  // Mode check

  it.each([
    ['piped stdin with --name x', false, ['--name', 'x']],
    ['piped stdin with --with-token --name x', false, ['--with-token', '--name', 'x']],
    ['a TTY with --with-token --name x', true, ['--with-token', '--name', 'x']],
    ['a TTY with --with-token --name ""', true, ['--with-token', '--name', '']],
    ['piped stdin with a marked --name', false, ['--name', VALUE_MARKER]],
  ] as [string, boolean, string[]][])(
    'CONN-35 --name outside browser mode is refused before any read or request: %s',
    async (_what, tty, args) => {
      script(created(), [AUTHORIZED()]);
      const input = tty ? fakeInput(true, [TOKEN, 'y']) : fakeInput(false, [], `${TOKEN}\n`);

      const result = await browser(args, { input });

      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(NAME_ONLY_IN_BROWSER + USAGE);
      expect(result.stderr).not.toContain(VALUE_MARKER);
      expect(input.readLineCalls).toEqual([]);
      expect(input.readAllCalls).toBe(0);
      expect(fake.authorizations).toEqual([]);
      expect(fake.otherRequests).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(existsSync(configPath())).toBe(false);
    },
  );

  // Secrets

  it.each([
    [
      'CONN-26',
      (): FakeInput => {
        script(created(), [PENDING(), PENDING(), AUTHORIZED()]);
        return fakeInput(true, ['y']);
      },
    ],
    [
      'CONN-30',
      (): FakeInput => {
        script(created(), [AUTHORIZED()]);
        return fakeInput(true, [ABORT]);
      },
    ],
    [
      'CONN-31',
      (): FakeInput => {
        writeFileSync(join(home, '.skill-scope'), 'a regular file');
        script(created(), [AUTHORIZED()]);
        return fakeInput(true, ['y']);
      },
    ],
    [
      'CONN-33',
      (): FakeInput => {
        script(created(), [json(200, { status: 'denied' })]);
        return fakeInput(true, ['y']);
      },
    ],
    [
      'CONN-37',
      (): FakeInput => {
        script(created({ expiresIn: 20, interval: 5 }), [], PENDING());
        return fakeInput(true, ['y']);
      },
    ],
    [
      'CONN-40',
      (): FakeInput => {
        script(created(), [json(400, '')]);
        return fakeInput(true, ['y']);
      },
    ],
    [
      'CONN-41',
      (): FakeInput => {
        script(created(), [{ status: 200, body: authorizedWith({ token: TOKEN }) }]);
        return fakeInput(true, ['y']);
      },
    ],
  ])('CONN-48 %s prints and opens neither the token nor the device code', async (_id, setup) => {
    const input = setup();

    const result = await browser([], { input });

    // The scenario ran: it reached the server.
    expect(creates()).toHaveLength(1);
    for (const secret of [TOKEN, DEVICE_CODE]) {
      expect(result.stdout).not.toContain(secret);
      expect(result.stderr).not.toContain(secret);
      expect(result.opened.join('\n')).not.toContain(secret);
    }
  });
});
