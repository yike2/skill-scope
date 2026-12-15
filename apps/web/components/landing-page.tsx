import type { Report } from '@skill-scope/report';
import { SearchIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { INSTALL_COMMAND } from '../src/install-command.ts';
import { CopyBlock } from './copy-block.tsx';
import { ReportList } from './report-list.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';

const GITHUB = 'https://github.com/yike2/skill-scope';
const CONTENT = 'mx-auto w-full max-w-5xl px-4 md:px-8';
const SECTION = `${CONTENT} flex flex-col gap-4 border-t py-12 md:py-16`;

const STEPS: { title: string; text: string; copyLabel: string; note: string }[] = [
  {
    title: 'Install the CLI',
    text: INSTALL_COMMAND,
    copyLabel: 'Copy install command',
    note: 'Needs Node 22.22.2 or later and Claude Code.',
  },
  {
    title: 'Grade recent Sessions on your machine',
    text: 'skill-scope grade --model sonnet',
    copyLabel: 'Copy grade command',
    note: 'Grades up to 20 Sessions from the last 7 days, skipping any changed in the last 30 minutes.',
  },
  {
    title: 'Read an Evaluation Result per Skill, Subagent and Rule File instruction',
    text: 'skill-scope report',
    copyLabel: 'Copy report command',
    note: 'Prints them, with the quote and Session behind each problem.',
  },
];

// Log in and Register without the login cookie; Open Evaluation Results with it.
function Actions({ loggedIn, size }: { loggedIn: boolean; size: 'sm' | 'default' }): ReactNode {
  if (loggedIn) {
    return (
      <Button size={size} asChild>
        <Link href="/results">Open Evaluation Results</Link>
      </Button>
    );
  }
  return size === 'sm' ? (
    <>
      <Button variant="ghost" size="sm" asChild>
        <Link href="/login">Log in</Link>
      </Button>
      <Button size="sm" asChild>
        <Link href="/register">Register</Link>
      </Button>
    </>
  ) : (
    <>
      <Button asChild>
        <Link href="/register">Register</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link href="/login">Log in</Link>
      </Button>
    </>
  );
}

// The public landing page at / (docs/tech/web.md 1.7, web-design skill section 18). The product
// picture is the real ReportList over the mock Report, made inert so nothing in it can be used.
export function LandingPage({
  loggedIn,
  report,
}: {
  loggedIn: boolean;
  report: Report;
}): ReactNode {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="h-14 border-b">
        <div className={`${CONTENT} flex h-full items-center justify-between gap-2`}>
          <div className="flex items-center gap-2">
            <SearchIcon aria-hidden className="text-primary" />
            <span className="font-mono font-semibold">Skill Scope</span>
          </div>
          <div className="flex items-center gap-2">
            <Actions loggedIn={loggedIn} size="sm" />
          </div>
        </div>
      </header>
      <main className="flex-1">
        <section className={`${CONTENT} flex flex-col gap-4 pt-12 pb-8 md:pt-20`}>
          <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">
            See how your Skills, Subagents and Rule Files perform in real Sessions.
          </h1>
          <p className="max-w-2xl text-base text-muted-foreground">
            Skill Scope reads the Claude Code Sessions on your machine and gives every Skill,
            Subagent and Rule File instruction its own Evaluation Result, so you can see which ones
            help and which need changes.
          </p>
          <div className="flex flex-wrap gap-3">
            <Actions loggedIn={loggedIn} size="default" />
          </div>
        </section>
        <figure className={`${CONTENT} flex flex-col gap-2 pb-12 md:pb-16`}>
          <div inert className="rounded-lg border bg-muted p-2 md:p-3">
            <ReportList report={report} />
          </div>
          <figcaption className="text-xs text-muted-foreground">
            The Evaluation Results page, shown with mock data.
          </figcaption>
        </figure>
        <section className={SECTION}>
          <h2 className="text-xl font-semibold">How it works</h2>
          <ol className="grid gap-4 md:grid-cols-3">
            {STEPS.map(({ title, text, copyLabel, note }, i) => (
              <li key={title} className="flex">
                <Card className="w-full">
                  <CardHeader>
                    <span className="font-mono text-xs text-muted-foreground">{i + 1}</span>
                    <CardTitle>
                      <h3>{title}</h3>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3 leading-relaxed">
                    <CopyBlock text={text} copyLabel={copyLabel} />
                    <p>{note}</p>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ol>
        </section>
        <section className={SECTION}>
          <h2 className="text-xl font-semibold">Grading runs on your machine</h2>
          <p className="max-w-2xl">
            Skill Scope reads and grades your Sessions on your machine. Raw Sessions and code are
            not uploaded to the Skill Scope server.
          </p>
        </section>
      </main>
      <footer className="border-t py-6 text-sm text-muted-foreground">
        <div className={`${CONTENT} flex items-center justify-between gap-4`}>
          <span className="font-mono">Skill Scope</span>
          <a href={GITHUB} className="underline-offset-4 hover:underline">
            GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}
