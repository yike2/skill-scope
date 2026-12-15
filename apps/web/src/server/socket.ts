// The Runtime WebSocket (docs/tech/web.md 3.2).
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type { DaemonMessage } from '../api.ts';
import { loggableError, query } from './db.ts';
import { failRequests, markDone, markFailed, markStarted } from './grading-requests.ts';
import { isCostUsd, UUID_RE } from './http.ts';
import { runtimeForAuthorization, runtimeSockets } from './runtimes.ts';
import type { RuntimeAuth, RuntimeSocket } from './runtimes.ts';

type UpgradeListener = (request: IncomingMessage, socket: Duplex, head: Buffer) => unknown;

const RUNTIME_SOCKET_PATH = '/api/runtime/socket';
const PING_INTERVAL_MS = 30_000;
const MAX_MESSAGE_BYTES = 65_536;
const MAX_ERROR_LENGTH = 200;

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_MESSAGE_BYTES,
  clientTracking: false,
});

function internal(cause: unknown): void {
  console.error('socket: internal error', loggableError(cause));
}

/** Answers a bare HTTP status on a socket that was not upgraded, then closes it. */
function refuse(socket: Duplex, status: string): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** The `upgrade` listener: the Runtime socket at /api/runtime/socket, anything else to `other`. */
export function runtimeUpgrade(other: UpgradeListener): UpgradeListener {
  return (request, socket, head) => {
    if (new URL(request.url ?? '/', 'http://localhost').pathname !== RUNTIME_SOCKET_PATH) {
      // Next.js (dev hot reload).
      Promise.resolve()
        .then(() => other(request, socket, head))
        .catch((cause: unknown) => {
          internal(cause);
          socket.destroy();
        });
      return;
    }
    // No crash when the peer goes away while the token is looked up.
    socket.on('error', () => socket.destroy());
    runtimeForAuthorization(request.headers.authorization)
      .then(
        (runtime) => {
          if (runtime === undefined) refuse(socket, '401 Unauthorized');
          else wss.handleUpgrade(request, socket, head, (ws) => connect(ws, runtime));
        },
        (cause: unknown) => {
          internal(cause);
          refuse(socket, '500 Internal Server Error');
        },
      )
      .catch((cause: unknown) => {
        internal(cause);
        socket.destroy();
      });
  };
}

function hasExactKeys(value: object, keys: string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** A daemon message that passes the shape rules, or undefined (closes with 4400). */
export function parseDaemonMessage(text: string): DaemonMessage | undefined {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(message)) return undefined;
  const { type, requestId } = message;
  if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return undefined;
  if (type === 'started' && hasExactKeys(message, ['type', 'requestId'])) {
    return { type, requestId };
  }
  if (type === 'done' && hasExactKeys(message, ['type', 'requestId', 'counts'])) {
    const { counts } = message;
    if (!isObject(counts)) return undefined;
    // A CLI v0.1.0 daemon sends done without the cost (docs/tech/web.md 1.4).
    const hasCost = Object.hasOwn(counts, 'estimatedCostUsd');
    const keys = ['graded', 'skipped', 'failed', ...(hasCost ? ['estimatedCostUsd'] : [])];
    if (!hasExactKeys(counts, keys)) return undefined;
    const { graded, skipped, failed, estimatedCostUsd } = counts;
    if (!isCount(graded) || !isCount(skipped) || !isCount(failed)) return undefined;
    if (!hasCost) return { type, requestId, counts: { graded, skipped, failed } };
    if (!isCostUsd(estimatedCostUsd)) return undefined;
    return { type, requestId, counts: { graded, skipped, failed, estimatedCostUsd } };
  }
  if (type === 'failed' && hasExactKeys(message, ['type', 'requestId', 'error'])) {
    const { error } = message;
    if (typeof error !== 'string' || error.length < 1 || error.length > MAX_ERROR_LENGTH) {
      return undefined;
    }
    if (error.includes('\u0000')) return undefined;
    return { type, requestId, error };
  }
  if (type === 'progress' && hasExactKeys(message, ['type', 'requestId', 'done', 'total'])) {
    const { done, total } = message;
    if (!isCount(done) || !isCount(total) || total < 1 || done > total) return undefined;
    return { type, requestId, done, total };
  }
  return undefined;
}

/** Applies one daemon message; one sent on another connection or in another status is ignored. */
async function handle(runtimeId: string, entry: RuntimeSocket, message: DaemonMessage) {
  let applied = false;
  if (entry.sent.has(message.requestId)) {
    if (message.type === 'progress') {
      // In memory only, answered while the request is running (docs/tech/web.md 1.4).
      entry.progress.set(message.requestId, { done: message.done, total: message.total });
      applied = true;
    } else if (message.type === 'started') {
      applied = await markStarted(runtimeId, message.requestId);
    } else {
      applied =
        message.type === 'done'
          ? await markDone(runtimeId, message.requestId, message.counts)
          : await markFailed(runtimeId, message.requestId, message.error);
      // An ignored one stays in the list, so a later close still fails the request.
      if (applied) {
        entry.sent.delete(message.requestId);
        entry.progress.delete(message.requestId);
      }
    }
  }
  // Never the counts, the error text or other content.
  if (!applied) console.warn('socket: ignored message', { runtimeId, type: message.type });
}

function connect(ws: WebSocket, runtime: RuntimeAuth): void {
  const runtimeId = runtime.id;
  const entry: RuntimeSocket = { socket: ws, sent: new Set(), progress: new Map() };
  const sockets = runtimeSockets();
  const old = sockets.get(runtimeId);
  sockets.set(runtimeId, entry);
  old?.socket.close(4409, 'Replaced by a newer connection');
  console.info('socket: connected', { userId: runtime.userId, runtimeId });

  // Messages and the close run one at a time in arrival order; a failing job blocks none.
  let queue = Promise.resolve();
  const enqueue = (job: () => Promise<void>) => {
    queue = queue.then(job).catch(internal);
  };

  // A revoke during the token lookup found no socket to close (docs/dev/security.md A07).
  enqueue(async () => {
    const rows = await query('SELECT 1 FROM active_runtimes WHERE id = $1', [runtimeId]);
    if (rows.length > 0) return;
    console.warn('socket: revoked during upgrade', { runtimeId });
    ws.close(4401, 'Runtime revoked');
  });

  let missed = 0;
  const ping = setInterval(() => {
    if (missed >= 2) {
      ws.terminate();
      return;
    }
    missed += 1;
    ws.ping();
  }, PING_INTERVAL_MS);
  ws.on('pong', () => {
    missed = 0;
  });

  ws.on('message', (data, isBinary) => {
    // E.g. CLOSING after a takeover or a bad message.
    if (ws.readyState !== ws.OPEN) return;
    const message = isBinary ? undefined : parseDaemonMessage(data.toString());
    if (message === undefined) {
      console.warn('socket: bad message', { runtimeId });
      ws.close(4400, 'Bad message');
      return;
    }
    enqueue(() => handle(runtimeId, entry, message));
  });

  // ws error messages hold no message content; ws closes the socket after it (e.g. 1009).
  ws.on('error', (cause) => console.warn('socket: error', loggableError(cause)));

  ws.on('close', (code) => {
    clearInterval(ping);
    // The old socket's close never removes the newer one.
    if (sockets.get(runtimeId) === entry) sockets.delete(runtimeId);
    enqueue(() => failRequests([...entry.sent], 'Runtime disconnected'));
    console.info('socket: closed', { runtimeId, code });
  });
}
