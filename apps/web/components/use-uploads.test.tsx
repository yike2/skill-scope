// @vitest-environment jsdom
import type { SkippedSession } from '@skill-scope/grader';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Upload } from '../src/api.ts';
import { useUploads } from './use-uploads.ts';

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

function uploadOf(sessionId: string): Upload {
  const output: SkippedSession = {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
  return {
    sessionId,
    runtimeId: 'rt-1',
    runtimeName: 'work-laptop',
    runtimeRevoked: false,
    runtimeCreatedAt: '2026-12-05T09:00:00.000Z',
    uploadedAt: '2026-12-10T14:20:00.000Z',
    output,
  };
}

const FIRST = [uploadOf('s1')];
const SECOND = [uploadOf('s2'), uploadOf('s1')];

describe('useUploads', () => {
  it('UPH-01: before fetch answers, no uploads, no failure, and a reload function', () => {
    fetchMock.mockReturnValue(new Promise<Response>(() => {}));
    const { result } = renderHook(() => useUploads());
    expect(result.current.uploads).toBeNull();
    expect(result.current.failed).toBe(false);
    expect(typeof result.current.reload).toBe('function');
  });

  it('UPH-02: a 200 answer gives the uploads from one GET /api/uploads', async () => {
    fetchMock.mockResolvedValue(answer(200, { uploads: FIRST }));
    const { result } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(result.current.uploads).toEqual(FIRST);
    });
    expect(result.current.failed).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/uploads');
    expect(replace).not.toHaveBeenCalled();
  });

  it('UPH-03: a re-render does not fetch again', async () => {
    fetchMock.mockResolvedValue(answer(200, { uploads: FIRST }));
    const { result, rerender } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(result.current.uploads).toEqual(FIRST);
    });
    rerender();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('UPH-04: a 401 answer goes to /login', async () => {
    fetchMock.mockResolvedValue(
      answer(401, { error: { code: 'unauthorized', message: 'Not logged in' } }),
    );
    const { result } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    expect(result.current.uploads).toBeNull();
    expect(result.current.failed).toBe(false);
  });

  it('UPH-05: a 500 answer fails without going to /login', async () => {
    fetchMock.mockResolvedValue(answer(500, { error: { code: 'internal', message: 'Broken' } }));
    const { result } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(result.current.failed).toBe(true);
    });
    expect(result.current.uploads).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('UPH-06: a network error fails without going to /login', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(result.current.failed).toBe(true);
    });
    expect(result.current.uploads).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('UPH-07: reload fetches again and gives the new answer', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { uploads: FIRST }));
    fetchMock.mockResolvedValueOnce(answer(200, { uploads: SECOND }));
    const { result } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(result.current.uploads).toEqual(FIRST);
    });
    act(() => {
      result.current.reload();
    });
    await waitFor(() => {
      expect(result.current.uploads).toEqual(SECOND);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/uploads');
  });

  it('UPH-07: after a failed load, reload clears the failure and gives the answer', async () => {
    fetchMock.mockResolvedValueOnce(
      answer(500, { error: { code: 'internal', message: 'Broken' } }),
    );
    fetchMock.mockResolvedValueOnce(answer(200, { uploads: FIRST }));
    const { result } = renderHook(() => useUploads());
    await waitFor(() => {
      expect(result.current.failed).toBe(true);
    });
    act(() => {
      result.current.reload();
    });
    await waitFor(() => {
      expect(result.current.uploads).toEqual(FIRST);
    });
    expect(result.current.failed).toBe(false);
  });
});
