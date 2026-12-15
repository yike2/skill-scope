'use client';

import { buildReport, formatUsd } from '@skill-scope/report';
import type { ReactNode } from 'react';
import { dayParam, nameClashes, reportTree } from '../src/report-tree.ts';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import { MachineName } from './machine-name.tsx';
import { PageSkeleton } from './page-skeleton.tsx';
import { ReportList } from './report-list.tsx';
import { useUploads } from './use-uploads.ts';

const COST = 'text-muted-foreground tabular-nums';

function Day({ machine, day }: { machine: MachineNode; day: DayNode }) {
  return (
    <details open className="border-t px-4">
      <summary className="cursor-pointer py-3">
        <h3 className="inline font-mono text-sm">{day.day}</h3>
      </summary>
      <div className="flex flex-col gap-3 pb-4">
        <p className={COST}>Estimated cost {formatUsd(day.costUsd)}</p>
        <ReportList report={day.report} linkParam={dayParam(machine, day)} />
      </div>
    </details>
  );
}

function Machine({ machine, clash }: { machine: MachineNode; clash: boolean }) {
  return (
    <section className="rounded-lg border bg-card">
      <details open>
        <summary className="cursor-pointer px-4 py-3">
          <h2 className="inline text-sm font-semibold">
            <MachineName runtime={machine.runtime} clash={clash} />
          </h2>
        </summary>
        <p className={`${COST} px-4 pb-3`}>Estimated cost {formatUsd(machine.costUsd)}</p>
        {machine.days.map((day) => (
          <Day key={day.day} machine={machine} day={day} />
        ))}
      </details>
    </section>
  );
}

// The Evaluation Results tree: machine → day → table (docs/tech/web.md 1.7, web-design 20).
export function ResultsPage(): ReactNode {
  const { uploads, failed } = useUploads();

  if (uploads === null && !failed) return <PageSkeleton />;
  const tree = uploads === null ? [] : reportTree(uploads);
  const clashes = nameClashes(tree);
  return (
    <div className="mx-auto flex w-full max-w-5xl animate-fade-in flex-col gap-4.5 p-4 md:px-8 md:py-6">
      <h1 className="text-lg font-semibold">Evaluation Results</h1>
      {uploads === null ? (
        <p>Could not load the Evaluation Results. Try again.</p>
      ) : tree.length === 0 ? (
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
            />
          ))}
        </>
      )}
    </div>
  );
}
