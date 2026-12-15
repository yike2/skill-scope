import type { ReactNode } from 'react';
import { DEFAULT_MAX_COST_USD, GRADING_DEFAULTS } from '../../src/grading-options.ts';
import {
  INSTALL_COMMAND,
  LATEST_RELEASE_URL,
  NODE_VERSION,
  RELEASE_PAGE_URL,
  RELEASE_TARBALL,
  RELEASE_TARBALL_URL,
} from '../../src/install-command.ts';
import type { Label } from '../../src/report-view.ts';
import { CopyBlock } from '../copy-block.tsx';
import { LabelBadge } from '../label-badge.tsx';
import { ConnectCommand } from './connect-command.tsx';
import {
  Bullets,
  Code,
  DocLink,
  DocsArticle,
  DocsSection,
  ExternalLink,
  Steps,
  TermTable,
} from './docs-ui.tsx';

// The docs pages other than the CLI reference (#141). Facts come from the constants the app and
// the CLI use; the wording follows docs/tech/cli.md, daemon.md and web.md.

const { days, limit, skipChangedWithinMinutes } = GRADING_DEFAULTS;
const CAP = `$${DEFAULT_MAX_COST_USD}`;

export function GettingStarted(): ReactNode {
  return (
    <DocsArticle
      title="Getting started"
      lede="Skill Scope shows how your Skills, Subagents and Rule Files perform in your real Claude Code Sessions."
    >
      <DocsSection title="What Skill Scope does">
        <p>
          It reads the Session logs on your machine, grades each Session with your own Claude Code,
          and gives every Skill, Subagent and Rule File instruction its own Evaluation Result: was a
          Skill used when it should have been, did a Subagent do its task well, and which rules does
          the agent follow or break.
        </p>
        <Bullets>
          <li>
            <strong className="font-medium">Skill</strong>: a packaged instruction set the agent
            loads when a task matches, such as a <Code>SKILL.md</Code>.
          </li>
          <li>
            <strong className="font-medium">Subagent</strong>: a named agent the main agent can
            delegate a task to.
          </li>
          <li>
            <strong className="font-medium">Rule File</strong>: a file loaded in every Session, such
            as <Code>CLAUDE.md</Code> or <Code>AGENTS.md</Code>. Each instruction in it is graded on
            its own.
          </li>
        </Bullets>
        <p>
          Skill Scope reads Claude Code Sessions. It grades the Sessions you already had; it does
          not run test tasks.
        </p>
      </DocsSection>
      <DocsSection title="Two ways to run it">
        <Bullets>
          <li>
            <strong className="font-medium">Local mode</strong>: you run{' '}
            <Code>skill-scope grade</Code> and <Code>skill-scope report</Code> in a terminal. The
            Evaluation Results stay on your machine and nothing runs in the background.
          </li>
          <li>
            <strong className="font-medium">Runtime connected mode</strong>: you connect the machine
            to this site and keep <Code>skill-scope daemon</Code> running. You start grading on the
            web page; the machine grades and uploads the Evaluation Results, which you then read
            here.
          </li>
        </Bullets>
      </DocsSection>
      <DocsSection title="What stays on your machine, and what is uploaded">
        <p>
          Grading always runs on your machine, through your own Claude Code. Raw Sessions, your code
          and your model keys are never sent to the Skill Scope server. Only in Runtime connected
          mode does the server receive the Evaluation Results; the text the Grader wrote (quotes,
          reasons, causes and suggestions) goes with them only if you said yes when you connected
          the machine. See <DocLink href="/docs/privacy">Privacy and security</DocLink>.
        </p>
      </DocsSection>
      <DocsSection title="Next steps">
        <Steps>
          <li>
            <DocLink href="/docs/install">Install the CLI</DocLink>.
          </li>
          <li>
            <DocLink href="/docs/grade">Grade</DocLink> your recent Sessions and read the report.
          </li>
          <li>
            To grade from the web page, <DocLink href="/docs/connect">connect a machine</DocLink>.
          </li>
        </Steps>
      </DocsSection>
    </DocsArticle>
  );
}

