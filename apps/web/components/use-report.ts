import type { Report } from '@skill-scope/report';

export function useReport(): { report: Report | null; failed: boolean } {
  throw new Error('not implemented');
}
