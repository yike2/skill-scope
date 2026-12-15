'use client';

import { buildReport, formatUsd } from '@skill-scope/report';
import type { ReactNode } from 'react';
import { dayParam, nameClashes, reportTree } from '../src/report-tree.ts';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { DeleteResultsDialog } from './delete-results-dialog.tsx';
import { MachineName } from './machine-name.tsx';
import { PageSkeleton } from './page-skeleton.tsx';
import { ReportList } from './report-list.tsx';
import { useUploads } from './use-uploads.ts';

const COST = 'text-muted-foreground tabular-nums';
// The first line inside a level: its cost and its Delete button, outside the summary.
const LINE = 'flex flex-wrap items-center justify-between gap-2';

const KIND_WORDS: Record<ObjectKind, string> = {
  skill: 'Skill',
  subagent: 'Subagent',
  rule_file: 'Rule File',
};

/** The machine as plain text for a dialog title: its created time added on a name clash. */
function machineText(machine: MachineNode, clash: boolean): string {
  if (machine.runtime === null) return 'Revoked Runtime';
  if (!clash) return machine.runtime.name;
  const created = new Date(machine.runtime.createdAt).toLocaleString('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return `${machine.runtime.name} (created ${created})`;
}

function targetOf(kind: ObjectKind, name: string) {
  return kind === 'rule_file' ? { kind: 'rule_file' as const, path: name } : { kind, name };
}

function Day({
  machine,
  machineName,
  day,
  onDeleted,
}: {
  machine: MachineNode;
  machineName: string;
  day: DayNode;
  onDeleted: () => void;
}) {
  return (
    <details open className="border-t px-4">
      <summary className="cursor-pointer py-3">
        <h3 className="inline font-mono text-sm">{day.day}</h3>
      </summary>
      <div className="flex flex-col gap-3 pb-4">
        <div className={LINE}>
          <p className={COST}>Estimated cost {formatUsd(day.costUsd)}</p>
          <DeleteResultsDialog
            label="Delete day results"
            title={`Delete the results of ${machineName} on ${day.day}?`}
            sessionIds={day.sessionIds}
            onDeleted={onDeleted}
          />
        </div>
        <ReportList
          report={day.report}
          linkParam={dayParam(machine, day)}
          rowAction={({ kind, name }) => (
            <DeleteResultsDialog
              label={`Delete results of ${KIND_WORDS[kind]} ${name} on ${day.day}`}
              iconOnly
              title={`Delete the results of ${KIND_WORDS[kind]} ${name} from ${machineName} on ${day.day}?`}
              sessionIds={day.sessionIds}
              target={targetOf(kind, name)}
              onDeleted={onDeleted}
            />
          )}
        />
      </div>
    </details>
  );
}

function Machine({
  machine,
  clash,
  onDeleted,
}: {
  machine: MachineNode;
  clash: boolean;
  onDeleted: () => void;
}) {
  const machineName = machineText(machine, clash);
  return (
    <section className="rounded-lg border bg-card">
      <details open>
        <summary className="cursor-pointer px-4 py-3">
          <h2 className="inline text-sm font-semibold">
            <MachineName runtime={machine.runtime} clash={clash} />
          </h2>
        </summary>
        <div className={`${LINE} px-4 pb-3`}>
          <p className={COST}>Estimated cost {formatUsd(machine.costUsd)}</p>
          <DeleteResultsDialog
            label="Delete machine results"
            title={`Delete all results of ${machineName}?`}
            sessionIds={machine.sessionIds}
            onDeleted={onDeleted}
          />
        </div>
        {machine.days.map((day) => (
          <Day
            key={day.day}
            machine={machine}
            machineName={machineName}
            day={day}
            onDeleted={onDeleted}
          />
        ))}
      </details>
    </section>
  );
}

// The Evaluation Results tree: machine → day → table (docs/tech/web.md 1.7, web-design 20).
export function ResultsPage(): ReactNode {
  const { uploads, failed, reload } = useUploads();

  if (uploads === null && !failed) return <PageSkeleton />;
  const tree = uploads === null ? [] : reportTree(uploads);
  const clashes = nameClashes(tree);
  return (
    <div className="mx-auto flex w-full max-w-5xl animate-fade-in flex-col gap-4.5 p-4 md:px-8 md:py-6">
      <h1 className="text-lg font-semibold">Evaluation Results</h1>
      {/* Also after a failed reload, above the tree it last read. */}
      {failed && <p role="alert">Could not load the Evaluation Results. Try again.</p>}
      {uploads === null ? null : tree.length === 0 ? (
        <ReportList report={buildReport([])} />
      ) : (
        <>
          <p className="text-muted-foreground">
            Costs are the estimated cost of the graded Sessions. It is the API price of the tokens;
            with a Claude subscription it is not money charged.
          </p>
          {tree.map((machine) => (
            <Machine
              key={machine.runtime?.id ?? 'none'}
              machine={machine}
              clash={machine.runtime !== null && clashes.has(machine.runtime.name)}
              onDeleted={reload}
            />
          ))}
        </>
      )}
    </div>
  );
}
