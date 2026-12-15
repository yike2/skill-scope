'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DetailPage } from '../../../components/detail-page.tsx';

function RuleFilePage() {
  return <DetailPage kind="rule_file" name={useSearchParams().get('path') ?? ''} />;
}

// useSearchParams needs a Suspense boundary for next build.
export default function RuleFilesPage() {
  return (
    <Suspense>
      <RuleFilePage />
    </Suspense>
  );
}
