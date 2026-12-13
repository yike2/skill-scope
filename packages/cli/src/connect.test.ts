import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runConnectCommand } from './connect.ts';
import { fakeInput, OTHER_TOKEN, TOKEN, VALUE_MARKER } from './daemon-test-helpers.ts';
import type { FakeInput } from './daemon-test-helpers.ts';
import { main } from './main.ts';

const ORIGIN = 'https://scope.example.com';
const NOT_A_TOKEN =
  'skill-scope: the input is not a Runtime token; copy it from the Runtimes page\n';
const CONSENT_PROMPT = /^[^\n]*\[y\/N\] $/;

const roots: string[] = [];
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cli-connect-'));
  roots.push(home);
  vi.stubEnv('HOME', home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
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

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  /** stderr as written, one entry per call. */
  stderrCalls: string[];
}

async function connect(input: FakeInput, server = ORIGIN): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runConnectCommand(server, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    input,
  });
  return { code, stdout: out.join(''), stderr: err.join(''), stderrCalls: err };
}

async function connectViaMain(args: string[], input: FakeInput): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    input,
  });
  return { code, stdout: out.join(''), stderr: err.join(''), stderrCalls: err };
}

function expectNoToken(result: Result, token = TOKEN): void {
  expect(result.stdout).not.toContain(token);
  expect(result.stderr).not.toContain(token);
}

function saved(uploadModelText: boolean): string {
  return (
    `Saved the connection to ${ORIGIN}. Model-written text will ` +
    `${uploadModelText ? 'be uploaded' : 'not be uploaded'}.\n` +
    'Run "skill-scope daemon" to connect.\n'
  );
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
  });

  it('CONN-02 the token is read hidden and the consent visible; readAll is not called', async () => {
    const input = fakeInput(true, [TOKEN, 'n']);

    await connect(input);

    expect(input.readLineCalls).toEqual([true, false]);
    expect(input.readAllCalls).toBe(0);
  });

  it('CONN-15 the consent prompt says it also covers results of earlier local grade runs', async () => {
    const result = await connect(fakeInput(true, [TOKEN, 'n']));

    expect(result.stderr).toBe(
      'Runtime token: \n' +
        'Upload the model-written text of Evaluation Results (quote, reason, cause, suggestion)? ' +
        'It can hold text from your Sessions. ' +
        'This also covers results saved by earlier "skill-scope grade" runs: ' +
        'the daemon uploads every result not uploaded yet. [y/N] ',
    );
  });

  it.each(['yes', ' YES ', 'Y', 'Yes'])('CONN-03 consent %j means yes', async (answer) => {
    const result = await connect(fakeInput(true, [TOKEN, answer]));

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ uploadModelText: true });
  });

  it.each(['', 'n', 'no', 'yep', 'y es', 'sure', '1'])(
    'CONN-04 consent %j means no',
    async (answer) => {
      const result = await connect(fakeInput(true, [TOKEN, answer]));

      expect(result.code).toBe(0);
      expect(readSaved()).toMatchObject({ uploadModelText: false });
      expect(result.stdout).toContain('Model-written text will not be uploaded.');
    },
  );

  it('CONN-05 a token with surrounding spaces and a trailing \\r is trimmed', async () => {
    const result = await connect(fakeInput(true, [`  ${TOKEN}  \r`, 'n']));

    expect(result.code).toBe(0);
    expect(readSaved()).toMatchObject({ token: TOKEN });
  });
});

