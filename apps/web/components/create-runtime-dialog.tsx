'use client';

import { CopyIcon, PlusIcon, XIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { ErrorBody } from '../src/api.ts';
import { copyToClipboard } from '../src/clipboard.ts';
import { INSTALL_COMMAND } from '../src/install-command.ts';
import { Button } from './ui/button.tsx';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog.tsx';
import { Field, FieldDescription, FieldGroup, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';

const LOGIN_URL = '/login?next=%2Fruntimes';
const SOMETHING_WRONG = 'Something went wrong. Try again.';
const CODE = 'rounded-sm bg-quote-bg px-1.5 py-0.5 font-mono text-xs break-all';

// What the create answered: the token, login, or a message to show.
async function create(name: string): Promise<{ token: string } | 'login' | string> {
  try {
    const response = await fetch('/api/runtimes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (response.status === 401) return 'login';
    if (response.status === 201) {
      const { token } = (await response.json()) as { token: string };
      return { token };
    }
    if (response.status !== 400) return SOMETHING_WRONG;
    return ((await response.json()) as ErrorBody).error.message;
  } catch {
    return SOMETHING_WRONG;
  }
}

// Create a Runtime by name; its token is shown once, apart from the connect command, and lives
// only in this component's state until the dialog closes.
export function CreateRuntimeDialog({ onCreated }: { onCreated: () => void }): ReactNode {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState('');

  // While the create runs a close is ignored, so the token it answers cannot be lost.
  function change(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (!next) {
      setName('');
      setMessage('');
      setToken(null);
      setCopyNote('');
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    setBusy(true);
    const outcome = await create(name);
    setBusy(false);
    if (outcome === 'login') router.replace(LOGIN_URL);
    else if (typeof outcome === 'string') setMessage(outcome);
    else {
      setToken(outcome.token);
      onCreated();
    }
  }

  async function copy(text: string) {
    const copied = await copyToClipboard(text);
    setCopyNote(copied ? 'Copied.' : 'Could not copy. Select the token and copy it.');
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon data-icon="inline-start" aria-hidden />
          Create Runtime
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Create Runtime</DialogTitle>
          <DialogDescription>
            {token === null
              ? 'Name the machine you want to connect.'
              : 'Copy this token now. It is shown only once.'}
          </DialogDescription>
        </DialogHeader>
        {token === null ? (
          <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="runtime-name">Name</FieldLabel>
                <Input
                  id="runtime-name"
                  autoComplete="off"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <FieldDescription>1 to 100 characters, such as work-laptop.</FieldDescription>
              </Field>
            </FieldGroup>
            {message !== '' && (
              <p role="alert" className="text-destructive">
                {message}
              </p>
            )}
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                Create
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <>
            <div className="flex min-w-0 flex-col gap-2">
              <p className="text-xs font-medium">Token</p>
              <code className={CODE}>{token}</code>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" size="sm" onClick={() => void copy(token)}>
                  <CopyIcon data-icon="inline-start" aria-hidden />
                  Copy token
                </Button>
                <p aria-live="polite" className="text-muted-foreground">
                  {copyNote}
                </p>
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <p className="text-xs font-medium">Install the CLI</p>
              <code className={CODE}>{INSTALL_COMMAND}</code>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <p className="text-xs font-medium">Connect the machine</p>
              <code className={CODE}>
                {`skill-scope connect --server ${window.location.origin} --with-token`}
              </code>
              <p className="text-muted-foreground">Paste the token when it asks for it.</p>
            </div>
            <DialogFooter>
              <Button onClick={() => change(false)}>Done</Button>
            </DialogFooter>
          </>
        )}
        <DialogClose asChild>
          <Button variant="ghost" size="icon-sm" className="absolute top-2 right-2" disabled={busy}>
            <XIcon aria-hidden />
            <span className="sr-only">Close</span>
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
