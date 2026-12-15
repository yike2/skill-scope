import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { callClaudeCli, isModelNotAvailable, MODEL_NOT_AVAILABLE } from './claude-cli.ts';
import type { ModelRequest, ModelResponse } from './result.ts';

// fixtures/fake-claude.mjs stands in for the claude CLI; FAKE_CLAUDE_MODE picks its behaviour.
const FAKE = fileURLToPath(new URL('../fixtures/fake-claude.mjs', import.meta.url));
// The fake exits at once for a key without the 'fake-model-key-for-tests-' prefix.
const KEY = 'fake-model-key-for-tests-5d1c9e0a';

// The set of fixed rejection messages (docs/tech/grader.md 1.6). Tests check a message against
// this set plus its variable part (code, signal or subtype), not one exact text.
const FIXED =
  /^claude (CLI not found|could not start|timed out|killed by [A-Z0-9]+|exited with code \d+|output is not a JSON object|reported an error: [a-z_]{1,40}|returned no structured output)$|^claude: model not available$/;
// A phrase of the result text of the 'model-not-found' and 'rate-limited' modes.
const RESULT_TEXT = 'It may not exist';

const REQUEST: ModelRequest = {
  model: 'haiku',
  system: 'You are the Grader.',
  prompt: 'Grade this Session.',
  schema: { type: 'object', properties: { reason: { type: 'string' } } },
};

interface FakeRecord {
  pid: number;
  argv: string[];
  cwd: string;
  cwdMode: number;
  apiKey: string;
  stdin?: string;
  grandchildPid?: number;
}

let work: string;
let recordPath: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'grader-cli-test-'));
  recordPath = join(work, 'record.json');
  vi.stubEnv('ANTHROPIC_API_KEY', KEY);
  vi.stubEnv('FAKE_CLAUDE_RECORD', recordPath);
});