describe('runConnectCommand with piped stdin', () => {
  it('CONN-06 the first line is the token and consent is no, with no prompt', async () => {
    const input = fakeInput(false, [], `${TOKEN}\ny\nmore\n`);

    const result = await connect(input);

    expect(result.code).toBe(0);
    expect(readSaved()).toStrictEqual({ server: ORIGIN, token: TOKEN, uploadModelText: false });
    expect(result.stderr).toBe('');
    expect(input.readLineCalls).toEqual([]);
    expect(input.readAllCalls).toBe(1);
  });

  it('CONN-07 a CRLF line is saved trimmed', async () => {
    const result = await connect(fakeInput(false, [], `${TOKEN}\r\n`));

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
      const first = await connect(input);
      expect(first.code).toBe(2);
      expect(first.stderr).toBe(tty ? `Runtime token: \n${NOT_A_TOKEN}` : NOT_A_TOKEN);
      expect(first.stdout).toBe('');
      expect(first.stdout + first.stderr).not.toContain(VALUE_MARKER);
      if (tty) expect(input.readLineCalls).toEqual([true]);
      expect(existsSync(configPath())).toBe(false);

      // A config before the run: unchanged after.
      mkdirSync(join(home, '.skill-scope'), { mode: 0o700 });
      const before = JSON.stringify({ server: ORIGIN, token: OTHER_TOKEN, uploadModelText: true });
      writeFileSync(configPath(), before, { mode: 0o600 });
      chmodSync(configPath(), 0o600);
      const second = await connect(make());
      expect(second.code).toBe(2);
      expect(readFileSync(configPath(), 'utf8')).toBe(before);
      expect(mode(configPath())).toBe(0o600);
      expect(second.stdout + second.stderr).not.toContain(VALUE_MARKER);
    },
  );

  it('CONN-09 a second connect replaces the config', async () => {
    expect((await connect(fakeInput(true, [TOKEN, 'y']), 'https://a.example')).code).toBe(0);
    expect((await connect(fakeInput(true, [OTHER_TOKEN, 'n']), 'https://b.example')).code).toBe(0);

    expect(readSaved()).toStrictEqual({
      server: 'https://b.example',
      token: OTHER_TOKEN,
      uploadModelText: false,
    });
  });
});

describe('connect via main', () => {
  it('CONN-10 saves the origin in a 0600 file in a 0700 folder', async () => {
    const result = await connectViaMain(
      ['connect', '--server', 'https://Scope.Example.com/'],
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
      ['connect', '--server', ORIGIN],
      fakeInput(true, [TOKEN, 'n']),
    );

    expect(result.code).toBe(0);
    expect(mode(configPath())).toBe(0o600);
    expect(mode(join(home, '.skill-scope'))).toBe(0o700);
  });

  it('CONN-12 Ctrl-C at the prompt exits 1 with the code only and writes nothing', async () => {
    const abort = Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });

    const result = await connectViaMain(['connect', '--server', ORIGIN], fakeInput(true, [abort]));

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
      ['connect', '--server', ORIGIN],
      fakeInput(true, [TOKEN, 'y']),
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/(^|\n| )skill-scope: connect failed \(E[A-Z]+\)\n$/);
    expectNoToken(result);
  });
});

describe('the token is never printed', () => {
  const abort = Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });
  it.each([
    ['CONN-01', 0, () => connect(fakeInput(true, [TOKEN, 'y']))],
    ['CONN-06', 0, () => connect(fakeInput(false, [], `${TOKEN}\ny\nmore\n`))],
    ['CONN-08 tty', 2, () => connect(fakeInput(true, [TOKEN + VALUE_MARKER]))],
    ['CONN-08 piped', 2, () => connect(fakeInput(false, [], `${TOKEN + VALUE_MARKER}\n`))],
    ['CONN-12', 1, () => connectViaMain(['connect', '--server', ORIGIN], fakeInput(true, [abort]))],
    [
      'CONN-13',
      1,
      () => {
        writeFileSync(join(home, '.skill-scope'), 'a regular file');
        return connectViaMain(['connect', '--server', ORIGIN], fakeInput(true, [TOKEN, 'y']));
      },
    ],
  ] as const)('CONN-14 %s prints no token on stdout or stderr', async (_name, code, run) => {
    const result = await run();

    // The scenario ran its course, with the exit code of its own case.
    expect(result.code).toBe(code);
    expectNoToken(result);
  });
});
