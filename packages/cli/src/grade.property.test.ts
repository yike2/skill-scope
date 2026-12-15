import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { progressLine } from './grade.ts';

// Property test for the progress bar of `skill-scope grade` (docs/tech/cli.md).

describe('progressLine properties (docs/tech/cli.md)', () => {
  it('PROG-P1: the bar is 10 wide, filled in proportion, full only when done', () => {
    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 10_000 })
          .chain((total) => fc.tuple(fc.integer({ min: 0, max: total }), fc.constant(total))),
        ([done, total]) => {
          const line = progressLine({ done, total });
          const match = /^\[(#*)(-*)\] (\d+) of (\d+)$/.exec(line);
          expect(match).not.toBeNull();
          const [, filled = '', empty = '', d, t] = match ?? [];
          expect(filled.length + empty.length).toBe(10);
          expect(filled.length).toBe(Math.floor((done * 10) / total));
          expect(filled.length === 10).toBe(done === total);
          expect([Number(d), Number(t)]).toEqual([done, total]);
        },
      ),
      { numRuns: 200 },
    );
  });
});
