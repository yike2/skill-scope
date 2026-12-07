# Skill Scope

Glossary for Skill Scope. For the product description, see [docs/prd.md](docs/prd.md).

## Terms

### What gets evaluated

**Skill**:
A packaged instruction set loaded on demand (for example a `SKILL.md` and its files), which the agent chooses to load when a task matches.
_Avoid_: tool, prompt

**Subagent**:
A named agent definition that the main agent can delegate a task to.

**Rule File**:
An instruction file loaded in every session, such as `CLAUDE.md` or `AGENTS.md`. Evaluation goes down to the individual instructions inside it rather than the file as a whole.
_Avoid_: memory file, config

### Observation and evaluation

**Session**:
One complete record of a user working with a coding agent, from the first input to the end.
_Avoid_: conversation, trace, transcript, run

**Evaluation Result**:
Skill Scope's evaluation of how a **Skill**, **Subagent** or **Rule File** performed in real use; the core output of the system.
_Avoid_: score, report, verdict

**Grader**:
The component that produces **Evaluation Results** on the user's machine.
_Avoid_: judge, evaluator

### Run modes

**Local mode**:
The user picks the Sessions to grade and starts grading manually through the CLI; results stay on the machine and no background process is needed.

**Runtime connected mode**:
The CLI connects to the team server; a background process uploads the results of the Sessions the user graded.

## Relationships

- A **Session** log holds what the agent saw of the **Skills**, **Subagents** and **Rule Files**: the full content of each loaded Rule File, the offered Skills and Subagents with their descriptions, and the body of each used Skill
- The **Grader** produces **Evaluation Results** for **Skills**, **Subagents** and **Rule Files** from **Sessions**
