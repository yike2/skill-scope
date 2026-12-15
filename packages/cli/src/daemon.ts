// `skill-scope daemon`: the connection to the server (docs/tech/daemon.md 1.4).
import { WebSocket } from 'ws';

import { defaultConfigPath, readConfig } from './config.ts';
import type { DaemonConfig } from './config.ts';
import { parseServerMessage, runGradeRequest } from './grading-request.ts';
import type { DaemonMessage } from './grading-request.ts';
import type { CliIo } from './main.ts';

const NOT_CONNECTED =
  'skill-scope: not connected; run "skill-scope connect --server <url>" first\n';
const INVALID_CONFIG =
  'skill-scope: the connection settings are invalid; run "skill-scope connect --server <url>" again\n';
const TOKEN_REFUSED =
  'skill-scope: the server refused the token; create a new token on the Runtimes page and run "skill-scope connect" again\n';
const REVOKED =
  'skill-scope: this Runtime was revoked; create a new token on the Runtimes page and run "skill-scope connect" again\n';
const REPLACED = 'skill-scope: another daemon connected with this token; this one stops\n';
const IGNORED = 'skill-scope: ignored a message that is not a grading request\n';

/** How one connection attempt ended: whether it opened, and the stop message when it must not reconnect. */
interface Attempt {
  opened: boolean;
  stop?: string;
}

/** The real wait between reconnects of `daemon` and between polls of `connect`. */
export function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Reads the config, connects and serves `grade` messages until the server stops it. Returns 1 when it stops. */
export async function runDaemonCommand(io: CliIo): Promise<number> {
  const config = readConfig(defaultConfigPath());
  if (config === 'missing') {
    io.stderr(NOT_CONNECTED);
    return 1;
  }
  if (config === 'invalid') {
    io.stderr(INVALID_CONFIG);
    return 1;
  }
  const sleep = io.sleep ?? defaultSleep;
  const running = new Set<Promise<void>>();
  let attempt = 0;
  for (;;) {
    const result = await connectOnce(config, io, running);
    if (result.stop !== undefined) {
      io.stderr(result.stop);
      await Promise.all(running);
      return 1;
    }
    if (result.opened) attempt = 0;
    const ms = Math.min(1000 * 2 ** attempt, 60_000);
    io.stdout(`Disconnected; reconnecting in ${ms / 1000} s.\n`);
    await sleep(ms);
    attempt += 1;
  }
}

/** One connection attempt; settles once, from its `close` event. */
function connectOnce(
  config: DaemonConfig,
  io: CliIo,
  running: Set<Promise<void>>,
): Promise<Attempt> {
  return new Promise((resolve) => {
    const url = new URL('/api/runtime/socket', config.server);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${config.token}` },
      handshakeTimeout: 10_000,
      followRedirects: false,
      // A bigger server message closes the socket with 1009 and reconnects; no compression.
      maxPayload: 4096,
      perMessageDeflate: false,
    });
    let opened = false;
    // Kept apart from errors: terminate() while connecting emits an error before close.
    let upgradeStatus: number | undefined;
    let pingTimer: NodeJS.Timeout | undefined;
    const watchPings = (): void => {
      clearTimeout(pingTimer);
      pingTimer = setTimeout(() => ws.terminate(), io.pingTimeoutMs ?? 70_000);
    };

    ws.on('open', () => {
      opened = true;
      io.stdout(`Connected to ${config.server}.\n`);
      watchPings();
    });
    ws.on('ping', watchPings);
    ws.on('unexpected-response', (_request, response) => {
      upgradeStatus = response.statusCode;
      ws.terminate();
    });
    // The reason is decided in close; an error is never printed.
    ws.on('error', () => {});
    ws.on('message', (data) => {
      const request = parseServerMessage(String(data));
      if (request === undefined) {
        io.stderr(IGNORED);
        return;
      }
      // After a drop the server already marked the request failed, so nothing more is sent.
      const send = (message: DaemonMessage): void => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      };
      const done: Promise<void> = runGradeRequest(request, config, send, io).finally(() => {
        running.delete(done);
      });
      running.add(done);
    });
    ws.on('close', (code) => {
      clearTimeout(pingTimer);
      if (upgradeStatus === 401) resolve({ opened, stop: TOKEN_REFUSED });
      else if (code === 4401) resolve({ opened, stop: REVOKED });
      else if (code === 4409) resolve({ opened, stop: REPLACED });
      else resolve({ opened });
    });
  });
}
