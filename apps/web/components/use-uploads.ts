import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { Upload } from '../src/api.ts';

// Reads GET /api/uploads once; a 401 goes to /login; reload fetches again (docs/tech/web.md 1.7).
export function useUploads(): { uploads: Upload[] | null; failed: boolean; reload: () => void } {
  const router = useRouter();
  const [uploads, setUploads] = useState<Upload[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loads, setLoads] = useState(0);
  const reload = useCallback(() => {
    setLoads((n) => n + 1);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/uploads');
        if (response.status === 401) {
          router.replace('/login');
          return;
        }
        if (!response.ok) {
          setFailed(true);
          return;
        }
        setUploads(((await response.json()) as { uploads: Upload[] }).uploads);
        setFailed(false);
      } catch {
        setFailed(true);
      }
    })();
  }, [router, loads]);

  return { uploads, failed, reload };
}
