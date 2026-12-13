// The Runtime name rule of docs/tech/web.md 1.3, shared by the server and the mocks.

export const RUNTIME_NAME_RULE =
  'The name must be 1 to 100 characters after trimming, with no control or format character';

/** The trimmed name when `value` is a string that meets the Runtime name rule (web.md 1.3), otherwise null. */
export function checkRuntimeName(value: unknown): string | null {
  void value;
  throw new Error('not implemented');
}
