import type { GradedSession, GradeOutput, SkippedSession } from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Upload } from './api.ts';
import { dayParam, findDay, localDay, nameClashes, reportTree } from './report-tree.ts';
import type { MachineNode } from './report-tree.ts';

const TZ = process.env.TZ;

beforeEach(() => {
  process.env.TZ = 'UTC';
});

afterEach(() => {
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

// --- Made-up outputs and uploads (never Session content) ---

interface Rt {
  id: string;
  name: string;
  createdAt: string;
  revoked: boolean;
}

const WORK: Rt = {
  id: 'rt-work',
  name: 'work-laptop',
  createdAt: '2026-12-05T09:00:00.000Z',
  revoked: false,
};
const OLD: Rt = {
  id: 'rt-old',
  name: 'old-laptop',
  createdAt: '2026-11-20T09:00:00.000Z',
  revoked: true,
};
const TWIN_A: Rt = {
  id: 'rt-twin-a',
  name: 'twin',
  createdAt: '2026-11-01T09:00:00.000Z',
  revoked: false,
};
const TWIN_B: Rt = {
  id: 'rt-twin-b',
  name: 'twin',
  createdAt: '2026-11-02T09:00:00.000Z',
  revoked: false,
};

function graded(sessionId: string, cost?: number, skill = 'made-up-skill'): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage: [],
    ...(cost === undefined ? {} : { estimatedCostUsd: cost }),
    results: [
      {
        target: { kind: 'skill', name: skill },
        reason: `made-up reason of ${sessionId}`,
        invocation: 'used_as_needed',
        execution: 'followed',
        evidence: [[1]],
      },
    ],
  };
}

