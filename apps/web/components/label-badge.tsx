'use client';

import { labelDescription } from '@skill-scope/report';
import type { LabelField } from '@skill-scope/report';
import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { labelText, labelTone } from '../src/report-view.ts';
import type { Label } from '../src/report-view.ts';
import { Badge } from './ui/badge.tsx';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip.tsx';

// A label as readable text in its tone's badge, with its count when given (web-design skill,
// rule 4). With its field, the badge is a button that shows the label's description in a tooltip
// on hover, focus and touch, and is described by it for screen readers.
export function LabelBadge({
  label,
  n,
  field,
  className,
}: {
  label: Label;
  n?: number;
  /** The label's field; without it (or for a label of another field) there is no tooltip. */
  field?: LabelField;
  className?: string;
}): ReactNode {
  const description = field === undefined ? undefined : labelDescription(field, label);
  const content = (
    <>
      {labelText(label)}
      {n !== undefined && (
        <>
          {' '}
          <span className="font-semibold tabular-nums">{n}</span>
        </>
      )}
    </>
  );
  if (description === undefined) {
    return (
      <Badge variant={labelTone(label)} className={className}>
        {content}
      </Badge>
    );
  }
  return (
    <DescribedBadge label={label} description={description} className={className}>
      {content}
    </DescribedBadge>
  );
}

function DescribedBadge({
  label,
  description,
  className,
  children,
}: {
  label: Label;
  description: string;
  className: string | undefined;
  children: ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const touch = useRef(false);
  const id = useId();
  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <Badge asChild variant={labelTone(label)} className={className}>
          <TooltipTrigger
            type="button"
            // While open, Radix adds the tooltip; while closed, the hidden copy describes the
            // button, so a screen reader reads the description once either way.
            aria-describedby={open ? undefined : id}
            // Radix opens a tooltip on hover and keyboard focus only; a tap opens it here, and a
            // tap elsewhere closes it.
            onPointerDown={(event) => {
              touch.current = event.pointerType === 'touch';
            }}
            onClick={(event) => {
              const tapped = touch.current;
              // A later Enter or Space on the focused badge is not a tap.
              touch.current = false;
              if (!tapped) return;
              event.preventDefault();
              setOpen(true);
            }}
          >
            {children}
          </TooltipTrigger>
        </Badge>
        <TooltipContent side="top">{description}</TooltipContent>
      </Tooltip>
      <span id={id} hidden>
        {description}
      </span>
    </TooltipProvider>
  );
}
