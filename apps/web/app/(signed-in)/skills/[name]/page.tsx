'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { DetailPage } from '../../../../components/detail-page.tsx';

export default function SkillPage() {
  // useParams answers the segment still encoded: decode it once.
  const name = decodeURIComponent(useParams<{ name: string }>().name);
  // useSearchParams needs a Suspense boundary for next build.
  return (
    <Suspense>
      <DetailPage kind="skill" name={name} />
    </Suspense>
  );
}