function skipped(sessionId: string): SkippedSession {
  return {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
}

function upload(runtime: Rt | null, uploadedAt: string, output: GradeOutput): Upload {
  return {
    sessionId: output.sessionId,
    runtimeId: runtime?.id ?? null,
    runtimeName: runtime?.name ?? null,
    runtimeRevoked: runtime?.revoked ?? false,
    runtimeCreatedAt: runtime?.createdAt ?? null,
    uploadedAt,
    output,
  };
}

/** Newest first, ties by Session id descending: the order GET /api/uploads answers. */
function answerOrder(uploads: Upload[]): Upload[] {
  return [...uploads].sort((a, b) => {
    if (a.uploadedAt !== b.uploadedAt) return a.uploadedAt < b.uploadedAt ? 1 : -1;
    return a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0;
  });
}

function machineOf(tree: MachineNode[], id: string | null): MachineNode {
  const found = tree.filter((m) => (m.runtime?.id ?? null) === id);
  expect(found, `one machine ${String(id)}`).toHaveLength(1);
  const [machine] = found;
  if (machine === undefined) throw new Error(`no machine ${String(id)}`);
  return machine;
}

function sorted(ids: string[]): string[] {
  return [...ids].sort();
}

// Same instant for S2 and S3, so the day's order is decided by Session id.
const S1 = upload(OLD, '2026-12-03T11:15:00.000Z', graded('s1', 0.31, 'example-plugin:grilling'));
const S2 = upload(WORK, '2026-12-10T14:20:00.000Z', graded('s2', 0.47, 'example-plugin:grilling'));
const S3 = upload(WORK, '2026-12-10T14:20:00.000Z', skipped('s3'));
const S4 = upload(WORK, '2026-12-08T10:00:00.000Z', graded('s4', 0.31, 'tdd'));
const S6 = upload(WORK, '2026-12-09T10:00:00.000Z', skipped('s6'));
const S7 = upload(WORK, '2026-12-10T09:00:00.000Z', graded('s7', undefined, 'archify'));
const LEGACY = upload(null, '2026-12-05T08:00:00.000Z', graded('s5', 0.05));
const TA = upload(TWIN_A, '2026-11-25T10:00:00.000Z', graded('ta', 0.1));
const TB = upload(TWIN_B, '2026-11-24T10:00:00.000Z', graded('tb', 0.2));

describe('localDay', () => {
  it('TREE-01: the day in the local time zone, zero-padded', () => {
    process.env.TZ = 'Europe/Berlin';
    expect(localDay('2026-12-10T23:30:00Z')).toBe('2026-12-11');
    process.env.TZ = 'America/Los_Angeles';
    expect(localDay('2026-12-10T23:30:00Z')).toBe('2026-12-10');
    process.env.TZ = 'UTC';
    expect(localDay('2026-01-05T12:00:00Z')).toBe('2026-01-05');
  });
});

describe('reportTree', () => {
  it('TREE-02: machines newest upload first, ties by id; days newest first; each day built in upload order', () => {
    const answer = answerOrder([S1, S2, S3, S4, S6, S7, TA, TB]);
    const tree = reportTree(answer);
    expect(tree.map((m) => m.runtime?.id)).toEqual(['rt-work', 'rt-old', 'rt-twin-a', 'rt-twin-b']);
    // The same answer shuffled gives the same tree.
    expect(reportTree([...answer].reverse())).toEqual(tree);

    const work = machineOf(tree, 'rt-work');
    expect(work.days.map((d) => d.day)).toEqual(['2026-12-10', '2026-12-09', '2026-12-08']);
    const [dec10] = work.days;
    // Ascending: S7 (09:00) first, then S2 and S3 (14:20) by Session id.
    expect(dec10?.report).toEqual(buildReport([S7.output, S2.output, S3.output]));
    expect(dec10?.report.conditions.gradedSessionIds).toEqual(['s7', 's2']);

    // Two machines whose newest upload is at the same instant: by runtime id.
    const tieA = upload({ ...WORK, id: 'rt-b' }, '2026-12-01T00:00:00.000Z', graded('x1', 0));
    const tieB = upload({ ...WORK, id: 'rt-a' }, '2026-12-01T00:00:00.000Z', graded('x2', 0));
    expect(reportTree(answerOrder([tieA, tieB])).map((m) => m.runtime?.id)).toEqual([
      'rt-a',
      'rt-b',
    ]);
  });

  it('TREE-03: two Runtimes with one name are two machines, and only that name clashes', () => {
    const tree = reportTree(answerOrder([S2, TA, TB, LEGACY]));
    const a = machineOf(tree, 'rt-twin-a');
    const b = machineOf(tree, 'rt-twin-b');
    expect(a.runtime).toEqual(TWIN_A);
    expect(b.runtime).toEqual(TWIN_B);
    expect(a.sessionIds).toEqual(['ta']);
    expect(b.sessionIds).toEqual(['tb']);
    expect(nameClashes(tree)).toEqual(new Set(['twin']));
    expect(nameClashes(reportTree(answerOrder([S2, TA, LEGACY])))).toEqual(new Set());
  });

  it('TREE-04: outputs with no Runtime form one machine, sorted by its newest upload; a revoked Runtime stays marked', () => {
    const older = upload(null, '2026-12-04T08:00:00.000Z', graded('s5b', 0.01));
    const tree = reportTree(answerOrder([S2, S1, LEGACY, older]));
    expect(tree.map((m) => m.runtime?.id ?? null)).toEqual(['rt-work', null, 'rt-old']);
    const none = machineOf(tree, null);
    expect(none.runtime).toBeNull();
    expect(sorted(none.sessionIds)).toEqual(['s5', 's5b']);
    expect(machineOf(tree, 'rt-old').runtime).toEqual(OLD);
  });

  it('TREE-11: a machine with no Runtime ties with others by the id none; a Runtime row without name or creation time gives empty ones', () => {
    const at = '2026-12-10T14:20:00.000Z';
    const alpha = upload({ ...WORK, id: 'a' }, at, graded('sa'));
    const zulu = upload({ ...WORK, id: 'z' }, at, graded('sz'));
    const legacy = upload(null, at, graded('sl'));
    const tree = reportTree(answerOrder([zulu, legacy, alpha]));
    expect(tree.map((m) => m.runtime?.id ?? null)).toEqual(['a', null, 'z']);
    const bare = { ...upload(WORK, at, graded('sb')), runtimeName: null, runtimeCreatedAt: null };
    expect(reportTree([bare])[0]?.runtime).toEqual({
      id: 'rt-work',
      name: '',
      createdAt: '',
      revoked: false,
    });
  });

  it('TREE-06: each day holds exactly its Session ids, each machine the union of its days', () => {
    const tree = reportTree(answerOrder([S2, S3, S4, S6, S7, S1, LEGACY]));
    const work = machineOf(tree, 'rt-work');
    expect(work.days.map((d) => sorted(d.sessionIds))).toEqual([
      ['s2', 's3', 's7'],
      ['s6'],
      ['s4'],
    ]);
    expect(sorted(work.sessionIds)).toEqual(['s2', 's3', 's4', 's6', 's7']);
    expect(machineOf(tree, 'rt-old').sessionIds).toEqual(['s1']);
    expect(machineOf(tree, null).sessionIds).toEqual(['s5']);
  });

  it('TREE-07: days follow the local time zone', () => {
    const late = upload(WORK, '2026-12-10T23:30:00.000Z', graded('late', 0.1));
    const early = upload(WORK, '2026-12-11T00:30:00.000Z', graded('early', 0.2));
    process.env.TZ = 'America/Los_Angeles';
    const la = reportTree(answerOrder([late, early]));
    expect(machineOf(la, 'rt-work').days.map((d) => d.day)).toEqual(['2026-12-10']);
    process.env.TZ = 'UTC';
    const utc = reportTree(answerOrder([late, early]));
    expect(machineOf(utc, 'rt-work').days.map((d) => d.day)).toEqual(['2026-12-11', '2026-12-10']);
  });
});

describe('findDay, dayParam', () => {
  it('TREE-08: both absent is all; a known pair is found; every other pair is not', () => {
    const tree = reportTree(answerOrder([S2, S4, S1, LEGACY]));
    expect(findDay(tree, null, null)).toBe('all');

    const found = findDay(tree, 'rt-work', '2026-12-08');
    expect(found).not.toBe('all');
    expect(found).toBeDefined();
    if (found === undefined || found === 'all') throw new Error('not found');
    expect(found.machine.runtime?.id).toBe('rt-work');
    expect(found.day.day).toBe('2026-12-08');
    expect(found.day.sessionIds).toEqual(['s4']);

    const none = findDay(tree, 'none', '2026-12-05');
    if (none === undefined || none === 'all') throw new Error('none not found');
    expect(none.machine.runtime).toBeNull();
    expect(none.day.sessionIds).toEqual(['s5']);

    expect(findDay(tree, 'rt-unknown', '2026-12-08'), 'unknown id').toBeUndefined();
    expect(findDay(tree, 'rt-work', '2026-12-09'), 'no outputs that day').toBeUndefined();
    expect(findDay(tree, 'rt-work', '2026-12-03'), 'a day of another machine').toBeUndefined();
    expect(findDay(tree, 'rt-work', null), 'only runtime').toBeUndefined();
    expect(findDay(tree, null, '2026-12-08'), 'only day').toBeUndefined();
    const withoutNone = reportTree(answerOrder([S2]));
    expect(findDay(withoutNone, 'none', '2026-12-10'), 'no null machine').toBeUndefined();
  });

  it('TREE-09: dayParam reads back unchanged, also for an id holding & = space and /', () => {
    const odd: Rt = { ...WORK, id: 'a&b=c d/e' };
    const tree = reportTree(
      answerOrder([upload(odd, '2026-12-10T14:20:00.000Z', graded('o1')), LEGACY]),
    );
    for (const machine of tree) {
      for (const day of machine.days) {
        const param = dayParam(machine, day);
        const read = new URLSearchParams(param);
        expect([...read.keys()], param).toEqual(['runtime', 'day']);
        expect(read.get('runtime')).toBe(machine.runtime?.id ?? 'none');
        expect(read.get('day')).toBe(day.day);
      }
    }
  });

  it('TREE-10: empty input', () => {
    expect(reportTree([])).toEqual([]);
    expect(nameClashes([])).toEqual(new Set());
    expect(findDay([], null, null)).toBe('all');
    expect(findDay([], 'x', '2026-12-10')).toBeUndefined();
  });
});
