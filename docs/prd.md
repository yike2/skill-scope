# Skill Scope PRD

Terms are defined in [GLOSSARY.md](../GLOSSARY.md).

## 1. Problem Statement

Developers spend a lot of time writing and revising CLAUDE.md, AGENTS.md, skills and subagents, but nobody knows whether they actually work in day-to-day sessions. Two questions go unanswered:

- Is a skill used when it should be? Is it triggered when it shouldn't be?
- Of the dozens of rules in a rule file, which ones never come into play, and which ones the agent keeps breaking?

Existing tools don't answer these questions:
- **Skill evaluation tools** (skillgrade, Caliper, skill-creator, `claude plugin eval`, etc.) run prepared tasks in a sandbox and never look at real sessions.
- **The few tools that read real sessions**: Claude Code's `/skill-doctor` only counts invocations and context cost; warpdotdev's skill-doctor gives each session one overall compliance score. None of them judges rules one by one.

So whether a skill or rule works is currently a matter of gut feeling. For details on existing tools, see [explore/evaluation-mechanisms.md](explore/evaluation-mechanisms.md).

## 2. Target Users

| User | Who | Cares about |
|---|---|---|
| **Skill author** | Writes and maintains skills, rule files and subagents, and codes with Claude Code every day | Whether what they wrote is used correctly; low setup cost and no slowdown of the agent; their code and sessions must not leak |

Each Skill author has their own account and sees only their own results. There are no teams.

## 3. User Stories

### Must

**US1 · Install once, grade when I choose**
As a Skill author who codes with Claude Code every day, I want to connect my machine once and then start grading whenever I choose, from the command line or from the web page, so that I keep working as usual and still see how my skills and rules perform.
- [ ] I register on the web page with an email and a password, and one command installs Skill Scope and connects my machine: I authorize it on a web page the command opens, or create a token for it on the web page and give it that token.
- [ ] It finds my Claude Code session logs without manual configuration.
- [ ] One command, or one button on the web page, grades my recent sessions, newest first: by default those from the last 7 days, at most 20 per run; I can change both limits.
- [ ] A session whose log changed in the last 30 minutes is skipped in that run, because it may still be in use; I can change this time.
- [ ] No session is graded twice.
- [ ] Skill Scope adds nothing to the agent, so the agent is no slower after installation.
- [ ] On the web page I choose the connected machine, the model (haiku by default) and the limits, start grading, and see whether it is waiting, running, done or failed.
- [ ] While grading runs, I see how many of the selected sessions are done, in the terminal and on the web page.
- [ ] When grading started on the web page ends, its results, and those of earlier grading I started from the command line, appear on the web page without further action from me.

**US2 · Code and conversations never leak**
As a Skill author, I want to be sure my code and my conversations with the agent are not uploaded anywhere, so that I can keep it running on work projects.
- [ ] My raw conversations and code never reach the Skill Scope server; to grade, they go to the model only through my own Claude Code.
- [ ] No conversation excerpt and none of my personal files are uploaded without my approval.
- [ ] I can delete results from the server, for one skill, subagent or rule file on one day, for one day of a machine, or for a whole machine; my machine keeps its own copy.

**US3 · See how my work performs in real use**
As someone who writes skills, subagents or rule files, I want to see an evaluation result for each skill, each subagent and each rule in real work, so that I know which ones help and which need changes.
- [ ] Every skill, subagent and rule has its own evaluation result.
- [ ] The evaluation result shows where the problem is.
- [ ] I can trace a result back to the related conversation excerpts (those I approved).
- [ ] Results are shown per machine and per day.

**US4 · Controlled spending**
As a Skill author, I want to choose the model used for grading and cap the spending, so that I never spend a lot without knowing.
- [ ] Grading uses haiku by default, or sonnet when haiku is not available to my Claude Code, and stops with a clear message when neither is; I can choose another model for a run, which is then used without fallback.
- [ ] I can set a spending cap for each grading run and see its estimated cost per run, and per machine and per day of results.

## 4. Success Metrics

| Metric | How to measure |
|---|---|
| Accurate evaluation results: agree with human judgment | Compare against human-labeled results |
| Setup cost: steps and time from install to the first result | Run the install flow in a clean environment |
| Grading cost: estimated cost per Session | Estimated cost per Session in the local store (`skill-scope report`) |
| Session Reader coverage: the Claude Code Session Reader reads real logs correctly | Tests against real Claude Code logs |

## 5. Architecture and Technical Constraints

- Architecture diagram (shared by both run modes; modules and data flow): [archify/skill-scope-architecture](archify/skill-scope-architecture/index.html)
- Runtime connected mode data-flow sequence diagram (connecting to the server, then collecting data, grading and uploading): [archify/skill-scope-runtime-sequence](archify/skill-scope-runtime-sequence/index.html)
- Two run modes:
  - **Local mode**: the user starts grading manually through the CLI; the CLI calls Skill Scope's grading pipeline (session selection, Session Reader, Grader, storage), enforces the spending cap, results stay local, and no background process is needed.
  - **Runtime connected mode**: adds a background process (the Runtime daemon) to local mode. The user connects the machine from the CLI by authorizing it on a web page the CLI opens, or by creating a token for the machine on the web page and giving it to the CLI; the daemon stays connected to the server. Grading can also be started from the web page: the server passes the request to the daemon, which grades on the machine and then uploads every result in the local store that it has not uploaded yet.
- Grading runs on the user's machine, which sends sessions to the model only through the user's own Claude Code; raw sessions never reach the server, which receives only evaluation results and excerpts the user approved.
- Grading is started by hand, from the CLI or from the web page, and starting it is the user's consent to grade the selected sessions; the daemon never starts grading on its own. Each run selects the local sessions from the last 7 days, newest first, skips any session whose log changed in the last 30 minutes or that was already graded, and grades at most 20; all three limits are configurable. Each session is graded once, as a whole.
- Each graded session's id is recorded so that it is never graded twice. That record and the evaluation results are kept through a storage interface (has this session been graded; save its evaluation results, which marks it graded).
- The tech stack is TypeScript throughout.
- Agents: Skill Scope reads Claude Code Sessions only.
- External dependencies: Claude Code's local log format and log location. These are not committed public interfaces and can change at any time.
- Deployment: the server is self-hosted on a VPS with Docker Compose, behind the server's Caddy edge proxy; details in `docs/dev/deploy.md`.
- Risks: the biggest risk is a change in Claude Code's log format that the Session Reader does not handle yet.

## 6. Scope

**What gets evaluated**: skills, subagents and rule files (down to each instruction in a rule file). Hooks are out of scope; whether other plugin components are included will be decided later.

**Not doing**:
- Rule syncing and distribution: existing tools such as ruler, rulesync and agentsync already do this.
- User-facing pre-release testing: users cannot write their own test tasks or run experiments in Skill Scope.
- Comparing versions: results are not split or compared by version of a skill, subagent or rule file.
- Teams: there is no shared team view; each user sees only their own results.
