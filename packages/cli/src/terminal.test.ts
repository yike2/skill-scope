import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TOKEN } from './daemon-test-helpers.ts';
import { main } from './main.ts';
import { terminalInput } from './terminal.ts';

const roots: string[] = [];
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cli-terminal-'));
  roots.push(home);
  vi.stubEnv('HOME', home);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** A PassThrough stdin; `isTTY` is set only when given. */
function stdin(isTTY?: boolean): PassThrough & { isTTY?: boolean } {
  const stream = new PassThrough() as PassThrough & { isTTY?: boolean };
  if (isTTY !== undefined) stream.isTTY = isTTY;
  return stream;
}

describe('terminalInput', () => {
  it('TERM-01 isTTY follows the stream', () => {
    expect(terminalInput(stdin(true)).isTTY).toBe(true);
    expect(terminalInput(stdin(false)).isTTY).toBe(false);
    expect(terminalInput(stdin()).isTTY).toBe(false);
  });

  it('TERM-02 piped: readAll returns the whole input written in chunks', async () => {
    const stream = stdin();
    const input = terminalInput(stream);

    const all = input.readAll();
    stream.write(`${TOKEN.slice(0, 10)}`);
    stream.write(`${TOKEN.slice(10)}\nsec`);
    stream.end('ond\n');

    await expect(all).resolves.toBe(`${TOKEN}\nsecond\n`);
  });

  it('TERM-03 piped: an input that ends with no data reads as empty', async () => {
    const stream = stdin();
    const input = terminalInput(stream);

    const all = input.readAll();
    stream.end();

    await expect(all).resolves.toBe('');
  });

  it('TERM-04 TTY: readLine(false) resolves one line without its newline', async () => {
    const stream = stdin(true);
    const input = terminalInput(stream);

    const line = input.readLine(false);
    stream.write('yes\n');

    await expect(line).resolves.toBe('yes');
  });

  it('TERM-05 TTY: readLine(true) resolves the line and does not echo it', async () => {
    const out = vi.spyOn(process.stdout, 'write');
    const err = vi.spyOn(process.stderr, 'write');
    const stream = stdin(true);
    const input = terminalInput(stream);

    const line = input.readLine(true);
    stream.write(`${TOKEN}\n`);

    await expect(line).resolves.toBe(TOKEN);
    for (const spy of [out, err]) {
      for (const call of spy.mock.calls) expect(String(call[0])).not.toContain(TOKEN);
    }
  });

  it.each([false, true])(
    'TERM-06 TTY: EOF before a line resolves empty (hidden %s)',
    async (hidden) => {
      const stream = stdin(true);
      const input = terminalInput(stream);

      const line = input.readLine(hidden);
      stream.end();

      await expect(line).resolves.toBe('');
    },
  );

  it(
    'TERM-07 TTY: Ctrl-C at the prompt rejects with code ABORT_ERR',
    { timeout: 3000 },
    async () => {
      const stream = stdin(true);
      const input = terminalInput(stream);

      const line = input.readLine(true);
      stream.write('\x03');

      await expect(line).rejects.toMatchObject({ code: 'ABORT_ERR' });
    },
  );

  it.each([false, true])(
    'TERM-08 connect through main returns on EOF instead of hanging (isTTY %s)',
    { timeout: 3000 },
    async (isTTY) => {
      const stream = stdin(isTTY);
      stream.end();
      const out: string[] = [];
      const err: string[] = [];

      // On a TTY, --with-token keeps the token prompt; without it connect runs the browser flow.
      const args = ['connect', '--server', 'http://127.0.0.1:3000'];
      const code = await main(isTTY ? [...args, '--with-token'] : args, {
        stdout: (t) => out.push(t),
        stderr: (t) => err.push(t),
        input: terminalInput(stream),
      });

      expect(code).toBe(2);
      expect(err.join('')).toContain(
        'skill-scope: the input is not a Runtime token; copy it from the Runtimes page\n',
      );
      expect(existsSync(join(home, '.skill-scope', 'config.json'))).toBe(false);
    },
  );
});
