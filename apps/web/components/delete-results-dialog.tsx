/* eslint-disable @typescript-eslint/no-unused-vars -- stub (#126); removed with the implementation */
'use client';

import type { ReactNode } from 'react';
import type { DeleteOutputs } from '../src/api.ts';

// Deletes results from the server after a confirmation (docs/tech/web.md 1.6, 1.7).
export function DeleteResultsDialog(_props: {
  label: string; // the trigger's accessible name
  iconOnly?: boolean; // an icon button named by label, for table rows
  title: string;
  sessionIds: string[];
  target?: DeleteOutputs['target'];
  onDeleted: () => void;
}): ReactNode {
  throw new Error('not implemented');
}
