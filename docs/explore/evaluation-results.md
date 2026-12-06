# What one Evaluation Result contains: how others define it

2026-12-06 · Scope: the result objects that existing tools, LLM-eval frameworks and instruction-following research produce. It covers their states and labels, their fields, the unit they grade, how they express "not applicable" and "cannot judge", how they point at evidence, and how results aggregate across runs and compare across versions. This is input for deciding what Skill Scope's **Evaluation Result** contains. How these tools collect data and run evaluation is covered in [evaluation-mechanisms.md](evaluation-mechanisms.md) and [tools/](tools/README.md). This document reuses their permalinks and reads source again only where the exact result shape was missing.

Tags:

- **[Observed]** visible in a primary source (source at a pinned commit, official docs, or a paper).
- **[Inferred]** reasoned from observed facts.
- **[Option]** a choice Skill Scope could make. It is not a decision.

Source code was read, not run. Docs and papers were accessed on 2026-12-06. Several papers cited here are 2026 preprints. Their arXiv IDs were checked to resolve to the expected titles, but their claims are not peer-review verified.

## 1. Real-Session graders

These tools grade Sessions that already happened, the same input Skill Scope has.

### 1.1 Session-level labels: warp skill-doctor and skill-retro

**warp skill-doctor `procedure-compliance`**

