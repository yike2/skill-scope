// The seed of the test accounts on the real server, outside production (docs/tech/web.md 1.11).

/** Writes the mock's test accounts and their data into the database; answers the emails it added. */
export async function seed(databaseUrl: string): Promise<string[]> {
  void databaseUrl;
  throw new Error('not implemented');
}
