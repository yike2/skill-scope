export const RESULTS_PATH = '/results';

const BASE = 'http://n.invalid';

function isRefusedCharacter(c: string): boolean {
  const code = c.charCodeAt(0);
  return c === '\\' || code <= 0x20 || code === 0x7f;
}

/** `value` when it is a same-site relative path, otherwise RESULTS_PATH. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string') return RESULTS_PATH;
  // One leading slash; no backslash, control character or space anywhere (the URL parser drops
  // tab and newline, and browsers read `/\` like `//`).
  if (!value.startsWith('/') || value.startsWith('//')) return RESULTS_PATH;
  if ([...value].some(isRefusedCharacter)) return RESULTS_PATH;
  // Dot segments can still resolve to `//host`, so check the resolved path and answer that.
  const url = new URL(value, BASE);
  if (url.origin !== BASE || url.pathname.startsWith('//')) return RESULTS_PATH;
  return url.pathname + url.search + url.hash;
}
