'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ObjectDetail } from '../../components/object-detail.tsx';
import { useReport } from '../../components/use-report.ts';
import { findObject } from '../../src/report-view.ts';

function RuleFilePage() {
  const path = useSearchParams().get('path') ?? '';
  const { report, failed } = useReport();
  if (failed) return <p className="p-4">Could not load the Evaluation Results. Try again.</p>;
  if (report === null) return null;
  return (
    <main className="mx-auto max-w-3xl p-4">
      <ObjectDetail kind="rule_file" name={path} summary={findObject(report, 'rule_file', path)} />
    </main>
  );
}

// useSearchParams needs a Suspense boundary for next build.
export default function RuleFilesPage() {
  return (
    <Suspense>
      <RuleFilePage />
    </Suspense>
  );
}