export function InstallCli(): ReactNode {
  return (
    <DocsArticle
      title="Install the CLI"
      lede="One command installs the skill-scope command from the current GitHub Release."
    >
      <DocsSection title="Requirements">
        <Bullets>
          <li>Node {NODE_VERSION} or later.</li>
          <li>
            The Claude Code CLI, logged in: Skill Scope grades with it and reads its Session logs.
          </li>
          <li>Linux or macOS. Windows and Alpine Linux are not supported.</li>
        </Bullets>
      </DocsSection>
      <DocsSection title="Install">
        <CopyBlock text={INSTALL_COMMAND} copyLabel="Copy install command" />
        <p>
          The tarball holds one bundled file with no dependencies and no install scripts, so npm
          fetches nothing else and runs nothing. Nothing comes from the npm registry. Check it
          worked:
        </p>
        <CopyBlock text="skill-scope --version" copyLabel="Copy version command" />
      </DocsSection>
      <DocsSection title="Check the download first">
        <p>
          The <ExternalLink href={RELEASE_PAGE_URL}>Release</ExternalLink> also holds the SHA-256 of
          the tarball. To check it before installing, download both, check, then install the local
          file:
        </p>
        <CopyBlock
          text={`curl -L -O ${RELEASE_TARBALL_URL} -O ${RELEASE_TARBALL_URL}.sha256`}
          copyLabel="Copy download command"
        />
        <CopyBlock text={`sha256sum -c ${RELEASE_TARBALL}.sha256`} copyLabel="Copy check command" />
        <p className="text-muted-foreground">
          On macOS: <Code>shasum -a 256 -c {RELEASE_TARBALL}.sha256</Code>.
        </p>
        <CopyBlock
          text={`npm install -g ./${RELEASE_TARBALL}`}
          copyLabel="Copy local install command"
        />
      </DocsSection>
      <DocsSection title="Upgrade">
        <p>
          Run the install command of the new Release; the command above names the current Release,
          and the <ExternalLink href={LATEST_RELEASE_URL}>latest Release</ExternalLink> page links
          to the newest. Do not use <Code>npm update -g</Code>: the name <Code>skill-scope</Code> on
          the npm registry is not ours.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}

export function ConnectMachine(): ReactNode {
  return (
    <DocsArticle
      title="Connect a machine"
      lede="Connect a machine once, then start grading on it from the web page and read its Evaluation Results here."
    >
      <p>
        You need an account on this site and the CLI on the machine (
        <DocLink href="/docs/install">Install the CLI</DocLink>). Each connected machine is a
        Runtime of your account, listed on the Runtimes page.
      </p>
      <DocsSection title="Authorize in the browser">
        <p>On the machine, run:</p>
        <ConnectCommand withToken={false} copyLabel="Copy connect command" />
        <Steps>
          <li>
            The CLI prints the address of the authorization page and a code, and opens the page in
            your browser when it can; you can also open the address on another device. Log in if
            asked.
          </li>
          <li>
            Check that the page shows the same code as your terminal, and the Runtime name. The name
            is this machine&apos;s host name unless you give one with <Code>--name</Code>.
          </li>
          <li>
            Click Authorize. The terminal shows the email of the account the machine joined. If it
            is not yours, press Ctrl-C at the next question: nothing is saved on the machine, and it
            never uploads to that account.
          </li>
        </Steps>
        <p className="text-muted-foreground">
          Authorize only a request you just started. A request expires after 10 minutes.
        </p>
      </DocsSection>
      <DocsSection title="With a token">
        <p>
          To connect without the authorization page, or from a script (piped stdin), use a token
          instead:
        </p>
        <Steps>
          <li>
            On the Runtimes page, click Create Runtime and name the machine. The token is shown
            once; copy it.
          </li>
          <li>
            On the machine, run the command below and paste the token when it asks for it. The token
            is never typed on the command line.
          </li>
        </Steps>
        <ConnectCommand withToken copyLabel="Copy connect with token command" />
      </DocsSection>
      <DocsSection title="Upload consent">
        <p>
          After the token, on a terminal, <Code>connect</Code> asks whether to upload the
          model-written text of Evaluation Results (quote, reason, cause, suggestion), which can
          hold text from your Sessions. The default is no, and with piped stdin the answer is no. It
          covers every result the daemon uploads, including those saved by earlier{' '}
          <Code>skill-scope grade</Code> runs.
        </p>
        <p>
          Without it, the labels and counts are uploaded and the text is not: a detail page then
          shows a note with a prompt you can give your coding agent on that machine to print the
          local report. To change your answer, run <Code>connect</Code> again; this connects the
          machine as a new Runtime (revoke the old one on the Runtimes page), and the new answer
          applies only to results not uploaded yet.
        </p>
        <p className="text-muted-foreground">
          The connection is saved in <Code>~/.skill-scope/config.json</Code>, created readable only
          by you.
        </p>
      </DocsSection>
      <DocsSection title="Start the daemon">
        <CopyBlock text="skill-scope daemon" copyLabel="Copy daemon command" />
        <p>
          The daemon keeps a connection to the server open; while it runs, the Runtime shows online
          on the Runtimes page. It grades only when you start grading on the web page, never on its
          own. It does not start at login: run it again after a restart. Ctrl-C stops it.
        </p>
      </DocsSection>
      <DocsSection title="Reconnect and Revoke">
        <Bullets>
          <li>
            <strong className="font-medium">Reconnect</strong>, on an offline Runtime, shows the
            daemon command to run on that machine. If the machine no longer has the Runtime&apos;s
            token, create a new Runtime and revoke the old one: a token cannot be shown again.
          </li>
          <li>
            <strong className="font-medium">Revoke</strong> stops the Runtime&apos;s token from
            working: its daemon stops, and a grading run waiting or running on it fails. The
            Evaluation Results it uploaded are kept. To connect the machine again, run{' '}
            <Code>connect</Code> again.
          </li>
        </Bullets>
      </DocsSection>
    </DocsArticle>
  );
}

export function GradeSessions(): ReactNode {
  return (
    <DocsArticle
      title="Grade"
      lede="Grading reads recent Sessions on your machine and grades each one once, as a whole."
    >
      <DocsSection title="Which Sessions are graded">
        <p>
          A run picks the Sessions of the last {days} days, newest first, skips any whose log
          changed in the last {skipChangedWithinMinutes} minutes (it may still be in use) or that
          was already graded, and grades at most {limit}. You can change all three limits for each
          run. Starting a run is your consent to grade the Sessions it picks.
        </p>
      </DocsSection>
      <DocsSection title="From the web page">
        <Steps>
          <li>
            On the Runtimes page, click Start grading on an online Runtime (see{' '}
            <DocLink href="/docs/connect">Connect a machine</DocLink>).
          </li>
          <li>
            Choose the model: &ldquo;Default: haiku, then sonnet&rdquo; uses haiku, or sonnet when
            your Claude Code cannot use haiku. A model you choose never falls back.
          </li>
          <li>
            Set the limits, prefilled with {days} days, {skipChangedWithinMinutes} minutes and{' '}
            {limit} Sessions, and start.
          </li>
        </Steps>
        <p>
          The grading request appears under Grading requests as waiting, then running with &ldquo;N
          of M Sessions&rdquo;, then done with its counts and estimated cost, or failed with a short
          error. When it is done, the machine has uploaded every result not uploaded yet, and they
          show under Evaluation Results. A run started on the web page stops starting Sessions at{' '}
          {CAP}.
        </p>
      </DocsSection>
      <DocsSection title="From the CLI">
        <CopyBlock text="skill-scope grade" copyLabel="Copy grade command" />
        <p>
          The same limits are options, as is the model and the spending cap; every option is in the{' '}
          <DocLink href="/docs/cli-reference">CLI reference</DocLink>. For example, a run over two
          weeks with a $2.50 cap:
        </p>
        <CopyBlock
          text="skill-scope grade --days 14 --max-cost 2.50"
          copyLabel="Copy example grade command"
        />
        <p>
          The Evaluation Results are saved in the local store,{' '}
          <Code>~/.skill-scope/skill-scope.db</Code>. On a connected machine, the daemon uploads
          them at the next run started on the web page. Results saved with another <Code>--db</Code>{' '}
          are never uploaded.
        </p>
      </DocsSection>
      <DocsSection title="Spending cap">
        <p>
          Each run stops starting Sessions once its estimated cost reaches the cap: {CAP} unless you
          give <Code>--max-cost</Code>. The Session in progress finishes, so a run can go over the
          cap by one Session&apos;s cost. Without <Code>--model</Code>, each run first makes one
          small check call (two if haiku is refused), not counted in the estimated cost.
        </p>
        <p className="text-muted-foreground">
          The estimated cost is the API price of the tokens; with a Claude subscription it is not
          money charged.
        </p>
      </DocsSection>
      <DocsSection title="Read the results">
        <CopyBlock text="skill-scope report" copyLabel="Copy report command" />
        <p>
          Prints the Evaluation Results in the local store as Markdown: per Skill, Subagent and Rule
          File, its counts per label and each problem with its quote, the Sessions behind it, the
          likely cause and a suggested change. It also lists the estimated cost of each graded
          Session.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}

export function WebUi(): ReactNode {
  return (
    <DocsArticle
      title="Web UI"
      lede="The signed-in pages: Evaluation Results and Runtimes, in the sidebar."
    >
      <DocsSection title="Evaluation Results">
        <Bullets>
          <li>
            Results are grouped by machine, then by upload day (in your time zone), each with its
            estimated cost. Every level can be collapsed.
          </li>
          <li>
            Each day has one table of its Skills, Subagents and Rule Files: the number of Sessions,
            the count per <DocLink href="/docs/labels">label</DocLink> and the number of problems.
          </li>
          <li>
            A row opens its detail page: a properties panel with the counts, then each problem with
            its quote and, per Session, the reason, the likely cause and a suggested change. Each
            Session id is shown in full, so you can find the Session on your machine.
          </li>
          <li>
            When the text was not uploaded (no upload consent), a note takes its place with a prompt
            for your coding agent on the machine that graded the results.
          </li>
          <li>
            Delete removes a machine&apos;s, a day&apos;s or one row&apos;s results from the server
            only, after a confirmation. The machine&apos;s local store keeps them and does not
            upload them again, unless it never received the server&apos;s answer to that upload.
          </li>
        </Bullets>
      </DocsSection>
      <DocsSection title="Runtimes">
        <Bullets>
          <li>
            Each connected machine, online or offline, with when it was created and when it last
            uploaded.
          </li>
          <li>
            Create Runtime gives a token for <DocLink href="/docs/connect">connecting</DocLink> a
            machine with <Code>--with-token</Code>, shown once.
          </li>
          <li>Reconnect, on an offline Runtime, shows the command that brings it back online.</li>
          <li>
            Start grading, on an online Runtime, starts a run there (
            <DocLink href="/docs/grade">Grade</DocLink>).
          </li>
          <li>Revoke stops a Runtime&apos;s token; its uploaded results are kept.</li>
        </Bullets>
      </DocsSection>
      <DocsSection title="Grading requests">
        <p>
          The 20 latest runs started on the web page, with their Runtime, options, status (waiting,
          running, done or failed) and result: the counts and estimated cost, or the error. The
          lists refresh on their own while the page is open. If a run keeps failing, update the CLI
          on that machine to the{' '}
          <ExternalLink href={LATEST_RELEASE_URL}>latest Release</ExternalLink>.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}

const INVOCATION: [Label, string][] = [
  ['used_as_needed', 'Used, and the task called for it.'],
  ['missed', 'Not used, but the task called for it.'],
  ['unwarranted', 'Used, but the task did not call for it.'],
  ['not_relevant', 'Not used, and the task did not call for it.'],
];

const EXECUTION: [Label, string][] = [
  ['followed', 'A used Skill: the agent followed its content.'],
  ['not_followed', 'A used Skill: the agent did not follow its content.'],
  ['done_well', 'A used Subagent: the task it was given was done well.'],
  ['done_poorly', 'A used Subagent: the task it was given was done poorly.'],
];

const ADHERENCE: [Label, string][] = [
  ['followed', 'The agent followed the instruction.'],
  ['violated', 'The agent broke the instruction.'],
  ['not_applicable', 'The instruction never applied in the Session.'],
];

function labelRows(rows: [Label, string][]): [ReactNode, ReactNode][] {
  return rows.map(([label, meaning]) => [<LabelBadge key={label} label={label} />, meaning]);
}

export function Labels(): ReactNode {
  return (
    <DocsArticle
      title="Labels"
      lede="Each Evaluation Result counts, per Session, the labels the Grader gave."
    >
      <DocsSection title="Invocation: Skills and Subagents">
        <p>Was it used when it should have been?</p>
        <TermTable head={['Label', 'Meaning']} rows={labelRows(INVOCATION)} />
      </DocsSection>
      <DocsSection title="Execution: Skills and Subagents">
        <p>Once used, did it work?</p>
        <TermTable head={['Label', 'Meaning']} rows={labelRows(EXECUTION)} />
      </DocsSection>
      <DocsSection title="Adherence: Rule File instructions">
        <p>Each instruction in a Rule File is graded on its own.</p>
        <TermTable head={['Label', 'Meaning']} rows={labelRows(ADHERENCE)} />
      </DocsSection>
      <DocsSection title="Problems and cannot judge">
        <p>
          A red label is a problem: missed, unwarranted, not followed, done poorly or violated. For
          each problem the Grader adds the likely cause and a suggested change, and for a Skill or
          Subagent the quote of its text the problem concerns.
        </p>
        <p>
          When the Session does not show enough to judge, the label is cannot judge. It is left out
          of the counts, on the web page and in <Code>skill-scope report</Code>.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}

export function Privacy(): ReactNode {
  return (
    <DocsArticle title="Privacy and security" lede="The short version of what leaves your machine.">
      <DocsSection title="Stays on your machine">
        <Bullets>
          <li>
            Raw Sessions and your code: Skill Scope reads them on your machine and never sends them
            to its server.
          </li>
          <li>
            Grading: each selected Session goes to the model through your own Claude Code and its
            account, as your agent&apos;s own requests do. Your model keys are never uploaded.
          </li>
          <li>
            The local store, <Code>~/.skill-scope/skill-scope.db</Code>, with every Evaluation
            Result in full.
          </li>
        </Bullets>
        <p>In Local mode nothing is sent to the Skill Scope server.</p>
      </DocsSection>
      <DocsSection title="Uploaded in Runtime connected mode">
        <Bullets>
          <li>
            The Evaluation Results: labels, counts, the names of Skills and Subagents, Rule File
            paths (your home folder written as <Code>~</Code> where a path starts with it), Session
            ids, evidence pointers, the Grader model, the prompt version, token counts, a hash of
            each Rule File&apos;s content and the estimated cost.
          </li>
          <li>
            The text the Grader wrote (quote, reason, cause, suggestion) only if you said yes at{' '}
            <DocLink href="/docs/connect">connect</DocLink>; the default is no. The Grader is asked
            to keep your code, paths, names and secrets out of it, and masks email addresses and
            common key and token formats, but this text, quotes most of all, can still hold text
            from your Sessions.
          </li>
        </Bullets>
      </DocsSection>
      <DocsSection title="Your account and machines">
        <Bullets>
          <li>Each account sees only the Evaluation Results of its own Runtimes.</li>
          <li>
            The server keeps only a hash of each Runtime token; the machine keeps the token in{' '}
            <Code>~/.skill-scope/config.json</Code>, created readable only by you. Revoke a Runtime
            to stop its token.
          </li>
          <li>
            The daemon talks to the server over TLS (plain HTTP only to a server on the same
            machine) and acts only on a grading request with a model and three limits; the server
            cannot send it a path, a command or a file.
          </li>
          <li>Delete removes results from the server; your local store keeps them.</li>
        </Bullets>
      </DocsSection>
    </DocsArticle>
  );
}
