import { renderMarkdown } from '@skill-scope/report';
import type { Report } from '@skill-scope/report';
import { ArrowRightIcon, TerminalIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { DEFAULT_MAX_COST_USD, GRADING_DEFAULTS } from '../src/grading-options.ts';
import { INSTALL_COMMAND, NODE_VERSION } from '../src/install-command.ts';
import type { Label } from '../src/report-view.ts';
import { CopyBlock } from './copy-block.tsx';
import { LabelBadge } from './label-badge.tsx';
import { ReportList } from './report-list.tsx';
import { Actions, CONTENT, SiteHeader } from './site-header.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';

const GITHUB = 'https://github.com/yike2/skill-scope';
const SECTION = `${CONTENT} flex flex-col gap-4 border-t py-12 md:py-16`;
const TERM = 'text-xs text-muted-foreground';

const DEFAULT_COST_CAP = `$${DEFAULT_MAX_COST_USD}`;
const { days, limit, skipChangedWithinMinutes } = GRADING_DEFAULTS;

const STATS: { number: string; line: string }[] = [
  { number: `${days} days`, line: `Sessions from the last ${days} days are graded, newest first.` },
  { number: `${limit}`, line: 'Sessions at most per run.' },
  {
    number: `${skipChangedWithinMinutes} min`,
    line: 'A Session whose log changed more recently is skipped, as it may still be in use.',
  },
  {
    number: DEFAULT_COST_CAP,
    line: 'The estimated-cost cap of a run, unless you set another in the CLI.',
  },
];

const KINDS: { title: string; text: string; labels: Label[] }[] = [
  {
    title: 'Skill',
    text: 'A packaged instruction set the agent loads when a task matches. Was it used when it should have been, and followed once loaded?',
    labels: ['used_as_needed', 'missed', 'unwarranted', 'not_relevant', 'followed', 'not_followed'],
  },
  {
    title: 'Subagent',
    text: 'A named agent the main agent can delegate a task to. Was it called when it should have been, and did it do the task well?',
    labels: ['used_as_needed', 'missed', 'unwarranted', 'not_relevant', 'done_well', 'done_poorly'],
  },
  {
    title: 'Rule File instruction',
    text: 'Each instruction in a file loaded in every Session, such as CLAUDE.md or AGENTS.md, graded on its own.',
    labels: ['followed', 'violated', 'not_applicable'],
  },
];

type Box = { title: string; text: string; mono?: boolean };

const MODES: { title: string; boxes: Box[] }[] = [
  {
    title: 'Local mode',
    boxes: [
      { title: 'Session logs', text: 'Claude Code writes them on your machine.' },
      {
        title: 'skill-scope grade',
        text: 'Picks recent Sessions and grades them with your own Claude Code.',
        mono: true,
      },
      { title: 'Local store', text: '~/.skill-scope/skill-scope.db on your machine.' },
      {
        title: 'skill-scope report',
        text: 'Prints the Evaluation Results as Markdown.',
        mono: true,
      },
    ],
  },
  {
    title: 'Runtime connected mode',
    boxes: [
      {
        title: 'Web page',
        text: 'You pick a Runtime, the model and the limits, and start grading.',
      },
      { title: 'Server', text: 'Passes the request to that Runtime.' },
      {
        title: 'Runtime daemon',
        text: 'Grades on your machine, as in local mode, then uploads the results.',
      },
      { title: 'Web page', text: 'Shows the Evaluation Results the server received.' },
    ],
  },
];

const FAQ: [string, string][] = [
  [
    'Is it a test runner for Skills?',
    'No. It grades the Sessions you already had with your coding agent. You cannot write test tasks or run experiments in Skill Scope.',
  ],
  ['Which agents does it read?', 'Claude Code.'],
  [
    'Does it slow my agent down?',
    'No. Skill Scope adds nothing to the agent. It reads the Session logs only when you start grading, never on its own.',
  ],
  [
    'How is grading run?',
    'On your machine, with your own Claude Code: haiku by default, or the model you choose.',
  ],
  [
    'What does the Skill Scope server receive?',
    'Only in Runtime connected mode: the Evaluation Results. The text the Grader wrote (quotes, reasons, causes, suggestions) goes with them only if you said yes when you connected the machine; the default is no. Raw Sessions and code are not sent.',
  ],
  [
    'What does grading cost?',
    `Each run shows its estimated cost and stops starting Sessions once it reaches ${DEFAULT_COST_CAP}, unless you set --max-cost in the CLI; runs started on the web page use ${DEFAULT_COST_CAP}. The estimated cost is the API price of the tokens; with a Claude subscription it is not money charged.`,
  ],
  [
    'Does it compare versions of a Skill?',
    'No. Results are not split by version of a Skill, Subagent or Rule File.',
  ],
  [
    'Is there a team view?',
    'No. Each account sees only the Evaluation Results of its own Runtimes.',
  ],
];

const ANCHORS: [string, string][] = [
  ['What gets evaluated', '#what-gets-evaluated'],
  ['Quick start', '#quick-start'],
  ['What it is, and is not', '#faq'],
];

const STEPS: { title: string; text: string; copyLabel: string; note: string }[] = [
  {
    title: 'Install the CLI',
    text: INSTALL_COMMAND,
    copyLabel: 'Copy install command',
    note: `Needs Node ${NODE_VERSION} or later and Claude Code.`,
  },
  {
    title: 'Grade recent Sessions on your machine',
    text: 'skill-scope grade',
    copyLabel: 'Copy grade command',
    note: `Grades up to ${limit} Sessions from the last ${days} days, skipping any changed in the last ${skipChangedWithinMinutes} minutes.`,
  },
  {
    title: 'Read an Evaluation Result per Skill, Subagent and Rule File instruction',
    text: 'skill-scope report',
    copyLabel: 'Copy report command',
    note: 'Prints them, with the quote and Session behind each problem.',
  },
];

// The command, the report title and its first object's heading and counts, as renderMarkdown
// writes them: a short sample of what `skill-scope report` prints. None for an empty Report.
function reportSample(report: Report): string | undefined {
  const lines = renderMarkdown(report).split('\n');
  const at = lines.findIndex((line) => line.startsWith('### `'));
  if (at < 0) return undefined;
  return ['skill-scope report', lines[0] ?? '', '…', ...lines.slice(at, at + 3), '…'].join('\n');
}

// A numbered section's number, outside its h2 so the heading's name stays exact.
function NumberedHeading({ number, title }: { number: string; title: string }): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <span className="font-mono text-xs text-muted-foreground">{number}</span>
      <h2 className="text-xl font-semibold">{title}</h2>
    </div>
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
  const sample = reportSample(report);
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader loggedIn={loggedIn}>
        <nav aria-label="Page" className="hidden items-center gap-6 lg:flex">
          {ANCHORS.map(([text, href]) => (
            <a
              key={href}
              href={href}
              className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {text}
            </a>
          ))}
        </nav>
      </SiteHeader>
      <main className="flex-1">
        <section className={`${CONTENT} flex flex-col gap-4 pt-12 pb-8 md:pt-20`}>
          <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">
            See how your Skills, Subagents and Rule Files{' '}
            <span className="text-primary">perform in real Sessions.</span>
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
        <figure className={`${CONTENT} flex flex-col gap-2 pb-8`}>
          <div inert className="rounded-lg border bg-muted p-2 md:p-3">
            <ReportList report={report} />
          </div>
          <figcaption className="text-xs text-muted-foreground">
            The Evaluation Results page, shown with mock data.
          </figcaption>
        </figure>
        <div className={`${CONTENT} flex flex-col gap-3 pb-12 md:pb-16`}>
          <ul className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {STATS.map(({ number, line }) => (
              <li key={number} className="flex flex-col gap-1 border-t pt-3">
                <p className="font-mono text-2xl font-semibold tabular-nums">{number}</p>
                <p className="text-muted-foreground">{line}</p>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            These are the defaults. Change the first three for each run in the CLI or on the web
            page.
          </p>
        </div>
        <section id="what-gets-evaluated" className={SECTION}>
          <NumberedHeading number="01" title="What gets evaluated" />
          <p className="max-w-2xl">
            Each one gets its own Evaluation Result, from the Sessions it showed up in.
          </p>
          <div className="grid gap-4 md:grid-cols-3">
            {KINDS.map(({ title, text, labels }) => (
              <Card key={title}>
                <CardHeader>
                  <CardTitle>
                    <h3>{title}</h3>
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <p className="leading-relaxed">{text}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {labels.map((label) => (
                      <LabelBadge key={label} label={label} />
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
        <section className={SECTION}>
          <NumberedHeading number="02" title="What does a result show?" />
          <p className="max-w-2xl">
            Where the problem is, why it likely happened, and what to change.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>
                  <h3>The instruction</h3>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="text-muted-foreground">In CLAUDE.md:</p>
                <pre className="rounded-r-md border-l-3 border-primary bg-quote-bg px-3.5 py-2.5 font-mono text-sm break-words whitespace-pre-wrap">
                  Run the tests before every commit.
                </pre>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>
                  <h3>Its Evaluation Result</h3>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="flex">
                  <LabelBadge label="violated" />
                </div>
                <p className="leading-relaxed">The agent committed without running the tests.</p>
                <dl className="grid gap-x-3 gap-y-1.5 md:grid-cols-[130px_minmax(0,1fr)]">
                  <dt className={TERM}>Likely cause</dt>
                  <dd>The rule sits at the end of a long file.</dd>
                  <dt className={TERM}>Suggested change</dt>
                  <dd>
                    Move the rule to the top of the file.{' '}
                    <span className="text-muted-foreground">
                      Why: Rules near the top are read first.
                    </span>
                  </dd>
                </dl>
              </CardContent>
            </Card>
          </div>
          <p className="text-xs text-muted-foreground">
            An example from the mock data, in the format the Grader writes.
          </p>
        </section>
        <section className={SECTION}>
          <NumberedHeading number="03" title="What runs where?" />
          {MODES.map(({ title, boxes }) => (
            <div key={title} className="flex flex-col gap-3">
              <h3 className="font-medium">{title}</h3>
              <ol className="flex flex-col gap-2 md:flex-row">
                {boxes.map((box, i) => (
                  <li key={i} className="flex flex-1 flex-col gap-2 md:flex-row md:items-center">
                    {i > 0 && (
                      <ArrowRightIcon
                        aria-hidden
                        className="size-4 shrink-0 rotate-90 self-center text-muted-foreground md:rotate-0"
                      />
                    )}
                    <div className="flex-1 self-stretch rounded-lg border bg-card p-3">
                      <p className={`text-sm font-medium${box.mono === true ? ' font-mono' : ''}`}>
                        {box.title}
                      </p>
                      <p className="text-xs text-muted-foreground">{box.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </section>
        <section id="quick-start" className="border-t bg-muted">
          <div className={`${CONTENT} flex flex-col gap-4 py-12 md:py-16`}>
            <NumberedHeading number="04" title="Quick start" />
            <p className="max-w-2xl">
              Three commands, from install to your first Evaluation Results.
            </p>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
              {/* Always dark (the .dark tokens apply inside), so it stands out in both schemes. */}
              <div className="dark min-w-0 rounded-lg border bg-background text-foreground">
                <div className="flex items-center gap-2 border-b px-4 py-2.5 font-mono text-xs text-muted-foreground">
                  <TerminalIcon aria-hidden className="size-4 text-primary" />
                  Terminal
                </div>
                <ol className="flex flex-col p-4 md:p-5">
                  {STEPS.map(({ title, text, copyLabel, note }, i) => (
                    <li
                      key={title}
                      className="relative grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 pb-6 last:pb-0"
                    >
                      {i < STEPS.length - 1 && (
                        <span
                          aria-hidden
                          className="absolute top-8 bottom-1 left-3.5 w-px bg-primary/40"
                        />
                      )}
                      <span className="flex size-7 items-center justify-center rounded-full border border-primary font-mono text-xs text-primary">
                        {i + 1}
                      </span>
                      <div className="flex min-w-0 flex-col gap-2 pt-1">
                        <h3 className="text-sm font-medium">{title}</h3>
                        <CopyBlock text={text} copyLabel={copyLabel} />
                        <p className="text-sm text-muted-foreground">{note}</p>
                      </div>
                    </li>
                  ))}
                </ol>
                {sample !== undefined && (
                  <div className="flex flex-col gap-2 border-t p-4 md:p-5">
                    <p className="text-xs text-muted-foreground">
                      What <span className="font-mono">report</span> prints (mock data, cut):
                    </p>
                    <pre className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
                      <span className="text-primary">$</span> {sample}
                    </pre>
                  </div>
                )}
              </div>
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h3>Or grade from the web page</h3>
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  <p className="leading-relaxed">
                    {loggedIn
                      ? 'Connect the machine from the Runtimes page and start grading there.'
                      : 'Register, then connect the machine from the Runtimes page and start grading there.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button asChild>
                      {loggedIn ? (
                        <Link href="/runtimes">Open Runtimes</Link>
                      ) : (
                        <Link href="/register">Register</Link>
                      )}
                    </Button>
                    <Button variant="outline" asChild>
                      <Link href="/docs/connect">Read how to connect</Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </section>
        <section className={SECTION}>
          <NumberedHeading number="05" title="Grading runs on your machine" />
          <p className="max-w-2xl">
            Skill Scope reads and grades your Sessions on your machine. Raw Sessions and code are
            not uploaded to the Skill Scope server.
          </p>
        </section>
        <section id="faq" className={SECTION}>
          <h2 className="text-xl font-semibold">What it is, and what it is not</h2>
          <dl className="grid gap-x-8 gap-y-6 md:grid-cols-2">
            {FAQ.map(([question, answer]) => (
              <div key={question} className="flex flex-col gap-1">
                <dt className="font-medium">{question}</dt>
                <dd className="text-muted-foreground">{answer}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className={SECTION}>
          <h2 className="text-xl font-semibold">Grade your first Sessions.</h2>
          <p>It takes one install and one command.</p>
          <div className="flex flex-wrap gap-3">
            <Actions loggedIn={loggedIn} size="default" />
          </div>
        </section>
      </main>
      <footer className="border-t py-6 text-sm text-muted-foreground">
        <div className={`${CONTENT} flex items-center justify-between gap-4`}>
          <span className="font-mono">Skill Scope</span>
          <div className="flex items-center gap-4">
            <Link href="/docs" className="underline-offset-4 hover:underline">
              Docs
            </Link>
            <a href={GITHUB} className="underline-offset-4 hover:underline">
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
