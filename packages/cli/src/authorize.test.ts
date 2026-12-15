import { EventEmitter } from 'node:events';
import type * as NodeChildProcess from 'node:child_process';
import type * as NodeOs from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import {
  authorizePageHref,
  defaultRuntimeName,
  FALLBACK_RUNTIME_NAME,
  openInBrowser,
} from './authorize.ts';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeChildProcess>();
  const { spawn } = mocks;
  // Also on default, so an implementation that default-imports node:child_process gets it too.
  return { ...actual, spawn, default: { ...actual, spawn } };
});

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>();
  const hostname = (): string => 'mocked-host';
  return { ...actual, hostname, default: { ...actual, hostname } };
});

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const URL_TO_OPEN = 'https://scope.example.com/authorize?code=WDJB-MJHT';

/** A fake child process: an EventEmitter with a spied unref. */
interface FakeChild extends EventEmitter {
  unref: Mock;
}

function fakeChild(): FakeChild {
  return Object.assign(new EventEmitter(), { unref: vi.fn() });
}

const PLATFORM = Object.getOwnPropertyDescriptor(process, 'platform');

function onPlatform(platform: string): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

let child: FakeChild;

beforeEach(() => {
  child = fakeChild();
  mocks.spawn.mockReset();
  mocks.spawn.mockReturnValue(child);
  vi.stubEnv('DISPLAY', undefined);
  vi.stubEnv('WAYLAND_DISPLAY', undefined);
});

afterEach(() => {
  if (PLATFORM !== undefined) Object.defineProperty(process, 'platform', PLATFORM);
  vi.unstubAllEnvs();
});

/** The one spawn call, checked to have no shell option, an argument array of [url] and unref. */
function expectSpawned(command: string, url: string): void {
  expect(mocks.spawn).toHaveBeenCalledTimes(1);
  expect(mocks.spawn).toHaveBeenCalledWith(command, [url], { stdio: 'ignore' });
  const options = mocks.spawn.mock.calls[0]?.[2] as Record<string, unknown>;
  expect(Object.keys(options)).not.toContain('shell');
  expect(child.unref).toHaveBeenCalled();
}

describe('defaultRuntimeName', () => {
  it('BRW-01 a plain host name is kept, trimmed', () => {
    expect(defaultRuntimeName('dev-box')).toBe('dev-box');
    expect(defaultRuntimeName('  dev-box  ')).toBe('dev-box');
  });

  it.each([
    ['dev\u0007box', 'devbox'],
    ['dev\u001b[31mbox', 'dev[31mbox'],
    ['a\u0085b', 'ab'],
    ['\u202edev', 'dev'],
    ['a\u200bb', 'ab'],
  ])('BRW-02 control and format characters are removed: %j', (hostname, name) => {
    expect(defaultRuntimeName(hostname)).toBe(name);
  });

  it('BRW-03 a long name is cut to 100, then trimmed', () => {
    expect(defaultRuntimeName('h'.repeat(150))).toBe('h'.repeat(100));
    expect(defaultRuntimeName('a'.repeat(99) + '  bbb')).toBe('a'.repeat(99));
  });

  it.each(['', '   ', '\u0007\u202e', ' \u200b '])(
    'BRW-04 nothing left gives the fallback name: %j',
    (hostname) => {
      expect(FALLBACK_RUNTIME_NAME).toBe('skill-scope machine');
      expect(defaultRuntimeName(hostname)).toBe(FALLBACK_RUNTIME_NAME);
    },
  );

  it('BRW-05 every result meets the Runtime name rule', () => {
    const hostnames = [
      'dev-box',
      '  dev-box  ',
      'dev\u0007box',
      'dev\u001b[31mbox',
      'a\u0085b',
      '\u202edev',
      'a\u200bb',
      'h'.repeat(150),
      'a'.repeat(99) + '  bbb',
      '',
      '   ',
      '\u0007\u202e',
      ' \u200b ',
    ];
    for (const hostname of hostnames) {
      const name = defaultRuntimeName(hostname);
      expect(name.trim(), JSON.stringify(hostname)).toBe(name);
      expect(name.length, JSON.stringify(hostname)).toBeGreaterThanOrEqual(1);
      expect(name.length, JSON.stringify(hostname)).toBeLessThanOrEqual(100);
      expect(CONTROL_OR_FORMAT.test(name), JSON.stringify(hostname)).toBe(false);
    }
  });

  it('BRW-06 with no argument it uses os.hostname()', () => {
    expect(defaultRuntimeName()).toBe('mocked-host');
  });
});

