import type { ReactNode } from 'react';
import type { MachineNode } from '../src/report-tree.ts';
import { LocalTime } from './local-time.tsx';
import { Badge } from './ui/badge.tsx';

/**
 * A machine of the results tree as text: its name, "(created …)" when another Runtime has the same
 * name, and a "revoked" badge; "Revoked Runtime" when its Runtime row is gone (web-design 20).
 */
export function MachineName({
  runtime,
  clash,
}: {
  runtime: MachineNode['runtime'];
  clash: boolean;
}): ReactNode {
  if (runtime === null) return <span className="text-muted-foreground">Revoked Runtime</span>;
  return (
    <>
      <span className="font-mono break-all">{runtime.name}</span>
      {clash && (
        <span className="font-normal text-muted-foreground">
          {' '}
          (created <LocalTime iso={runtime.createdAt} />)
        </span>
      )}
      {runtime.revoked && (
        <>
          {' '}
          <Badge variant="neutral">revoked</Badge>
        </>
      )}
    </>
  );
}
