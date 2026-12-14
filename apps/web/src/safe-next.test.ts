import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next.ts';

// Refused values are compared with the literal '/results', not RESULTS_PATH, so a wrong constant
// cannot hide a wrong answer.
const RESULTS = '/results';

describe('safeNext: accepted', () => {
  it.each([
    ['/results'],
    ['/results#top'],
    ['/authorize?code=WDJB-MJHT'],
    ['/skills/example-plugin%3Agrilling'],
    ['/rule-files?path=%2Fhome%2Fuser%2FCLAUDE.md'],
  ])('NEXT-01: a same-site path is answered as is: %s', (value) => {
    expect(safeNext(value)).toBe(value);
  });

  it.each([
    ['/a/../results', '/results'],
    ['/./results', '/results'],
  ])(
    'NEXT-02: a path with dot segments that stays on the site answers its resolved form: %s',
    (value, resolved) => {
      expect(safeNext(value)).toBe(resolved);
    },
  );

  it('NEXT-03: a percent-encoded slash pair stays a same-site path', () => {
    expect(safeNext('/%2F%2Fevil.example')).toBe('/%2F%2Fevil.example');
  });
});

describe('safeNext: refused, answers /results', () => {
  it.each([[undefined], [null], [42], [['/a', '/b']]])(
    'NEXT-04: a value that is not a string: %j',
    (value) => {
      expect(safeNext(value)).toBe(RESULTS);
    },
  );

  it.each([[''], ['results'], ['.'], ['./results']])(
    'NEXT-05: an empty or relative value: %j',
    (value) => {
      expect(safeNext(value)).toBe(RESULTS);
    },
  );

  it.each([['//evil.example'], ['//evil.example/path']])(
    'NEXT-06: a protocol-relative value: %j',
    (value) => {
      expect(safeNext(value)).toBe(RESULTS);
    },
  );

  it.each([['/\\evil.example'], ['\\\\evil.example'], ['/a\\b']])(
    'NEXT-07: a value with a backslash: %j',
    (value) => {
      expect(safeNext(value)).toBe(RESULTS);
    },
  );

  it.each([['https://evil.example'], ['http://localhost/results'], ['javascript:alert(1)']])(
    'NEXT-08: an absolute URL or another scheme: %j',
    (value) => {
      expect(safeNext(value)).toBe(RESULTS);
    },
  );

  it.each([
    ['/\t/evil.example'],
    ['/\n/evil.example'],
    ['/\r/evil.example'],
    [' /results'],
    ['/res ults'],
    ['/results\u0000'],
    ['/results\u007f'],
  ])('NEXT-09: a value with a control character or a space: %j', (value) => {
    expect(safeNext(value)).toBe(RESULTS);
  });

  it.each([
    ['/..//evil.example'],
    ['/.//evil.example'],
    ['/a/..//evil.example'],
    ['/%2e%2e//evil.example'],
  ])('NEXT-10: a dot-segment value that resolves to a protocol-relative path: %j', (value) => {
    expect(safeNext(value)).toBe(RESULTS);
  });
});
