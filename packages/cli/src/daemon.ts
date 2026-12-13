import type { CliIo } from './main.ts';

/** Reads the config, connects and serves `grade` messages until the server stops it. Returns 1 when it stops. */
export async function runDaemonCommand(io: CliIo): Promise<number> {
  void io;
  throw new Error('not implemented');
}