afterEach(() => {
  // Kill a grandchild left by the 'grandchild' mode (T5.20).
  if (existsSync(recordPath)) {
    const { grandchildPid } = JSON.parse(readFileSync(recordPath, 'utf8')) as FakeRecord;
    if (grandchildPid !== undefined) {
      try {
        process.kill(grandchildPid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

function run(
  mode: string,
  request: ModelRequest = REQUEST,
  timeoutMs?: number,
): Promise<ModelResponse> {
  vi.stubEnv('FAKE_CLAUDE_MODE', mode);
  return callClaudeCli(
    request,
    timeoutMs === undefined ? { command: FAKE } : { command: FAKE, timeoutMs },
  );
}

function expectFixed(message: string, variable?: RegExp): void {
  expect(message).toMatch(FIXED);
  if (variable) expect(message).toMatch(variable);
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error('expected the call to reject');
}

function readRecord(): FakeRecord {
  return JSON.parse(readFileSync(recordPath, 'utf8')) as FakeRecord;
}

function argsFor(request: ModelRequest): string[] {
  return [
    '-p',
    '--model',
    request.model,
    '--no-session-persistence',
    '--tools',
    '',
    '--safe-mode',
    '--setting-sources',
    'user',
    '--system-prompt',
    request.system,
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(request.schema),
  ];
}

const OUTPUT = { reason: 'Fake reason.', invocation: 'not_relevant', evidence: [] };
const USAGE = [
  { model: 'fake-model-a', input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  { model: 'fake-model-b', input: 5, output: 6, cacheRead: 7, cacheWrite: 8 },
];

// The fake's modes that make callClaudeCli reject (T5.6–T5.17), with a large prompt for EPIPE.
const BIG_PROMPT = 'p'.repeat(8 * 1024 * 1024);
const REJECTING: { mode: string; request?: ModelRequest; timeoutMs?: number }[] = [
  { mode: 'exit1' },
  { mode: 'hang', timeoutMs: 500 },
  { mode: 'sigterm' },
  { mode: 'no-stdin', request: { ...REQUEST, prompt: BIG_PROMPT } },
  { mode: 'not-json' },
  { mode: 'array' },
  { mode: 'null' },
  { mode: 'assistant' },
  { mode: 'is-error' },
  { mode: 'max-turns' },
  { mode: 'bad-subtype' },
  { mode: 'no-structured' },
];

describe('arguments, stdin and working directory', () => {
  it('T5.1 passes exactly the arguments of 2.2 as an array, with no shell', async () => {
    const request: ModelRequest = {
      ...REQUEST,
      model: 'haiku $(touch ' + join(work, 'pwned') + ')',
      system: 'System `touch ' + join(work, 'pwned2') + '` prompt',
    };

    await run('success', request);

    const record = readRecord();
    expect(record.argv).toEqual(argsFor(request));
    expect(existsSync(join(work, 'pwned'))).toBe(false);
    expect(existsSync(join(work, 'pwned2'))).toBe(false);
    expect(record.apiKey).toBe(KEY);
  });

  it('T5.2 sends a 200 KiB prompt on stdin and in no argument', async () => {
    const prompt = 'Session line.\n'.repeat(Math.ceil((200 * 1024) / 14)).slice(0, 200 * 1024);

    await run('success', { ...REQUEST, prompt });

    const record = readRecord();
    expect(record.stdin).toBe(prompt);
    expect(record.argv.some((arg) => arg.includes('Session line.'))).toBe(false);
  });

  it('T5.3 runs in a fresh 0700 directory that is removed after the call', async () => {
    await run('success');
    const first = readRecord();
    expect(first.cwdMode).toBe(0o700);
    expect(first.cwd).not.toBe(process.cwd());
    expect(existsSync(first.cwd)).toBe(false);

    await rejection(run('exit1'));
    const second = readRecord();
    expect(second.cwdMode).toBe(0o700);
    expect(second.cwd).not.toBe(first.cwd);
    expect(existsSync(second.cwd)).toBe(false);
  });
});

describe('success', () => {
  it('T5.4 resolves to exactly output, per-model usage and costUsd', async () => {
    const response = await run('success');

    expect(Object.keys(response).sort()).toEqual(['costUsd', 'output', 'usage']);
    expect(response.output).toEqual(OUTPUT);
    expect(response.usage).toEqual(USAGE);
    expect(response.costUsd).toBe(0.0123);
  });

  it('T5.5 resolves to empty usage without modelUsage', async () => {
    const response = await run('no-usage');

    expect(response).toEqual({ output: OUTPUT, usage: [], costUsd: 0.0123 });
  });

  it.each(['no-cost', 'cost-string', 'cost-negative', 'cost-null', 'cost-infinite'])(
    'T5.22 resolves without costUsd when total_cost_usd is missing or invalid (%s)',
    async (mode) => {
      const response = await run(mode);

      expect(response.output).toEqual(OUTPUT);
      expect(response.usage).toEqual(USAGE);
      expect('costUsd' in response).toBe(false);
    },
  );

  it('T5.23 keeps a total_cost_usd of 0 as costUsd 0', async () => {
    const response = await run('cost-zero');

    expect('costUsd' in response).toBe(true);
    expect(response.costUsd).toBe(0);
  });
});

describe('failures', () => {
  it('T5.6 rejects on a non-zero exit, naming the code', async () => {
    expectFixed((await rejection(run('exit1'))).message, / 1$/);
  });

  it('T5.7 kills the CLI and rejects when the timeout is reached', async () => {
    const error = await rejection(run('hang', REQUEST, 2000));

    expectFixed(error.message, /time/);
    const record = readRecord();
    let code: unknown;
    try {
      process.kill(record.pid, 0);
    } catch (killError) {
      code = (killError as NodeJS.ErrnoException).code;
    }
    expect(code).toBe('ESRCH');
    expect(existsSync(record.cwd)).toBe(false);
  }, 10_000);

  it('T5.20 rejects on timeout in bounded time when a grandchild keeps stdout open', async () => {
    const timeoutMs = 500;
    const started = Date.now();
    const notSettled = new Promise<Error>((resolve) =>
      setTimeout(() => resolve(new Error('did not settle')), timeoutMs + 2000),
    );

    const error = await Promise.race([
      rejection(run('grandchild', REQUEST, timeoutMs)),
      notSettled,
    ]);

    expect(error.message).toBe('claude timed out');
    expect(Date.now() - started).toBeLessThan(timeoutMs + 2000);
    expect(readRecord().grandchildPid).toBeTypeOf('number');
  }, 10_000);

  it('T5.21 rejects with a fixed message when the temporary directory cannot be created', async () => {
    const marker = 'MISSING-TMPDIR-MARKER-7a2b';
    const missing = join(work, marker, 'deeper');
    vi.stubEnv('TMPDIR', missing);

    const error = await rejection(run('success'));

    expectFixed(error.message);
    const everything = inspect(error, { showHidden: true, depth: null });
    expect(everything).not.toContain(marker);
    expect(everything).not.toContain(work);
    for (const name of Object.getOwnPropertyNames(error)) {
      const value: unknown = (error as unknown as Record<string, unknown>)[name];
      expect(inspect(value, { showHidden: true, depth: null })).not.toContain(marker);
    }
  });

  it('T5.8 rejects when the CLI is killed by a signal, naming it', async () => {
    expectFixed((await rejection(run('sigterm'))).message, / SIGTERM$/);
  });

  it('T5.9 rejects when the command does not exist', async () => {
    const error = await rejection(
      callClaudeCli(REQUEST, { command: join(work, 'no-such-claude') }),
    );

    expectFixed(error.message, /not found/);
  });

  it('T5.10 rejects without an unhandled error when the CLI exits without reading stdin', async () => {
    const error = await rejection(run('no-stdin', { ...REQUEST, prompt: BIG_PROMPT }));

    expectFixed(error.message);
  });

  it('T5.11 rejects when stdout is not JSON', async () => {
    expectFixed((await rejection(run('not-json'))).message, /JSON object/);
  });

  it('T5.12 rejects when stdout is a JSON array or null', async () => {
    expectFixed((await rejection(run('array'))).message, /JSON object/);
    expectFixed((await rejection(run('null'))).message, /JSON object/);
  });

  it('T5.13 rejects when the JSON is not of type result', async () => {
    expectFixed((await rejection(run('assistant'))).message);
  });

  it('T5.14 rejects when the CLI reports is_error', async () => {
    expectFixed((await rejection(run('is-error'))).message, /reported an error/);
  });

  it('T5.15 rejects on another subtype, naming it', async () => {
    expectFixed((await rejection(run('max-turns'))).message, / error_max_turns$/);
  });

  it('T5.16 names a subtype outside [a-z_]{1,40} as unknown', async () => {
    expectFixed((await rejection(run('bad-subtype'))).message, / unknown$/);
  });

  it('T5.17 rejects when there is no structured output', async () => {
    expectFixed((await rejection(run('no-structured'))).message, /structured output/);
  });
});

describe('secrets and logging', () => {
  it('T5.18 never puts the model key into a response or a rejection', async () => {
    for (const mode of ['success', 'no-usage']) {
      const response = await run(mode);
      expect(JSON.stringify(response)).not.toContain(KEY);
    }

    for (const { mode, request, timeoutMs } of REJECTING) {
      const error = await rejection(run(mode, request, timeoutMs));
      expect(error.message).toMatch(FIXED);
      const everything = inspect(error, { showHidden: true, depth: null });
      expect(everything).not.toContain(KEY);
      expect(String(error.stack)).not.toContain(KEY);
      expect(inspect(error.cause, { showHidden: true, depth: null })).not.toContain(KEY);
      for (const name of Object.getOwnPropertyNames(error)) {
        const value: unknown = (error as unknown as Record<string, unknown>)[name];
        expect(inspect(value, { showHidden: true, depth: null })).not.toContain(KEY);
      }
    }
  }, 30_000);

  it('T5.19 writes nothing to the console or stderr when a call fails', async () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'debug'),
      vi.spyOn(console, 'trace'),
      vi.spyOn(process.stderr, 'write'),
    ];

    const messages: string[] = [];
    for (const { mode, request, timeoutMs } of REJECTING) {
      messages.push((await rejection(run(mode, request, timeoutMs))).message);
    }
    messages.push(
      (await rejection(callClaudeCli(REQUEST, { command: join(work, 'none') }))).message,
    );

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    for (const message of messages) expect(message).toMatch(FIXED);
  }, 30_000);
});

describe('model not available', () => {
  /** Neither the key nor the result text is anywhere in the error. */
  function expectNothingEchoed(error: Error): void {
    const everything = inspect(error, { showHidden: true, depth: null });
    for (const hidden of [KEY, RESULT_TEXT]) {
      expect(everything).not.toContain(hidden);
      expect(String(error.stack)).not.toContain(hidden);
      expect(inspect(error.cause, { showHidden: true, depth: null })).not.toContain(hidden);
      for (const name of Object.getOwnPropertyNames(error)) {
        const value: unknown = (error as unknown as Record<string, unknown>)[name];
        expect(inspect(value, { showHidden: true, depth: null })).not.toContain(hidden);
      }
    }
  }

  it('T5.24 a 404 result on exit 1 rejects with exactly MODEL_NOT_AVAILABLE, echoing nothing', async () => {
    const error = await rejection(run('model-not-found'));

    expect(error.message).toBe(MODEL_NOT_AVAILABLE);
    expect(error.message).toMatch(FIXED);
    expectNothingEchoed(error);
    expect(existsSync(readRecord().cwd)).toBe(false);
  });

  it.each([
    ['rate-limited', 'claude exited with code 1'],
    ['exit1', 'claude exited with code 1'],
    ['is-error', 'claude reported an error: success'],
    ['max-turns', 'claude reported an error: error_max_turns'],
  ])('T5.25 %s is not a refusal and keeps its message', async (mode, message) => {
    const error = await rejection(run(mode));

    expect(error.message).toBe(message);
    expect(error.message).not.toBe(MODEL_NOT_AVAILABLE);
    expectNothingEchoed(error);
  });

  const RECORDED = {
    type: 'result',
    subtype: 'success',
    is_error: true,
    api_error_status: 404,
    api_error_type: 'not_found_error',
    terminal_reason: 'api_error',
    result: 'There is an issue with the selected model. It may not exist.',
    total_cost_usd: 0,
    modelUsage: {},
  };

  it.each([
    ['the recorded object', JSON.stringify(RECORDED)],
    ['the recorded object with a trailing newline', `${JSON.stringify(RECORDED)}\n`],
    ['another subtype', JSON.stringify({ ...RECORDED, subtype: 'error_during_execution' })],
  ])('T5.26 isModelNotAvailable is true for %s', (_name, stdout) => {
    expect(isModelNotAvailable(stdout)).toBe(true);
  });

  it.each([
    ['status as a string', JSON.stringify({ ...RECORDED, api_error_status: '404' })],
    ['status 429', JSON.stringify({ ...RECORDED, api_error_status: 429 })],
    ['status 529', JSON.stringify({ ...RECORDED, api_error_status: 529 })],
    ['no status', JSON.stringify({ ...RECORDED, api_error_status: undefined })],
    ['is_error false', JSON.stringify({ ...RECORDED, is_error: false })],
    ["is_error 'true'", JSON.stringify({ ...RECORDED, is_error: 'true' })],
    ['type assistant', JSON.stringify({ ...RECORDED, type: 'assistant' })],
    ['not JSON', 'not json 404'],
    ['an array', '[]'],
    ['null', 'null'],
    ['empty', ''],
    ['a 404 object followed by more text', `${JSON.stringify(RECORDED)} more`],
  ])('T5.27 isModelNotAvailable is false for %s', (_name, stdout) => {
    expect(isModelNotAvailable(stdout)).toBe(false);
  });
});
