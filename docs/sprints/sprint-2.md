# Sprint 2

**Dates:** Dec 8 – Dec 15, 2026 (milestone [Sprint 2](https://github.com/yike2/skill-scope/milestone/2))
**Team:** yike2, Zhimin Gan

## Planning

### Goal

Bring grading to the web: a user signs in, connects a machine through a runtime daemon, starts grading from the browser and reads the Evaluation Results, while Session text stays on the machine unless the user agrees to upload it. Deploy it to production with a preview for every pull request.

### Order of work

1. Runtime daemon and backend
2. Frontend

### Split

- **yike2:** backend (auth, Postgres, Runtimes, uploads, WebSocket, browser authorization) and the runtime daemon
- **Zhimin Gan:** frontend, deploy, CI and Claude Code setup, Grader changes, testing extras

### Issues

The owner of each issue is the author of the pull request that closed it.

**1. Runtime daemon and backend**

| #    | Issue                                                                           | Owner      | Estimate         |
| ---- | ------------------------------------------------------------------------------- | ---------- | ---------------- |
| #74  | Real auth over Postgres                                                         | yike2      | M (about 1 day)  |
| #86  | Runtimes, uploads and report API                                                | yike2      | M (about 1 day)  |
| #88  | Runtime WebSocket and grading requests                                          | yike2      | M (about 1 day)  |
| #89  | Runtime daemon that grades and uploads on request                               | yike2      | M (about 1 day)  |
| #47  | Keep Session text out of uploaded Evaluation Results                            | yike2      | —                |
| #78  | Authorize the CLI from a browser page instead of copying a token                | yike2      | —                |
| #84  | Connect a machine by authorizing it in the browser (rest of #78)                | yike2      | —                |
| #108 | Send and store the estimated cost of a finished grading request                 | yike2      | —                |
| #119 | Apply the $5 default spending cap to web-started runs                           | yike2      | S (about 1 hour) |
| #93  | Spending cap per grading run and the estimated spend, in the CLI and on the web | Zhimin Gan | —                |
| #94  | Install Skill Scope with one command                                            | Zhimin Gan | —                |
| #101 | Tell the Grader to keep Session content out of its written text                 | Zhimin Gan | —                |
| #105 | Switch the route handlers from the mock to the real server                      | Zhimin Gan | —                |
| #127 | Revoking a Runtime keeps its identity (soft delete)                             | Zhimin Gan | —                |
| #128 | Default grading model: haiku, then sonnet                                       | Zhimin Gan | —                |
| #129 | Show grading progress in the CLI and on the web page                            | Zhimin Gan | —                |
| #60  | Production deploy to the VPS on merge, one shared preview for pull requests     | Zhimin Gan | 3 points         |
| #18  | Total token usage of a Session                                                  | Zhimin Gan | 1 point          |

**2. Frontend**

| #    | Issue                                                                               | Owner      | Estimate |
| ---- | ----------------------------------------------------------------------------------- | ---------- | -------- |
| #57  | Web design, VPS, one user, no teams, no versions                                    | Zhimin Gan | 3 points |
| #58  | apps/web skeleton with login and register pages over a mock API                     | Zhimin Gan | 3 points |
| #59  | Evaluation Result pages per Skill, Subagent and Rule File, over mock data           | Zhimin Gan | 3 points |
| #77  | A written UI design and pages that follow it                                        | Zhimin Gan | 2 points |
| #80  | A public landing page                                                               | Zhimin Gan | 2 points |
| #91  | /runtimes page to connect machines and start grading, over a mock API               | Zhimin Gan | —        |
| #92  | /history page with the Upload history, over a mock API                              | Zhimin Gan | —        |
| #98  | Sidebar shows every entry as active                                                 | Zhimin Gan | —        |
| #104 | Show an agent prompt for results uploaded without consent                           | Zhimin Gan | —        |
| #112 | The Runtimes page shows a Runtime online without a reload                           | Zhimin Gan | —        |
| #123 | UI polish across the web app, using Lucian UX/UI as a reference                     | Zhimin Gan | —        |
| #126 | Evaluation Results per machine and day, deleting results, soft-delete revoke        | Zhimin Gan | —        |
| #134 | Playwright MCP server for checking pages in the browser                             | Zhimin Gan | —        |
| #136 | Grading requests: hide options, cost in its own column; icon-only Delete on results | Zhimin Gan | —        |
| #137 | Results: object details in a drawer on the right                                    | Zhimin Gan | —        |
| #138 | Results: copy a prompt for the coding agent to fix Skills with problems             | Zhimin Gan | —        |
| #139 | Results: floating expand/collapse all and scroll to top/bottom                      | Zhimin Gan | —        |
| #140 | Sidebar logo links to the landing page                                              | Zhimin Gan | —        |
| #141 | Docs pages: install, connect, grade, web UI and CLI reference                       | Zhimin Gan | —        |
| #142 | Landing: How it works becomes an eye-catching Quick start                           | Zhimin Gan | —        |
| #145 | Explain each label: tooltips on the web, a legend in skill-scope report             | Zhimin Gan | —        |

**CI/CD, Claude Code setup, testing and docs**

| #    | Issue                                                                   | Owner      | Estimate |
| ---- | ----------------------------------------------------------------------- | ---------- | -------- |
| #61  | Keep docs in sync, with a Stop hook reminder                            | Zhimin Gan | 1 point  |
| #83  | Gitleaks secret scan before commit and in CI                            | Zhimin Gan | 1 point  |
| #64  | Run the Playwright E2E tests in CI                                      | Zhimin Gan | 1 point  |
| #82  | README with a Mermaid architecture diagram                              | Zhimin Gan | 1 point  |
| #146 | Property-based tests with fast-check                                    | Zhimin Gan | —        |
| #147 | Mutation testing with Stryker on the allowlist, masking and copy prompt | Zhimin Gan | —        |

## Standups

Async standups are posted in [GitHub Discussions](https://github.com/yike2/skill-scope/discussions).

## Retrospective

### yike2 on Zhimin Gan

**What went well**

- **Deploys that caught real bugs.** Production deploy on merge and a preview for pull requests (#60), with Docker Compose and Caddy on the VPS, are where I found the origin bug behind the proxy before it reached users.
- **Two layers of privacy.** The Grader change (#101) keeps Session content out of the Grader's text, which together with my upload allowlist (#47) closes the gap either layer would leave alone.
- **Quality gates in CI.** Playwright E2E in CI (#64), Gitleaks (#83) and the README with a Mermaid diagram (#82) landed together.
- **A polished product.** The UI polish, results pages, docs pages and landing page (#123, #126, #136–#142, #145) make the app feel finished, and the property-based and mutation tests (#146, #147) cover the riskiest code.

**What could be better**

- **Issues without a milestone.** Many Sprint 2 issues (#91–#147) were created without a milestone.
- **One shared preview.** With a single preview for all pull requests, the last deploy wins, so checking two open PRs at once was confusing.

### Zhimin Gan on yike2

**What went well**

- **The whole server side.** Real login with Postgres (#74), the APIs for runtimes, uploads and reports (#86), the runtime WebSocket (#88) and the daemon (#89) let the web UI show real data. The WebSocket and the daemon were built at the same time in two worktrees.
- **Easy machine setup.** With browser authorization in `skill-scope connect` (#84), connecting a machine takes only one step.
- **Active reviews.** My pull requests got quick and careful reviews, which helped me find problems before merging.

**What could be better**

- **Server hardening.** The server works well for normal use, but it can be made stronger against heavy or unexpected traffic before more people use it.
