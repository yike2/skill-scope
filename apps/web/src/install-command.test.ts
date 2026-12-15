import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  INSTALL_COMMAND,
  LATEST_RELEASE_URL,
  NODE_VERSION,
  RELEASE_PAGE_URL,
  RELEASE_TARBALL,
  RELEASE_TARBALL_URL,
} from './install-command.ts';

/** The version in `packages/cli/package.json`, read with fs (never hard-coded). */
function cliVersion(): string {
  const { version } = JSON.parse(
    readFileSync(new URL('../../../packages/cli/package.json', import.meta.url), 'utf8'),
  ) as { version: unknown };
  if (typeof version !== 'string') throw new Error('no version in packages/cli/package.json');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  return version;
}

const RELEASE_RE =
  /^npm install -g https:\/\/github\.com\/yike2\/skill-scope\/releases\/download\/v(\d+\.\d+\.\d+)\/skill-scope-(\d+\.\d+\.\d+)\.tgz$/;

/** The X.Y.Z of an install command naming one Release of this repo, else undefined. */
function releaseVersionOf(command: string): string | undefined {
  const match = RELEASE_RE.exec(command);
  if (match === null || match[1] !== match[2]) return undefined;
  return match[1];
}

/** Negative, 0 or positive as `a` is older than, the same as or newer than `b`, numerically per part. */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The install command names one Release that is not newer than the CLI version. */
function namesUsableRelease(command: string, version: string): boolean {
  const released = releaseVersionOf(command);
  return released !== undefined && compareVersions(released, version) <= 0;
}

function command(tag: string, file = tag, base = 'https://github.com/yike2/skill-scope'): string {
  return `npm install -g ${base}/releases/download/v${tag}/skill-scope-${file}.tgz`;
}

describe('INSTALL_COMMAND', () => {
  it('INSTALL-01 installs the Release tarball of one version, not newer than the CLI version', () => {
    const released = releaseVersionOf(INSTALL_COMMAND);
    expect(released, INSTALL_COMMAND).toBeDefined();
    expect(namesUsableRelease(INSTALL_COMMAND, cliVersion())).toBe(true);
  });

  it.each([
    ['0.1.0 against 0.2.0', command('0.1.0'), '0.2.0', true],
    ['0.1.0 against 0.1.0', command('0.1.0'), '0.1.0', true],
    ['0.9.0 against 0.10.0', command('0.9.0'), '0.10.0', true],
    ['0.10.0 against 0.9.0', command('0.10.0'), '0.9.0', false],
    ['0.2.0 against 0.1.0', command('0.2.0'), '0.1.0', false],
    ['1.0.0 against 0.99.99', command('1.0.0'), '0.99.99', false],
    ['tag v0.1.0 with file 0.2.0', command('0.1.0', '0.2.0'), '0.2.0', false],
    [
      'another host',
      command('0.1.0', '0.1.0', 'https://evil.example/yike2/skill-scope'),
      '0.2.0',
      false,
    ],
    ['http', command('0.1.0', '0.1.0', 'http://github.com/yike2/skill-scope'), '0.2.0', false],
    [
      'another repo',
      command('0.1.0', '0.1.0', 'https://github.com/other/skill-scope'),
      '0.2.0',
      false,
    ],
  ])('INSTALL-02 the INSTALL-01 rule on %s', (_name, given, version, usable) => {
    expect(namesUsableRelease(given, version)).toBe(usable);
  });
});

describe('LATEST_RELEASE_URL', () => {
  it('INSTALL-03 is the latest Release page of the repo', () => {
    expect(LATEST_RELEASE_URL).toBe('https://github.com/yike2/skill-scope/releases/latest');
  });

  it('INSTALL-04 the CLI update hint names the same page', () => {
    expect(LATEST_RELEASE_URL).not.toBe('');
    const args = readFileSync(
      new URL('../../../packages/cli/src/args.ts', import.meta.url),
      'utf8',
    );
    expect(args).toContain(LATEST_RELEASE_URL);
  });
});

describe('the Release parts and NODE_VERSION', () => {
  it('INSTALL-05 the tarball URL, file name and Release page are those of INSTALL_COMMAND', () => {
    const version = releaseVersionOf(INSTALL_COMMAND);
    expect(INSTALL_COMMAND).toBe(`npm install -g ${RELEASE_TARBALL_URL}`);
    expect(RELEASE_TARBALL).toBe(`skill-scope-${version}.tgz`);
    expect(RELEASE_PAGE_URL).toBe(`https://github.com/yike2/skill-scope/releases/tag/v${version}`);
  });

  it('INSTALL-06 NODE_VERSION is the engines.node range of the root package.json', () => {
    const { engines } = JSON.parse(
      readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
    ) as { engines: { node: string } };
    expect(engines.node).toBe(`>=${NODE_VERSION}`);
  });
});
