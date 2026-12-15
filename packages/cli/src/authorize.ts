// The browser authorization of `skill-scope connect` (docs/tech/daemon.md 1.2).
import { spawn } from 'node:child_process';
import os from 'node:os';

import { isRuntimeToken } from './config.ts';

export const FALLBACK_RUNTIME_NAME = 'skill-scope machine';

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu;
const DEVICE_CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const USER_CODE_RE = /^[A-Z]{4}-[A-Z]{4}$/;
const TIMEOUT_MS = 10_000;

const UNREACHABLE = 'skill-scope: could not reach the server\n';
const NAME_REFUSED =
  'skill-scope: the server refused the Runtime name; give one of 1 to 100 characters with --name\n';
const UNEXPECTED = 'skill-scope: unexpected answer from the server\n';
const DENIED = 'skill-scope: the request was denied on the web page; nothing was saved\n';

/** os.hostname() made to fit the Runtime name rule: \p{Cc} and \p{Cf} removed, trimmed, cut to
 *  100 UTF-16 units and trimmed again; FALLBACK_RUNTIME_NAME when nothing is left. */
export function defaultRuntimeName(hostname: string = os.hostname()): string {
  const name = hostname.replace(CONTROL_OR_FORMAT, '').trim().slice(0, 100).trim();
  return name === '' ? FALLBACK_RUNTIME_NAME : name;
}

/** `new URL(url).href` when `url` parses, its origin is `server` and its path is `/authorize`;
 *  else undefined. Only this normalised href is ever opened: the WHATWG parser strips leading and
 *  trailing C0 controls and spaces and tab, CR and LF anywhere, so the raw string can differ from
 *  what was checked. */
export function authorizePageHref(url: string, server: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  return parsed.origin === server && parsed.pathname === '/authorize' ? parsed.href : undefined;
}

/** Opens `url` in the browser without a shell (`open` on darwin, `xdg-open` on linux with a
 *  graphical session); does nothing on other platforms. Never throws. */
export function openInBrowser(url: string): void {
  let command: string;
  if (process.platform === 'darwin') command = 'open';
  else if (process.platform === 'linux' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    command = 'xdg-open';
  } else return;
  try {
    const child = spawn(command, [url], { stdio: 'ignore' });
    // A missing command is reported as an 'error' event; the printed URL and code are enough.
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening is best effort.
  }
}

export interface AuthorizeIo {
  stdout: (t: string) => void;
  stderr: (t: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  openBrowser: (url: string) => void;
}

function post(server: string, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, server), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** The JSON body as an object, or undefined when it is not one. */
async function jsonObject(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = JSON.parse(await response.text());
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

// An email the CLI may print: non-empty, with no control or format character (the Runtime name's
// rule), so an attacker-chosen one cannot forge lines (docs/dev/security.md A07).
function isPrintableEmail(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function again(server: string): string {
  return `run "skill-scope connect --server ${server}" again\n`;
}

function unexpectedHttp(status: number): string {
  return `skill-scope: unexpected answer from the server (HTTP ${status})\n`;
}

/** The browser flow: create, print, open, poll. The token and email, or the exit code (after
 *  printing the fixed message). Never prints the token or the device code. Never throws for an
 *  answer of the server; the write of the config is the caller's. */
export async function authorizeInBrowser(
  server: string,
  name: string,
  io: AuthorizeIo,
): Promise<{ token: string; email: string } | { exitCode: 1 | 2 }> {
  let response: Response;
  try {
    response = await post(server, '/api/authorizations', { name });
  } catch {
    io.stderr(UNREACHABLE);
    return { exitCode: 1 };
  }
  if (response.status !== 201) {
    await response.body?.cancel().catch(() => {});
    // The name is not echoed, nor the server's message.
    io.stderr(response.status === 400 ? NAME_REFUSED : unexpectedHttp(response.status));
    return { exitCode: response.status === 400 ? 2 : 1 };
  }
  const created = await jsonObject(response);
  if (
    created === undefined ||
    typeof created.deviceCode !== 'string' ||
    !DEVICE_CODE_RE.test(created.deviceCode) ||
    typeof created.userCode !== 'string' ||
    !USER_CODE_RE.test(created.userCode) ||
    typeof created.verificationUri !== 'string' ||
    typeof created.verificationUriComplete !== 'string' ||
    // Bounded, so a hostile server cannot make a hot loop or an endless wait.
    !isIntegerIn(created.interval, 1, 60) ||
    !isIntegerIn(created.expiresIn, 1, 3600)
  ) {
    io.stderr(UNEXPECTED);
    return { exitCode: 1 };
  }
  const { deviceCode, userCode, verificationUri, interval, expiresIn } = created;

  io.stderr(
    `To connect this machine, open ${verificationUri} and enter the code ${userCode}.\n` +
      'Authorize only if the page shows this same code.\n' +
      'Waiting for authorization...\n',
  );
  const href = authorizePageHref(created.verificationUriComplete, server);
  if (href !== undefined) io.openBrowser(href);

  const deadline = io.now() + expiresIn * 1000;
  for (;;) {
    await io.sleep(interval * 1000);
    // No poll at or after the deadline: it could only answer expired.
    if (io.now() >= deadline) break;
    let answer: Response;
    try {
      answer = await post(server, '/api/authorizations/token', { deviceCode });
    } catch {
      continue; // a network error, a timeout or a redirect: try again next round
    }
    if (answer.status !== 200) {
      await answer.body?.cancel().catch(() => {});
      if (answer.status >= 500) continue;
      io.stderr(unexpectedHttp(answer.status));
      return { exitCode: 1 };
    }
    const poll = await jsonObject(answer);
    if (poll?.status === 'pending') continue;
    if (poll?.status === 'denied') {
      io.stderr(DENIED);
      return { exitCode: 1 };
    }
    if (poll?.status === 'expired') break;
    if (poll?.status === 'used') {
      io.stderr(`skill-scope: the token of this request was already collected; ${again(server)}`);
      return { exitCode: 1 };
    }
    if (
      poll?.status === 'authorized' &&
      typeof poll.token === 'string' &&
      isRuntimeToken(poll.token) &&
      isPrintableEmail(poll.email)
    ) {
      return { token: poll.token, email: poll.email };
    }
    io.stderr(UNEXPECTED);
    return { exitCode: 1 };
  }
  io.stderr(`skill-scope: the request expired; ${again(server)}`);
  return { exitCode: 1 };
}
