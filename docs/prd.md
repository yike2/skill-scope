# Skill Scope PRD

Terms are defined in [GLOSSARY.md](../GLOSSARY.md).

## 1. Problem Statement

Teams spend a lot of time writing and revising CLAUDE.md, AGENTS.md, skills and subagents, but nobody knows whether they actually work in day-to-day sessions. Three questions go unanswered:

- Is a skill used when it should be? Is it triggered when it shouldn't be?
- Of the dozens of rules in a rule file, which ones never come into play, and which ones the agent keeps breaking?
- After a revision, did things get better or worse?

Existing tools don't answer these questions:
- **Skill evaluation tools** (skillgrade, Caliper, skill-creator, `claude plugin eval`, etc.) run prepared tasks in a sandbox and never look at real sessions.
- **The few tools that read real sessions**: Claude Code's `/skill-doctor` only counts invocations and context cost; warpdotdev's skill-doctor gives each session one overall compliance score. None of them judges rules one by one or compares before and after a change.

So whether a change helped is currently a matter of gut feeling. For details on existing tools, see [explore/evaluation-mechanisms.md](explore/evaluation-mechanisms.md).

## 2. Target Users

| User | Who | Cares about |
|---|---|---|
| **Skill / rule author** | Writes and maintains skills, rule files and subagents; usually the team member most familiar with agents, or the lead | Whether what they wrote is used correctly; how a change performs |
| **Team member** | Writes code with Claude Code, Codex or other agents every day | Low setup cost and no slowdown of the agent; their code and sessions must not leak |

## 3. User Stories

### Must

**US1 · Install once, grade when I choose**
As a developer who codes with Claude Code or Codex every day, I want to install and log in once and then start grading whenever I choose, so that I keep working as usual and the team can still see how our skills and rules perform.
- [ ] One command installs, logs in and joins the team.
- [ ] It finds the agents installed on my machine and their session logs without manual configuration.
- [ ] One command grades my recent sessions, newest first: by default those from the last 7 days, at most 20 per run; I can change both limits.
- [ ] A session whose log changed in the last 30 minutes is skipped in that run, because it may still be in use; I can change this time.
- [ ] No session is graded twice.
- [ ] Skill Scope adds nothing to the agent, so the agent is no slower after installation.
- [ ] After grading, results appear on the team web page without further action from me.

**US2 · Code and conversations never leak**
As a developer, I want to be sure my code and my conversations with the agent are not uploaded anywhere, so that I can keep it running on work projects.
- [ ] My raw conversations and code never leave my machine.
- [ ] I can see what has been uploaded at any time.
- [ ] No conversation excerpt and none of my personal files are uploaded without my approval.

**US3 · See how my work performs in real use**
As someone who writes skills, subagents or rule files for the team, I want to see an evaluation result for each skill, each subagent and each rule in real work, so that I know which ones help and which need changes.
- [ ] Every skill, subagent and rule has its own evaluation result.
- [ ] The evaluation result shows where the problem is.
- [ ] I can trace a result back to the related conversation excerpts (those members approved).

**US4 · Better or worse after a change**
As someone who just edited a skill or rule file, I want to compare evaluation results before and after the change, so that I know whether the change is worth keeping.
- [ ] Selecting a file shows a comparison between its versions.
- [ ] The interface says clearly when there is not yet enough data to draw a conclusion.

### Should

**US5 · Team-wide view**
As a team lead, I want a summary of evaluation results across the team's skills, subagents and rule files, so that I can decide what to fix first.
- [ ] Results from all members' sessions are aggregated.
- [ ] I can filter by skill, subagent or rule file.

**US6 · Controlled spending**
As a developer, I want to choose the model used for grading and cap the spending, so that I never spend a lot without knowing.
- [ ] It works with a single configured model.
- [ ] I can set a spending cap and see the actual spend.

## 4. Success Metrics

| Metric | How to measure |
|---|---|
| Accurate evaluation results: agree with human judgment | Compare against human-labeled results |
| Setup cost: steps and time from install to the first result | Run the install flow in a clean environment |
| Grading cost: grading spend per session | Local spend log |
| Session Reader coverage: every first-batch Session Reader reads real logs correctly | Per-agent tests |

## 5. Architecture and Technical Constraints

- Architecture diagram (shared by both run modes; modules and data flow): [archify/skill-scope-architecture](archify/skill-scope-architecture/index.html)
- Runtime connected mode data-flow sequence diagram (connecting to the server, then collecting data, grading and uploading): [archify/skill-scope-runtime-sequence](archify/skill-scope-runtime-sequence/index.html)
- Two run modes:
  - **Local mode**: the user starts grading manually through the CLI; the CLI calls Skill Scope's grading pipeline (session selection, Session Reader, Grader, storage), enforces the spending cap, results stay local, and no background process is needed.
  - **Runtime connected mode**: adds a background process (the Runtime daemon) to local mode. The connection follows multica: the CLI logs in through the browser to obtain a token, and the daemon registers with the server, stays connected, and uploads results read from the local store. Grading is started by hand as in local mode; the daemon never starts grading itself.
- Grading runs on the user's machine and raw sessions never leave it; the server receives only evaluation results and excerpts the user approved.
- Grading is started by hand in both run modes, and starting it is the user's consent to grade the selected sessions. Each run selects the local sessions from the last 7 days, newest first, skips any session whose log changed in the last 30 minutes or that was already graded, and grades at most 20; all three limits are configurable. Each session is graded once, as a whole.
- Each graded session's id is recorded so that it is never graded twice. That record and the evaluation results are kept through a storage interface (has this session been graded; save its evaluation results, which marks it graded).
- Everything comes from the agent's session log; Skill Scope installs no hook into the agent. Versions are not recorded separately: the log already holds what the agent saw, namely the full content of each rule file when it loads, the offered skills and subagents with their descriptions, and the body of each skill used.
- The tech stack is TypeScript throughout.
- Multiple agents: the Session Reader interface is open. The first batch supports Claude Code, Codex, Antigravity, DeepSeek Harness and WorkBuddy; other agents plug in later through the same interface.
- External dependencies: each agent's local log format and log location. These are not committed public interfaces and can change at any time.
- Deployment: the server can be self-hosted, and an official cloud is also operated.
- Risks: the biggest risks are Session Readers whose log formats have not yet been verified on a real install, and the official cloud.

## 6. Scope

**What gets evaluated**: skills, subagents and rule files (down to each instruction in a rule file). Hooks are out of scope; whether other plugin components are included will be decided later.

**Not doing**:
- Rule syncing and distribution: existing tools such as ruler, rulesync and agentsync already do this.
- User-facing pre-release testing: users cannot write their own test tasks or run experiments in Skill Scope.
- Causal claims: results show trends only and never claim "this change caused the difference".
