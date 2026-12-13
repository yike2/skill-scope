// The real stdin of `connect` (docs/tech/daemon.md 1.2).

export interface TerminalInput {
  /** `process.stdin.isTTY === true`. */
  isTTY: boolean;
  /** TTY only: reads one line; `hidden` reads it without echo (readline over a muted output). */
  readLine(hidden: boolean): Promise<string>;
  /** Piped stdin: the whole input as text. */
  readAll(): Promise<string>;
}

export function terminalInput(stdin: NodeJS.ReadableStream & { isTTY?: boolean }): TerminalInput {
  void stdin;
  throw new Error('not implemented');
}
