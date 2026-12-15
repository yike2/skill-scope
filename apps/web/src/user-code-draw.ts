// Drawing user codes and the request timings of the browser authorization (docs/tech/web.md 1.3).
// Server-only: it needs node:crypto, so client code imports src/user-code.ts instead.
import { randomInt } from 'node:crypto';
import { USER_CODE_ALPHABET } from './user-code.ts';

export const EXPIRES_IN = 600; // seconds
export const INTERVAL = 5; // seconds

/** 8 letters of USER_CODE_ALPHABET drawn with randomInt, as XXXX-XXXX. Shared with the mock. */
export function drawUserCode(): string {
  let letters = '';
  for (let i = 0; i < 8; i++) {
    letters += USER_CODE_ALPHABET.charAt(randomInt(USER_CODE_ALPHABET.length));
  }
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}
