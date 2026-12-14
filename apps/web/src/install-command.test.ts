import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INSTALL_COMMAND } from './install-command.ts';

/** The version in `packages/cli/package.json`, read with fs (never hard-coded). */
function cliVersion(): string {
  const { version } = JSON.parse(
    readFileSync(new URL('../../../packages/cli/package.json', import.meta.url), 'utf8'),
  ) as { version: unknown };
  if (typeof version !== 'string') throw new Error('no version in packages/cli/package.json');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  return version;
}

describe('INSTALL_COMMAND', () => {
  it('INSTALL-01 installs the Release tarball of the CLI version, which is 0.1.0', () => {
    const v = cliVersion();
    expect(INSTALL_COMMAND).toBe(
      `npm install -g https://github.com/yike2/skill-scope/releases/download/v${v}/skill-scope-${v}.tgz`,
    );
    expect(v).toBe('0.1.0');
  });
});
