'use client';

import { CopyIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { copyToClipboard } from '../src/clipboard.ts';
import { Button } from './ui/button.tsx';

const FAIL = 'Could not copy. Run skill-scope report on that machine.';
// The icon-only button's note floats to its left (inside the row, so the table never clips it)
// and goes after a while.
const NOTE_MS = 4000;
// The card previews this many lines of the prompt.
const PREVIEW_LINES = 4;

type Props = {
  /** The accessible name, naming the scope, e.g. "Copy prompt for work-laptop on 2026-12-10". */
  label: string;
  /** Builds the prompt: on a click, and for the card also on render for its preview. */
  getPrompt: () => string;
} & (
  | { variant: 'icon' }
  | {
      variant: 'card';
      /** One sentence on what the prompt is for, shown above the preview. */
      explanation: string;
      /** The button's visible text. */
      text: string;
    }
);

/** A Copy prompt button and its note (web-design section 20): icon-only in the results tree, or a
 *  card with a preview of the prompt on the detail pages and in the drawer. The caller shows it
 *  only when its scope has problems (hasProblems). */
export function CopyPromptButton(props: Props): ReactNode {
  const { label, getPrompt, variant } = props;
  const [note, setNote] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    const copied = await copyToClipboard(getPrompt());
    setNote(copied ? 'Copied.' : FAIL);
    if (variant === 'icon') {
      // Each click restarts the time the note stays.
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setNote(''), NOTE_MS);
    }
  }

  if (variant === 'icon') {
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
          className="absolute top-1/2 right-full z-20 mr-1 w-max max-w-60 -translate-y-1/2 rounded-md bg-foreground px-2 py-1 text-xs text-background empty:hidden"
        >
          {note}
        </span>
      </span>
    );
  }
  // Plain React text, never HTML or Markdown (docs/dev/security.md A05).
  const preview = getPrompt().split('\n').slice(0, PREVIEW_LINES).join('\n');
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-primary/40 bg-card p-3">
      <p className="text-sm">{props.explanation}</p>
      {/* The padding sits on a wrapper, so it never shows the clamped fifth line. */}
      <div className="rounded-r-md border-l-3 border-primary bg-quote-bg px-3.5 py-2.5">
        <pre className="line-clamp-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
          {preview}
        </pre>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button aria-label={label} onClick={() => void copy()}>
          <CopyIcon data-icon="inline-start" aria-hidden />
          {props.text}
        </Button>
        <span aria-live="polite" className="text-sm text-muted-foreground">
          {note}
        </span>
      </div>
    </div>
  );
}
