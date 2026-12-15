import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { DEFAULT_MAX_COST_USD, parseCliArgs } from './args.ts';
import type { GradeArgs } from './args.ts';

// Property tests for the grade options of the CLI argument parser (docs/tech/cli.md).

const RUNS = { numRuns: 200 };

/** A valid set of grade options and the argv that gives them. */
const validGrade = fc
  .record({
    model: fc.string({ minLength: 1, maxLength: 12 }),
    days: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
    skip: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
    limit: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
    cents: fc.integer({ min: 1, max: 1_000_000 }),
    db: fc.string({ minLength: 1, maxLength: 12 }),
  })
  .map(({ model, days, skip, limit, cents, db }) => {
    const usd = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
    const expected: GradeArgs = {
      model,
      days,
      skipChangedWithinMinutes: skip,
      limit,
      maxCostUsd: Number(usd),
      db,
    };
    const argv = [
      `--model=${model}`,
      `--days=${days}`,
      `--skip-changed-within=${skip}`,
      `--limit=${limit}`,
      `--max-cost=${usd}`,
      `--db=${db}`,
    ];
    return { expected, argv };
  });

describe('parseCliArgs properties (docs/tech/cli.md)', () => {
  it('ARGS-P1: valid grade options in any order round-trip', () => {
    fc.assert(
      fc.property(
        validGrade.chain(({ expected, argv }) =>
          fc.shuffledSubarray(argv, { minLength: argv.length }).map((a) => ({ expected, a })),
        ),
        ({ expected, a }) => {
          expect(parseCliArgs(['grade', ...a])).toStrictEqual({ kind: 'grade', options: expected });
        },
      ),
      RUNS,
    );
  });

  it('ARGS-P2: --days, --limit and --skip-changed-within take only plain integers in range', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          { flag: 'days', key: 'days', min: 1 },
          { flag: 'limit', key: 'limit', min: 1 },
          { flag: 'skip-changed-within', key: 'skipChangedWithinMinutes', min: 0 },
        ),
        fc.oneof(fc.string({ maxLength: 8 }), fc.integer().map(String), fc.double().map(String)),
        ({ flag, key, min }, value) => {
          const parsed = parseCliArgs(['grade', `--${flag}=${value}`, '--db=x']);
          const n = Number(value);
          const valid = /^\d+$/.test(value) && Number.isSafeInteger(n) && n >= min;
          if (valid) {
            expect(parsed.kind).toBe('grade');
            expect(parsed.kind === 'grade' && parsed.options[key as keyof GradeArgs]).toBe(n);
          } else {
            expect(parsed.kind).toBe('usage_error');
          }
        },
      ),
      RUNS,
    );
  });

  it('ARGS-P3: --max-cost takes only a positive dollar amount with at most two decimals', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 8 }),
          fc.double({ min: -10, max: 1000, noNaN: true }).map(String),
          fc.integer({ min: 0, max: 99999 }).map((c) => (c / 100).toFixed(2)),
        ),
        (value) => {
          const parsed = parseCliArgs(['grade', `--max-cost=${value}`, '--db=x']);
          const valid = /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0;
          if (valid) {
            expect(parsed).toMatchObject({ kind: 'grade', options: { maxCostUsd: Number(value) } });
          } else {
            expect(parsed.kind).toBe('usage_error');
          }
        },
      ),
      RUNS,
    );
  });

  it('ARGS-P4: an unknown option or a positional argument is refused', () => {
    const known = ['model', 'days', 'skip-changed-within', 'limit', 'max-cost', 'db', 'help'];
    fc.assert(
      fc.property(
        fc.oneof(
          fc
            .stringMatching(/^[a-z][a-z-]{0,10}$/)
            .filter((name) => !known.includes(name))
            .map((name) => `--${name}=1`),
          fc.stringMatching(/^[^-]/),
        ),
        (arg) => {
          expect(parseCliArgs(['grade', arg]).kind).toBe('usage_error');
        },
      ),
      RUNS,
    );
  });

  it('ARGS-P5: without options grade takes the defaults', () => {
    const parsed = parseCliArgs(['grade', '--db=x']);
    expect(parsed).toStrictEqual({
      kind: 'grade',
      options: {
        days: 7,
        skipChangedWithinMinutes: 30,
        limit: 20,
        maxCostUsd: DEFAULT_MAX_COST_USD,
        db: 'x',
      },
    });
  });
});
