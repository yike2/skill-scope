import type {
  CannotJudgeCause,
  EvaluationResult,
  EventPath,
  GradeOutput,
  InstructionResult,
  RuleFileResult,
  SkillResult,
  SkippedSession,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';
import { estimatedCostUsd, formatUsd } from '@skill-scope/report';
import type { ReactNode } from 'react';
import { LabelBadge } from './label-badge.tsx';
import { NotUploadedNote } from './not-uploaded-note.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';

const TERM = 'text-xs text-muted-foreground';
const SECTION_HEAD = 'text-xs tracking-[0.08em] text-muted-foreground uppercase';
const WIDE_DL = 'grid gap-x-3 gap-y-1.5 md:grid-cols-[130px_minmax(0,1fr)]';
const LABEL_DL = 'grid grid-cols-[90px_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5';
const QUOTE =
  'rounded-r-md border-l-3 border-primary bg-quote-bg px-3.5 py-2.5 font-mono text-sm break-words whitespace-pre-wrap';
const TITLE = 'font-mono text-sm font-medium break-all';
const REASON = 'leading-relaxed break-words';

const SKIP_REASONS: Record<SkippedSession['reason'], (output: SkippedSession) => string> = {
  session_too_long: ({ chars, limit }) =>
    `Skipped: the Session was too long to grade (${chars.toLocaleString('en')} characters, over the limit of ${limit.toLocaleString('en')}).`,
};

const CANNOT_JUDGE: Record<CannotJudgeCause, string> = {
  insufficient_evidence: 'insufficient evidence',
  grader_failed: 'Grader failed',
};

function Term({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className={TERM}>{term}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

// The rows of the 130 px dl that a result has; Evidence only where the result has evidence.
function Fields(props: {
  contentHash?: string;
  cause?: string;
  suggestion?: Suggestion;
  cannotJudgeCause?: CannotJudgeCause;
  failure?: string;
  evidence?: EventPath[];
}) {
  const { contentHash, cause, suggestion, cannotJudgeCause, failure, evidence } = props;
  return (
    <dl className={WIDE_DL}>
      {contentHash !== undefined && (
        <Term term="Content hash">
          <span className="font-mono break-all">{contentHash}</span>
        </Term>
      )}
      {cause !== undefined && <Term term="Likely cause">{cause}</Term>}
      {suggestion !== undefined && (
        <Term term="Suggested change">
          {suggestion.change}{' '}
          <span className="text-muted-foreground">Why: {suggestion.reason}</span>
        </Term>
      )}
      {cannotJudgeCause !== undefined && (
        <Term term="Cannot judge because">{CANNOT_JUDGE[cannotJudgeCause]}</Term>
      )}
      {failure !== undefined && <Term term="Grader failure">{failure}</Term>}
      {evidence !== undefined && (
        <Term term="Evidence">
          <span className="font-mono text-xs break-all">
            {evidence.length === 0 ? 'none' : evidence.map((path) => path.join('.')).join(', ')}
          </span>
        </Term>
      )}
    </dl>
  );
}

function ObjectCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="[--card-spacing:--spacing(4.5)]">
      <CardHeader>
        <CardTitle>
          <h4 className={TITLE}>{title}</h4>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}

function AgentCard({ result }: { result: SkillResult | SubagentResult }) {
  return (
    <ObjectCard title={result.target.name}>
      <dl className={LABEL_DL}>
        <dt className={TERM}>Invocation</dt>
        <dd>
          <LabelBadge label={result.invocation} />
        </dd>
        {result.execution !== undefined && (
          <>
            <dt className={TERM}>Execution</dt>
            <dd>
              <LabelBadge label={result.execution} />
            </dd>
          </>
        )}
      </dl>
      {result.quote !== undefined && result.quote !== '' && (
        <pre className={QUOTE}>{result.quote}</pre>
      )}
      {result.reason !== '' && <p className={REASON}>{result.reason}</p>}
      <Fields
        cause={result.cause}
        suggestion={result.suggestion}
        cannotJudgeCause={result.cannotJudgeCause}
        failure={result.failure}
        evidence={result.evidence}
      />
    </ObjectCard>
  );
}

function Instruction({ instruction }: { instruction: InstructionResult }) {
  return (
    <div className="flex flex-col gap-4 border-t border-row-border pt-4">
      {instruction.quote !== '' && <pre className={QUOTE}>{instruction.quote}</pre>}
      <dl className={LABEL_DL}>
        <dt className={TERM}>Adherence</dt>
        <dd>
          <LabelBadge label={instruction.adherence} />
        </dd>
      </dl>
      {instruction.reason !== '' && <p className={REASON}>{instruction.reason}</p>}
      <Fields
        cause={instruction.cause}
        suggestion={instruction.suggestion}
        cannotJudgeCause={instruction.cannotJudgeCause}
        evidence={instruction.evidence}
      />
    </div>
  );
}

function RuleFileCard({ result }: { result: RuleFileResult }) {
  return (
    <ObjectCard title={result.target.path}>
      {result.reason !== '' && <p className={REASON}>{result.reason}</p>}
      <Fields
        contentHash={result.target.contentHash}
        cannotJudgeCause={result.cannotJudgeCause}
        failure={result.failure}
      />
      {result.instructions.map((instruction, i) => (
        <Instruction key={i} instruction={instruction} />
      ))}
    </ObjectCard>
  );
}

/** True when a result or a Rule File instruction has no uploaded text (reason ''; scope 1). */
function hasNoText(results: EvaluationResult[]): boolean {
  return results.some(
    (r) => r.reason === '' || ('instructions' in r && r.instructions.some((i) => i.reason === '')),
  );
}

// A kind's section, only when it has results.
function Group({ title, cards }: { title: string; cards: ReactNode[] }) {
  if (cards.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className={SECTION_HEAD}>{title}</h3>
      {cards}
    </section>
  );
}

/** One stored Grader output, arranged per Skill, Subagent and Rule File (web.md 1.7, skill §20). */
export function UploadDetails({ output }: { output: GradeOutput }): ReactNode {
  if (output.status === 'skipped') return <p>{SKIP_REASONS[output.reason](output)}</p>;
  const { grader, usage, results } = output;
  const skills = results.filter((r): r is SkillResult => r.target.kind === 'skill');
  const subagents = results.filter((r): r is SubagentResult => r.target.kind === 'subagent');
  const ruleFiles = results.filter((r): r is RuleFileResult => r.target.kind === 'rule_file');
  return (
    <>
      {hasNoText(results) && <NotUploadedNote />}
      <dl className={WIDE_DL}>
        <Term term="Grader model">
          <span className="break-all">{grader.model}</span>
        </Term>
        <Term term="Prompt version">
          <span className="font-mono break-all">{grader.promptVersion}</span>
        </Term>
        <Term term="Usage">
          {usage.length === 0
            ? 'none'
            : usage.map((u, i) => (
                <div key={i} className="tabular-nums">
                  <span className="break-all">{u.model}</span>
                  {`: input ${u.input.toLocaleString('en')}, output ${u.output.toLocaleString('en')}, cache read ${u.cacheRead.toLocaleString('en')}, cache write ${u.cacheWrite.toLocaleString('en')}`}
                </div>
              ))}
        </Term>
        <Term term="Estimated cost">
          <span className="tabular-nums">{formatUsd(estimatedCostUsd(output))}</span>
        </Term>
      </dl>
      {results.length === 0 ? (
        <p className="text-muted-foreground">
          No Skills, Subagents or Rule Files were graded in this Session.
        </p>
      ) : (
        <>
          <Group
            title="Skills"
            cards={skills.map((r, i) => (
              <AgentCard key={i} result={r} />
            ))}
          />
          <Group
            title="Subagents"
            cards={subagents.map((r, i) => (
              <AgentCard key={i} result={r} />
            ))}
          />
          <Group
            title="Rule Files"
            cards={ruleFiles.map((r, i) => (
              <RuleFileCard key={i} result={r} />
            ))}
          />
        </>
      )}
    </>
  );
}
