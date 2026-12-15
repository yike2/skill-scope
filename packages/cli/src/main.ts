import type { RunGradingOptions } from '@skill-scope/core';
import { openSqliteStorage } from '@skill-scope/store';

import { parseCliArgs, USAGE, VERSION } from './args.ts';
import { openInBrowser } from './authorize.ts';
import { runConnectCommand } from './connect.ts';
import { defaultSleep, runDaemonCommand } from './daemon.ts';
import { runGradeCommand } from './grade.ts';
import { runReportCommand } from './report.ts';
import { terminalInput } from './terminal.ts';
import type { TerminalInput } from './terminal.ts';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Whether stderr is a terminal; `bin.ts` passes `process.stderr.isTTY === true`. `grade` prints progress lines only then. */
  stderrIsTTY?: boolean;
  /** Tests only: replace the grading run's steps and clock; also used by the daemon's runs. */
  steps?: Pick<
    RunGradingOptions,
    'listSessions' | 'readSession' | 'gradeSession' | 'pickModel' | 'now'
  >;
  /** Tests only: the input of `connect`. Default: terminalInput(process.stdin). */
  input?: TerminalInput;
  /** Tests only: the wait between reconnects of `daemon`. Default: setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: how `connect` opens the authorization page. Default: openInBrowser. */
  openBrowser?: (url: string) => void;
  /** Tests only: the clock of `connect`'s polling. Default: Date.now. */
  now?: () => number;
  /** Tests only: how long `daemon` waits for a server ping before it reconnects. Default 70_000. */
  pingTimeoutMs?: number;
}

/** The error's string `code`, else its cause's string `code`, else `unknown`. Never the message. */
function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown';
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  if (typeof code === 'string') return code;
  if (typeof cause === 'object' && cause !== null) {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') return causeCode;
  }
  return 'unknown';
}

/**
 * Removes terminal control characters except `\n` and `\t`: other C0 (incl. ESC and `\r`), DEL
 * and C1; and the bidi controls U+061C, U+200E, U+200F, U+202A-U+202E and U+2066-U+2069. Other
 * format characters, such as ZWJ and ZWNJ, are kept.
 */
function stripControlChars(text: string): string {
  // C0 except \t and \n, DEL and C1: \x00-\x08, \x0b-\x1f, \x7f-\x9f; then the bidi controls
  return text.replace(/[^\P{Cc}\t\n]|[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '');
}

/** Runs one command and returns its exit code. Never throws. */
export async function main(args: string[], rawIo: CliIo): Promise<number> {
  const io: CliIo = {
    ...rawIo,
    stdout: (text) => rawIo.stdout(stripControlChars(text)),
    stderr: (text) => rawIo.stderr(stripControlChars(text)),
  };
  const parsed = parseCliArgs(args);
  if (parsed.kind === 'help') {
    io.stdout(USAGE);
    return 0;
  }
  if (parsed.kind === 'version') {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (parsed.kind === 'usage_error') {
    io.stderr(`skill-scope: ${parsed.problem}\n${USAGE}`);
    return 2;
  }

  try {
    if (parsed.kind === 'connect') {
      return await runConnectCommand(parsed.options, {
        stdout: io.stdout,
        stderr: io.stderr,
        input: io.input ?? terminalInput(process.stdin),
        sleep: io.sleep ?? defaultSleep,
        now: io.now ?? Date.now,
        openBrowser: io.openBrowser ?? openInBrowser,
      });
    }
    if (parsed.kind === 'daemon') return await runDaemonCommand(io);
    const storage = openSqliteStorage(parsed.options.db);
    try {
      return parsed.kind === 'grade'
        ? await runGradeCommand(parsed.options, storage, io)
        : await runReportCommand(storage, io);
    } finally {
      storage.close();
    }
  } catch (error) {
    if (errorCode(error) === 'NO_DEFAULT_MODEL') {
      io.stderr(
        'skill-scope: neither haiku nor sonnet is available to your Claude Code; choose a model with --model\n',
      );
      return 1;
    }
    io.stderr(`skill-scope: ${parsed.kind} failed (${errorCode(error)})\n`);
    return 1;
  }
}
