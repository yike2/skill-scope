import type { ConnectArgs } from './args.ts';
import { USAGE } from './args.ts';
import { authorizeInBrowser, defaultRuntimeName } from './authorize.ts';
import { defaultConfigPath, isRuntimeToken, writeConfig } from './config.ts';
import type { TerminalInput } from './terminal.ts';

export interface ConnectIo {
  stdout: (t: string) => void;
  stderr: (t: string) => void;
  input: TerminalInput;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  openBrowser: (url: string) => void;
}

const NOT_A_TOKEN =
  'skill-scope: the input is not a Runtime token; copy it from the Runtimes page\n';
const NAME_ONLY_IN_BROWSER =
  'skill-scope: --name is only for the browser authorization; leave it out with --with-token or piped stdin\n';
const CONSENT_PROMPT =
  'Upload the model-written text of Evaluation Results (quote, reason, cause, suggestion)? ' +
  'It can hold text from your Sessions. ' +
  'This also covers results saved by earlier "skill-scope grade" runs: ' +
  'the daemon uploads every result not uploaded yet. [y/N] ';

/** Returns 0, 1 or 2. Throws on I/O errors (main turns them into exit 1). */
export async function runConnectCommand(options: ConnectArgs, io: ConnectIo): Promise<number> {
  const { input } = io;
  const { server, name } = options;
  const browser = input.isTTY && !options.withToken;
  // Before any read or request; the name is never echoed.
  if (name !== undefined && !browser) {
    io.stderr(NAME_ONLY_IN_BROWSER + USAGE);
    return 2;
  }
  let token: string;
  if (browser) {
    const authorized = await authorizeInBrowser(server, name ?? defaultRuntimeName(), io);
    if ('exitCode' in authorized) return authorized.exitCode;
    token = authorized.token;
    // Before the consent prompt, so the user sees the account and can still stop (security A07).
    io.stdout(`Connected to the account ${authorized.email}.\n`);
  } else {
    if (input.isTTY) {
      io.stderr('Runtime token: ');
      token = await input.readLine(true);
      io.stderr('\n');
    } else {
      token = (await input.readAll()).split('\n')[0] ?? '';
    }
    token = token.trim();
    // The input is never echoed: it may be a token with a typo.
    if (!isRuntimeToken(token)) {
      io.stderr(NOT_A_TOKEN);
      return 2;
    }
  }

  let uploadModelText = false;
  if (input.isTTY) {
    io.stderr(CONSENT_PROMPT);
    const answer = (await input.readLine(false)).trim().toLowerCase();
    uploadModelText = answer === 'y' || answer === 'yes';
  }

  writeConfig(defaultConfigPath(), { server, token, uploadModelText });
  io.stdout(
    `Saved the connection to ${server}. Model-written text will ` +
      `${uploadModelText ? 'be uploaded' : 'not be uploaded'}.\n` +
      'Run "skill-scope daemon" to connect.\n',
  );
  return 0;
}
