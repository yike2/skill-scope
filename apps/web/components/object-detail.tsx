import type { ReactNode } from 'react';
import type { ObjectKind, Summary } from '../src/report-view.ts';

export function ObjectDetail(props: {
  kind: ObjectKind;
  name: string;
  summary: Summary | undefined;
}): ReactNode {
  void props;
  throw new Error('not implemented');
}
