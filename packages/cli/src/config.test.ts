import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  checkServerUrl,
  defaultConfigPath,
  isRuntimeToken,
  readConfig,
  writeConfig,
} from './config.ts';
import type { DaemonConfig } from './config.ts';
import { OTHER_TOKEN, TOKEN } from './daemon-test-helpers.ts';

const roots: string[] = [];
let home: string;
let dir: string;

beforeEach(async () => {
  home = await tempRoot();
  dir = await tempRoot();
  vi.stubEnv('HOME', home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cli-config-'));
  roots.push(path);
  return path;
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

const CONFIG: DaemonConfig = {
  server: 'https://scope.example.com',
  token: TOKEN,
  uploadModelText: false,
};

// [given, origin]: the accepted URLs of ARGS-34.
const ACCEPTED: [string, string][] = [
  ['https://scope.example.com', 'https://scope.example.com'],
  ['https://scope.example.com/', 'https://scope.example.com'],
  ['https://Scope.Example.com:8443', 'https://scope.example.com:8443'],
  ['http://localhost', 'http://localhost'],
  ['http://localhost:3000', 'http://localhost:3000'],
  ['http://127.0.0.1', 'http://127.0.0.1'],
  ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
  ['http://[::1]', 'http://[::1]'],
  ['http://[::1]:3000', 'http://[::1]:3000'],
];

describe('checkServerUrl', () => {
  it.each(ACCEPTED)('CFG-01 %s gives its origin', (given, origin) => {
    expect(checkServerUrl(given)).toBe(origin);
  });

  it.each([
    'http://example.com',
    'http://localhost.example.com',
    'http://127.0.0.2',
    'http://0.0.0.0:3000',
    'ftp://example.com',
    'ws://localhost:3000',
    'wss://example.com',
    'https://example.com/api',
    'https://example.com/?x=1',
    'https://example.com/#f',
    'https://u:p@example.com',
    'https://u@example.com',
    'http://u@localhost:3000',
    'example.com',
    '',
    'not a url',
  ])('CFG-02 %j is refused', (given) => {
    expect(checkServerUrl(given)).toBeUndefined();
  });
});

describe('isRuntimeToken', () => {
  it('CFG-03 ssr_ and exactly 43 base64url characters, with - and _', () => {
    expect(TOKEN).toHaveLength(47);
    expect(isRuntimeToken(TOKEN)).toBe(true);
    expect(isRuntimeToken(OTHER_TOKEN)).toBe(true);
    expect(isRuntimeToken('ssr_' + '0123456789'.repeat(4) + 'a-_')).toBe(true);
  });

  it.each([
    ['42 characters', 'ssr_' + 'a'.repeat(42)],
    ['44 characters', 'ssr_' + 'a'.repeat(44)],
    ['prefix ssx_', 'ssx_' + 'a'.repeat(43)],
    ['prefix SSR_', 'SSR_' + 'a'.repeat(43)],
    ['no prefix', 'a'.repeat(47)],
    ['a +', 'ssr_' + 'a'.repeat(42) + '+'],
    ['a /', 'ssr_' + 'a'.repeat(21) + '/' + 'a'.repeat(21)],
    ['a =', 'ssr_' + 'a'.repeat(42) + '='],
    ['a leading space', ' ' + TOKEN],
    ['a trailing space', TOKEN + ' '],
    ['a trailing newline', TOKEN + '\n'],
    ['an embedded CRLF', 'ssr_' + 'a'.repeat(20) + '\r\n' + 'a'.repeat(21)],
    ['empty', ''],
  ])('CFG-04 refuses %s', (_name, text) => {
    expect(isRuntimeToken(text)).toBe(false);
  });
});

describe('defaultConfigPath', () => {
  it('CFG-05 is config.json in .skill-scope under the stubbed HOME', () => {
    expect(defaultConfigPath()).toBe(join(home, '.skill-scope', 'config.json'));
  });
});

describe('writeConfig and readConfig', () => {
  it('CFG-06 a missing nested folder is created 0700 and the file 0600, holding exactly the three keys', () => {
    const folder = join(dir, 'a', 'b');
    const path = join(folder, 'config.json');

    writeConfig(path, CONFIG);

    expect(mode(folder)).toBe(0o700);
    expect(mode(path)).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toStrictEqual(CONFIG);
  });

  it('CFG-07 an existing folder with mode 0755 is 0700 afterwards', () => {
    const folder = join(dir, 'existing');
    mkdirSync(folder);
    chmodSync(folder, 0o755);

    writeConfig(join(folder, 'config.json'), CONFIG);

    expect(mode(folder)).toBe(0o700);
  });

  it('CFG-08 an existing 0644 file with longer content is replaced: 0600 and only the new JSON', () => {
    const path = join(dir, 'config.json');
    writeFileSync(path, 'x'.repeat(4096));
    chmodSync(path, 0o644);

    writeConfig(path, CONFIG);

    expect(mode(path)).toBe(0o600);
    const content = readFileSync(path, 'utf8');
    expect(content).not.toContain('x'.repeat(10));
    expect(JSON.parse(content)).toStrictEqual(CONFIG);
  });

  it.each([true, false])(
    'CFG-09 readConfig gives back what writeConfig wrote (uploadModelText %s)',
    (consent) => {
      const path = join(dir, 'config.json');
      const config = { ...CONFIG, uploadModelText: consent };

      writeConfig(path, config);

      expect(readConfig(path)).toStrictEqual(config);
    },
  );

  it('CFG-10 a missing file, also in a missing folder, is missing', () => {
    expect(readConfig(join(dir, 'config.json'))).toBe('missing');
    expect(readConfig(join(dir, 'no-folder', 'config.json'))).toBe('missing');
  });

  const valid = { server: 'https://scope.example.com', token: TOKEN, uploadModelText: true };
  it.each([
    ['not JSON', '{not json'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a string', '"x"'],
    ['no server', JSON.stringify({ token: TOKEN, uploadModelText: true })],
    ['no token', JSON.stringify({ server: valid.server, uploadModelText: true })],
    ['no uploadModelText', JSON.stringify({ server: valid.server, token: TOKEN })],
    ['an extra key', JSON.stringify({ ...valid, extra: 1 })],
    ['server http://example.com', JSON.stringify({ ...valid, server: 'http://example.com' })],
    ['server with a path', JSON.stringify({ ...valid, server: 'https://example.com/api' })],
    ['server a number', JSON.stringify({ ...valid, server: 1 })],
    ['a malformed token', JSON.stringify({ ...valid, token: 'ssr_short' })],
    ['a token with a trailing newline', JSON.stringify({ ...valid, token: TOKEN + '\n' })],
    ['uploadModelText "true"', JSON.stringify({ ...valid, uploadModelText: 'true' })],
    ['uploadModelText 1', JSON.stringify({ ...valid, uploadModelText: 1 })],
  ])('CFG-11 %s is invalid and does not throw', (_name, content) => {
    const path = join(dir, 'config.json');
    writeFileSync(path, content);

    let result: unknown;
    expect(() => {
      result = readConfig(path);
    }).not.toThrow();
    expect(result).toBe('invalid');
  });

  it('CFG-12 readConfig throws on another I/O error (a directory)', () => {
    const path = join(dir, 'config.json');
    mkdirSync(path);

    expect(thrownBy(() => readConfig(path))).toMatchObject({ code: 'EISDIR' });
  });

  it('CFG-13 writeConfig throws when the parent folder path is a regular file', () => {
    const parent = join(dir, 'file');
    writeFileSync(parent, 'a file');

    const error = thrownBy(() => writeConfig(join(parent, 'config.json'), CONFIG));

    expect(error).toMatchObject({ code: expect.stringMatching(/^E[A-Z]+$/) });
    expect(readFileSync(parent, 'utf8')).toBe('a file');
    expect(existsSync(join(parent, 'config.json'))).toBe(false);
  });
});
