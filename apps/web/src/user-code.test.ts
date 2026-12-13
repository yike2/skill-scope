import { describe, expect, it } from 'vitest';
import { USER_CODE_ALPHABET, normaliseUserCode } from './user-code.ts';

const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

describe('normaliseUserCode', () => {
  it('CODE-01: every letter of the alphabet is accepted, and the left-out letters are refused', () => {
    expect(USER_CODE_ALPHABET).toBe(ALPHABET);
    const accepted = ['BCDF-GHJK', 'LMNP-QRST', 'VWXZ-BCDF'];
    expect([...new Set(accepted.join('').replaceAll('-', ''))].sort().join('')).toBe(ALPHABET);
    for (const code of accepted) expect(normaliseUserCode(code), code).toBe(code);
    for (const code of ['WDJB-MJHI', 'WDJB-MJHO', 'WDJB-MJHU', 'WDJB-MJHY']) {
      expect(normaliseUserCode(code), code).toBeNull();
    }
  });

  it('CODE-02: a well-formed code answers itself', () => {
    expect(normaliseUserCode('WDJB-MJHT')).toBe('WDJB-MJHT');
  });

  it.each([['wdjb-mjht'], ['WDJBMJHT'], [' wdjb mjht '], ['WD-JB-MJ-HT'], ['wdjb\tmjht']])(
    'CODE-03: case, spaces and hyphens are normalised: %j',
    (input) => {
      expect(normaliseUserCode(input)).toBe('WDJB-MJHT');
    },
  );

  it.each([
    [''],
    ['   '],
    ['--------'],
    ['ABCD-EFGH'],
    ['WDJB-MJH1'],
    ['WDJB-MJH'],
    ['WDJB-MJHTX'],
    ['WDJB_MJHT'],
    ['WDJB-MJHT<script>'],
    ['token'],
  ])('CODE-04: malformed input answers null: %j', (input) => {
    expect(normaliseUserCode(input)).toBeNull();
  });

  it.each([
    ['WDJB-MJH\u017f'], // long s, upper-cases to S
    ['WDJB-MJH\u00df'], // sharp s
    ['WDJB-MJ\u041d\u0422'], // Cyrillic En and Te
    ['\uff37DJB-MJHT'], // full-width W
    ['WDJB\u00a0MJHT'], // no-break space, matched by \s
    ['WDJB\u3000MJHT'], // ideographic space, matched by \s
  ])(
    'CODE-05: non-ASCII input answers null, even when it upper-cases into the alphabet: %j',
    (input) => {
      expect(normaliseUserCode(input)).toBeNull();
    },
  );
});
