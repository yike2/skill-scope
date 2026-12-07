import type { GradedSession, SkippedSession } from '@skill-scope/grader';
import { describe, expect, it } from 'vitest';

import { createMemoryStorage } from './storage.js';

function graded(sessionId: string): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'haiku', promptVersion: '0123456789ab' },
    usage: [],
    results: [],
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

describe('createMemoryStorage', () => {
  it('STORE-01 reports every Session id as not graded at first', async () => {
    const storage = createMemoryStorage();

    expect(await storage.isGraded('session-a')).toBe(false);
    expect(storage.outputs.size).toBe(0);
  });

  it('STORE-02 save marks the output Session id graded, keeps the output as is and leaves other ids not graded', async () => {
    const storage = createMemoryStorage();
    const a = graded('session-a');
    const b = skipped('session-b');

    await storage.save(a);
    await storage.save(b);

    expect(await storage.isGraded('session-a')).toBe(true);
    expect(await storage.isGraded('session-b')).toBe(true);
    expect(await storage.isGraded('session-c')).toBe(false);
    expect(storage.outputs.get('session-a')).toBe(a);
    expect(storage.outputs.get('session-b')).toBe(b);
    expect(storage.outputs.size).toBe(2);
  });

  it('STORE-03 two memory storages share nothing', async () => {
    const first = createMemoryStorage();
    const second = createMemoryStorage();

    await first.save(graded('session-a'));

    expect(await second.isGraded('session-a')).toBe(false);
    expect(second.outputs.size).toBe(0);
  });
});
