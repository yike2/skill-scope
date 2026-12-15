'use client';

import { CopyIcon } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { copyToClipboard } from '../src/clipboard.ts';
import { Button } from './ui/button.tsx';

// One shell command or token with its copy button and note (web-design section 19).
export function CopyBlock({
  caption,
  text,
  copyLabel,
  failNote = 'Could not copy. Select the command and copy it.',
}: {
  caption?: string;
  text: string;
  copyLabel: string;
  failNote?: string;
}): ReactNode {
  const [note, setNote] = useState('');

  async function copy() {
    setNote((await copyToClipboard(text)) ? 'Copied.' : failNote);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {caption !== undefined && <p className="text-xs font-medium">{caption}</p>}
      <code className="rounded-sm bg-quote-bg px-1.5 py-0.5 font-mono text-xs wrap-anywhere select-all">
        {text}
      </code>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          <CopyIcon data-icon="inline-start" aria-hidden />
          {copyLabel}
        </Button>
        <p aria-live="polite" className="text-muted-foreground">
          {note}
        </p>
      </div>
    </div>
  );
}
