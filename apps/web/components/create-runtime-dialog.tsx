'use client';

import type { ReactNode } from 'react';

export function CreateRuntimeDialog({ onCreated }: { onCreated: () => void }): ReactNode {
  void onCreated;
  throw new Error('not implemented');
}
