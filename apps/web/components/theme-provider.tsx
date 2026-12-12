'use client';

import type { ReactNode } from 'react';

// The colour scheme provider of every page (web-design skill, rule 8).
export function ThemeProvider({ children }: { children: ReactNode }): ReactNode {
  void children;
  throw new Error('not implemented');
}
