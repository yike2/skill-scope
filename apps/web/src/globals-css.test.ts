// The reduced-motion rule of app/globals.css (#123, web-design skill): one place turns every
// animation and transition off. Plain text checks: no CSS parser is a dependency.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const GLOBALS_CSS = fileURLToPath(new URL('../app/globals.css', import.meta.url));
const MEDIA = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g;
const SELECTOR = '*,::before,::after';
const DURATION = /^0(\.\d+)?m?s$/;
/** Each property the rule must set, and the value it must have (`!important` aside). */
const PROPERTIES: [string, (value: string) => boolean][] = [
  ['animation-duration', (value) => DURATION.test(value)],
  ['animation-iteration-count', (value) => value === '1'],
  ['transition-duration', (value) => DURATION.test(value)],
];

/** The declarations of a rule body as property → value, with `!important` removed. */
function declarationsOf(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const declaration of body.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    const value = declaration.slice(colon + 1).replace(/!important/, '');
    map.set(declaration.slice(0, colon).trim(), value.trim());
  }
  return map;
}

/** The file's text; asserts first that it exists, so a missing file fails as an assertion. */
function read(path: string): string {
  expect(existsSync(path), `${path} exists`).toBe(true);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

/** The text between the `{` that ends at `open` and its matching `}`. */
function blockBody(css: string, open: number): string {
  let depth = 1;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open, i);
  }
  return css.slice(open);
}

/**
 * Whether the CSS has exactly one `@media (prefers-reduced-motion: reduce)` block, holding a rule
 * on `*, ::before, ::after` (whitespace ignored) that sets every property of PROPERTIES to an
 * accepted value: a zero or near-zero duration (`0s`, `0.01ms`) and an iteration count of `1`.
 */
function hasReducedMotionRule(css: string): boolean {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = Array.from(text.matchAll(MEDIA));
  if (blocks.length !== 1) return false;
  const [block] = blocks;
  if (block === undefined) return false;
  const body = blockBody(text, block.index + block[0].length);
  return Array.from(body.matchAll(/([^{}]+)\{([^{}]*)\}/g)).some(([, selector, declarations]) => {
    if ((selector ?? '').replace(/\s+/g, '') !== SELECTOR) return false;
    const set = declarationsOf(declarations ?? '');
    return PROPERTIES.every(([property, accepts]) => {
      const value = set.get(property);
      return value !== undefined && accepts(value);
    });
  });
}

const RULE = [
  '*,',
  '::before,',
  '::after {',
  '  animation-duration: 0.01ms !important;',
  '  animation-iteration-count: 1 !important;',
  '  transition-duration: 0.01ms !important;',
  '}',
].join('\n');

function inBlock(inner: string): string {
  return `@media (prefers-reduced-motion: reduce) {\n${inner}\n}\n`;
}

describe('app/globals.css', () => {
  it('CSS-01 (the check): the helper refuses bad CSS and accepts the rule', () => {
    expect(hasReducedMotionRule(inBlock(RULE) + inBlock(RULE)), 'two blocks').toBe(false);
    expect(
      hasReducedMotionRule(`${RULE}\n${inBlock('.x {\n  color: red;\n}')}`),
      'the rule only outside the block',
    ).toBe(false);
    const missing = RULE.split('\n')
      .filter((line) => !line.includes('animation-iteration-count'))
      .join('\n');
    expect(hasReducedMotionRule(inBlock(missing)), 'one property missing').toBe(false);
    expect(hasReducedMotionRule(`body {\n  margin: 0;\n}\n${inBlock(RULE)}`), 'the rule').toBe(
      true,
    );
  });

  it('CSS-01: app/globals.css turns animations and transitions off under reduced motion', () => {
    expect(hasReducedMotionRule(read(GLOBALS_CSS))).toBe(true);
  });
});
