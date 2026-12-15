'use client';

import type { ReactNode, RefObject } from 'react';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import { findObject } from '../src/report-view.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { KIND_TITLES, ObjectDetailBody } from './object-detail.tsx';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet.tsx';

/** The object a row's name opened, with the machine and day of its table. */
export interface OpenObject {
  kind: ObjectKind;
  name: string;
  machine: MachineNode;
  day: DayNode;
  clash: boolean; // another Runtime has the same name (nameClashes)
}

// One object's details for one machine and day, in a drawer on the right of /results
// (docs/tech/web.md 1.7, web-design 24). Every value is React text.
export function DetailsDrawer({
  open,
  onClose,
  returnFocus,
}: {
  open: OpenObject | null; // null: closed
  onClose: () => void;
  /** The name link that opened it; focus goes back to it when the drawer closes. */
  returnFocus: RefObject<HTMLElement | null>;
}): ReactNode {
  const summary = open === null ? undefined : findObject(open.day.report, open.kind, open.name);
  return (
    <Sheet
      open={open !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {open !== null && (
        <SheetContent
          side="right"
          // The drawer itself takes focus: Radix would focus its first button, which can be a label
          // badge, whose tooltip would then open.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
          // There is no SheetTrigger, so Radix would focus nothing; the name gets focus back.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus.current?.focus();
          }}
          className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        >
          <SheetHeader className="pr-12">
            <SheetTitle asChild>
              <h2 className="text-lg font-semibold break-all">{open.name}</h2>
            </SheetTitle>
            <SheetDescription>{KIND_TITLES[open.kind]}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            {summary !== undefined && (
              <ObjectDetailBody
                kind={open.kind}
                name={open.name}
                summary={summary}
                place={{ machine: open.machine, day: open.day, clash: open.clash }}
              />
            )}
          </div>
        </SheetContent>
      )}
    </Sheet>
  );
}
