'use client';

import { CopyIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { copyToClipboard } from '../src/clipboard.ts';
import { Button } from './ui/button.tsx';

const FAIL = 'Could not copy. Run skill-scope report on that machine.';
// The icon-only button's note floats beside it, so it goes after a while.
const NOTE_MS = 4000;

/** A Copy prompt button and its note (web-design section 20); nothing when the prompt is ''. */
export function CopyPromptButton({
  label,
  prompt,
  iconOnly = false,
}: {
  /** The accessible name, naming the scope, e.g. "Copy prompt for Skill x from work-laptop on 2026-12-10". */
  label: string;
  prompt: string;
  iconOnly?: boolean;
}): ReactNode {
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!iconOnly || note === '') return;
    const timer = setTimeout(() => setNote(''), NOTE_MS);
    return () => clearTimeout(timer);
  }, [iconOnly, note]);

  if (prompt === '') return null;

  async function copy() {
    setNote((await copyToClipboard(prompt)) ? 'Copied.' : FAIL);
  }

  if (iconOnly) {
    return (
      <span className="relative inline-flex">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          onClick={() => void copy()}
        >
          <CopyIcon aria-hidden />
        </Button>
        <span
          aria-live="polite"
          className="absolute top-full right-0 z-20 mt-1 w-max max-w-60 rounded-md bg-foreground px-2 py-1 text-xs text-background empty:hidden"
        >
          {note}
        </span>
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" aria-label={label} onClick={() => void copy()}>
        <CopyIcon data-icon="inline-start" aria-hidden />
        Copy prompt
      </Button>
      <span aria-live="polite" className="text-muted-foreground">
        {note}
      </span>
    </span>
  );
}
