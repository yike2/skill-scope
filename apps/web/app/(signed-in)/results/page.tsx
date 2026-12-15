'use client';

import { PageSkeleton } from '../../../components/page-skeleton.tsx';
import { ReportList } from '../../../components/report-list.tsx';
import { useReport } from '../../../components/use-report.ts';

// The list page: the Skills, Subagents and Rule Files of the Report.
export default function ResultsPage() {
  const { report, failed } = useReport();

  if (report === null && !failed) return <PageSkeleton />;
  return (
    <div className="mx-auto flex w-full max-w-5xl animate-fade-in flex-col gap-4.5 p-4 md:px-8 md:py-6">
      <h1 className="text-lg font-semibold">Evaluation Results</h1>
      {report === null ? (
        <p>Could not load the Evaluation Results. Try again.</p>
      ) : (
        <ReportList report={report} />
      )}
    </div>
  );
}
