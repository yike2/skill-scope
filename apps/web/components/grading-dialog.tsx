'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { ErrorBody, Runtime } from '../src/api.ts';
import { GRADING_DEFAULTS, MODEL_ALIASES, checkGradingOptions } from '../src/grading-options.ts';
import { Button } from './ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog.tsx';
import { Field, FieldDescription, FieldGroup, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';
import { NativeSelect, NativeSelectOption } from './ui/native-select.tsx';

const LOGIN_URL = '/login?next=%2Fruntimes';
const SOMETHING_WRONG = 'Something went wrong. Try again.';
const CONFLICTS: Record<string, string> = {
  runtime_offline: 'This Runtime is offline. Start its daemon, then try again.',
  run_in_progress:
    'This Runtime already has a grading run waiting or running. Wait for it to finish.',
};

// The CLI's integer rule: digits only become a number; anything else stays text, which
// checkGradingOptions refuses as a string.
function limitValue(text: string): number | string {
  return /^\d+$/.test(text) ? Number(text) : text;
}

// What the start answered: close the dialog, go to login, or a message to show.
async function start(runtimeId: string, body: unknown): Promise<'close' | 'login' | string> {
  try {
    const response = await fetch(
      `/api/runtimes/${encodeURIComponent(runtimeId)}/grading-requests`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    if (response.status === 202 || response.status === 404) return 'close';
    if (response.status === 401) return 'login';
    if (response.status !== 400 && response.status !== 409) return SOMETHING_WRONG;
    const { error } = (await response.json()) as ErrorBody;
    if (response.status === 400) return error.message;
    return CONFLICTS[error.code] ?? SOMETHING_WRONG;
  } catch {
    return SOMETHING_WRONG;
  }
}

// The form, mounted only while the dialog is open, so closing resets it.
function GradingForm({ runtime, onClose }: { runtime: Runtime; onClose: () => void }) {
  const router = useRouter();
  const [model, setModel] = useState('default');
  const [modelName, setModelName] = useState('');
  const [days, setDays] = useState(String(GRADING_DEFAULTS.days));
  const [skip, setSkip] = useState(String(GRADING_DEFAULTS.skipChangedWithinMinutes));
  const [limit, setLimit] = useState(String(GRADING_DEFAULTS.limit));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const options = checkGradingOptions({
      // The default sends no model: the daemon picks haiku, or sonnet when haiku is not available.
      model: model === 'default' ? undefined : model === 'other' ? modelName.trim() : model,
      days: limitValue(days),
      skipChangedWithinMinutes: limitValue(skip),
      limit: limitValue(limit),
    });
    if (typeof options === 'string') {
      setMessage(options);
      return;
    }
    setMessage('');
    setBusy(true);
    const outcome = await start(runtime.id, options);
    setBusy(false);
    if (outcome === 'close') onClose();
    else if (outcome === 'login') router.replace(LOGIN_URL);
    else setMessage(outcome);
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="model">Model</FieldLabel>
          <NativeSelect
            id="model"
            className="w-full"
            value={model}
            onChange={(event) => setModel(event.target.value)}
          >
            <NativeSelectOption value="default">Default: haiku, then sonnet</NativeSelectOption>
            {MODEL_ALIASES.map((alias) => (
              <NativeSelectOption key={alias} value={alias}>
                {alias}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="other">Other</NativeSelectOption>
          </NativeSelect>
        </Field>
        {model === 'other' && (
          <Field>
            <FieldLabel htmlFor="model-name">Model name</FieldLabel>
            <Input
              id="model-name"
              spellCheck={false}
              autoComplete="off"
              value={modelName}
              onChange={(event) => setModelName(event.target.value)}
            />
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="days">Days</FieldLabel>
          <Input
            id="days"
            inputMode="numeric"
            autoComplete="off"
            value={days}
            onChange={(event) => setDays(event.target.value)}
          />
          <FieldDescription>At least 1</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="skip">Skip Sessions changed within (minutes)</FieldLabel>
          <Input
            id="skip"
            inputMode="numeric"
            autoComplete="off"
            value={skip}
            onChange={(event) => setSkip(event.target.value)}
          />
          <FieldDescription>At least 0</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="limit">Limit</FieldLabel>
          <Input
            id="limit"
            inputMode="numeric"
            autoComplete="off"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
          />
          <FieldDescription>At least 1</FieldDescription>
        </Field>
      </FieldGroup>
      {message !== '' && (
        <p role="alert" className="text-destructive">
          {message}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          Start
        </Button>
      </DialogFooter>
    </form>
  );
}

// Start grading on one Runtime (docs/tech/web.md 1.4). The name and every message are React text.
export function GradingDialog({
  runtime,
  onStarted,
}: {
  runtime: Runtime;
  onStarted: () => void;
}): ReactNode {
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
    onStarted();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={!runtime.online}>
          Start grading
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start grading</DialogTitle>
          <DialogDescription>
            On <span className="break-all">{runtime.name}</span>. Grading runs on that machine and
            uses its model access.
          </DialogDescription>
        </DialogHeader>
        <GradingForm runtime={runtime} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}
