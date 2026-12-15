import type { LabelField } from '@skill-scope/report';
import type { ReactNode } from 'react';
import { labelText, labelTone } from '../src/report-view.ts';
import type { Label } from '../src/report-view.ts';
import { Badge } from './ui/badge.tsx';

// A label as readable text in its tone's badge, with its count when given (web-design skill, rule 4).
export function LabelBadge({
  label,
  n,
}: {
  label: Label;
  n?: number;
  field?: LabelField;
}): ReactNode {
  return (
    <Badge variant={labelTone(label)}>
      {labelText(label)}
      {n !== undefined && (
        <>
          {' '}
          <span className="font-semibold tabular-nums">{n}</span>
        </>
      )}
    </Badge>
  );
}
