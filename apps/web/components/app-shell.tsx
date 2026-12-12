'use client';

import type { ReactNode } from 'react';

// The app shell of the signed-in pages (web-design skill, rule 7).
export function AppShell({ children }: { children: ReactNode }): ReactNode {
  void children;
  throw new Error('not implemented');
}
