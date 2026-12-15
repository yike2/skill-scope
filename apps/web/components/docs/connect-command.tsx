'use client';

import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { CopyBlock } from '../copy-block.tsx';

function subscribe(): () => void {
  return () => {};
}

// The connect command for the server this page is served from, as on the Runtimes page. Before
// hydration it names a placeholder; the browser fills in its own origin.
export function ConnectCommand({
  withToken,
  copyLabel,
}: {
  withToken: boolean;
  copyLabel: string;
}): ReactNode {
  const origin = useSyncExternalStore(
    subscribe,
    () => window.location.origin,
    () => 'https://<server>',
  );
  return (
    <CopyBlock
      text={`skill-scope connect --server ${origin}${withToken ? ' --with-token' : ''}`}
      copyLabel={copyLabel}
    />
  );
}
