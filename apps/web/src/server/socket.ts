// The Runtime WebSocket (docs/tech/web.md 3.2).
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { DaemonMessage } from '../api.ts';

type UpgradeListener = (request: IncomingMessage, socket: Duplex, head: Buffer) => unknown;

/** The `upgrade` listener: the Runtime socket at /api/runtime/socket, anything else to `other`. */
export function runtimeUpgrade(other: UpgradeListener): UpgradeListener {
  void other;
  throw new Error('not implemented');
}

/** A daemon message that passes the shape rules, or undefined (closes with 4400). */
export function parseDaemonMessage(text: string): DaemonMessage | undefined {
  void text;
  throw new Error('not implemented');
}
