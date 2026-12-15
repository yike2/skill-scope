// The Evaluation Results tree: machine → upload day → Report (docs/tech/web.md 1.6). Client-safe.
import { buildReport } from '@skill-scope/report';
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

// The runtime parameter of the machine with no Runtime row.
const NONE = 'none';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** The upload day of an ISO time in the local time zone, as YYYY-MM-DD. */
export function localDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Upload order: upload time, then Session id, ascending (the reverse of GET /api/uploads). */
export function uploadOrder(uploads: Upload[]): Upload[] {
  return [...uploads].sort(
    (a, b) => compare(a.uploadedAt, b.uploadedAt) || compare(a.sessionId, b.sessionId),
  );
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** One machine per runtime id (null = one machine), one day per local day. */
export function reportTree(uploads: Upload[]): MachineNode[] {
  // Per machine, per day, the uploads in ascending order; Maps keep insertion order.
  const machines = new Map<string | null, { first: Upload; days: Map<string, Upload[]> }>();
  for (const upload of uploadOrder(uploads)) {
    let machine = machines.get(upload.runtimeId);
    if (machine === undefined) {
      machine = { first: upload, days: new Map() };
      machines.set(upload.runtimeId, machine);
    }
    const day = localDay(upload.uploadedAt);
    const list = machine.days.get(day) ?? [];
    list.push(upload);
    machine.days.set(day, list);
  }
  const tree = [...machines.values()].map(({ first, days }) => {
    const dayNodes: DayNode[] = [...days.entries()].reverse().map(([day, list]) => {
      const report = buildReport(list.map((upload) => upload.output));
      return {
        day,
        report,
        costUsd: sum(report.conditions.gradedSessionCostsUsd),
        sessionIds: list.map((upload) => upload.sessionId),
      };
    });
    const node: MachineNode = {
      runtime:
        first.runtimeId === null
          ? null
          : {
              id: first.runtimeId,
              name: first.runtimeName ?? '',
              createdAt: first.runtimeCreatedAt ?? '',
              revoked: first.runtimeRevoked,
            },
      costUsd: sum(dayNodes.map((day) => day.costUsd)),
      sessionIds: dayNodes.flatMap((day) => day.sessionIds),
      days: dayNodes,
    };
    const newest = [...days.values()].at(-1)?.at(-1)?.uploadedAt ?? '';
    return { node, newest };
  });
  // Newest upload first, ties by runtime id.
  tree.sort(
    (a, b) =>
      compare(b.newest, a.newest) ||
      compare(a.node.runtime?.id ?? NONE, b.node.runtime?.id ?? NONE),
  );
  return tree.map(({ node }) => node);
}

/** 'all' when both are absent; the machine and day named, else undefined. */
export function findDay(
  tree: MachineNode[],
  runtime: string | null,
  day: string | null,
): { machine: MachineNode; day: DayNode } | 'all' | undefined {
  if (runtime === null && day === null) return 'all';
  if (runtime === null || day === null) return undefined;
  const machine = tree.find((m) => (m.runtime === null ? NONE : m.runtime.id) === runtime);
  const found = machine?.days.find((d) => d.day === day);
  return machine === undefined || found === undefined ? undefined : { machine, day: found };
}

/** "runtime=<id|none>&day=<day>", encoded. */
export function dayParam(machine: MachineNode, day: DayNode): string {
  return new URLSearchParams({ runtime: machine.runtime?.id ?? NONE, day: day.day }).toString();
}

/** The names held by more than one runtime id. */
export function nameClashes(tree: MachineNode[]): Set<string> {
  const seen = new Set<string>();
  const clashes = new Set<string>();
  for (const machine of tree) {
    if (machine.runtime === null) continue;
    if (seen.has(machine.runtime.name)) clashes.add(machine.runtime.name);
    seen.add(machine.runtime.name);
  }
  return clashes;
}
