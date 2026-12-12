import type { Report } from '@skill-scope/report';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

// Reads GET /api/report once; a 401 goes to /login (docs/tech/web.md 1.7).
export function useReport(): { report: Report | null; failed: boolean } {
  const router = useRouter();
  const [report, setReport] = useState<Report | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/report');
        if (response.status === 401) {
          router.replace('/login');
          return;
        }
        if (!response.ok) {
          setFailed(true);
          return;
        }
        setReport(((await response.json()) as { report: Report }).report);
      } catch {
        setFailed(true);
      }
    })();
  }, [router]);

  return { report, failed };
}
