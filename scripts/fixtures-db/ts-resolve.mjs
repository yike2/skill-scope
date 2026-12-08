// Lets Node load the packages' TypeScript source directly: a relative `./x.js` import that does
// not exist falls back to `./x.ts` (the source uses NodeNext `.js` specifiers).
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith('.') && specifier.endsWith('.js')) {
      return next(specifier.slice(0, -3) + '.ts', context);
    }
    throw error;
  }
}`),
);
