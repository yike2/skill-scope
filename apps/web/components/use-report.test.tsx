// @vitest-environment jsdom
import { buildReport } from '@skill-scope/report';
import type { Report } from '@skill-scope/report';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { useReport } from './use-report.ts';

const navigation = vi.hoisted(() => ({ router: { replace: (() => {}) as (url: string) => void } }));

vi.mock('next/navigation', () => ({ useRouter: () => navigation.router }));

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function answer(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

const REPORT: Report = {
  ...buildReport([]),
  skills: [
    {
      name: 'alpha',
      sessions: 1,
      invocation: { used_as_needed: 1 },
      execution: {},
      graderFailed: 0,
      problems: [],
    },
  ],
};

describe('useReport', () => {
  it('HOOK-01: before fetch answers, there is no report and no failure', () => {
    fetchMock.mockReturnValue(new Promise<Response>(() => {}));
    const { result } = renderHook(() => useReport());
    expect(result.current).toEqual({ report: null, failed: false });
  });

  it('HOOK-02: a 200 answer gives the report', async () => {
    fetchMock.mockResolvedValue(answer(200, { report: REPORT }));
    const { result } = renderHook(() => useReport());
    await waitFor(() => {
      expect(result.current.report).toEqual(REPORT);
    });
    expect(result.current.failed).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/report');
    expect(replace).not.toHaveBeenCalled();
  });

  it('HOOK-03: a re-render does not fetch again', async () => {
    fetchMock.mockResolvedValue(answer(200, { report: REPORT }));
    const { result, rerender } = renderHook(() => useReport());
    await waitFor(() => {
      expect(result.current.report).toEqual(REPORT);
    });
    rerender();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('HOOK-04: a 401 answer goes to /login', async () => {
    fetchMock.mockResolvedValue(
      answer(401, { error: { code: 'unauthorized', message: 'Not logged in' } }),
    );
    const { result } = renderHook(() => useReport());
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    expect(result.current).toEqual({ report: null, failed: false });
  });

  it('HOOK-05: a 500 answer fails without going to /login', async () => {
    fetchMock.mockResolvedValue(answer(500, { error: { code: 'internal', message: 'Broken' } }));
    const { result } = renderHook(() => useReport());
    await waitFor(() => {
      expect(result.current.failed).toBe(true);
    });
    expect(result.current.report).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('HOOK-06: a network error fails without going to /login', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useReport());
    await waitFor(() => {
      expect(result.current.failed).toBe(true);
    });
    expect(result.current.report).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });
});
