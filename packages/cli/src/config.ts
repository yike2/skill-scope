// The daemon's connection settings in ~/.skill-scope/config.json (docs/tech/daemon.md 1.3).

export interface DaemonConfig {
  /** Origin of the server, from checkServerUrl. */
  server: string;
  /** The Runtime token, `ssr_` + 43 base64url characters. */
  token: string;
  /** The user's consent at connect to upload model-written text (security.md A06). Default false. */
  uploadModelText: boolean;
}

/** `join(os.homedir(), '.skill-scope', 'config.json')`. */
export function defaultConfigPath(): string {
  throw new Error('not implemented');
}

/**
 * The URL's origin when it is `https:`, or `http:` with host `localhost`, `127.0.0.1` or `[::1]`;
 * no user name or password, path `/` only, no query and no fragment. Else `undefined`.
 */
export function checkServerUrl(text: string): string | undefined {
  void text;
  throw new Error('not implemented');
}

/** `/^ssr_[A-Za-z0-9_-]{43}$/` (the token format of docs/tech/web.md 1.3). */
export function isRuntimeToken(text: string): boolean {
  void text;
  throw new Error('not implemented');
}

/**
 * mkdir folder 0700 (and chmod 0700); `openSync(path, 'w', 0o600)`, then `fchmodSync(fd, 0o600)`
 * before the token is written (an existing 0644 file is tightened first), write the JSON, close.
 * Replaces an existing file. Throws on I/O errors.
 */
export function writeConfig(path: string, config: DaemonConfig): void {
  void path;
  void config;
  throw new Error('not implemented');
}

/** `'missing'` on ENOENT, `'invalid'` when the JSON or its shape is wrong. Throws on other I/O errors. */
export function readConfig(path: string): DaemonConfig | 'missing' | 'invalid' {
  void path;
  throw new Error('not implemented');
}
