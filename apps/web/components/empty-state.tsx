import type { ReactNode } from 'react';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from './ui/empty.tsx';

// An empty note: one icon tile and one line in a bordered shadcn Empty (web-design section 12).
export function EmptyState({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}): ReactNode {
  return (
    <Empty className="animate-fade-in rounded-lg border">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
