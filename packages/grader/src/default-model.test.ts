import { inspect } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { callClaudeCli, MODEL_NOT_AVAILABLE } from './claude-cli.ts';
import { pickDefaultModel } from './default-model.ts';
import type { ModelRequest, ModelResponse } from './result.ts';

// No test may run the real claude CLI: callClaudeCli is replaced, and only DM-09 reaches it.
vi.mock('./claude-cli.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claude-cli.ts')>();
  return {
    ...actual,
    callClaudeCli: vi.fn(() => Promise.resolve({ output: { ok: true }, usage: [] })),
  };
});

const ERROR_MARKER = 'ERROR-MESSAGE-MARKER';
const SCHEMA = {
  type: 'object',
  properties: { ok: { const: true } },
  required: ['ok'],
  additionalProperties: false,
};
const ANSWER: ModelResponse = { output: { ok: true }, usage: [] };

afterEach(() => {
  vi.mocked(callClaudeCli).mockClear();
});

type Outcome = ModelResponse | { reject: unknown };

/** A fake ModelCall answering per model; a model without an entry rejects. Records each request. */
function fakeCall(outcomes: Record<string, Outcome>) {
  const requests: ModelRequest[] = [];
  const call = (request: ModelRequest): Promise<ModelResponse> => {
    requests.push(request);
    const outcome = outcomes[request.model];
    if (outcome === undefined) return Promise.reject(new Error('unexpected model'));
    if ('reject' in outcome) return Promise.reject(outcome.reject as Error);
    return Promise.resolve(outcome);
  };
  return { call, requests, models: () => requests.map((r) => r.model) };
}

const refused = { reject: new Error(MODEL_NOT_AVAILABLE) };

async function rejection(promise: Promise<unknown>): Promise<Error & { code?: unknown }> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error & { code?: unknown };
  }
  throw new Error('expected the pick to reject');
}

