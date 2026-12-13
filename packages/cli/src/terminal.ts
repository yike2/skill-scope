// The real stdin of `connect` (docs/tech/daemon.md 1.2).
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export interface TerminalInput {
  /** `process.stdin.isTTY === true`. */
  isTTY: boolean;
  /** TTY only: reads one line; `hidden` reads it without echo (readline over a muted output). */
  readLine(hidden: boolean): Promise<string>;
  /** Piped stdin: the whole input as text. */
  readAll(): Promise<string>;
}

export function terminalInput(stdin: NodeJS.ReadableStream & { isTTY?: boolean }): TerminalInput {
  return {
    isTTY: stdin.isTTY === true,
    readLine: (hidden) =>
      new Promise((resolve, reject) => {
        // Hidden: the echo goes to a stream that drops it.
        const output = hidden
          ? new Writable({ write: (_chunk, _encoding, done) => done() })
          : process.stderr;
        const rl = createInterface({ input: stdin, output, terminal: true });
        let settled = false;
        rl.once('line', (line) => {
          settled = true;
          rl.close();
          resolve(line);
        });
        rl.once('SIGINT', () => {
          settled = true;
          rl.close();
          reject(Object.assign(new Error('The prompt was interrupted'), { code: 'ABORT_ERR' }));
        });
        // EOF (Ctrl-D) before a line.
        rl.once('close', () => {
          if (!settled) resolve('');
        });
      }),
    readAll: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of stdin) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      return Buffer.concat(chunks).toString('utf8');
    },
  };
}
