import type { ReactNode } from 'react';
import { Skeleton } from './ui/skeleton.tsx';

// What a signed-in data page shows until its first load answers (web-design section 12): a title
// bar and a frame of row placeholders, hidden from screen readers.
export function PageSkeleton(): ReactNode {
  return (
    <div aria-hidden className="mx-auto flex w-full max-w-5xl flex-col gap-4.5 p-4 md:px-8 md:py-6">
      <Skeleton className="h-6 w-48" />
      <div className="rounded-lg border bg-card">
        {[0, 1, 2, 3].map((row) => (
          <div
            key={row}
            className="flex min-h-11 items-center gap-3 border-b border-row-border px-4 last:border-0"
          >
            <Skeleton className="h-4 w-40" />
            <Skeleton className="ml-auto h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
