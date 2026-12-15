import type { ReactNode } from 'react';
import { DEFAULT_MAX_COST_USD, GRADING_DEFAULTS } from '../../src/grading-options.ts';
import { Code, DocLink, DocsArticle, DocsSection, TermTable } from './docs-ui.tsx';

const { days, limit, skipChangedWithinMinutes } = GRADING_DEFAULTS;

interface Command {
  name: string;
  synopsis: string;
  summary: ReactNode;
  options: [string, string][];
  notes: string[];
}

// The text of `skill-scope --help` (USAGE in packages/cli/src/args.ts), one section per command.
// cli-reference.test.tsx checks every synopsis, option and note against USAGE itself.
const COMMANDS: Command[] = [
  {
    name: 'grade',
    synopsis:
      'skill-scope grade [--model <name>] [--days <n>] [--skip-changed-within <minutes>] [--limit <n>] [--max-cost <usd>] [--db <path>]',
    summary: (
      <>
        Grades recent Sessions on this machine and saves the Evaluation Results in the local store.
        See <DocLink href="/docs/grade">Grade</DocLink>.
      </>
    ),
    options: [
      [
        '--model <name>',
        'Grader model, such as haiku or sonnet (default: haiku, or sonnet when haiku is not available; a given model never falls back)',
      ],
      ['--days <n>', `Skip Sessions older than n days (default ${days})`],
      [
        '--skip-changed-within <minutes>',
        `Skip Sessions changed in the last n minutes (default ${skipChangedWithinMinutes})`,
      ],
      ['--limit <n>', `Grade at most n Sessions (default ${limit})`],
      [
        '--max-cost <usd>',
        `Stop starting Sessions once the run's estimated cost reaches this many US dollars (default ${DEFAULT_MAX_COST_USD})`,
      ],
      ['--db <path>', 'Local store (default ~/.skill-scope/skill-scope.db)'],
    ],
    notes: [
      "The estimated cost is the API price of the tokens; with a Claude subscription it is not money charged. The Session in progress finishes, so a run can go over the cap by one Session's cost. Without --model, each run first makes one small check call (two if haiku is refused), not counted in the estimated cost.",
    ],
  },
  {
    name: 'report',
    synopsis: 'skill-scope report [--db <path>]',
    summary: 'Prints the Evaluation Results in the local store as Markdown.',
    options: [['--db <path>', 'Local store (default ~/.skill-scope/skill-scope.db)']],
    notes: [],
  },
  {
    name: 'connect',
    synopsis: 'skill-scope connect --server <url> [--name <name>] [--with-token]',
    summary: (
      <>
        Connects this machine to a Skill Scope server as a Runtime. See{' '}
        <DocLink href="/docs/connect">Connect a machine</DocLink>.
      </>
    ),
    options: [
      ['--server <url>', 'Server: https, or http for localhost, 127.0.0.1 or [::1] (required)'],
      [
        '--name <name>',
        "Runtime name for the browser authorization (default: this machine's host name)",
      ],
      [
        '--with-token',
        'Read a token from the Runtimes page instead, from a prompt or from piped stdin',
      ],
    ],
    notes: [
      'On a terminal without --with-token, connect opens the browser to authorize this machine. Piped stdin is read as a token. The token is never an argument.',
    ],
  },
  {
    name: 'daemon',
    synopsis: 'skill-scope daemon',
    summary: (
      <>
        Stays connected to the server and grades when you start grading on the web page. It takes no
        options other than <Code>--help</Code>; run <Code>skill-scope connect</Code> first.
      </>
    ),
    options: [],
    notes: [],
  },
];

function Synopsis({ text }: { text: string }): ReactNode {
  return (
    <pre className="rounded-r-md border-l-3 border-primary bg-quote-bg px-3.5 py-2.5 font-mono text-xs break-words whitespace-pre-wrap">
      {text}
    </pre>
  );
}

export function CliReference(): ReactNode {
  return (
    <DocsArticle
      title="CLI reference"
      lede={
        <>
          Every command and option of the <Code>skill-scope</Code> command, as{' '}
          <Code>skill-scope --help</Code> prints them.
        </>
      }
    >
      {COMMANDS.map(({ name, synopsis, summary, options, notes }) => (
        <DocsSection key={name} id={name} title={`skill-scope ${name}`}>
          <p>{summary}</p>
          <Synopsis text={synopsis} />
          {options.length > 0 && (
            <TermTable
              head={['Option', 'What it does']}
              rows={options.map(([flag, text]) => [
                <span key={flag} className="font-mono text-xs wrap-anywhere">
                  {flag}
                </span>,
                text,
              ])}
            />
          )}
          {notes.map((note) => (
            <p key={note} className="text-muted-foreground">
              {note}
            </p>
          ))}
        </DocsSection>
      ))}
      <DocsSection title="Help and version">
        <Synopsis text="skill-scope <command> --help" />
        <Synopsis text="skill-scope --version" />
        <p>
          <Code>--help</Code> (or <Code>-h</Code>) prints the usage of every command;{' '}
          <Code>--version</Code> prints the installed version.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}
