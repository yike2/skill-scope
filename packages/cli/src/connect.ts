import { defaultConfigPath, isRuntimeToken, writeConfig } from './config.ts';
import type { TerminalInput } from './terminal.ts';

const NOT_A_TOKEN =
  'skill-scope: the input is not a Runtime token; copy it from the Runtimes page\n';
const CONSENT_PROMPT =
  'Upload the model-written text of Evaluation Results (quote, reason, cause, suggestion)? ' +
  'It can hold text from your Sessions. ' +
  'This also covers results saved by earlier "skill-scope grade" runs: ' +
  'the daemon uploads every result not uploaded yet. [y/N] ';

/** Reads the token and the consent, writes the config. Returns 0 or 2. Throws on I/O errors (main turns them into exit 1). */
export async function runConnectCommand(
  server: string,
  io: { stdout: (t: string) => void; stderr: (t: string) => void; input: TerminalInput },
): Promise<number> {
  const { input } = io;
  let token: string;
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
