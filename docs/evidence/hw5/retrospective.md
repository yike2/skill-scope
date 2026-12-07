# Retrospective

## How did the custom skill change my workflow?

I have built a skill called `/feature`, which is used to control the workflow when we develop a feature.

Our workflow is: explore and grill the requirement -> write the scope -> plan -> plan review -> human approves the plan -> write test cases -> review -> write failing tests -> review -> implement -> code review -> commit and push. In the past, I had to tell the agent which step we were in and what the next step was, like "I have reviewed the plan, now you need to write the test cases". With the skill, I just call `/feature <issue#>`, then the agent follows the workflow by itself. Each step is done by a new subagent and checked by another one, and the agent only asks me when it needs my answer or approval. So I could focus on the core of the feature, not the general workflow. In addition, it also constrains the development process of my teammates, which keeps the project consistent.

Some tasks became much easier. I do not need to remember every step or every check, because the skill lists them. The tests are always written and committed before the code, so test-first development does not depend on whether the agent remembers it. The notes of each step (scope, plan, test cases) are saved as files, so the next step reads the same files instead of depending on the chat history.

## What did MCP integration enable that wasn't possible before?

We plan to use SQLite for local storage. I added an SQLite MCP server with `claude mcp add --scope project`, so the config is in `.mcp.json` and teammates get it after pulling the repo. With the MCP, the agent can interact with the database directly: list the tables, read the schema and run SQL by itself, instead of me writing a script for every question.

## What would I build next?

Next I would like to define some subagents in the project, and use different subagents to be responsible for the different steps in the workflow above, like a planner, a test reviewer and a code reviewer, so each step is more stable. I would also add a hook to run the checks before every commit. Now these checks are only written in the skill, and a hook would make sure they are never skipped.