describe('pickDefaultModel', () => {
  it('DM-01 haiku answers: picks haiku with one call', async () => {
    const fake = fakeCall({ haiku: ANSWER });

    expect(await pickDefaultModel(fake.call)).toBe('haiku');
    expect(fake.models()).toEqual(['haiku']);
  });

  it('DM-02 haiku is not available and sonnet answers: picks sonnet, haiku first', async () => {
    const fake = fakeCall({ haiku: refused, sonnet: ANSWER });

    expect(await pickDefaultModel(fake.call)).toBe('sonnet');
    expect(fake.models()).toEqual(['haiku', 'sonnet']);
  });

  it('DM-03 neither is available: rejects with NO_DEFAULT_MODEL after two calls', async () => {
    const fake = fakeCall({ haiku: refused, sonnet: { reject: new Error(MODEL_NOT_AVAILABLE) } });

    const error = await rejection(pickDefaultModel(fake.call));

    expect(error.code).toBe('NO_DEFAULT_MODEL');
    expect(fake.models()).toEqual(['haiku', 'sonnet']);
  });

  it.each([
    ['claude timed out', new Error('claude timed out')],
    ['claude CLI not found', new Error('claude CLI not found')],
    ['claude exited with code 1', new Error('claude exited with code 1')],
    ['claude reported an error: success', new Error('claude reported an error: success')],
    ['claude returned no structured output', new Error('claude returned no structured output')],
    ['claude output is not a JSON object', new Error('claude output is not a JSON object')],
    ['claude killed by SIGTERM', new Error('claude killed by SIGTERM')],
    ['a message that only contains the refusal', new Error(`x ${MODEL_NOT_AVAILABLE}`)],
    ['a value that is not an Error', MODEL_NOT_AVAILABLE],
  ])(
    'DM-04 haiku fails otherwise (%s): MODEL_CHECK_FAILED and no sonnet call',
    async (_name, reject) => {
      const fake = fakeCall({ haiku: { reject }, sonnet: ANSWER });

      const error = await rejection(pickDefaultModel(fake.call));

      expect(error.code).toBe('MODEL_CHECK_FAILED');
      expect(fake.models()).toEqual(['haiku']);
    },
  );

  it.each(['claude timed out', 'claude exited with code 1'])(
    'DM-05 haiku is not available and sonnet fails otherwise (%s): MODEL_CHECK_FAILED',
    async (message) => {
      const fake = fakeCall({ haiku: refused, sonnet: { reject: new Error(message) } });

      const error = await rejection(pickDefaultModel(fake.call));

      expect(error.code).toBe('MODEL_CHECK_FAILED');
      expect(fake.models()).toEqual(['haiku', 'sonnet']);
    },
  );

  it.each([
    ['output null', { output: null, usage: [] }],
    ['output {}', { output: {}, usage: [] }],
    ['output a string', { output: 'text', usage: [] }],
    ['output ok false', { output: { ok: false }, usage: [] }],
    [
      'two usage rows',
      {
        output: { ok: true },
        usage: [
          { model: 'claude-haiku-a', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          { model: 'claude-other-b', input: 2, output: 2, cacheRead: 0, cacheWrite: 0 },
        ],
      },
    ],
    ['costUsd 0', { output: { ok: true }, usage: [], costUsd: 0 }],
  ] as [string, ModelResponse][])(
    'DM-06 any answer from haiku means available (%s)',
    async (_name, answer) => {
      const fake = fakeCall({ haiku: answer });

      expect(await pickDefaultModel(fake.call)).toBe('haiku');
      expect(fake.models()).toEqual(['haiku']);
    },
  );

  it('DM-07 each check request holds only the fixed prompt, system and schema', async () => {
    const first = fakeCall({ haiku: refused, sonnet: ANSWER });
    const second = fakeCall({ haiku: ANSWER });

    await pickDefaultModel(first.call);
    await pickDefaultModel(second.call);

    const requests = [...first.requests, ...second.requests];
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(Object.keys(request).sort()).toEqual(['model', 'prompt', 'schema', 'system']);
      expect(request.prompt).toBe('ok');
      expect(request.schema).toEqual(SCHEMA);
      expect(typeof request.system).toBe('string');
      expect(request.system.length).toBeGreaterThan(0);
      expect(request.system).toBe(first.requests[0]?.system);
    }
  });

  it('DM-08 the errors are fixed and never hold the rejection text', async () => {
    const marked = (text: string) => ({ reject: new Error(`${text} ${ERROR_MARKER}`) });
    const noDefault = [
      await rejection(
        pickDefaultModel(fakeCall({ haiku: refused, sonnet: { reject: refused.reject } }).call),
      ),
      await rejection(
        pickDefaultModel(
          fakeCall({
            haiku: { reject: new Error(MODEL_NOT_AVAILABLE, { cause: ERROR_MARKER }) },
            sonnet: { reject: new Error(MODEL_NOT_AVAILABLE, { cause: ERROR_MARKER }) },
          }).call,
        ),
      ),
    ];
    const checkFailed = [
      await rejection(pickDefaultModel(fakeCall({ haiku: marked('claude timed out') }).call)),
      await rejection(
        pickDefaultModel(fakeCall({ haiku: { reject: { code: 'X', detail: ERROR_MARKER } } }).call),
      ),
    ];

    for (const [errors, code] of [
      [noDefault, 'NO_DEFAULT_MODEL'],
      [checkFailed, 'MODEL_CHECK_FAILED'],
    ] as const) {
      for (const error of errors) {
        expect(error.code).toBe(code);
        expect(inspect(error, { showHidden: true, depth: null })).not.toContain(ERROR_MARKER);
        expect(String(error.stack)).not.toContain(ERROR_MARKER);
      }
      expect(errors[0]?.message).toBe(errors[1]?.message);
    }
  });

  it('DM-09 by default it calls the claude CLI with a 60 s timeout', async () => {
    expect(await pickDefaultModel()).toBe('haiku');

    const mocked = vi.mocked(callClaudeCli);
    expect(mocked).toHaveBeenCalledTimes(1);
    const [request, options] = mocked.mock.calls[0] ?? [];
    expect(request).toEqual({
      model: 'haiku',
      system: expect.any(String),
      prompt: 'ok',
      schema: SCHEMA,
    });
    expect(options).toStrictEqual({ timeoutMs: 60_000 });
  });
});
