import type { Report } from '@skill-scope/report';
import type { ReactNode } from 'react';

// The public landing page at / (docs/tech/web.md 1.7, web-design skill).
export function LandingPage({
  loggedIn,
  report,
}: {
  loggedIn: boolean;
  report: Report;
}): ReactNode {
  void loggedIn;
  void report;
  throw new Error('not implemented');
}
