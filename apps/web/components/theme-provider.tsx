'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type { ReactNode } from 'react';

// The colour scheme provider of every page (web-design skill, rule 8): follows the system until a
// choice is saved in localStorage under `theme`.
export function ThemeProvider({ children }: { children: ReactNode }): ReactNode {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