describe('authorizePageHref', () => {
  it.each([
    ['http://127.0.0.1:3000/authorize?code=WDJB-MJHT', 'http://127.0.0.1:3000'],
    ['http://127.0.0.1:3000/authorize', 'http://127.0.0.1:3000'],
    ['https://scope.example.com/authorize?code=WDJB-MJHT', 'https://scope.example.com'],
    ['https://scope.example.com/authorize', 'https://scope.example.com'],
  ])('BRW-07 %s on %s is accepted as it is', (url, server) => {
    expect(authorizePageHref(url, server)).toBe(url);
  });

  it.each([
    ['https://Scope.Example.com/authorize', 'https://scope.example.com/authorize'],
    ['https://scope.example.com:443/authorize', 'https://scope.example.com/authorize'],
    ['https://scope.example.com/x/../authorize', 'https://scope.example.com/authorize'],
  ])('BRW-07 %s is accepted as its normalised href', (url, href) => {
    expect(authorizePageHref(url, 'https://scope.example.com')).toBe(href);
  });

  it('BRW-08 a leading space, a tab and a newline are removed by the URL parser', () => {
    const href = authorizePageHref(
      ' https://scope.example.com/auth\torize?code=WDJB\n-MJHT',
      'https://scope.example.com',
    );
    expect(href).toBe('https://scope.example.com/authorize?code=WDJB-MJHT');
    expect(href).not.toMatch(/[ \t\n]/);
  });

  it.each([
    'https://evil.example/authorize',
    'http://scope.example.com/authorize',
    'https://scope.example.com:8443/authorize',
    'https://scope.example.com@evil.example/authorize',
    'https://scope.example.com.evil.example/authorize',
  ])('BRW-09 another origin is refused: %s', (url) => {
    expect(authorizePageHref(url, 'https://scope.example.com')).toBeUndefined();
  });

  it.each(['/', '/login', '/authorize/', '/authorize/x', '/AUTHORIZE', '/%61uthorize'])(
    'BRW-10 another path is refused: %s',
    (path) => {
      expect(
        authorizePageHref(`https://scope.example.com${path}`, 'https://scope.example.com'),
      ).toBeUndefined();
    },
  );

  it.each(['javascript:alert(1)', 'file:///authorize', 'data:text/html,x', 'not a url', ''])(
    'BRW-11 not an http(s) URL on the server is refused: %j',
    (url) => {
      expect(authorizePageHref(url, 'https://scope.example.com')).toBeUndefined();
    },
  );
});

describe('openInBrowser', () => {
  it('BRW-12 on darwin it spawns open with the URL as the one argument, no shell, and unrefs', () => {
    onPlatform('darwin');
    const url = 'https://scope.example.com/authorize?code=WDJB-MJHT;echo pwned &x= y';

    expect(openInBrowser(url)).toBeUndefined();

    expectSpawned('open', url);
    expect(mocks.spawn.mock.calls[0]?.[1]).toEqual([url]);
  });

  it.each([
    ['DISPLAY', ':0'],
    ['WAYLAND_DISPLAY', 'wayland-0'],
  ])('BRW-13 on linux with %s set it spawns xdg-open', (variable, value) => {
    onPlatform('linux');
    vi.stubEnv(variable, value);

    openInBrowser(URL_TO_OPEN);

    expectSpawned('xdg-open', URL_TO_OPEN);
  });

  it.each([
    ['neither set', undefined],
    ['DISPLAY empty', ''],
  ])('BRW-14 on linux with no graphical session (%s) nothing is spawned', (_what, display) => {
    onPlatform('linux');
    vi.stubEnv('DISPLAY', display);

    expect(() => openInBrowser(URL_TO_OPEN)).not.toThrow();

    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each(['win32', 'freebsd'])('BRW-15 on %s nothing is spawned', (platform) => {
    onPlatform(platform);
    vi.stubEnv('DISPLAY', ':0');

    expect(() => openInBrowser(URL_TO_OPEN)).not.toThrow();

    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('BRW-16 an error of the child or of spawn itself is never thrown', () => {
    onPlatform('darwin');
    openInBrowser(URL_TO_OPEN);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    const enoent = Object.assign(new Error('spawn open ENOENT'), { code: 'ENOENT' });
    expect(() => child.emit('error', enoent)).not.toThrow();

    mocks.spawn.mockImplementationOnce(() => {
      throw enoent;
    });
    expect(() => openInBrowser(URL_TO_OPEN)).not.toThrow();
  });
});
