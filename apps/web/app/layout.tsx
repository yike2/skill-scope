import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ThemeProvider } from '../components/theme-provider.tsx';
import './globals.css';

export const metadata: Metadata = { title: 'Skill Scope' };

// suppressHydrationWarning: next-themes sets the class on <html> before React hydrates.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
