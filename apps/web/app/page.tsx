'use client';

import { useRouter } from 'next/navigation';
import { ReportList } from '../components/report-list.tsx';
import { Button } from '../components/ui/button.tsx';
import { useReport } from '../components/use-report.ts';

// The list page: the Skills, Subagents and Rule Files of the Report, and Log out.
export default function HomePage() {
  const router = useRouter();
  const { report, failed } = useReport();

  async function logOut() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Go to the login page even when the request fails.
    }
    router.replace('/login');
  }

  if (report === null && !failed) return null;
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-medium">Evaluation Results</h1>
        <Button variant="outline" onClick={logOut}>
          Log out
        </Button>
      </div>
      {report === null ? (
        <p>Could not load the Evaluation Results. Try again.</p>
      ) : (
        <ReportList report={report} />
      )}
    </main>
  );
}
