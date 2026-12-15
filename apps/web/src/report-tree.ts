/* eslint-disable @typescript-eslint/no-unused-vars -- stub (#126); removed with the implementation */
// The Evaluation Results tree: machine → upload day → Report (docs/tech/web.md 1.6). Client-safe.
import type { Report } from '@skill-scope/report';
import type { Upload } from './api.ts';

export interface DayNode {
  day: string; // YYYY-MM-DD, the upload day in the local time zone
  report: Report; // buildReport over the day's outputs in upload order (ascending)
  costUsd: number; // the sum of report.conditions.gradedSessionCostsUsd
  sessionIds: string[]; // the day's stored outputs
}

export interface MachineNode {
  runtime: { id: string; name: string; createdAt: string; revoked: boolean } | null;
  costUsd: number; // the sum of its days
  sessionIds: string[];
  days: DayNode[]; // newest day first
}

/** The upload day of an ISO time in the local time zone, as YYYY-MM-DD. */
export function localDay(_iso: string): string {
  throw new Error('not implemented');
}

/** One machine per runtime id (null = one machine), one day per local day. */
export function reportTree(_uploads: Upload[]): MachineNode[] {
  throw new Error('not implemented');
}

/** 'all' when both are absent; the machine and day named, else undefined. */
export function findDay(
  _tree: MachineNode[],
  _runtime: string | null,
  _day: string | null,
): { machine: MachineNode; day: DayNode } | 'all' | undefined {
  throw new Error('not implemented');
}

/** "runtime=<id|none>&day=<day>", encoded. */
export function dayParam(_machine: MachineNode, _day: DayNode): string {
  throw new Error('not implemented');
}

/** The names held by more than one runtime id. */
export function nameClashes(_tree: MachineNode[]): Set<string> {
  throw new Error('not implemented');
}
