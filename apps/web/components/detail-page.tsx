'use client';

import { buildReport } from '@skill-scope/report';
import { useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { findDay, nameClashes, reportTree, uploadOrder } from '../src/report-tree.ts';
import { findObject } from '../src/report-view.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { ObjectDetail } from './object-detail.tsx';
import { PageSkeleton } from './page-skeleton.tsx';
import { useUploads } from './use-uploads.ts';

// A detail page over GET /api/uploads: one machine and day from ?runtime&day, or all Runtimes when
// both are absent (docs/tech/web.md 1.7). Needs a Suspense boundary for useSearchParams.
export function DetailPage({ kind, name }: { kind: ObjectKind; name: string }): ReactNode {
  const search = useSearchParams();
  const { uploads, failed } = useUploads();
  if (failed)
    return <p className="p-4 md:px-8 md:py-6">Could not load the Evaluation Results. Try again.</p>;
  if (uploads === null) return <PageSkeleton />;
  const tree = reportTree(uploads);
  const found = findDay(tree, search.get('runtime'), search.get('day'));
  const report =
    found === undefined
      ? buildReport([])
      : found === 'all'
        ? buildReport(uploadOrder(uploads).map((upload) => upload.output))
        : found.day.report;
  const place =
    found === undefined || found === 'all'
      ? found
      : {
          ...found,
          clash:
            found.machine.runtime !== null && nameClashes(tree).has(found.machine.runtime.name),
        };
  return (
    <div className="mx-auto w-full max-w-5xl animate-fade-in p-4 md:px-8 md:py-6">
      <ObjectDetail
        kind={kind}
        name={name}
        summary={findObject(report, kind, name)}
        place={place}
      />
    </div>
  );
}
