'use client';

import { useParams } from 'next/navigation';
import { ObjectDetail } from '../../../components/object-detail.tsx';
import { useReport } from '../../../components/use-report.ts';
import { findObject } from '../../../src/report-view.ts';

export default function SubagentPage() {
  // useParams answers the segment still encoded: decode it once.
  const name = decodeURIComponent(useParams<{ name: string }>().name);
  const { report, failed } = useReport();
  if (failed) return <p className="p-4">Could not load the Evaluation Results. Try again.</p>;
  if (report === null) return null;
  return (
    <main className="mx-auto max-w-3xl p-4">
      <ObjectDetail kind="subagent" name={name} summary={findObject(report, 'subagent', name)} />
    </main>
  );
}
