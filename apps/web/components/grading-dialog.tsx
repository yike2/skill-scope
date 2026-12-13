'use client';

import type { ReactNode } from 'react';
import type { Runtime } from '../src/api.ts';

export function GradingDialog({
  runtime,
  onStarted,
}: {
  runtime: Runtime;
  onStarted: () => void;
}): ReactNode {
  void runtime;
  void onStarted;
  throw new Error('not implemented');
}
