import type { GradedSession, SkippedSession } from '@skill-scope/grader';
import { describe, expect, it } from 'vitest';

import { estimatedCostUsd, formatUsd } from './cost.ts';

// All data is made up: no real Session text or Grader output.

function graded(patch: Partial<GradedSession> = {}): GradedSession {
  return {
    status: 'graded',
    sessionId: 's-1',
    grader: { model: 'sonnet', promptVersion: 'v1' },
    usage: [],
    results: [],
    ...patch,
  };
}

const SKIPPED: SkippedSession = {
  status: 'skipped',
  sessionId: 'k-1',
  reason: 'session_too_long',
  chars: 500001,
  limit: 400000,
};

describe('estimatedCostUsd', () => {
  it('T9.1 is the estimatedCostUsd of a graded output', () => {
    expect(estimatedCostUsd(graded({ estimatedCostUsd: 0.42 }))).toBe(0.42);
  });

  it('T9.2 is 0 for a graded output without the field, saved before it existed', () => {
    expect(estimatedCostUsd(graded())).toBe(0);
  });

  it('T9.3 is 0 for a skipped output', () => {
    expect(estimatedCostUsd(SKIPPED)).toBe(0);
  });
});

describe('formatUsd', () => {
  it.each([
    [0, '$0.00'],
    [0.4, '$0.40'],
    [5, '$5.00'],
    [0.0049, '$0.00'],
    [0.006, '$0.01'],
    [12.345, '$12.35'],
    [1234.5, '$1234.50'],
    [0.1 + 0.2, '$0.30'],
  ])('T9.4 formats %s as %s', (usd, text) => {
    expect(formatUsd(usd)).toBe(text);
  });
});
