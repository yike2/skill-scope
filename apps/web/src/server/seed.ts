// The seed of the test accounts on the real server, outside production (docs/tech/web.md 1.11).
// Plain Node runs it (scripts/seed.ts), so it imports no next and no other src/server module.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { Client } from 'pg';
import testAccounts from '../mock/test-accounts.json' with { type: 'json' };
import {
  MOCK_GRADING_REQUESTS,
  MOCK_REVOKED_RUNTIME,
  MOCK_RUNTIMES,
  mockUploadsOf,
  NO_SEED_EMAIL,
} from '../mock/seed-data.ts';

type TestAccount = (typeof testAccounts)[number];

const BCRYPT_COST = 12; // as register (1.2)

export const LOCAL_ONLY_REFUSAL =
  'The seed runs only against a database on this machine (localhost, 127.0.0.1 or [::1])';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// The test accounts never reach a database on another machine, whatever NODE_ENV says. A URL with
// no host or a host query parameter is refused: pg would then take the host from elsewhere.
function onThisMachine(databaseUrl: string): boolean {
  if (!URL.canParse(databaseUrl)) return false;
  const url = new URL(databaseUrl);
  return LOCAL_HOSTS.has(url.hostname) && !url.searchParams.has('host');
}

// A token hash no token matches, so a seeded Runtime stays offline.
function unusableTokenHash(): string {
  return createHash('sha256').update(randomBytes(32)).digest('hex');
}

/** Seeds one account in one transaction; true when it was added, false when it existed. */
async function seedAccount(
  client: Client,
  account: TestAccount,
  passwordHash: string,
): Promise<boolean> {
  await client.query('BEGIN');
  try {
    const users = await client.query(
      'INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, $4) ' +
        'ON CONFLICT DO NOTHING RETURNING id',
      [account.id, account.email, passwordHash, account.createdAt],
    );
    // An account that exists already is left as it is.
    const added = users.rows.length > 0;
    if (added && account.email !== NO_SEED_EMAIL) {
      const runtimeIdOf = new Map<string, string>();
      for (const runtime of MOCK_RUNTIMES) {
        const id = randomUUID();
        runtimeIdOf.set(runtime.name, id);
        await client.query(
          'INSERT INTO runtimes (id, user_id, name, token_hash, created_at, last_upload_at) ' +
            'VALUES ($1, $2, $3, $4, $5, $6)',
          [
            id,
            account.id,
            runtime.name,
            unusableTokenHash(),
            runtime.createdAt,
            runtime.lastUploadAt,
          ],
        );
      }
      // Revoked as the revoke leaves a Runtime: revoked_at set, a token hash no token matches.
      const revokedId = randomUUID();
      runtimeIdOf.set(MOCK_REVOKED_RUNTIME.name, revokedId);
      await client.query(
        'INSERT INTO runtimes ' +
          '(id, user_id, name, token_hash, created_at, last_upload_at, revoked_at) ' +
          'VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [
          revokedId,
          account.id,
          MOCK_REVOKED_RUNTIME.name,
          `revoked:${revokedId}`,
          MOCK_REVOKED_RUNTIME.createdAt,
          MOCK_REVOKED_RUNTIME.lastUploadAt,
          MOCK_REVOKED_RUNTIME.revokedAt,
        ],
      );
      // Not the open requests: the server fails them at start-up, with no daemon connected.
      for (const request of MOCK_GRADING_REQUESTS) {
        if (request.status !== 'done' && request.status !== 'failed') continue;
        await client.query(
          'INSERT INTO grading_requests ' +
            '(id, user_id, runtime_id, status, options, counts, error, created_at, finished_at) ' +
            'VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9)',
          [
            randomUUID(),
            account.id,
            runtimeIdOf.get(request.runtimeName) ?? null,
            request.status,
            JSON.stringify(request.options),
            request.counts === undefined ? null : JSON.stringify(request.counts),
            request.error ?? null,
            request.createdAt,
            request.finishedAt,
          ],
        );
      }
      for (const upload of mockUploadsOf(account.email)) {
        await client.query(
          'INSERT INTO grade_outputs (user_id, session_id, runtime_id, output, uploaded_at) ' +
            'VALUES ($1, $2, $3, $4::jsonb, $5)',
          [
            account.id,
            upload.sessionId,
            runtimeIdOf.get(upload.runtimeName) ?? null,
            JSON.stringify(upload.output),
            upload.uploadedAt,
          ],
        );
      }
    }
    await client.query('COMMIT');
    return added;
  } catch (cause) {
    await client.query('ROLLBACK');
    throw cause;
  }
}

/** Writes the mock's test accounts and their data into the database; answers the emails it added. */
export async function seed(databaseUrl: string): Promise<string[]> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The seed refuses to run with NODE_ENV=production');
  }
  if (!onThisMachine(databaseUrl)) throw new Error(LOCAL_ONLY_REFUSAL);
  // Hashed before any transaction, so no lock is held during bcrypt.
  const hashes = await Promise.all(testAccounts.map((a) => hash(a.password, BCRYPT_COST)));
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const added: string[] = [];
    for (const [i, account] of testAccounts.entries()) {
      const passwordHash = hashes[i];
      if (passwordHash === undefined) throw new Error('no password hash');
      if (await seedAccount(client, account, passwordHash)) added.push(account.email);
    }
    return added;
  } finally {
    await client.end();
  }
}
