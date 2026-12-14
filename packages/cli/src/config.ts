// The daemon's connection settings in ~/.skill-scope/config.json (docs/tech/daemon.md 1.3).
import {
  chmodSync,
  closeSync,
  fchmodSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface DaemonConfig {
  /** Origin of the server, from checkServerUrl. */
  server: string;
  /** The Runtime token, `ssr_` + 43 base64url characters. */
  token: string;
  /** The user's consent at connect to upload model-written text (security.md A06). Default false. */
  uploadModelText: boolean;
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** `join(os.homedir(), '.skill-scope', 'config.json')`. */
export function defaultConfigPath(): string {
  return join(homedir(), '.skill-scope', 'config.json');
}

/**
 * The URL's origin when it is `https:`, or `http:` with host `localhost`, `127.0.0.1` or `[::1]`;
 * no user name or password, path `/` only, no query and no fragment. Else `undefined`.
 */
export function checkServerUrl(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname)) return url.origin;
  return undefined;
}

/** `/^ssr_[A-Za-z0-9_-]{43}$/` (the token format of docs/tech/web.md 1.3). */
export function isRuntimeToken(text: string): boolean {
  return /^ssr_[A-Za-z0-9_-]{43}$/.test(text);
}

/**
 * mkdir folder 0700 (and chmod 0700); `openSync(path, 'w', 0o600)`, then `fchmodSync(fd, 0o600)`
 * before the token is written (an existing 0644 file is tightened first), write the JSON, close.
 * Replaces an existing file. Throws on I/O errors.
 */
export function writeConfig(path: string, config: DaemonConfig): void {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const fd = openSync(path, 'w', 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, JSON.stringify(config));
  } finally {
    closeSync(fd);
  }
}

/** `'missing'` on ENOENT, `'invalid'` when the JSON or its shape is wrong. Throws on other I/O errors. */
export function readConfig(path: string): DaemonConfig | 'missing' | 'invalid' {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'invalid';
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'invalid';
  const fields = value as Record<string, unknown>;
  const { server, token, uploadModelText } = fields;
  if (Object.keys(fields).length !== 3) return 'invalid';
  if (typeof server !== 'string' || checkServerUrl(server) !== server) return 'invalid';
  if (typeof token !== 'string' || !isRuntimeToken(token)) return 'invalid';
  if (typeof uploadModelText !== 'boolean') return 'invalid';
  return { server, token, uploadModelText };
}
