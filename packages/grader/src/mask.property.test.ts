import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { mask } from './mask.ts';

// Property tests for the masking of docs/tech/grader.md 1.9. Every key prefix is joined at
// runtime from split parts, so no prefix literal appears in this file (secret scanning).

const RUNS = { numRuns: 200 };

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const ALNUM = UPPER + LOWER + DIGITS;

/** A string of `min` to `max` characters taken from `chars`. */
function from(chars: string, min: number, max: number): fc.Arbitrary<string> {
  return fc.string({ unit: fc.constantFrom(...chars), minLength: min, maxLength: max });
}

/**
 * An email address as docs/tech/grader.md 1.9 defines it. Short parts, so no other format fits
 * inside one; the first domain label starts with a letter, so it is never a retina scale (`2x.`).
 */
const email: fc.Arbitrary<string> = fc
  .tuple(
    from(ALNUM + '._%+-', 1, 15),
    from(LOWER + UPPER, 1, 1),
    from(ALNUM + '-', 0, 14),
    fc.array(from(ALNUM + '-', 1, 15), { maxLength: 2 }),
    from(LOWER + UPPER, 2, 6),
  )
  .map(
    ([local, first, rest, labels, tld]) => `${local}@${[first + rest, ...labels].join('.')}.${tld}`,
  );

/** One secret of each format masked, with a generated body. */
const secret: fc.Arbitrary<string> = fc.oneof(
  from(ALNUM + '_-', 32, 60).map((body) => ['s', 'k-'].join('') + body),
  fc
    .tuple(fc.constantFrom('p', 'o', 'u', 's', 'r'), from(ALNUM, 36, 50))
    .map(([letter, body]) => `gh${letter}_${body}`),
  from(ALNUM + '_', 22, 80).map((body) => ['git', 'hub_', 'pat_'].join('') + body),
  from(UPPER + DIGITS, 16, 16).map((body) => ['AK', 'IA'].join('') + body),
  fc
    .tuple(fc.constantFrom('b', 'p', 'a', 'r'), from(ALNUM + '-', 10, 40))
    .map(([letter, body]) => `${['xo', 'x'].join('')}${letter}-${body}`),
  from(ALNUM + '_-', 43, 60).map((body) => ['ss', 'r_'].join('') + body),
  fc
    .tuple(from(ALNUM + '_-', 8, 30), from(ALNUM + '_-', 8, 30), from(ALNUM + '_-', 0, 30))
    .map(([a, b, c]) => `${['ey', 'J'].join('')}${a}.${['ey', 'J'].join('')}${b}.${c}`),
  fc
    .tuple(fc.constantFrom('', 'RSA ', 'EC ', 'OPENSSH '), from(ALNUM + '+/=\n', 0, 60))
    .map(([kind, body]) => {
      const tag = `${kind}${['PRIVATE', ' KEY'].join('')}-----`;
      return `-----BEGIN ${tag}\n${body}\n-----END ${tag}`;
    }),
  email,
);

/** Filler that cannot end or start a secret: words and punctuation around a separator. */
const filler: fc.Arbitrary<string> = fc
  .tuple(from(LOWER + ' .,:;!?()', 0, 20))
  .map(([words]) => ` ${words} `);

/** Characters and fragments near the formats, so arbitrary text often comes close to one. */
const tricky: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(
      from(ALNUM + ' ._%+-@/\n*', 1, 6),
      fc.constantFrom(
        ['s', 'k-'].join(''),
        ['ey', 'J'].join(''),
        ['AK', 'IA'].join(''),
        ['ss', 'r_'].join(''),
        ['xo', 'x', 'b-'].join(''),
        ['gh', 'p_'].join(''),
        ['git', 'hub_', 'pat_'].join(''),
        '-----BEGIN PRIVATE KEY-----',
        '-----END PRIVATE KEY-----',
        '@example.com',
        '.io',
      ),
      secret,
    ),
    { maxLength: 12 },
  )
  .map((parts) => parts.join(''));

describe('mask properties (docs/tech/grader.md 1.9)', () => {
  it('MASK-P1: a secret of any masked format between filler is gone, and the filler is kept', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(filler, secret), { minLength: 1, maxLength: 5 }), (parts) => {
        const text = parts.map(([f, s]) => f + s).join('');
        const masked = mask(text);
        for (const [f, s] of parts) {
          expect(masked).not.toContain(s);
          expect(masked).toContain(f);
        }
        expect(masked).toBe(parts.map(([f]) => `${f}****`).join(''));
      }),
      RUNS,
    );
  });

  it('MASK-P2: near misses of every format, between filler, are unchanged', () => {
    const word = from(LOWER + DIGITS, 1, 8);
    const nearMiss: fc.Arbitrary<string> = fc.oneof(
      // A digit top-level domain, a retina scale, no local part.
      fc.tuple(word, fc.nat(99), fc.nat(99)).map(([w, a, b]) => `${w}@${a}.${b}.${a}`),
      fc
        .tuple(word, fc.integer({ min: 1, max: 99 }), fc.constantFrom('.png', '-dark.webp'))
        .map(([w, n, ext]) => `${w}@${n}x${ext}`),
      word.map((w) => `@${w}/${w}`),
      // Keys and tokens one character short.
      from(LOWER + DIGITS, 0, 31).map((b) => ['s', 'k-'].join('') + b),
      from(LOWER + DIGITS, 0, 35).map((b) => ['gh', 'p_'].join('') + b),
      from(LOWER + DIGITS, 0, 21).map((b) => ['git', 'hub_', 'pat_'].join('') + b),
      from(UPPER + DIGITS, 15, 15).map((b) => ['AK', 'IA'].join('') + b),
      from(LOWER + DIGITS, 0, 9).map((b) => ['xo', 'x', 'b-'].join('') + b),
      from(LOWER + DIGITS, 0, 42).map((b) => ['ss', 'r_'].join('') + b),
      // An AWS id inside a longer word, a key right after `_`, a JWT with two parts.
      from(UPPER + DIGITS, 16, 16).map((b) => 'X' + ['AK', 'IA'].join('') + b),
      from(LOWER + DIGITS, 32, 40).map((b) => 'KEY_' + ['s', 'k-'].join('') + b),
      fc
        .tuple(from(LOWER + DIGITS, 8, 12), from(LOWER + DIGITS, 8, 12))
        .map(([a, b]) => `${['ey', 'J'].join('')}${a}.${['ey', 'J'].join('')}${b}`),
    );
    fc.assert(
      fc.property(fc.array(fc.tuple(filler, nearMiss), { maxLength: 5 }), (parts) => {
        const text = parts.map(([f, n]) => f + n).join('');
        expect(mask(text)).toBe(text);
      }),
      RUNS,
    );
  });

  it('MASK-P3: masking twice equals masking once, so no masked format is left in the output', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary' }), tricky), (text) => {
        const once = mask(text);
        expect(mask(once)).toBe(once);
      }),
      RUNS,
    );
  });

  it('MASK-P4: email addresses joined by a local-part character are all masked', () => {
    fc.assert(
      fc.property(
        fc.array(email, { minLength: 2, maxLength: 4 }),
        fc.constantFrom('_', '%', '+'),
        (emails, joiner) => {
          const masked = mask(emails.join(joiner));
          for (const e of emails) expect(masked).not.toContain(e);
          expect(mask(masked)).toBe(masked);
        },
      ),
      RUNS,
    );
  });
});
