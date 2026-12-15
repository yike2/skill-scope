import type { ReactNode } from 'react';

// An empty note: one icon tile and one line in a bordered shadcn Empty (web-design section 12).
export function EmptyState(props: { icon: ReactNode; children: ReactNode }): ReactNode {
  void props;
  throw new Error('not implemented');
}
