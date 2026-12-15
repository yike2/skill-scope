'use client';

import type { ReactNode } from 'react';

// One shell command or token with its copy button and note (web-design section 19).
export function CopyBlock(props: {
  caption?: string;
  text: string;
  copyLabel: string;
  failNote?: string;
}): ReactNode {
  void props;
  throw new Error('not implemented');
}
