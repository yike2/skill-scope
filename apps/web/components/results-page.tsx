'use client';

import { buildReport } from '@skill-scope/report';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { dayParam, nameClashes, reportTree } from '../src/report-tree.ts';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { hasProblems, improvePrompt } from '../src/improve-prompt.ts';
import { CopyPromptButton } from './copy-prompt-button.tsx';
import { DeleteResultsDialog } from './delete-results-dialog.tsx';
import { DetailsDrawer } from './details-drawer.tsx';
import type { OpenObject } from './details-drawer.tsx';
import { MachineName, machineText } from './machine-name.tsx';
import { KIND_TITLES } from './object-detail.tsx';
import { PageSkeleton } from './page-skeleton.tsx';
import { ReportList } from './report-list.tsx';
import { ResultsNav } from './results-nav.tsx';
import { useUploads } from './use-uploads.ts';

function targetOf(kind: ObjectKind, name: string) {
  return kind === 'rule_file' ? { kind: 'rule_file' as const, path: name } : { kind, name };
}

type Open = (object: OpenObject, link: HTMLAnchorElement) => void;

function Day({
  machine,
  machineName,
  clash,
  day,
  onDeleted,
  onOpen,
}: {
  machine: MachineNode;
  machineName: string;
  clash: boolean;
  day: DayNode;
  onDeleted: () => void;
  onOpen: Open;
}) {
  return (
    <details open className="relative border-t first:border-t-0">
      <summary className="cursor-pointer py-3 pr-18">
        <h3 className="inline font-mono text-sm">{day.day}</h3>
      </summary>
      {/* Outside the summary, over the end of its row (web-design 20). */}
      <div className="absolute top-2 right-0 flex items-center gap-1">
        {hasProblems([day.report]) && (
          <CopyPromptButton
            variant="icon"
            label={`Copy prompt for ${machineName} on ${day.day}`}
            getPrompt={() => improvePrompt(machine.runtime, [day.report])}
          />
        )}
        <DeleteResultsDialog
          label={`Delete results of ${machineName} on ${day.day}`}
          title={`Delete the results of ${machineName} on ${day.day}?`}
          sessionIds={day.sessionIds}
          onDeleted={onDeleted}
        />
      </div>
      <div className="pb-4">
        <ReportList
          report={day.report}
          linkParam={dayParam(machine, day)}
          onRowOpen={(row, link) => onOpen({ ...row, machine, day, clash }, link)}
          rowPrompt={({ kind, name }) =>
            hasProblems([day.report], { kind, key: name }) && (
              <CopyPromptButton
                variant="icon"
                label={`Copy a prompt to fix ${KIND_TITLES[kind]} ${name} with your agent (from ${machineName} on ${day.day})`}
                getPrompt={() => improvePrompt(machine.runtime, [day.report], { kind, key: name })}
              />
            )
          }
          rowAction={({ kind, name }) => (
            <DeleteResultsDialog
              label={`Delete results of ${KIND_TITLES[kind]} ${name} on ${day.day}`}
              title={`Delete the results of ${KIND_TITLES[kind]} ${name} from ${machineName} on ${day.day}?`}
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
  onOpen,
}: {
  machine: MachineNode;
  clash: boolean;
  onDeleted: () => void;
  onOpen: Open;
}) {
  const machineName = machineText(machine.runtime, clash);
  return (
    <section className="relative rounded-lg border bg-card">
      <details open>
        <summary className="cursor-pointer py-3 pr-20 pl-4">
          <h2 className="inline text-sm font-semibold">
            <MachineName runtime={machine.runtime} clash={clash} />
          </h2>
        </summary>
        <div className="absolute top-2 right-4 flex items-center gap-1">
          {hasProblems(machine.days.map((d) => d.report)) && (
            <CopyPromptButton
              variant="icon"
              label={`Copy prompt for ${machineName}`}
              getPrompt={() =>
                improvePrompt(
                  machine.runtime,
                  machine.days.map((d) => d.report),
                )
              }
            />
          )}
          <DeleteResultsDialog
            label={`Delete all results of ${machineName}`}
            title={`Delete all results of ${machineName}?`}
            sessionIds={machine.sessionIds}
            onDeleted={onDeleted}
          />
        </div>
        {/* The days, indented under the machine like a nested list. */}
        <div className="mr-4 ml-4 border-l pl-2 md:ml-5 md:pl-4">
          {machine.days.map((day) => (
            <Day
              key={day.day}
              machine={machine}
              machineName={machineName}
              clash={clash}
              day={day}
              onDeleted={onDeleted}
              onOpen={onOpen}
            />
          ))}
        </div>
      </details>
    </section>
  );
}

// The Evaluation Results tree: machine → day → table (docs/tech/web.md 1.7, web-design 20).
export function ResultsPage(): ReactNode {
  const { uploads, failed, reload } = useUploads();
  const [opened, setOpened] = useState<OpenObject | null>(null);
  const nameLink = useRef<HTMLAnchorElement | null>(null);

  function open(object: OpenObject, link: HTMLAnchorElement) {
    nameLink.current = link;
    setOpened(object);
  }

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
          {tree.map((machine) => (
            <Machine
              key={machine.runtime?.id ?? 'none'}
              machine={machine}
              clash={machine.runtime !== null && clashes.has(machine.runtime.name)}
              onDeleted={reload}
              onOpen={open}
            />
          ))}
          <ResultsNav />
          <DetailsDrawer open={opened} onClose={() => setOpened(null)} returnFocus={nameLink} />
        </>
      )}
    </div>
  );
}
