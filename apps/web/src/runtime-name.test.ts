import { describe, expect, it } from 'vitest';
import { checkRuntimeName } from './runtime-name.ts';

const HUNDRED = 'a'.repeat(100);
const HUNDRED_ONE = 'a'.repeat(101);

describe('checkRuntimeName', () => {
  it.each([
    ['a plain name', 'work-laptop', 'work-laptop'],
    ['surrounding spaces', '  work-laptop  ', 'work-laptop'],
    ['one character', 'a', 'a'],
    ['100 characters', HUNDRED, HUNDRED],
    ['100 characters inside spaces', `  ${HUNDRED}  `, HUNDRED],
    ['an inner space', 'work laptop', 'work laptop'],
    ['non-ASCII letters', 'Büro-Rechner', 'Büro-Rechner'],
    ['HTML, kept as it is', '<b>x</b>', '<b>x</b>'],
    ['a trailing newline, trimmed before the character check', 'work-laptop\n', 'work-laptop'],
  ])('NAME-01: an accepted name is answered trimmed: %s', (_what, value, expected) => {
    expect(checkRuntimeName(value)).toBe(expected);
  });

  it.each([
    ['a number', 42],
    ['null', null],
    ['undefined', undefined],
    ['a boolean', true],
    ['an array', ['work-laptop']],
    ['an object', { name: 'work-laptop' }],
  ])('NAME-02: a non-string answers null: %s', (_what, value) => {
    expect(checkRuntimeName(value)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['only spaces', '   '],
    ['only a tab and a newline', '\t\n'],
    ['101 characters', HUNDRED_ONE],
    ['101 characters inside spaces', ` ${HUNDRED_ONE} `],
  ])('NAME-03: an empty or too long name answers null: %s', (_what, value) => {
    expect(checkRuntimeName(value)).toBeNull();
  });

  it.each([
    ['NUL', 'a\u0000b'],
    ['a tab', 'work\tlaptop'],
    ['a newline', 'work\nlaptop'],
    ['ESC', 'made-up\u001b[31m'],
    ['DEL', 'made-up\u007f'],
    ['NEL', 'a\u0085b'],
  ])('NAME-04: a control character inside answers null: %s', (_what, value) => {
    expect(checkRuntimeName(value)).toBeNull();
  });

  it.each([
    ['a left-to-right mark', 'made-up\u200eruntime'],
    ['a right-to-left override', 'made-up\u202eruntime'],
    ['a BOM inside', 'work\ufefflaptop'],
    ['a soft hyphen', 'work\u00adlaptop'],
  ])('NAME-05: a format character inside answers null: %s', (_what, value) => {
    expect(checkRuntimeName(value)).toBeNull();
  });
});
