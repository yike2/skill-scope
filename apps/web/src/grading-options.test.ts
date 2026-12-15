import { describe, expect, it } from 'vitest';
import { checkGradingOptions } from './grading-options.ts';

const MAX = Number.MAX_SAFE_INTEGER;

/** The message checkGradingOptions answered, checked to be a string naming the field. */
function expectRefused(value: unknown, field: string): string {
  const answer = checkGradingOptions(value);
  expect(typeof answer, JSON.stringify(value)).toBe('string');
  expect(answer).toContain(field);
  return answer as string;
}

describe('checkGradingOptions', () => {
  it('OPT-01: a model alone gets the defaults 7, 30 and 20', () => {
    expect(checkGradingOptions({ model: 'sonnet' })).toEqual({
      model: 'sonnet',
      days: 7,
      skipChangedWithinMinutes: 30,
      limit: 20,
    });
  });

  it('OPT-02: all fields given are answered as given', () => {
    const options = { model: 'opus', days: 3, skipChangedWithinMinutes: 0, limit: 5 };
    expect(checkGradingOptions(options)).toEqual(options);
  });

  it.each([
    ['days 1', { days: 1 }],
    ['skipChangedWithinMinutes 0', { skipChangedWithinMinutes: 0 }],
    ['limit 1', { limit: 1 }],
    ['days at the largest safe integer', { days: MAX }],
    ['skipChangedWithinMinutes at the largest safe integer', { skipChangedWithinMinutes: MAX }],
    ['limit at the largest safe integer', { limit: MAX }],
  ])('OPT-03: a boundary is accepted: %s', (_what, given) => {
    expect(checkGradingOptions({ model: 'sonnet', ...given })).toEqual({
      model: 'sonnet',
      days: 7,
      skipChangedWithinMinutes: 30,
      limit: 20,
      ...given,
    });
  });

  it('OPT-04: a field set to undefined takes its default alone', () => {
    expect(checkGradingOptions({ model: 'haiku', days: undefined, limit: 4 })).toEqual({
      model: 'haiku',
      days: 7,
      skipChangedWithinMinutes: 30,
      limit: 4,
    });
  });

  it.each([
    'sonnet',
    'opus',
    'haiku',
    'claude-sonnet-4-5',
    'us.anthropic.claude:1',
    'a',
    'a'.repeat(100),
  ])('OPT-05: the model %s is accepted', (model) => {
    const answer = checkGradingOptions({ model });
    expect(typeof answer).toBe('object');
    expect(answer).toMatchObject({ model });
  });

  it('OPT-06: other keys are ignored and not answered', () => {
    const answer = checkGradingOptions({ model: 'sonnet', runtimeId: 'x', path: '/etc', extra: 1 });
    expect(typeof answer).toBe('object');
    expect(Object.keys(answer as object).sort()).toEqual([
      'days',
      'limit',
      'model',
      'skipChangedWithinMinutes',
    ]);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty array', []],
    ['an array', ['sonnet']],
    ['a string', 'sonnet'],
    ['a number', 42],
    ['a boolean', true],
  ])('OPT-07: a value that is not an object answers a message naming body: %s', (_what, value) => {
    expectRefused(value, 'body');
  });

  it.each([
    ['empty', { model: '' }],
    ['a number', { model: 42 }],
    ['null', { model: null }],
    ['an array', { model: ['sonnet'] }],
    ['a leading -', { model: '-x' }],
    ['an option', { model: '--help' }],
    ['a leading .', { model: '.x' }],
    ['a leading _', { model: '_x' }],
    ['a space', { model: 'claude sonnet' }],
    ['a /', { model: 'a/b' }],
    ['a ;', { model: 'a;b' }],
    ['a command substitution', { model: '$(rm)' }],
    ['a newline', { model: 'a\nb' }],
    ['a non-ASCII letter', { model: 'sönnet' }],
    ['101 characters', { model: 'a'.repeat(101) }],
    ['a bad model before a bad days', { model: '-x', days: 0 }],
  ])('OPT-08: a bad model answers a message naming model: %s', (_what, value) => {
    const message = expectRefused(value, 'model');
    if ('days' in value) expect(message).not.toContain('days');
  });

  it.each([
    ['0', 0],
    ['-1', -1],
    ['1.5', 1.5],
    ["'7'", '7'],
    ['null', null],
    ['true', true],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['2 ** 53', 2 ** 53],
  ])('OPT-09: a bad days answers a message naming days: %s', (_what, days) => {
    expectRefused({ model: 'sonnet', days }, 'days');
  });

  it.each([
    ['-1', -1],
    ['0.5', 0.5],
    ["'30'", '30'],
    ['null', null],
    ['Infinity', Infinity],
  ])(
    'OPT-10: a bad skipChangedWithinMinutes answers a message naming it: %s',
    (_what, skipChangedWithinMinutes) => {
      expectRefused({ model: 'sonnet', skipChangedWithinMinutes }, 'skipChangedWithinMinutes');
    },
  );

  it.each([
    ['0', 0],
    ['-5', -5],
    ["'20'", '20'],
    ['true', true],
    ['2 ** 53', 2 ** 53],
  ])('OPT-11: a bad limit answers a message naming limit: %s', (_what, limit) => {
    expectRefused({ model: 'sonnet', limit }, 'limit');
  });

  it.each([
    ['a model with a command', { model: 'evil$(whoami)' }, 'evil$(whoami)'],
    ['a 101-character model', { model: 'x'.repeat(101) }, 'x'.repeat(101)],
    ['a days string', { model: 'sonnet', days: 'seven-days' }, 'seven-days'],
    ['a limit string', { model: 'sonnet', limit: 'twenty-limit' }, 'twenty-limit'],
  ])('OPT-12: the message never holds the refused value: %s', (_what, value, refused) => {
    const answer = checkGradingOptions(value);
    expect(typeof answer).toBe('string');
    expect(answer).not.toContain(refused);
  });

  it('OPT-13: no model answers the three defaults and no model key', () => {
    const answer = checkGradingOptions({});
    expect(answer).toEqual({ days: 7, skipChangedWithinMinutes: 30, limit: 20 });
    expect(typeof answer === 'object' && 'model' in answer).toBe(false);
  });

  it('OPT-14: a model set to undefined is absent: the given limits, no model key', () => {
    const answer = checkGradingOptions({ model: undefined, days: 3 });
    expect(answer).toEqual({ days: 3, skipChangedWithinMinutes: 30, limit: 20 });
    expect(typeof answer === 'object' && 'model' in answer).toBe(false);
  });

  it('OPT-15: with no model, other keys are still dropped', () => {
    const answer = checkGradingOptions({ maxCostUsd: 1, runtimeId: 'x', path: '/etc' });
    expect(typeof answer).toBe('object');
    expect(Object.keys(answer as object).sort()).toEqual([
      'days',
      'limit',
      'skipChangedWithinMinutes',
    ]);
  });
});
