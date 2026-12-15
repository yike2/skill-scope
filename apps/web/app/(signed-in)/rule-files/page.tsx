'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ObjectDetail } from '../../../components/object-detail.tsx';
import { PageSkeleton } from '../../../components/page-skeleton.tsx';
import { useReport } from '../../../components/use-report.ts';
import { findObject } from '../../../src/report-view.ts';

function RuleFilePage() {
  const path = useSearchParams().get('path') ?? '';
  const { report, failed } = useReport();
  if (failed)
    return <p className="p-4 md:px-8 md:py-6">Could not load the Evaluation Results. Try again.</p>;
  if (report === null) return <PageSkeleton />;
  return (
    <div className="mx-auto w-full max-w-5xl animate-fade-in p-4 md:px-8 md:py-6">
      <ObjectDetail kind="rule_file" name={path} summary={findObject(report, 'rule_file', path)} />
    </div>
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
