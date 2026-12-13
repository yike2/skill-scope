'use client';

import type { ReactNode } from 'react';

// The card of the /authorize page: enter a user code, then Authorize or Deny the request.
export function AuthorizeCard({ code }: { code: string | null }): ReactNode {
  void code;
  throw new Error('not implemented');
}
