// A small fake Runtime daemon for the E2E: it connects to the Runtime WebSocket of server.ts with a
// Runtime token, so a Runtime the test created is online (docs/tech/web.md 3.2).
import WebSocket from 'ws';
import type { DaemonMessage, ServerMessage } from '../src/api.ts';

const SOCKET_URL = 'ws://localhost:3000/api/runtime/socket';
const GRADE_TIMEOUT_MS = 10_000;

export interface FakeDaemon {
  /** The next grade message the server sends. */
  nextGrade(): Promise<ServerMessage>;
  send(message: DaemonMessage): void;
  /** The close code. */
  closed: Promise<number>;
  /** Closes the connection; does nothing once it is closed. */
  close(): void;
}

/** Opens the Runtime WebSocket with Authorization: Bearer <token>; resolves on open. */
export function connectFakeDaemon(token: string): Promise<FakeDaemon> {
  const socket = new WebSocket(SOCKET_URL, {
    headers: { authorization: `Bearer ${token}` },
    followRedirects: false,
    // Fails clearly instead of hanging when nothing answers the upgrade (next dev has no socket).
    handshakeTimeout: 5000,
  });
  const received: ServerMessage[] = [];
  const waiting: { resolve: (message: ServerMessage) => void; reject: (error: Error) => void }[] =
    [];
  socket.on('message', (data) => {
    let message: ServerMessage;
    try {
      message = JSON.parse(String(data)) as ServerMessage;
    } catch {
      waiting.shift()?.reject(new Error('The server sent a message that is not JSON'));
      return;
    }
    const next = waiting.shift();
    if (next === undefined) received.push(message);
    else next.resolve(message);
  });
  const closed = new Promise<number>((resolve) => {
    socket.on('close', (code) => resolve(code));
  });
  const daemon: FakeDaemon = {
    nextGrade() {
      const first = received.shift();
      if (first !== undefined) return Promise.resolve(first);
      return new Promise((resolve, reject) => {
        const waiter = {
          resolve: (message: ServerMessage) => {
            clearTimeout(timer);
            resolve(message);
          },
          reject: (error: Error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(waiter), 1);
          reject(new Error('no grade message'));
        }, GRADE_TIMEOUT_MS);
        waiting.push(waiter);
      });
    },
    send(message) {
      socket.send(JSON.stringify(message));
    },
    closed,
    close() {
      if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
        return;
      }
      socket.close();
    },
  };
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(daemon));
    socket.once('error', reject);
    // With this listener ws no longer aborts the request itself.
    socket.once('unexpected-response', (request, response) => {
      request.destroy();
      reject(new Error(`The Runtime WebSocket answered ${response.statusCode ?? 'no status'}`));
    });
  });
}
