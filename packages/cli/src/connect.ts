import type { TerminalInput } from './terminal.ts';

/** Reads the token and the consent, writes the config. Returns 0 or 2. Throws on I/O errors (main turns them into exit 1). */
export async function runConnectCommand(
  server: string,
  io: { stdout: (t: string) => void; stderr: (t: string) => void; input: TerminalInput },
): Promise<number> {
  void server;
  void io;
  throw new Error('not implemented');
}
