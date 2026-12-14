import type { ReactNode } from 'react';
import { AppShell } from '../../components/app-shell.tsx';

// Every signed-in page sits in the app shell; the route group keeps the URLs unchanged.
export default function SignedInLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
