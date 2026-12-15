// The browser authorization of `skill-scope connect` (docs/tech/daemon.md 1.2). Stub: #84.
import os from 'node:os';

export const FALLBACK_RUNTIME_NAME = 'skill-scope machine';

/** os.hostname() made to fit the Runtime name rule: \p{Cc} and \p{Cf} removed, trimmed, cut to
 *  100 UTF-16 units and trimmed again; FALLBACK_RUNTIME_NAME when nothing is left. */
export function defaultRuntimeName(hostname: string = os.hostname()): string {
  void hostname;
  throw new Error('not implemented');
}

/** `new URL(url).href` when `url` parses, its origin is `server` and its path is `/authorize`;
 *  else undefined. Only this normalised href is ever opened. */
export function authorizePageHref(url: string, server: string): string | undefined {
  void url;
  void server;
  throw new Error('not implemented');
}

/** Opens `url` in the browser without a shell (`open` on darwin, `xdg-open` on linux with a
 *  graphical session); does nothing on other platforms. Never throws. */
export function openInBrowser(url: string): void {
  void url;
  throw new Error('not implemented');
}

export interface AuthorizeIo {
  stdout: (t: string) => void;
  stderr: (t: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  openBrowser: (url: string) => void;
}

/** The browser flow: create, print, open, poll. The token and email, or the exit code (after
 *  printing the fixed message). Never prints the token or the device code. */
export function authorizeInBrowser(
  server: string,
  name: string,
  io: AuthorizeIo,
): Promise<{ token: string; email: string } | { exitCode: 1 | 2 }> {
  void server;
  void name;
  void io;
  throw new Error('not implemented');
}
