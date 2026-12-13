export const RESULTS_PATH = '/results';

/** `value` when it is a same-site relative path, otherwise RESULTS_PATH. */
export function safeNext(value: unknown): string {
  void value;
  throw new Error('not implemented');
}
