export const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

const CODE = new RegExp(`^[${USER_CODE_ALPHABET}]{8}$`);

/** The user code in `XXXX-XXXX` form, or null when the input is malformed. */
export function normaliseUserCode(input: string): string | null {
  // ASCII only first, so letters such as ſ cannot upper-case into the alphabet.
  if ([...input].some((c) => c.charCodeAt(0) > 0x7f)) return null;
  const letters = input.toUpperCase().replace(/[\s-]/g, '');
  if (!CODE.test(letters)) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}
