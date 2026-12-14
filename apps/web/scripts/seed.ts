// Seeds the test accounts into DATABASE_URL, outside production (docs/tech/web.md 1.11).
import { LOCAL_ONLY_REFUSAL, seed } from '../src/server/seed.ts';

const PRODUCTION_REFUSAL = 'The seed refuses to run with NODE_ENV=production';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('seed: DATABASE_URL is not set');
  process.exit(1);
}
try {
  const added = await seed(databaseUrl);
  console.log(`seed: added ${added.length} test accounts`);
} catch (cause) {
  // A fixed line: a pg error message can hold the host, port or user name.
  if (
    cause instanceof Error &&
    (cause.message === PRODUCTION_REFUSAL || cause.message === LOCAL_ONLY_REFUSAL)
  ) {
    console.error(`seed: ${cause.message}`);
  } else {
    const code = (cause as { code?: unknown } | null)?.code;
    console.error(typeof code === 'string' ? `seed: failed (${code})` : 'seed: failed');
  }
  process.exit(1);
}