- [Observed] The unit is one Session.
- [Observed] The labels are `fully_compliant` (1), `mostly_compliant` (0.8) and `noncompliant` (0.2) ([procedure-compliance.md L1-L33](https://github.com/warpdotdev/common-skills/blob/8792394ff1b655e0af451b8fabb68ef0cfcbd208/.agents/skills/skill-doctor/scorers/procedure-compliance.md#L1-L33)).
- [Observed] Each result is `{label, score from the label table, 1–3 sentence reason}` ([SKILL.md L92-L99](https://github.com/warpdotdev/common-skills/blob/8792394ff1b655e0af451b8fabb68ef0cfcbd208/.agents/skills/skill-doctor/SKILL.md#L92-L99)).
- [Observed] Every rule and Skill in the Session is folded into that one label. The reason must name which kind of gap it was: "a rule breach, a missed invocation, or an adherence failure". There is no category for using a Skill when it should not have been used.
- [Observed] Applicability is judged per rule and per Skill ("Judge only rules and skills that came into scope"). However, a Session where nothing applied gets `fully_compliant`, so "not applicable" raises the average.
- [Observed] The only "cannot judge" label is `insufficient_evidence`, and only the code-quality rubric has it. Such results are excluded from the mean. Nothing is validated or persisted per Session ([warp-skill-doctor.md §4.5–4.6](tools/warp-skill-doctor.md)).
- [Observed] The rubric names three rule classes: mechanical, judgement and protective. "A single breach here is disqualifying" applies to the protective class. There is still only one label per Session.

**skill-retro**

- [Observed] skill-retro has no compliance rubric.
- [Observed] Its contribution to result shape is a code gate on the LLM's labels. The LLM fills only `{label, reason}` per Session and rubric ([score_aggregator.py L96-L111](https://github.com/alirezarezvani/claude-skills/blob/f8593c4941210a621a6629ce1da9e07897976d5f/engineering/skill-retro/skills/skill-retro/scripts/score_aggregator.py#L96-L111)).
- [Observed] Code rejects the whole output (exit 4) in these cases ([L114-L186](https://github.com/alirezarezvani/claude-skills/blob/f8593c4941210a621a6629ce1da9e07897976d5f/engineering/skill-retro/skills/skill-retro/scripts/score_aggregator.py#L114-L186)):
  - a label outside the table;
  - a reason under 20 characters;
  - a Session id that was not sampled;
  - a duplicate or missing entry.
- [Observed] Numbers are derived from labels by code and never written by the model.

### 1.2 Per-rule graders over Claude Code Sessions (newer, small projects)

A GitHub search turned up a handful of tools, most with 0–41 stars, that grade each rule against real Claude Code Sessions. They are young and little used, but they are the closest prior art to the Rule File part of the draft.

| Tool | Unit | Labels | Other fields | "Cannot judge" | Evidence pointer |
|---|---|---|---|---|---|
| Rulesight ([verdict.ts L5-L32](https://github.com/kamiimeteor/rulesight/blob/775e07790a24b26c907ba110c8321c00a82c27a4/src/verdict.ts#L5-L32)) | rule × Session | `followed` / `violated` / `not_applicable` | `ruleId, title, reason`; followed and violated also carry `keyStep, evidenceSteps[]`; violated also carries `suggestion, fixPrompt` | No label. Rules with no valid verdict become `missingRuleIds`; invalid verdicts are kept in `rejected[]` with a reason ([L34-L81](https://github.com/kamiimeteor/rulesight/blob/775e07790a24b26c907ba110c8321c00a82c27a4/src/verdict.ts#L34-L81)) | Step numbers ("12", "12.1" for Subagent steps), each mapped to the raw entry uuids ([step-format.md L36-L89](https://github.com/kamiimeteor/rulesight/blob/775e07790a24b26c907ba110c8321c00a82c27a4/docs/step-format.md#L36-L89)) |
| abide ([judge.js L19](https://github.com/rohitayy/abide/blob/77c4822194784d99da710b2d9f785297bf2fcbab/src/judge.js#L19)) | rule × Session | `followed` / `violated` / `not-applicable` / `unclear` | `evidence` (≤25 words, free text), `tier: mechanical / semantic / skipped` | `unclear`: the LLM dropped the rule after a retry, or the Grader could not run ([L123-L150](https://github.com/rohitayy/abide/blob/77c4822194784d99da710b2d9f785297bf2fcbab/src/judge.js#L123-L150)) | None (free text only) |
| rulediff ([models.py L99-L119](https://github.com/0xelitesystem/rulediff/blob/c7b08578599a5879384c3323a9ac8ce561a1e793/rulediff/models.py#L99-L119)) | rule × Session, deterministic | `compliant` / `violated` / `not_applicable` | `confidence: high / low` (built-in matcher vs keyword fallback), `offending_command`; JSON output also has the rule's `source` file and `line` ([report.py L141-L167](https://github.com/0xelitesystem/rulediff/blob/c7b08578599a5879384c3323a9ac8ce561a1e793/rulediff/report.py#L141-L167)) | None per rule | `event_index` into the parsed event stream |
| ai-lint ([checker.py L24-L42](https://github.com/Telomelonia/ai-lint/blob/1be73d5a61ee23ad2ed3f339debfdcc6a7ad3465/ai_lint/checker.py#L24-L42)) | policy rule × Session | `PASS` / `FAIL` / `SKIP` (= not applicable) | `category, rule, reasoning`, plus a Session `summary` | None | None |
| claude-md-doctor ([backtest.py L252-L264](https://github.com/agent-clinic/claude-md-doctor/blob/749206557f24531865cd9761f013ce7ea42291c9/skills/claude-md-doctor/scripts/backtest.py#L252-L264)) | rule × all Sessions in a window, using regex matchers the model writes | Per rule at the end: `healthy / ignored / mixed / inert / unmeasured / abandoned / undocumented` ([SKILL.md L197-L201](https://github.com/agent-clinic/claude-md-doctor/blob/749206557f24531865cd9761f013ce7ea42291c9/skills/claude-md-doctor/SKILL.md#L197-L201)) | `opportunities, violations, compliances`, violations by depth `early / mid / late`, `causes`, samples, `verified:false` until checked by hand | `unmeasured` (no matcher); `inert` = zero opportunities | `{session, turn, event, file, excerpt}` samples ([L342-L357](https://github.com/agent-clinic/claude-md-doctor/blob/749206557f24531865cd9761f013ce7ea42291c9/skills/claude-md-doctor/scripts/backtest.py#L342-L357)) |
| misfire ([rank.py L44-L51](https://github.com/ek33450505/misfire/blob/4b2535a906a1a1188658d4b3afd41f78c14f90d4/src/misfire/rank.py#L44-L51)) | rule × whole history, deterministic | `enforce_candidate / observed_no_violations / insufficient_evidence` | `violation_count, opportunity_count, violation_rate`, a `confidence` from support (floor of 30 opportunities), and a note that zero violations is "never a deletion signal" ([L197-L244](https://github.com/ek33450505/misfire/blob/4b2535a906a1a1188658d4b3afd41f78c14f90d4/src/misfire/rank.py#L197-L244)) | `insufficient_data` when there are 0 opportunities | Session id, timestamp and tool action (no line or uuid) |

More detail:

- [Observed] Rulesight's code rejects a `followed` or `violated` verdict in three cases ([verdict.ts L160-L168](https://github.com/kamiimeteor/rulesight/blob/775e07790a24b26c907ba110c8321c00a82c27a4/src/verdict.ts#L160-L168)):
  - it has no `keyStep`;
  - it cites a step that does not exist;
  - it cites only background user text. The original error message says, in effect, "a verdict without evidence is not output".
- [Observed] Rulesight discards both verdicts when one rule gets two.
- [Observed] Long Sessions are split into segments in Rulesight. Merging segments uses the precedence violated > followed > not_applicable ([L221-L281](https://github.com/kamiimeteor/rulesight/blob/775e07790a24b26c907ba110c8321c00a82c27a4/src/verdict.ts#L221-L281)).
- [Observed] abide aggregates per rule across Sessions ([report.js L13-L31](https://github.com/rohitayy/abide/blob/77c4822194784d99da710b2d9f785297bf2fcbab/src/report.js#L13-L31)):
  - `adherence = followed / (followed + violated)`, or `null` when no Session applied;
  - not-applicable and unclear are counted separately;
  - rules that never applied are listed as "dead".
- [Observed] claude-md-doctor excludes Sessions from before a rule existed, using the rule's `introduced` date ([backtest.py L278-L281](https://github.com/agent-clinic/claude-md-doctor/blob/749206557f24531865cd9761f013ce7ea42291c9/skills/claude-md-doctor/scripts/backtest.py#L278-L281)).
- [Inferred] Across these tools the common label set is three-way: followed, violated and not applicable. Only abide has a fourth label, "cannot judge". The rest express it outside the label, as a missing-rule list, an `unmeasured` status or a confidence of `insufficient_data`.

### 1.3 Per-Skill graders over real Sessions

**codex-skill-usage-audit**

- [Observed] It counts one invocation per `(task, user turn, Skill)`. The evidence key is `"TASK_ID|TURN_ID|SKILL"` ([audit_skill_usage.py L36-L46](https://github.com/yunlongs500-ui/codex-skill-usage-audit/blob/5ba73873b58acc97e119fdf3e91b736cd681da23/skills/audit-skill-usage/scripts/audit_skill_usage.py#L36-L46)).
- [Observed] It scores each Skill on five dimensions: trigger accuracy, contribution, efficiency, boundary clarity and verification.
- [Observed] A dimension with no evidence is `N/E`. "A total is valid only when all five dimensions have evidence" ([scoring-rubric.md L50-L58](https://github.com/yunlongs500-ui/codex-skill-usage-audit/blob/5ba73873b58acc97e119fdf3e91b736cd681da23/skills/audit-skill-usage/references/scoring-rubric.md#L50-L58)).
- [Observed] Calling something a "missed invocation" requires four conditions, one of them a concrete gap in the result ([audit-method.md L59-L68](https://github.com/yunlongs500-ui/codex-skill-usage-audit/blob/5ba73873b58acc97e119fdf3e91b736cd681da23/skills/audit-skill-usage/references/audit-method.md#L59-L68)).

**skill-optimizer**

- [Observed] It scores one Session against one SKILL.md on five 1–10 dimensions: trigger, step_coverage, reference_accuracy, execution_quality and output_match ([SKILL.md L98-L193](https://github.com/grandamenium/skill-optimizer/blob/d6c8f65d54d6ebf14e44fcc27adf9ff64e2cdc18/SKILL.md#L98-L193)).
- [Observed] It has no "not applicable" or "cannot judge" state.

**Waza `health`**

- [Observed] Waza `health` writes prose findings tagged `[HIGH CONFIDENCE]`, `[LOW CONFIDENCE]` or `[INSUFFICIENT DATA]`. The last means fewer than 3 Sessions ([inspector-control.md L44-L61](https://github.com/tw93/Waza/blob/cf99ad7c39079bfe3f333f2e21a9b66de2b6400b/skills/health/agents/inspector-control.md#L44-L61)).

[Inferred] None of these tools has the draft's four-way Skill classification. The closest are warp's "missed invocation vs adherence failure" in prose and the offline trigger metrics in §2.1.

## 2. Offline Skill evaluation tools: result objects

### 2.1 Trigger and execution kept apart (Caliper)

**One Outcome per attempt**

- [Observed] Each attempt gets exactly one `Outcome` ([schema/results.py L21-L78](https://github.com/edonadei/caliper/blob/d4515192ee6e180ec6d789949d1c4db3da676b35/caliper/schema/results.py#L21-L78)):
  - `pass` and `task_fail` count as usable;
  - `cheat` is usable and counts as a failure;
  - `judge_error`, `infra_error` and `timeout` are left out of the success rate and reported as noise;
  - `not_checked` means the task had no execution check.
- [Observed] One function, `assemble_attempt`, decides the Outcome in a fixed order ([caliper.md §4.1](tools/caliper.md)).

**Skill use is a separate field**

- [Observed] Skill use is recorded in a separate field that never changes the Outcome. Detection returns `None` for "not observable", `[]` for "Skills available, none used", or a list of the Skills used. `check_activation` returns `None` (no verdict) when either side is `None` ([activation.py L154-L164](https://github.com/edonadei/caliper/blob/d4515192ee6e180ec6d789949d1c4db3da676b35/caliper/activation.py#L154-L164)).
- [Observed] A `judge_error` attempt still counts for activation because the record of the run is complete. An `infra_error` attempt does not count.
- [Observed] Per Skill, Caliper reports `recall = hits / expected`, `precision = hits / fired` and `unwanted_rate = unwanted / (total − expected)` ([L823-L886](https://github.com/edonadei/caliper/blob/d4515192ee6e180ec6d789949d1c4db3da676b35/caliper/schema/results.py#L823-L886)). These match three of the draft's four Skill states:
  - "should have used but did not" is 1 − recall;
  - "used when it should not" is the unwanted rate;
  - "not relevant" is the remaining denominator.
- [Observed] ADR 0014 says the activation and execution scoreboards "are never merged".

**Record of how it was graded**

- [Observed] `JUDGE_PROMPT_VERSION` is a hash of the rendered judge prompt and is stored with the run.
- [Observed] `compare` warns when the two runs used different judge models (`judge_mismatch`) and refuses to compare runs whose loading modes differ ([caliper.md §4.3, §5](tools/caliper.md)).

### 2.2 Per-assertion records

- [Observed] Every offline tool that grades assertions stores roughly `{text, passed, evidence | reason}` per assertion:
  - skill-creator's `grading.json` has `expectations: [{text, passed, evidence}]` ([agents/grader.md L106-L184](https://github.com/anthropics/skills/blob/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/skill-creator/agents/grader.md#L106-L184)), plus `claims[{claim, type, verified, evidence}]` and `eval_feedback`;
  - darkrishabh uses `assertion_results[{text, passed, evidence}]`;
  - fede0089 uses `[{assertion, passed, reason}]`;
  - tardigrde uses `{text, passed, evidence}` plus `skipped` and `method`.
- [Observed] **tardigrde** records assertions the judge did not answer, after one retry, as `skipped=True` ("skipped, not failed"). It leaves them out of `pass_rate` ([graders L1216-L1283](https://github.com/tardigrde/agent-skill-eval/blob/536101b7bf3f6395c8d4ece03d1b412862b660e4/src/agent_skill_eval/graders/__init__.py#L1216-L1283), [L1482-L1501](https://github.com/tardigrde/agent-skill-eval/blob/536101b7bf3f6395c8d4ece03d1b412862b660e4/src/agent_skill_eval/graders/__init__.py#L1482-L1501)). However, a run with any skipped assertion is not a "full pass" in pass^k, so the two metrics treat "cannot judge" differently.
- [Observed] **fede0089** puts a trial with `isError` outside the denominator ([trial-utils.ts L51-L53](https://github.com/fede0089/skill-eval/blob/bc7b1395857bddd6fa482b7ec867d8823aae0432/src/core/trial-utils.ts#L51-L53)). When the judge itself fails, though, every expectation is recorded as failed.
- [Observed] **aws-samples** asks the judge for `{index, passed, confidence, evidence}` and computes `uncertain = confidence < 0.5`. Nothing reads `uncertain` ([grading.py L279-L312](https://github.com/aws-samples/sample-agent-skill-eval/blob/13b2277b300d2beafa09bbbe425ca0cc41f34c8d/skill_eval/grading.py#L279-L312)).
- [Observed] **skillgrade** and **darkrishabh** turn judge and API failures into a score of 0 or a FAIL, so they cannot be told apart from real failures ([tools/README.md §3](tools/README.md)).
- [Observed] **`claude plugin eval`** marks results that are not comparable (`partial: true`, `skippedPaidGraders`) instead of giving them a separate state ([claude-code-builtins.md §4.5](tools/claude-code-builtins.md)).

## 3. General LLM-eval frameworks: the result object

### 3.1 Inspect AI `Score`

**Fields and values**

- [Observed] `Score` has the fields `value`, `answer`, `explanation`, `reason`, `metadata` and `history` ([_metric.py L230-L253](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_metric.py#L230-L253)).
- [Observed] `value` can be a scalar, a list or a dict. A dict lets one Score carry several named results ([L84-L93](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_metric.py#L84-L93)).
- [Observed] There are four standard letter values ([L49-L58](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_metric.py#L49-L58)):
  - `CORRECT = "C"`;
  - `INCORRECT = "I"`;
  - `PARTIAL = "P"`;
  - `NOANSWER = "N"`, which means "no answer or refusal to answer".
- [Observed] `value_to_float` maps C, I, P and N to 1, 0, 0.5 and 0. So by default NOANSWER counts as wrong, not as "excluded" ([L410-L440](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_metric.py#L410-L440)).

**"Could not judge" is separate from the value**

- [Observed] `reason` is a machine-readable code for an abnormal score ([L61-L80](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_metric.py#L61-L80)). The codes come in three groups:
  - the model under test: `invalid_response_format`, `refusal`, `no_response`;
  - the measurement instrument: `grader_failed`, `scoring_failed`;
  - an operator decision: `excluded`, `zeroed`.
- [Observed] `Score.unscored(reason=…)` keeps the record but sets `value` to NaN, which metrics and reducers skip ([L275-L297](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_metric.py#L275-L297)).
- [Observed] When the model grader's verdict cannot be parsed, the result is `Score.unscored(reason="grader_failed", explanation="Grade not found…")` ([_model.py L366-L390](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_model.py#L366-L390)).

**Edits and reasoning order**

- [Observed] `history: list[ScoreEdit]` keeps human edits with provenance. An edit replaces the value but keeps the earlier state.
- [Observed] The default grading instructions put reasoning first: "First, write out in a step by step manner your reasoning … Then, end with your answer formatted as 'GRADE: $LETTER'" ([_model.py L452-L461](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_model.py#L452-L461)).

**Combining repeated runs**

- [Observed] Repeated epochs are combined by named reducers: `mode`, `majority`, `mean`, `median`, `at_least`, `pass_at`, `max`, `min` ([reducer.py](https://github.com/UKGovernmentBEIS/inspect_ai/blob/f43761f5f239acf4585df32d8e22d42fc881d5a3/src/inspect_ai/scorer/_reducer/reducer.py#L12-L262)).

### 3.2 DeepEval metric results

**Fields and pass/fail**

- [Observed] A metric instance carries `threshold`, `score`, `score_breakdown`, `reason`, `success`, `evaluation_model`, `strict_mode`, `error`, `evaluation_cost`, `verbose_logs`, `skipped`, `flaky` and a `confidence` ([base_metric.py L112-L144](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/metrics/base_metric.py#L112-L144)). The confidence comes from a separate decision-model path, not from the LLM's own statement.
- [Observed] `success` is `score >= threshold`. Any `error` forces `success = False`. With no threshold, `success = None` ([L175-L185](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/metrics/base_metric.py#L175-L185)).

**Not applicable**

- [Observed] When a test case lacks a required parameter and `skip_on_missing_params` is on, the metric is marked `skipped = True` with `error = None` and `success = None` ([execute/_common.py L255-L260](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/evaluate/execute/_common.py#L255-L260)). DeepEval's "not applicable" is therefore "required input missing", decided before grading and not by the judge.

**What is stored**

- [Observed] The stored record `MetricData` has `name, threshold, success, score, reason, strict_mode, flaky, evaluation_model, error, evaluation_cost, tokens, verbose_logs` ([tracing/api.py L64-L80](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/tracing/api.py#L64-L80)). The model and cost of the grading are part of the result.

**Judge output shapes**

- [Observed] G-Eval asks for JSON with `"reason"` before `"score"` and requires the reason to reference "relevant details from the input" ([generate_evaluation_results.txt](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/metrics/g_eval/templates/generate_evaluation_results.txt#L1-L40)).
- [Observed] The DAG metric's binary node returns `{verdict: bool, reason}` and its non-binary node returns `{verdict: str, reason}` ([dag/schema.py L13-L20](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/metrics/dag/schema.py#L13-L20)). This is a decision tree that can ask an applicability question before the graded question.
- [Observed] TaskCompletion returns `{verdict: float, reason}` ([task_completion/schema.py L10-L12](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/metrics/task_completion/schema.py#L10-L12)).
- [Observed] ToolCorrectness compares tools called with expected tools in code. When given the available tools, it takes `min()` of that and an LLM tool-selection score ([tool_correctness.py L150-L166](https://github.com/confident-ai/deepeval/blob/65ccce3dfb35ac7ef7ebaed07cbd72c36dbd328a/deepeval/metrics/tool_correctness/tool_correctness.py#L150-L166)).

### 3.3 promptfoo `GradingResult`

- [Observed] `GradingResult` has the fields `pass`, `score`, `reason`, `namedScores`, `componentResults?: GradingResult[]`, `assertion`, `comment` (a user comment), `suggestions` and `metadata` ([src/types/index.ts L546-L600](https://github.com/promptfoo/promptfoo/blob/058dd5b732045ba754d1183875db2e147c92a826/src/types/index.ts#L546-L600)).
- [Observed] `componentResults` nests results, which is how a test made of many assertions keeps each sub-result.
- [Observed] `metadata.graderError: true` marks a grader transport or parse failure. Inverse assertions "must not flip such results to a pass — a grader error is not evidence that the criterion was or was not met".
- [Observed] Test-level failures are classified as `NONE / ASSERT / ERROR` ([src/types/results.ts L1-L8](https://github.com/promptfoo/promptfoo/blob/058dd5b732045ba754d1183875db2e147c92a826/src/types/results.ts#L1-L8)).
- [Observed] The default `llm-rubric` prompt asks for `{reason: string, pass: boolean, score: number}` with the reason first ([src/prompts/grading.ts L11-L24](https://github.com/promptfoo/promptfoo/blob/058dd5b732045ba754d1183875db2e147c92a826/src/prompts/grading.ts#L11-L24)).
- [Observed] promptfoo also has deterministic `trajectory:tool-used`, `trajectory:tool-sequence`, `trajectory:tool-args-match`, `trajectory:step-count` and `trajectory:goal-success` assertions ([index.ts L733-L737](https://github.com/promptfoo/promptfoo/blob/058dd5b732045ba754d1183875db2e147c92a826/src/types/index.ts#L733-L737)).

### 3.4 Langfuse scores

- [Observed] Score data types are `NUMERIC`, `CATEGORICAL`, `BOOLEAN`, `CORRECTION` and `TEXT` ([packages/shared/src/domain/scores.ts L47-L87](https://github.com/langfuse/langfuse/blob/3f5a1bec99be5aadb5b46d95e91bd380faf77052/packages/shared/src/domain/scores.ts#L47-L87)). CATEGORICAL and BOOLEAN keep a `stringValue` next to the numeric `value`.
- [Observed] Sources are `API`, `EVAL` and `ANNOTATION` ([L5-L11](https://github.com/langfuse/langfuse/blob/3f5a1bec99be5aadb5b46d95e91bd380faf77052/packages/shared/src/domain/scores.ts#L5-L11)).
- [Observed] A score has `name, value, comment, authorUserId, configId, executionTraceId` ([L90-L122](https://github.com/langfuse/langfuse/blob/3f5a1bec99be5aadb5b46d95e91bd380faf77052/packages/shared/src/domain/scores.ts#L90-L122)). It attaches to a `traceId`, an `observationId` (one step) or a `sessionId`. In Langfuse, the evidence pointer is the thing the score is attached to.
- [Observed] The LLM evaluator's contract is `{score, reasoning}`, and the reasoning goes into `comment`. The model is shown `scoreExplanation` instead of `reasoning` because "thinking-capable models treat a `reasoning` field as their scratchpad and drop the score" ([llmEvaluatorExecution.ts L76-L120](https://github.com/langfuse/langfuse/blob/3f5a1bec99be5aadb5b46d95e91bd380faf77052/packages/shared/src/server/evals/llmEvaluatorExecution.ts#L76-L120)).
- [Observed] There is no built-in "not applicable" value. A categorical config could define one.

### 3.5 Arize Phoenix evals

- [Observed] `Score` has the fields `name, score, label, explanation, metadata, kind, direction` ([phoenix-evals evaluators.py L175-L231](https://github.com/Arize-ai/phoenix/blob/8c23050cc8655ede8a1eadc7f066403cebea3868/packages/phoenix-evals/src/phoenix/evals/evaluators.py#L175-L231)). A label, a score, or both may be present.
- [Observed] `ClassificationEvaluator` takes `choices` as a list of labels or a `label → score` map. `include_explanation` defaults to true.
- [Observed] The generated output schema places `explanation` before `label` ([llm/llm.py L497-L512](https://github.com/Arize-ai/phoenix/blob/8c23050cc8655ede8a1eadc7f066403cebea3868/packages/phoenix-evals/src/phoenix/evals/llm/llm.py#L497-L512)).
- [Observed] Phoenix has no fixed "not applicable" label. The user adds one as a choice.

### 3.6 OpenAI Evals and graders

**Open-source `evals`**

- [Observed] Model-graded evals have explicit modes for reasoning order ([classify_utils.py L13-L27](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/elsuite/modelgraded/classify_utils.py#L13-L27)):
  - `classify`: the answer only;
  - `classify_cot`: the answer first, then the reasoning;
  - `cot_classify`: the reasoning first ("Avoid simply stating the correct answer at the outset").
- [Observed] An output that cannot be parsed becomes `__invalid__`, which by default gets the lowest choice score: "assumption: each INVALID_STR contributes the lowest score" ([L93-L102](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/elsuite/modelgraded/classify_utils.py#L93-L102)).

**Hosted graders API**

- [Observed] `label_model` has `labels` and `passing_labels`, which "Must be a subset of labels". `score_model` has a `range` and a `pass_threshold`. `multi` combines child graders with a `calculate_output` formula ([graders reference](https://developers.openai.com/api/reference/resources/graders)).
- [Observed] The graders guide says `score_model` output includes `steps` of `{description, conclusion}`, and that non-numeric output defaults to 0 ([graders guide](https://developers.openai.com/api/docs/guides/graders)).
- [Observed] The API has no explanation field and no "not applicable" state.

### 3.7 LangChain agentevals and openevals

- [Observed] Every evaluator returns `EvaluatorResult {key, score, comment, metadata, source_run_id}` ([openevals types.py L18-L23](https://github.com/langchain-ai/openevals/blob/d0fd19efd6204934ab64d271a7e2d5f444567220/python/openevals/types.py#L18-L23)).
- [Observed] The LLM output schema is `{reasoning, score}` when `use_reasoning` is on, with reasoning listed and required first ([openevals llm.py L113-L126](https://github.com/langchain-ai/openevals/blob/d0fd19efd6204934ab64d271a7e2d5f444567220/python/openevals/llm.py#L113-L126)).
- [Observed] Trajectory evaluators come in two kinds:
  - deterministic matching with `trajectory_match_mode` (strict, unordered, subset or superset) and `tool_args_match_mode` ([trajectory/match.py L26-L38](https://github.com/langchain-ai/agentevals/blob/946ad15b9f2ce9bc9843edd2bb773bd07d78ca7e/python/agentevals/trajectory/match.py#L26-L38));
  - an LLM `trajectory_accuracy` judge that gives a boolean, or a float when `continuous=True`, for the whole trajectory ([trajectory/llm.py L51-L70](https://github.com/langchain-ai/agentevals/blob/946ad15b9f2ce9bc9843edd2bb773bd07d78ca7e/python/agentevals/trajectory/llm.py#L51-L70), [L104-L136](https://github.com/langchain-ai/agentevals/blob/946ad15b9f2ce9bc9843edd2bb773bd07d78ca7e/python/agentevals/trajectory/llm.py#L104-L136)).
- [Observed] Neither has a per-step pointer or a "not applicable" state.

### 3.8 Generic agent-trace judges with citations

- [Observed] **Docent**'s default rubric output is `{explanation (with citations), label: "match" | "no match"}`. Citations are inline `[T0B1]` or `[T0B1:<RANGE>exact text</RANGE>]` and are parsed into `Citation{transcript_idx, block_idx, start_idx, end_idx}` ([rubric.py L41-L47](https://github.com/TransluceAI/docent/blob/731cbd32a553c3b0ffbbda843f7df1b2bb95dbb8/docent_core/docent/ai_tools/rubric/rubric.py#L41-L47), [citation.py L17-L35](https://github.com/TransluceAI/docent/blob/731cbd32a553c3b0ffbbda843f7df1b2bb95dbb8/docent/docent/data_models/citation.py#L17-L35)).
- [Observed] Docent strips invalid ranges, turns output that fails the schema into `None`, and stores `rubric_version` with each result ([rubric.py L79-L105](https://github.com/TransluceAI/docent/blob/731cbd32a553c3b0ffbbda843f7df1b2bb95dbb8/docent_core/docent/ai_tools/rubric/rubric.py#L79-L105), [L148-L187](https://github.com/TransluceAI/docent/blob/731cbd32a553c3b0ffbbda843f7df1b2bb95dbb8/docent_core/docent/ai_tools/rubric/rubric.py#L148-L187)).
- [Observed] **TRAIL** outputs `errors[{category, location (span id), evidence, description, impact: HIGH|MEDIUM|LOW}]` plus 0–5 scores with reasoning, one of them `instruction_adherence`. A trace with no errors gives `errors: []` ([run_eval.py L57-L137](https://github.com/patronus-ai/trail-benchmark/blob/0ffbed9db859b4a66250dc783fa4dccf86869595/benchmarking/run_eval.py#L57-L137)).
- [Observed] In the TRAIL paper (arXiv:2505.08638, Table 1), the best model's joint accuracy on finding both the error location and its category is about 11%.
- [Observed] **Invariant** reports only violations, as `ErrorInformation{args, kwargs, ranges[], key}`. A range is a JSON path into the messages ([errors.py L140-L166](https://github.com/invariantlabs-ai/invariant/blob/2340fe2d9cd619f73d5b67fa05bf8a08c7cad515/invariant/analyzer/stdlib/invariant/errors.py#L140-L166), [range.py L6-L40](https://github.com/invariantlabs-ai/invariant/blob/2340fe2d9cd619f73d5b67fa05bf8a08c7cad515/invariant/analyzer/runtime/range.py#L6-L40)).

## 4. Instruction-following research: per-instruction judgments

### 4.1 IFEval: the per-instruction baseline

- [Observed] Each output record is `{instruction_id_list, prompt, response, follow_all_instructions: bool, follow_instruction_list: list[bool]}` ([evaluation_lib.py L34-L40](https://github.com/google-research/google-research/blob/2925645f4e882dcadff978000a422cc1a22127fe/instruction_following_eval/evaluation_lib.py#L34-L40)). Every listed instruction is assumed to apply, so there is no "not applicable".
- [Observed] "Strict" checks the response as is ([L75-L104](https://github.com/google-research/google-research/blob/2925645f4e882dcadff978000a422cc1a22127fe/instruction_following_eval/evaluation_lib.py#L75-L104)). "Loose" passes if any of 8 transformed versions of the response passes, for example with markdown stripped or the first or last line removed ([L107-L157](https://github.com/google-research/google-research/blob/2925645f4e882dcadff978000a422cc1a22127fe/instruction_following_eval/evaluation_lib.py#L107-L157)). The paper (arXiv:2311.07911 §2.2) says loose cuts false negatives but "is likely to introduce false positives".
- [Observed] Results are reported at two levels ([L170-L211](https://github.com/google-research/google-research/blob/2925645f4e882dcadff978000a422cc1a22127fe/instruction_following_eval/evaluation_lib.py#L170-L211)), plus a breakdown per instruction type:
  - **prompt-level** accuracy: the share of prompts where every instruction was followed;
  - **instruction-level** accuracy: the share of instructions followed.

### 4.2 AgentIF: conditional constraints and explicit "not applicable"

- [Observed] Constraints come in three kinds: unconditional, conditional ("triggered only under specific conditions") and example-driven (arXiv:2505.16944 §3.1).
- [Observed] Each constraint has a chain of evaluation steps (`code`, `llm`, `llm_conditional_check`, `code_conditional_check`). The LLM judge answers only YES or NO, with no reason or evidence field ([1.evaluation_api.py L128-L218](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/code4eval/1.evaluation_api.py#L128-L218)).
- [Observed] Applicability is its own step. If the conditional check is not YES, the score is `None` with `null_reason="condition_not_met"` ([L165-L176](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/code4eval/1.evaluation_api.py#L165-L176)).
- [Observed] The full set of reasons for a missing score is `judge_null`, `judge_unparsed`, `condition_not_met`, `code_error`, `not_evaluated` and `prediction_null_unscored` ([L148-L149](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/code4eval/1.evaluation_api.py#L148-L149), [L243-L262](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/code4eval/1.evaluation_api.py#L243-L262)).
- [Observed] The repo README records a later change: tool-call constraints are now "marked *not applicable* instead of failed when the tool is not invoked" ([README L34](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/README.md#L34)).
- [Observed] Unscored constraints "are excluded from both numerator and denominator and reported separately" ([L265-L270](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/code4eval/1.evaluation_api.py#L265-L270)).
- [Observed] CSR is passed ÷ scored constraints. ISR is instructions where every scored constraint passed ÷ instructions with at least one scored constraint ([L319-L329](https://github.com/THU-KEG/AgentIF/blob/1a117691c518b88376dddf80e227ea8a4b3ec0b3/code4eval/1.evaluation_api.py#L319-L329)).

### 4.3 Coding-agent studies that grade rules from CLAUDE.md, AGENTS.md and Skills

**Harness-IF** (arXiv:2608.11727)

- [Observed] Rules are placed on five instruction surfaces, two of them skill descriptions and project files such as CLAUDE.md.
- [Observed] "Each rule is narrow enough to be judged pass, fail, or not applicable from the execution evidence of a run" (§3.2). A run yields "one verdict per applicable rule rather than one task-level outcome".
- [Observed] Accuracy uses "pass/fail opportunities only". Not applicable is excluded "because the item does not create a valid opportunity". The released panel has 29,176 pass, 8,440 fail, 2,320 no-opportunity and 168 partial rows.
- [Observed] Rules have severities must, should and may (weights 3/2/1), but the headline metrics are unweighted.
- [Observed] A "dedup-cascade" pass keeps one highest-severity fail and turns the other failures that depend on it into no-opportunity, so that "one missing artifact" does not multiply into many failures.
- [Observed] LLM-graded rules use "majority voting over three independent evaluations at temperature 0.3".
- [Observed] An audit against a human reference reports 69.0% agreement (κ = 0.515). Agreement between two LLM judges shows "sensitivity around no-opportunity boundaries".
- [Observed] Against-Prior Accuracy scores only rules that go against what the agent does unprompted. Models score 3.6–7.4 points lower on those rules.

**OctoBench** (arXiv:2601.10343)

- [Observed] Instruction sources include repository policy files and Skill.md.
- [Observed] Graded items are "binary, objectively decidable checklist items", each judged independently over the whole trajectory.
- [Observed] "Non-triggered conditional items are excluded".
- [Observed] The example judge output is `{check_id, description, check_type, reasoning, result: success|fail}`, with the reasoning before the result and no evidence pointer (App. F.3).
- [Observed] The authors found that "compliance drops noticeably for constraints specified in Skill.md". Most checklist defects were "insufficient conditional-trigger specification", mostly for tool schemas and Skill.md.

**Voria et al.** (arXiv:2611.13709)

- [Observed] The unit is one (instruction from AGENTS.md or CLAUDE.md, commit) pair. Applicability is a separate pre-filter based on the files the commit touches, and the label is binary.
- [Observed] Results are aggregated to one rate per instruction "to avoid treating non-independent pairs as independent".
- [Observed] Compliance is "strongly bimodal": 54.4% of instructions were always followed and 37.3% never.
- [Observed] Leaky applicability inflates compliance: 62.3% of accepted check scripts return compliant on commits that touch no relevant files.

**McMillan** (arXiv:2605.10039) and **Tsuchida et al.** (arXiv:2611.04367)

- [Observed] Both exclude runs where the condition never arose, McMillan's runs with no code produced and Tsuchida's Sessions where no Python function changed, and report them separately.
- [Observed] Tsuchida et al. find that conditional wording ("If you add or modify…") was followed less often than prescriptive wording.

**InFoBench** (arXiv:2401.03601)

- [Observed] InFoBench breaks instructions into yes/no questions. The metric DRFR is satisfied questions ÷ all questions.
- [Observed] Human annotators had an "UNKNOWN" option, which was excluded from the metric.
- [Observed] Expert agreement was Fleiss κ 0.532 for the decomposed binary questions vs 0.284 for 1–5 direct scoring (Table 3).

## 5. Evidence pointers and grader reliability

### 5.1 Evidence pointers

- [Observed] Five forms appear in the sources above:
  - **step or event index**: Rulesight `keyStep`/`evidenceSteps`, rulediff `event_index`, sessaudit `actionIndex`;
  - **block or span id**: Docent `[T0B1]`, TRAIL `location`;
  - **JSON path range**: Invariant;
  - **turn number**: claude-md-doctor;
  - **attachment to a step id**: Langfuse `observationId`.
- [Observed] Only Rulesight and Docent check pointers in code. Rulesight rejects unknown steps; Docent strips invalid ranges.
- [Observed] Free-text "evidence" quoting the output is the norm in offline tools (skill-creator, tardigrde "Quote the output or file contents in evidence", darkrishabh). Nothing checks those quotes.
- [Observed] Agent-as-a-Judge (arXiv:2410.10934) asks for "<SATISFIED> or <UNSATISFIED>, followed by a concise justification that references specific elements" ([system_prompt_judge.py L9-L17](https://github.com/metauto-ai/agent-as-a-judge/blob/43c2fa7b84ef0c1522e8250576e6798bace29dd0/agent_as_a_judge/module/prompt/system_prompt_judge.py#L9-L17)). It stores `satisfied, reason, confidence, satisfied_ratio, majority_vote` per requirement ([agent.py L198-L202](https://github.com/metauto-ai/agent-as-a-judge/blob/43c2fa7b84ef0c1522e8250576e6798bace29dd0/agent_as_a_judge/agent.py#L198-L202)). There is no structured pointer field.
- [Inferred] No tool cites raw Claude Code JSONL line numbers. Where pointers exist, they are indexes into the tool's own parsed event list. Rulesight additionally maps each step back to the original entry uuids.

### 5.2 Reason before label

- [Observed] Most frameworks put the reason first:
  - field order: DeepEval G-Eval, the promptfoo `llm-rubric` prompt, Phoenix `explanation`, and openevals `reasoning`;
  - prompt instructions: Inspect's defaults and OpenAI Evals `cot_classify`;
  - the OctoBench example output.
- [Observed] Agent-as-a-Judge and OpenAI Evals `classify_cot` put the label first.
- [Observed] Evidence on order is mixed.
  - Chiang & Lee (arXiv:2310.05657) found that asking for an explanation beats score-only, but "rate-explain" (score first) was not significantly different from "analyze-rate" (reasoning first).
  - Zheng et al. (arXiv:2306.05685, Table 4) found that chain-of-thought cut the judge's math failures from 14/20 to 6/20.
  - A smaller study (arXiv:2609.02246) reports a gain from putting the rationale before the score, but it is weak evidence: one calibration round on one model.
- [Observed] Langfuse found a practical failure that is independent of order: thinking models treat a field named `reasoning` as scratch space and drop the score (§3.4).

### 5.3 Confidence and "cannot judge"

- [Observed] Self-reported confidence is either ignored or derived from something else:
  - aws-samples collects it and never reads it;
  - Agent-as-a-Judge computes it from the share of votes, `max(r, 1−r)` ([ask.py L41-L66](https://github.com/metauto-ai/agent-as-a-judge/blob/43c2fa7b84ef0c1522e8250576e6798bace29dd0/agent_as_a_judge/module/ask.py#L41-L66));
  - rulediff and misfire derive it from the kind of matcher or from the number of opportunities;
  - DeepEval takes it from a separate decision model.
- [Observed] "Trust or Escalate" (arXiv:2407.18370) found that judges' predicted-probability and stated confidence are overconfident (§2.2). Abstaining below a calibrated threshold guarantees a level of human agreement, and the items it abstained on had lower human agreement too (Table 4).
- [Observed] Ling et al. (arXiv:2507.16199) found that adding an "Unknown" option to true/false questions cut accuracy by 19.8 points, with 34.5% abstention. The abstained items were answered correctly about 66% of the time once the option was removed. They call this "a bias rather than an inability". The study is not about LLM judges.
- [Inferred] A "cannot judge" option is useful but can be overused, so its rate needs watching.

### 5.4 Multiple votes and agreement

- [Observed] Repeated grading is common:
  - `claude plugin eval` uses 3 votes, passing at 2 or more;
  - Harness-IF takes a majority of 3 at temperature 0.3;
  - OctoBench averages 3 different judge models;
  - Inspect has `majority` and `at_least` reducers.
- [Observed] Agreement is reported as Cohen's κ (Harness-IF), Fleiss κ (InFoBench), ICC or raw percentage (Agent-as-a-Judge 88.5–92.1% vs 60.4–84.2% for its LLM-as-a-Judge baseline).

### 5.5 Binary vs graded labels

- [Observed] Binary decomposed labels gave higher agreement than Likert scales in InFoBench (κ 0.532 vs 0.284) and CheckEval (arXiv:2403.18771: inter-judge α 0.09 → 0.48).
- [Observed] One counterpoint compared only numeric scales and found 0–5 agreed best with humans; binary was not tested (arXiv:2601.03444).
- [Observed] Harness-IF kept a "partial" label but used it for only 168 of 40,104 rows.

## 6. Comparison of result shapes

| Tool / source | Unit graded | States / labels | Fields | Not applicable | Cannot judge | Evidence pointer |
|---|---|---|---|---|---|---|
| warp skill-doctor | Session × rubric | `fully_compliant / mostly_compliant / noncompliant` (+ `insufficient_evidence` for code quality only) | label, score from table, reason | Graded `fully_compliant` | Only code quality; excluded from mean | None (reason cites prose) |
| skill-retro | Session × rubric | efficiency 4 levels; `approve / block / insufficient_evidence` | label, reason; code derives scores | None | `insufficient_evidence`, excluded | None; Session id checked |
| Rulesight | Rule × Session | `followed / violated / not_applicable` | ruleId, title, reason, keyStep, evidenceSteps, suggestion, fixPrompt | Label | Out of band (`missingRuleIds`, `rejected`) | Step numbers mapped to entry uuids, checked by code |
| abide | Rule × Session | `followed / violated / not-applicable / unclear` | verdict, evidence text, tier | Label; excluded from adherence | `unclear` | None |
| rulediff | Rule × Session | `compliant / violated / not_applicable` | confidence high/low, offending_command, rule source+line | Label; score `None` if nothing applies | None | `event_index` |
| claude-md-doctor | Rule × window of Sessions | `healthy / ignored / mixed / inert / unmeasured / …` | opportunities, violations, compliances, depth, causes, samples | `inert` (0 opportunities) | `unmeasured`; `verified:false` | Session + turn |
| codex-skill-usage-audit | Skill × invocation, then per Skill | 5 scored dimensions | evidence_key, explicit flag | — | `N/E` per dimension; total invalid | `TASK_ID\|TURN_ID\|SKILL` key |
| Caliper | Attempt; activation separately | 7 Outcomes; activation `None / [] / [names]` | outcome, activation_passed, judge reasoning, prompt version | Activation `None` | `judge_error`, `infra_error`, `timeout` excluded | None |
| tardigrde | Assertion × run | passed / failed / skipped | text, passed, evidence, method | — | `skipped`, excluded from pass_rate only | Free-text quote |
| skill-creator | Assertion × run | PASS / FAIL | text, passed, evidence; claims; eval_feedback | — | None | Free-text quote |
| aws-samples | Assertion × run | passed | passed, confidence, evidence | — | `uncertain` stored, unused | Free text |
| Inspect AI | Sample × scorer | `C / I / P / N` or any value | value, answer, explanation, reason, metadata, history | Operator `excluded` (NaN) | `unscored(reason=grader_failed…)`, NaN skipped | Via metadata only |
| DeepEval | Test case × metric | score + success vs threshold | score, reason, success, threshold, error, evaluation_model, cost, skipped | `skipped` (missing params) | `error` → success False | None |
| promptfoo | Assertion, nested | pass + score | pass, score, reason, componentResults, comment, metadata | None | `graderError` metadata; failure reason ERROR | None |
| Langfuse | Trace / observation / Session × score name | NUMERIC / CATEGORICAL / BOOLEAN / CORRECTION / TEXT | value, stringValue, comment, source, configId | Custom category | None | The id the score is attached to |
| Phoenix | Example × evaluator | user-defined labels | label, score, explanation, metadata, kind | Custom label | None | None |
| OpenAI Evals / graders | Sample × grader | choice strings; labels / passing_labels | choice, score, steps | None | `__invalid__` → lowest score | None |
| agentevals | Trajectory | bool or float | key, score, comment | None | None | None |
| Docent | Agent run × rubric | `match / no match` or custom schema | explanation with citations, rubric_version | Custom | Schema failure → `None` | `[T#B#]` + text range, checked |
| TRAIL | Trace | error list + 0–5 scores | category, location, evidence, description, impact | `errors: []` | None | Span id |
| IFEval | Instruction × prompt | followed true/false | follow_instruction_list, follow_all_instructions | Not modelled | None | — |
| AgentIF | Constraint × instruction | pass / fail / None | score, null_reason | `condition_not_met`, excluded | `judge_null / judge_unparsed / code_error`, excluded and counted | None |
| Harness-IF | Rule × run | pass / fail / no-opportunity / partial | severity, check method | no-opportunity, excluded | (majority of 3 votes) | Execution evidence (prose) |
| OctoBench | Checklist item × trajectory | success / fail | check_id, check_type, reasoning, result | Non-triggered excluded | None | None |

## 7. Implications for Skill Scope's Evaluation Result

### 7.1 What the evidence supports in the draft

- **Grading each instruction separately rather than one label per Session.**
  - [Inferred] Every research benchmark in §4 and every per-rule tool in §1.2 grades one instruction at a time.
  - [Inferred] warp's single Session label is the one design whose authors' own rubric has to recover the detail ("name the specific rules … whether the gap was a rule breach, a missed invocation, or an adherence failure").
- **Followed / violated per instruction.**
  - [Inferred] A binary label per item is the norm: IFEval, OctoBench, Voria, InFoBench, Rulesight, abide and rulediff all use it.
  - [Inferred] Agreement evidence favours binary over scales (§5.5).
- **Separating "should have used but did not" from "used when it should not".**
  - [Observed] This maps directly onto Caliper's recall and unwanted rate, which Caliper keeps apart from execution quality.
  - [Observed] warp's rubric lacks the "used when it should not" case.
- **A short reason on every result.**
  - [Observed] Every framework in §3 carries a free-text reason: `explanation`, `reason` or `comment`.
- **Pointers instead of copied Session text.**
  - [Observed] Rulesight shows that step pointers can be enforced in code and mapped back to the original entries.
  - [Observed] Docent and TRAIL show the same idea for generic traces.

### 7.2 What the evidence questions or adds

- **The draft has no "cannot judge" state.**
  - [Observed] Most mature designs record it, and keep it out of the rate:
    - Inspect: `unscored` with a reason;
    - AgentIF: `null_reason`;
    - Caliper: `judge_error` and `infra_error`;
    - tardigrde: `skipped`;
    - abide: `unclear`;
    - codex audit: `N/E`.
  - [Observed] Designs without it turn Grader failures into failures: skillgrade, darkrishabh, OpenAI Evals' `__invalid__`, and fede0089's judge errors.
  - [Observed] Two different causes show up and are kept apart in Inspect, Caliper and promptfoo:
    - the Grader failed (no parse, an API error);
    - the Session does not show enough (cut off, missing tool output).
- **"Not relevant" needs a defined denominator.**
  - [Observed] Everywhere except warp, not-applicable is excluded from the compliance rate and counted separately: AgentIF, Harness-IF, abide, rulediff, McMillan, Tsuchida.
  - [Observed] Voria shows the cost of leaky applicability: compliance is inflated when "followed" is credited on commits where the instruction could not apply.
  - [Observed] Harness-IF and OctoBench report that graders disagree most at the applicability boundary.
  - [Observed] The checklist defects OctoBench found are mostly unclear trigger conditions in Skill.md.
  - [Inferred] Deciding "should have used but did not" is the hardest call in the draft.
- **"Used correctly" mixes two questions.**
  - [Inferred] In the draft it means both "use was warranted" and, through the extra question, "the content was followed".
  - [Observed] Caliper keeps trigger and execution as separate fields that are never merged, and warp's reason separates "missed invocation" from "adherence failure".
- **Listing only the instructions that came into play hides coverage.**
  - [Inferred] If the Grader lists only the items it judged relevant, a missing item could mean "not applicable" or "overlooked".
  - [Observed] Rulesight and abide ask for a verdict on every rule and treat a missing verdict as an error (`missingRuleIds`) or as `unclear`.
  - [Observed] claude-md-doctor and abide get "never applicable" ("inert", "dead") findings from the explicit n/a counts.
- **Quoting instructions verbatim needs a check.**
  - [Observed] Matching judge output to items by position breaks when the judge skips one (darkrishabh, fede0089, aws-samples). tardigrde matches by normalized text instead.
  - [Observed] Rulesight uses a `ruleId`, and rulediff records source file and line.
  - [Inferred] A verbatim quote can be checked against the Rule File version recorded at Session start, and that would give a stable identity across versions. Whether the quote is an exact substring has to be checked in code, the same way skill-retro checks Session ids and Rulesight checks steps.
- **Followed may not mean the instruction mattered.**
  - [Observed] Harness-IF's against-prior analysis shows agents often do the right thing without the rule.
  - [Inferred] Real Sessions have no baseline run, so a high "followed" rate for an instruction does not show that the item changed behaviour. This limits what comparisons across versions can claim.
- **Multi-part rules and cascades.**
  - [Observed] warp: "a multi-part rule isn't satisfied by doing only one part".
  - [Observed] Harness-IF turns failures that depend on another failure into no-opportunity so one miss is not counted many times.
- **Self-reported confidence is weak evidence.**
  - [Observed] It is overconfident (Trust or Escalate), aws-samples never reads it, and other tools derive confidence from vote share or support (§5.3).
- **Subagent "done well" is a quality judgment, not a compliance check.**
  - [Observed] The frameworks that grade task completion (DeepEval TaskCompletion, agentevals `trajectory_accuracy`) return a single score or boolean with a reason.
  - [Observed] No source defines a "not applicable" state for it.
  - [Inferred] It has the same binary-vs-scale trade-off as §5.5.

### 7.3 Alternatives worth considering

- [Option] **Two fields per Skill and per Subagent instead of four states plus a sub-question.**
  - The first field is invocation: warranted and used, missed, unwarranted use, or not relevant.
  - The second field is adherence or delegated-subtask quality, filled only when the Skill or Subagent was used.
  - This mirrors Caliper's two scoreboards and warp's distinction between invocation and adherence.
- [Option] **A "cannot judge" state with a machine-readable cause.** Examples:
  - `grader_failed`;
  - `insufficient_evidence`;
  - `excluded`.
  - The cause is kept outside the rate, like Inspect's `reason` or AgentIF's `null_reason`. Its rate is monitored, since an "unknown" option tends to be overused (§5.3).
- [Option] **Ask for a verdict on every instruction in the Rule File version that was loaded, with `not_applicable` as an explicit value.** This is the alternative to listing only the items that came into play. The verbatim quote, or a code-assigned instruction id, would be checked in code against that version.
- [Option] **Applicability as its own step before the compliance verdict.** Examples are AgentIF's `llm_conditional_check`, DeepEval's DAG, and Voria's pre-filter.
- [Option] **Pointers as indexes into the Session shape returned by the Session Reader**, checked by code and rejected when they point outside the Session, as in Rulesight. Each index maps to the agent's own entry id, for example a Claude Code uuid.
- [Option] **Record how each Evaluation Result was produced**: Grader model, prompt version hash, and the versions graded. Caliper's `judge_prompt_version` and `judge_mismatch`, Docent's `rubric_version` and DeepEval's `evaluation_model` show the pattern. Without this record, comparisons across versions can mix Grader changes with Skill changes.
- [Option] **Field order with the reason before the label.** The research does not show that order matters, but every framework except Agent-as-a-Judge and OpenAI Evals' `classify_cot` defaults to it. The reason field name should avoid `reasoning` (Langfuse, §3.4).
- [Option] **Aggregation per Skill, Subagent or instruction per version.**
  - Report counts per state, and a rate of followed ÷ (followed + violated) with not applicable and cannot judge shown beside it, as in abide, AgentIF and Caliper.
  - Mark rates computed from few Sessions as low-support, as misfire (floor of 30) and Waza (fewer than 3 Sessions) do.
  - Compute one rate per item before summarising a Rule File, since results across Sessions are not independent and are often bimodal (Voria).
  - Optionally report both item-level and all-items-followed rates, as IFEval and AgentIF do.
- [Option] **Votes as an opt-in.** A majority of 3 is the common setting (`claude plugin eval`, Harness-IF), and vote share then gives a confidence that is not self-reported. Each vote costs a Grader run under the spending cap.

### 7.4 Open questions

- Should a Session produce a `not_relevant` result for every installed Skill and Subagent, or only for those the Grader considered? Storing all of them gives explicit coverage and "never relevant" findings but multiplies records.
- What counts as "should have used"? The Skill's description, the Grader's judgement of the task, or both? Who resolves it when the Skill description is vague, the defect OctoBench found most often?
- Is "cannot judge" one state with a cause field, or two states: Grader failure and not enough evidence in the Session?
- How is an instruction identified across Rule File versions: by verbatim quote, by line range in the version recorded at Session start, or by an id assigned in code? What happens when an item is reworded?
- Should followed and violated allow a partial or "mostly" level for multi-part instructions, or should multi-part items be split?
- Is the delegated-subtask quality of a Subagent binary, a short ordinal scale, or a reason only?
- Should severity be recorded per instruction (Harness-IF's must/should/may, warp's protective rules) even if headline rates stay unweighted?
- When the Grader model or prompt changes, are older Evaluation Results comparable, re-graded, or marked as such?
- Does an Evaluation Result carry human corrections, like Inspect's `history` and Langfuse's `CORRECTION` and `ANNOTATION` sources, or are corrections stored separately?

## 8. Not verified

- The research papers were read mainly through a fetch summariser or extracted PDF text. Quoted phrases are near-verbatim and should be checked before they are quoted elsewhere. Harness-IF appendix section numbers are approximate.
- Not opened:
  - the OctoBench judge prompt (only its output example);
  - the TRAIL judge prompt;
  - the AgentIF paper's own judge prompt (the code cited reflects the repo after its 2026-10 update);
  - Agent-as-a-Judge's appendix on dynamic evidence.
- OpenAI's hosted graders are documented only through the API reference and guide. Their result object, including whether `label_model` returns any explanation, is not documented there.
- FollowBench, ComplexBench, SysBench, Multi-IF, IFBench and tau-bench were not reviewed.
- The per-rule tools in §1.2 are small, recent repositories. Their code was read at the pinned commits, but no tool was run, and usage beyond star counts is unknown.
