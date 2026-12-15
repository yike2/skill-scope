import type { ReactNode } from 'react';
import type { MachineNode } from '../src/report-tree.ts';
import { LocalTime } from './local-time.tsx';
import { Badge } from './ui/badge.tsx';

/** The machine as plain text for a button name or dialog title: its created time added on a name
 *  clash, "Revoked Runtime" when its Runtime row is gone. */
export function machineText(runtime: MachineNode['runtime'], clash: boolean): string {
  if (runtime === null) return 'Revoked Runtime';
  if (!clash) return runtime.name;
  const created = new Date(runtime.createdAt).toLocaleString('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return `${runtime.name} (created ${created})`;
}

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
