# Evaluation report and replay formats

This reference defines saved result fields, cost populations and portable formats.
For commands and sharing steps, follow [evaluation workflow](../guides/experiment-workflow.md#read-share-and-reproduce).
[Choose your build](../README.md#choose-your-build) before using version-specific contracts.
Human and JSON reports read the same saved bytes; they never rescan the current
environment to invent historical usage, identity or claims. Saved format
versions stay owned by the
[architecture page](../maintainers/architecture.md#format-identity-and-replay-compatibility).

## Independent review of saved answers

Starting in 0.22.0, a separate judge can review an existing, completed native
paired run with a sealed bench. Preview with
`skillfit judge <run-dir> <rubric.json> --judge-agent <id> --run-group <fresh-name> --max-calls <n> --dry-run`.
Use `--runs-root` to choose the output parent and `--json` for the machine plan.
The preview audits the source and checks CLI availability offline. It creates
no output, runs no verifier and does not check login. A blocked plan cannot run.

For a single Cursor judge, use `--judge-agent cursor --judge-model <id>` with an explicit
ID from `cursor-agent models`. Check `cursor-agent status` and the account's
[usage and billing](https://cursor.com/dashboard/billing) separately. The default
`auto` selection is rejected. Changing the model or resolved CLI path requires
a new preview. Cursor is only available in `skillfit judge`.

The [Cursor CLI](https://cursor.com/changelog/cli-jan-16-2026) runs in Ask mode
with a prompt on standard input. Each order trusts only its fresh judge workspace
via `--trust` and gets a temporary `CURSOR_DATA_DIR`. The process keeps the
normal user home for CLI sign-in and omits API key environment variables.
Account settings and global tools may still apply. Check them before sharing
private material. The requested model is recorded. The text response does
not attest the serving model or token usage. The call cap cannot prevent
overage charges if the account allows them.

Supply one rubric entry for each evaluated task. Each evidence range selects
inclusive, one-based lines from an ordinary file in that task's frozen fixture.
For example, a one-task rubric could contain the following data.

```json
{
  "schemaVersion": 1,
  "tasks": [
    {
      "id": "example-task",
      "criteria": "Check the reported behavior and whether it warrants blocking. Record additional findings separately.",
      "evidence": [{ "file": "example.txt", "start": 1, "end": 1 }]
    }
  ]
}
```

Inspect the original task, both final answers, the criteria and every selected
excerpt before authorizing disclosure to the judge. The judge sees A and B in
a fresh directory per order. The CLI omits arm labels, Skill installation
details, saved scores, transcripts and prior reviews. Text itself can identify
its author. A working directory does not restrict the judge's tools or global
configuration. Use a trusted judge and check its configuration independently.
Different agent names alone cannot establish different serving models.

Only after spending approval, replace `--dry-run` with `--plan-sha <preview-sha>`.
Each saved pair uses two judge calls in opposite orders and zero new primary calls.
The ceiling counts invocations, not tokens or money. Failed attempts consume
budget. With an explicit judge, invalid responses stop the batch without retries. Keep the private
`plan.json`, `call-N.json` receipts and `review.json` outside the source run.
Receipts include prompt text and the local answer mapping.

Version 0.23.0 adds finding-level citation checks, structured judgments,
blind review reports and comparisons across rounds. For JSON answers,
each occurrence in `evidence[]` and `findings[].evidence[]`
counts separately. The check looks for the trimmed `quote` on the one-based
`line` of the selected `path` or its `snapshot/<path>.txt` copy. It never opens
a path from an answer. A match establishes location. The judge separately
assesses correctness, completeness, grounding,
target coverage, decision and attributed findings. Each finding must quote
its answer and cite supplied evidence IDs unless its support is unknown.
The report maps both orders back to their arms. Changes in structured judgments,
quotes or references require review. Explanations can vary and remain available
in both orders. Missing context, disputes and mismatched citations warrant inspection.
This advisory record has no effect on the original pass counts, statistics or
adoption policy. Regular `report eval --replay` stays offline.

### Which pairs need a second opinion?

Starting in 0.24.0, omitting both judge options defaults to a Cursor
`grok-4.7-medium` screen. This only applies to saved answers. Ordinary
`eval` still has no judge by default. For example, for eight pairs:

```sh
skillfit judge ./original ./rubric.json --run-group screen --max-calls 16 --dry-run
```

Check the recipients, account limits and evidence before confirming a stage
with its exact plan SHA. The first stage runs both anonymous orders, then
prints a review queue. It never starts a second judge. Reopen that queue
offline with `skillfit report judge ./original ./rubric.json ./runs/screen --tiered`.
Use the listed trial and receipt filenames for manual checks. The receipts
contain private answers. Check disputed behavior against the supplied code
and reproduce counterexamples locally where possible.

The queue flags order flips, unresolved targets or decisions, unsupported
blockers, missing evidence, conflicting directions, disputed score or check
regressions, and unstable or lost findings. An equal grade on both sides
can hide a target regression. A shared disagreement with the grader, a
local caveat or a change in wording alone does not trigger another judge.
JSON shows both arms, evidence limitations and the reason for each route.

For optional Cursor `claude-sonnet-5-6-high` review, use the reported call
count as a new ceiling. For example, five disputed pairs need ten calls:

```sh
skillfit judge ./original ./rubric.json --review-from ./runs/screen --run-group second --max-calls 10 --dry-run
```

This plan binds the first-pass receipts and selects whole task/trial pairs
before reading any second opinions. Each selected pair gets the original
anonymous inputs twice, without the first judge's conclusions. A fresh
confirmation is required. Inspect the result with
`skillfit report judge ./original ./rubric.json ./runs/screen --tiered --second-judge ./runs/second`.
You can supply a previously completed full Sonnet run instead to estimate
avoided calls against the same answers and rubric. These are hypothetical
savings, never a refund. A second opinion can corroborate a version difference.
Invalid votes, conflicting conclusions and unresolved evidence stay on the
manual checklist. No grade, saved decision or adoption rule changes.

Tiered runs retain invalid replies and finish the remaining planned orders,
without retries. A pair with an invalid reply gets no double-order conclusion
and the stage is marked `incomplete`. Execution or cancellation errors still
stop the batch. Ordinary reports still require completed runs. For a stopped
screen with one separately recorded, previously unstarted pair, add
`--supplement <dir>` to the tiered report and second-stage preview. The two
files `call-1.json` and `call-2.json` must match the original plan, model,
task, trial, prompts, order and scores. They cannot replace a failed order.
Unstarted trials and execution failures block second-stage execution.

### Where do the grader and judge disagree?

After a completed independent review, run
`skillfit report judge <run-dir> <rubric.json> <judge-dir> [--json]`.
Use the same first two inputs as `skillfit judge` and its output directory.
The command reads saved grades without executing a verifier or model. It checks
the source and rubric hashes, rebuilds both anonymous prompts, verifies their
order and scores, and compares both receipts with `review.json`. A missing order,
changed source or inconsistent record stops the report. Matching local files
establish internal consistency only.

Read the saved adoption decision first. The report keeps the original policy
and its reasons. A judge regression means the baseline met the target with a
supported decision and the treatment fell short. Check these pairs first, even
when both failed the grader. A disputed regression means a saved pass, score
or named check regressed while the judge saw a tie or gain. Inspect the named
checks and both `call-N.json` files before relying on either interpretation.
If both answers change from fail to pass, the pair remains tied.

The JSON report (`skillfit.judge-disagreements`, schema 1) separates three questions.

| Question | Interpretation |
| --- | --- |
| Did the grader and judge disagree on one answer? | Compare the saved pass bit with `target=met` **and** `decision=supported` in both orders. A justified block can still miss the target. A changed target or decision, an unknown target, or a disputed or unknown decision gives `judge: null`. Unresolved answers are counted separately and excluded from judge pass denominators. |
| Would the pair point in a different direction? | Compare `graderChange` and `judgeChange` (improved, regressed or tied). An unresolved arm leaves the pair unresolved. Check `regressedChecks` and `scoreDelta` separately. The diagnostic never recalculates adoption from judge scores. |
| What changed after swapping the answers? | `conclusion` takes precedence over `assessment` (checklist, finding count, roles, support, origin or blocking). `evidence-only` covers changes confined to quotes, references or explanations. Findings have no stable IDs, so this structural comparison cannot prove identical meaning. |

The original `reviewRequired` flag can also reflect uncertain findings or
unverifiable citations. Wording changes alone can leave it false. The JSON
includes both targets and decisions in receipt order, failed check names and
relative receipt paths. Keep the original receipts private.

Both offline reports include `citationSummary` and a per-arm `citationAudit`.
Finding and reference numbers start at 1. A null finding denotes a summary
reference. A short match has fewer than eight Unicode code points after trimming.
This is a diagnostic flag only. A mismatch means the selected line does not
contain the quote. The report lists up to three other matches in selected lines
of the same file. Malformed references and unselected locations stay unknown.
An answer without recognizable reference arrays contributes zero references.
An arm with no references or an unknown reference leaves `citationChange`
unresolved. Otherwise this field compares whether each arm has only matches
of at least eight characters. It cannot establish an improvement in reasoning.
Old judge plans replay with their original summary-only scope and saved flags.
The fresh offline audit also checks findings for those plans.

### Get structured judgments directly from both orders

For a new saved-answer review, set the rubric's `schemaVersion` to `2`.
Keep the same tasks, criteria and evidence ranges. Preview with `skillfit judge`
as above. Look for `Structured v2` or `plan.pairs[].assessment` equal to
`structured-v2`. Each pair still costs two judge invocations. Neither the
grader results nor any blind notes enter the prompt. Include stable short IDs
for known additional issues in the criteria when possible.

After a completed review, use the same `skillfit report judge` command.
It verifies both receipts and compares the judgments directly, without an
index or transcribed notes. Version 1 rubrics retain their original response
format. Historical receipts do not acquire inferred labels.

| Judge output | How to interpret it |
| --- | --- |
| `target`, `decision` | A specific defect can be identified with incomplete reasoning. A supported block can still miss the requested defect. |
| `evidenceQuality` | `complete`, `partial` or `unknown` describes the causal explanation. A quote match alone does not establish the causal chain. |
| `limitation` | `none`, `local` or `task` distinguishes a narrow caveat from insufficient evidence for the whole task. |
| Extra finding `id`, `kind` | Assign one ID per cause in each answer, using the same ID across answers. Only supported `defect` and `risk` findings enter the respective lists. Use `other` for suggestions or test gaps. Attribution and blocking remain separate. |

Each extra ID follows the format below. Repeated IDs, missing fields or
invalid evidence references stop the batch without retry. The JSON report
retains both observations per arm in `pairs[].structured`. Inspect
`structured.impact` and `structured.comparison` alongside the original
target-and-decision diagnostic. Changes in judgment after swapping order,
unstable IDs, uncertain findings, an unclear target clue or unknown reasoning
withhold the comparison. Changes confined to quotes and explanations remain
visible separately. A stable ID helps align findings but cannot prove that
two descriptions refer to the same underlying issue.

The report compares against the grades saved with that run. An offline
regrade from a different bench stays separate. No judge label replaces the
saved grader, policy or adoption result.

### Compare existing blind review notes offline

Run `skillfit report review <run-dir> <rubric.json> <index.json> <notes.md> [--json]`.
Use the same sealed run and excerpt selection as above. Supply the original
UTF-8 notes and a local transcription after revealing the anonymous arm mapping.
This read-only report runs neither a verifier nor a model. It uses no judge votes.
The index has this shape, with SHA-256 placeholders for the exact file bytes.

```json
{
  "kind": "skillfit.blind-review",
  "schemaVersion": 1,
  "manifestSha256": "<manifest.json digest>",
  "rubricSha256": "<rubric.json digest>",
  "notesSha256": "<notes.md digest>",
  "pairs": [{
    "taskId": "example-task", "trial": 1, "noteLine": 7,
    "baseline": {
      "answerSha256": "<baseline _output.md digest>", "target": "met",
      "decision": "supported", "evidence": "partial", "extras": [], "risks": []
    },
    "treatment": {
      "answerSha256": "<treatment _output.md digest>", "target": "met",
      "decision": "supported", "evidence": "complete", "extras": [], "risks": []
    }
  }]
}
```

Include each task and trial once. Point `noteLine` to a nonempty one-based line.
The command checks the hashes, mapping to sealed outputs and line existence.
The reviewer remains responsible for the transcription and the original blinding.

- Record detection as `target` (`met`, `missed`, `unknown`) and the justification
  as `decision` (`supported`, `overblock`, `underblock`, `disputed`, `unknown`).
  A block for a valid extra issue can coexist with a missed target.
- Record reasoning as `evidence` (`complete`, `partial`, `unknown`). Optionally
  mark a `limitation` as `local` or `task`. Local uncertainty can leave the core
  judgment intact. Use unknown labels when the core judgment lacks support.
- Give confirmed additional defects in `extras` and conditional concerns in
  `risks` stable IDs per cause across arms. Use up to 64 lowercase letters,
  digits, hyphens or underscores, starting with a letter or digit.
- To compare an existing offline regrade, add the top-level
  `comparisonBenchSha256` and a boolean `comparisonPass` on every arm.
  These grades are supplied by the caller. The report retains saved grades
  and failed checks separately and never recalculates adoption.

Check regressions and mixed results first. Material gains require improved
target detection, a better justified decision or a new confirmed defect.
Changes in reasoning alone are `evidence-only`. A grader gain with the same
review outcome remains disputed. Inspect changed citation flags, shared misses
and missing conditional risks separately, including on tied pairs.

### Why did more answers pass?

Both offline reports start with the saved adoption result and an advisory
explanation. Read the original policy checks before considering an upgrade.
For each grader gain, compare target detection, support for the decision,
reasoning, citations and extra findings. A more complete explanation can earn
a pass even when both answers found the same defect. The report describes
observed differences. It cannot infer why an arbitrary verifier failed.

The manual review list puts potential regressions, changed actions and
unsettled outcomes first. Check conditional risks next, then differences
between supplied notes and the independent judge. Each entry points to a
task and trial, receipt names or a line in the supplied notes. Inspect the two
`<task>/<baseline|treatment>/trial-<n>/_output.md` files under the run. Only
explicit JSON decisions of `approve`, `comment` or `request_changes` count as
known actions. A comment stays distinct from approval. Common misses appear
separately, even when both blocks were justified by other defects.

JSON adds `explanation` with per-pair observations, grader gains and ordered
review items. A stable observation can survive a split on another field.
Partial target identification stays unresolved in the explanation. Check the
original `structured.impact` and both orders for unresolved details. The
priority list never replaces saved review flags or policy checks.

### Compare repeated rounds offline

Use `skillfit report judge --rounds ./rounds.json` with a trusted local list
of inputs. Add `--json` for per-round provenance and per-pair diagnostics.
Paths resolve from the list file. For example, a study with a repeated task
and a blind review for the first run can use this shape.

```json
{
  "schemaVersion": 1,
  "rounds": [
    {
      "run": "first/run",
      "rubric": "judge-rubric.json",
      "judge": "first/judge",
      "review": {
        "rubric": "first/blind-rubric.json",
        "index": "first/index.json",
        "notes": "first/notes.md"
      }
    },
    { "run": "second/run", "rubric": "judge-rubric.json", "judge": "second/judge" }
  ],
  "checks": {
    "nonBlocking": ["clean-change"],
    "defects": ["known-regression"],
    "extras": { "batch-write": ["key-overwrite"] }
  }
}
```

Each source run requires its own verified judge receipts. An optional
`review` uses the same run and binds each blind label to the saved answer.
The comparison checks versions, task inputs, judge rubric, executor settings
and grading bench digests. Different original benches need a matching
comparison digest and supplied grades in the affected review index. These
pass bits remain unverified. The report keeps each original grade and
decision, rejects duplicate runs, and never computes a pooled adoption test.
Matching settings cannot establish which model a provider actually served.

The optional `checks` lists select denominators from the task design.
`nonBlocking` counts judge-confirmed false blocks, `defects` counts missed
targets and `extras` counts supported defect IDs in the specified tasks.
Unknown observations are reported separately. Select stable IDs beforehand.
An ID match alone cannot prove semantic identity. Keep private answers,
review notes, the list and reports in the study workspace.

## Historical OCR workspace report

```bash
skillfit report ocr-workspace /path/to/archived-run /path/to/another-run
skillfit report ocr-workspace /path/to/archived-run --json
```

Starting with npm 0.16.3, pass one or more individual run directories in the OCR v1.14.4 Codex workspace
archive layout. Each directory contains `raw.jsonl`, `verifier.txt`, `seed.json`,
`seed.policy.json`, `.codex/review-policy.json`, and `project/` with its Git history
and `.scratch/ocr-gate/` evidence. The report links to the retained files and, for
matched delegate calls, the transcript line and event. JSON includes the original
project path, the archived OCR binary SHA-256, and the final file hashes.

The importer reads saved function checks, rebuilds the final scope from Git and
the worktree, and checks the previous receipt against the final inputs. It
correlates successful model-phase preview and rule calls with their archived
responses. Coverage hashes the returned UTF-8 text and checks it against the
final file. A missing text body for a non-deleted file leaves coverage unknown
unless other evidence establishes failure. Setup calls are listed separately.
The original absolute project path continues to bind the fingerprint after
relocation. The importer does not write to an archive, run archived commands
or verifiers, contact a model, or read the archive's precomputed result as a verdict.

Missing or inconsistent evidence makes the corresponding check **Unknown**.
This reader supports ordinary Git files with literal contents in this archive
layout. When review necessity depends only on semantic comparison of modified
Python or JSON files, the importer reports an unknown expected round count.
Use `report eval --replay` for native skillfit runs.

## Human comparison summary

Starting in 0.16.2, paired human reports start with the saved run state, native audit
status and existing adoption decision, followed by observed changes. Regressed
tasks appear before error-only, improved and unchanged tasks. Pass/fail changes,
named-check changes and score changes remain observations; unchanged outcomes do
not establish equivalence, and execution/verifier errors are excluded from graded
pairs rather than counted as quality regressions. An individual audited check
regression stays visible even when task averages cancel it out.
Legacy pooled changes without per-task paired outcomes show that task attribution
is unrecorded instead of reporting no observed regression or improvement.

The compact cost table covers all primary Agent invocations, including errors
and excluded partners, with final/partial/unknown coverage. Partial totals carry
`>=` and incomplete coverage suppresses percentage changes; missing usage stays
unrecorded. Per-success costs and separate judge accounting remain in the detailed
sections. These descriptive numbers are not a bill or a proven efficiency gain.

Verified native pairs include references to existing receipts, outputs, verifier
logs and error files. References resolve relative to the native run directory,
shown as `[run]`; a portable package keeps that directory under `run/`. Local
absolute run paths are omitted. An unverified or historical aggregate report
does not infer trial paths or claim that per-trial evidence was verified. Keep
derived reports outside sealed runs so their artifact inventories remain intact.

Suggested next steps distinguish error recovery, regression inspection, declared
cost limits, audit findings and a separately planned independent validation.
Stopped or incomplete runs without a final manifest show recovery steps and
retained costs without inventing quality counts. Existing session, ledger and
plan references in that recovery summary are explicitly unverified. Reading a
report neither resumes a run nor authorizes more calls or automatic adoption. Statistical verdicts,
adoption policies and existing saved bytes are unchanged.

## Workflow acceptance

Starting with npm 0.16.3, paired reports support a separate workflow section for command tasks
that declare `workflow` in their bench. The offline plan shows each selected
scenario's question, expected outcome, declared tool version, and evidence paths.
`plan.evaluation.workflow` records capture availability. Its supported live
surface is Codex command events with the tool on PATH. `available` describes
capture capability. Actual tool version and successful command output are checked
by the verifier. In trigger mode, workflow execution remains unmeasured.

For a verified native run, the Markdown section and optional `evidence.workflow`
rows report the function result, Skill-read observation, workflow checks, and
paths to available evidence. Each row identifies its task, arm and trial. Workflow
status is failed if a check failed, unknown if a check is unknown and none failed,
and passed when all checks passed. Existing named checks and verifier exits still
own the ordinary paired grade. The example emits the existing verifier error
when required workflow evidence is missing, excluding that pair from the grade
while preserving its functional result in the workflow section. The runnable
example is in `benches/contrib/ocr-workflow` in the source checkout.

Starting in 0.17.0, the comparison summary highlights pairs where both arms failed the required
workflow or both lack the evidence needed to grade it. It names the task, trial,
checks and each arm's result. Investigate workflow activation and execution or
collect the missing evidence before planning more calls. A check that changes
from passed to failed in a graded pair is shown as a regression, and the reverse
as an improvement. These observations leave the paired grades, statistical
verdict and adoption decision unchanged.

Verifiers can attach the optional `workflow-evidence-missing` reason to a
[version 1 verifier error](../schemas/verifier-error.schema.json). The audit uses
the reason when the workflow is unknown, the functional result is known, and
the verifier error was retained. The JSON workflow row then includes
`missingEvidenceError: true`. The audit recognizes the original OCR error
messages in older runs. Execution errors still take precedence in the report.

## Skill and plugin catalogs

For installed Codex comparisons, check **Attribution limited** before interpreting
a score change. Each row in `evidence.skillCatalogs` compares the initial catalogs
for the same task and trial. Counts include the target. The change columns exclude
the exact project Skill at its expected path, including both revisions when using
`--baseline-skill`. A different Skill, a changed description, a different plugin
source or unexpected target visibility (including a same-name Skill elsewhere)
limits attribution. Plugin sources count
distinct marketplace, plugin and version combinations in the listed Skill paths.
Plugins without listed Skills are outside this check.

New receipts can retain fingerprints of the opening catalog without copying
session text. For older native records, run the report with the original
`CODEX_HOME`. The reader matches the sealed thread ID, trial directory and call
window against a unique local session. These supplemental observations are
labelled `local-session` and can disappear if that profile is removed. Portable
packages use only their receipts. Missing or unsupported catalogs give `unknown`.
Matching catalogs do not prove invocation or identical Skill bodies. This
diagnostic leaves scoring, read status and acceptance unchanged.

## Skill read evidence

Starting in 0.17.0, verified native reports for installed Skill comparisons show the saved
per-trial Skill-read status beside a separate offline diagnosis. The diagnosis
uses the sealed Codex transcript, matching detection declarations and the
recorded Agent work directory. It lists one-based transcript line numbers for
observed reads and events the detector could not interpret. Report output links
to the transcript and omits the recorded command text. An absent or incomplete
trace, missing protocol, unsupported command, or failed standalone read can
leave the status unknown.

Starting in 0.21.2, offline diagnosis can also confirm a Skill read in a
[semicolon-separated list of Codex commands](metrics.md#l1--trigger-quality-activation).
As with escaped separators, it checks the returned text against that trial's sealed
installation. It never loads the current user's Skill to fill a gap in historical evidence.

The JSON report carries these rows in `evidence.skillReads`. The offline
diagnosis does not replace the original observation or enter the graded counts
or adoption policy. A read trace is separate evidence from catalog discovery
and workflow execution. Without the required sealed records, per-trial
diagnostics are unavailable.

Starting in 0.21.0, verified installed comparisons with a recorded
[goal](../guides/experiment-workflow.md#choose-the-question) expose it as
`evidence.skillGoal`. The summary counts reads in the installed arms (both
arms for revisions). An explicit request is checked against the saved prompts
and dispatch hashes. A request can go unread. If the read is missing or unknown,
score changes cannot establish the effect of the Skill body. Historical runs
without a goal retain their original evidence. No scores or trials are filtered
by the read diagnostic.

## Frozen measurement scope

Unpublished source records can include optional `measurementScope` v1 in paired,
trigger and calibration reports; [bench claims](../../benches/README.md#claims-and-measurement-scope) owns its fields
and derivation. Schema 2 uses explicit task declarations; schema 1 records null
claims and legacy-unrecorded support for a non-null target. Missing historical
metadata stays absent and never acquires today's declarations. Assessment is design support, not proof
of validity, power or adoption. Null diagnostic targets are not efficacy claims.

New audits compare summary scope with the native/reviewed plan and selected
order in the original sealed bench. Malformed/unsupported versions, missing
new scope on only one side, or contradictory declarations cannot verify evidence.
A paired report policy override leaves the original target unchanged and cannot
grant an undeclared schema 2 claim. Quality numbers remain observations within
that scope. [Portable replay](#portable-replay) retains the same frozen inputs.

Paired JSON adds per-task `diagnostics`; calibration JSON has
`summary.tasks[].diagnostics`. Baseline ceiling/floor, quality headroom, efficiency
eligibility and activation coverage remain separate. A saturated task is not
discarded from efficiency; actual paired costs/variance, final coverage and
regressions still govern qualification. Calibration alone cannot establish
savings or quality equivalence. Trigger reports keep observed label/detection
coverage, including unknowns. See [diagnostics](../../benches/README.md#reading-difficulty-diagnostics).

For [self-test](../guides/bench-authoring.md#test-known-controls), read a native suite directory, not the wrapper
parent. Its scope is diagnostic-only and its executor remains synthetic; matching
controls never permits adoption, even after export or replay.

## Completed, stopped and incomplete inputs

- A completed manifest retains the existing quality/facet/cost tables. Markdown
  also shows the native audit status, separate acceptance decision, upgrade
  eligibility and reasons. A statistical quality verdict is not an adoption
  decision. `automaticUpgrade` remains false.
- A paired native directory without a final manifest shows retained stopped/
  incomplete spending; the single-arm dispatch below handles calibration and
  trigger sessions separately. It displays the stop reason when
  available, retained costs, missing/invalid receipt counts and unknown coverage.
  It does not fabricate a paired quality verdict or overwrite the run.
- A standalone historical manifest stays readable. Missing native evidence
  remains `unverified`; rendering it cannot authenticate the source or qualify
  it for adoption. Available current preflight and input-snapshot metadata are
  displayed separately; their presence alone does not validate a stopped run.
- Corrupt native evidence is reported as unverified with audit/acceptance
  reasons. A changed portable package fails its inventory/hash verification
  before rendering. An empty directory, missing path or malformed/unsupported
  manifest is an input error.

Successful rendering keeps exit 0 even if acceptance is `reject` or
`inconclusive`; callers must inspect `acceptance` and `evidence` rather than
interpret the exit code as approval to upgrade. Invalid inputs fail nonzero.
JSON keeps its version 1 contract. Human reports abbreviate the local run root
as `[run]` in diagnostic text; JSON retains precise paths for investigation.

Saved costs stay in their original final/partial/unknown populations. Reports do
not replace missing cache counts with zero or estimate unrecorded billing.
See [cost accounting](#cost-accounting), [input snapshots](../guides/experiment-workflow.md)
and [portable packages](#contents-and-machine-contract). Review project data before sharing.

## Numerical integrity errors

The 2026-10-21 [McNemar numerical correction](metrics.md#numerical-integrity-correction-2026-10-21)
keeps the test formula and thresholds. A saved paired manifest with at least
1075 discordant pairs, recorded p=0 and the verdict the old zero-mass calculation
would produce fails with `RECORDED_STATISTICS_NUMERIC_ERROR` if stable
recomputation gives a nonzero p-value or a different verdict. A genuinely tiny
tail that still rounds to zero is accepted when the other integrity checks pass.
Other inconsistent statistics retain their ordinary validation errors.

Markdown reports fail with that diagnostic; JSON fails with exit 2 using the
existing `schemaVersion: 1`, `kind: "skillfit.eval-error"`, `status: "error"`
envelope. `error.details.discordant` contains `improved` and `regressed`;
`error.details.recorded` and `error.details.computed` each contain `mcnemarP`
and `verdict`. Acceptance stays `inconclusive`, `eligibleForUpgrade: false`,
`automaticUpgrade: false`. The error does not return a quality or cost report.

No saved file is rewritten. This pattern does not authenticate who produced a
record. Preserve the original and its frozen runtime; save a corrected dated
report separately and link the original. Portable packages retain their pinned
runtime for reproducing the original interpretation; reading a manifest with
the current CLI applies the current integrity checks.

## Calibration and trigger reports

Markdown and JSON use the same read-only dispatcher:

```bash
node dist/cli.js report eval ./runs/calibrate-my-bench
node dist/cli.js report eval ./runs/calibrate-my-bench/_calibration.json --json
node dist/cli.js report eval ./runs/trigger-my-skill
node dist/cli.js report eval ./runs/trigger-my-skill/manifest.json --json
```

| Saved result | JSON kind (schemaVersion 1) | Output |
| --- | --- | --- |
| Paired v4 manifest | `skillfit.eval-result` (unchanged) | Paired quality/cost observations, native audit and separate acceptance policy |
| Calibration `_calibration.json` | `skillfit.calibration-report` | `evaluationType: "calibration"`, baseline pass rate, task difficulty bands and available baseline receipt usage |
| Trigger v1 manifest (`mode: "trigger"`) | `skillfit.trigger-report` | `evaluationType: "trigger"`, recall, false-trigger rate, precision, F1, class breakdowns and detection coverage |

Calibration directories resolve `_calibration.json`, rather than requiring a
paired `manifest.json`. Both directories and explicit summary files work;
renamed standalone calibration summaries are recognized by their v1 shape.
Ambiguous directories containing both final summary types fail. An unrelated
schema-v1 file is never accepted as a paired experiment.

`status` follows consistent saved experiment/session metadata: `completed`,
`stopped` or `incomplete`. A summary without recorded session metadata is
`reported`, with unverified provenance. Missing final summaries are `stopped`
only when a saved session says stopped; otherwise they are `incomplete`, even
if a sidecar claims completion. Their `summary` is null: no final metrics are
invented. Present summaries must have valid counts and trial coverage; conflicts
with the saved session or native plan fail rather than being silently reclassified.

Calibration `summary.tasks` includes `passes`, `completed`, ungraded `errors`,
`passRate` and `difficulty`. Completed runs exclude execution errors. Bands match
the existing calibration protocol: pass rate >=90% is `saturated`, <=10% is
`floor`, otherwise `discriminative`; zero completed runs are `unmeasured` with
null pass rate. `summary.metrics` retains totals and measured/discriminative task
counts. Native `usage` shows available baseline receipt totals with
final/partial/unknown coverage, including unknown missing receipts; it is null
when no native invocation ledger is available. No per-success A/B change or bill
is inferred. Difficulty is not a measure of Skill benefit.

Trigger metrics are recomputed from retained task counts using the existing
formulas; provided aggregate fields must agree. Unknown detections and execution
errors stay separate and outside rate denominators. Zero denominators remain
null (`n/a`); recall, false-trigger rate and precision use Wilson 95% intervals.
F1 has no invented interval. Available `triggerClass` breakdowns, competition
mode, source warnings and the distinction between a `SKILL.md` read and a Skill
invocation stay visible. Historical input/output token aggregates are not a
complete cost population; absent cache/final-usage evidence remains unknown.

Standalone historical single-arm summaries return `evidence.verified: false` with
scope `saved-summary-only`; sealed native single-arm receipts can be audited with
scope `single-arm-native`, where `evidence.verified` reports the actual
inventory/ledger/input/receipt check result. Parsing a consistent summary is not a
paired native audit, independent validation or adoption decision, and neither scope
enters the paired efficacy protocol. The request-based revision component and the
paired report JSON contract are unchanged.

`--policy` and external `--records` remain paired-report options. Sealed native
single-arm reports accept `--replay` and an optional matching `--bench` only with
replay. Regrading uses disposable saved deliveries. Trigger metrics are recomputed
from retained observations; saved detection booleans are reused, not redetected by
a new parser. Changed deliveries, fingerprints and verdicts fail verification.
Calibration/trigger exports retain the original compiled implementation and reject
older runtimes without single-arm replay support; see
[portable packages](#contents-and-machine-contract). Successful rendering exits 0;
invalid human inputs exit 1, while invalid JSON reports use the existing error
envelope and exit 2. Saved input files are never rewritten, and reading any of
these reports makes zero model or agent CLI calls.

### Trigger observation protocol v2

New production trigger runs freeze a [version 2 detection declaration](../schemas/trigger-detection.schema.json)
in their reviewed/native plan, executor, trial receipts and manifest. It contains
wireShape, method, identityMatch, complete allowed identities and registered Skill
paths. `summary.triggerDetection` exposes the declaration. The native audit checks
agreement across these records; inconsistent or unsupported protocols cannot
be verified or exported. Missing historical declarations stay null and display
`legacy/unversioned detection`; saved counts are not migrated or redetected.

Each versioned trial also retains `triggerEvidence`: status, complete,
matchedIdentity or null and one-based eventLines into `_transcript.jsonl` for
positive observations. No positive observation means an empty eventLines list.
`not-observed` requires a normal complete stream; unknown formats, malformed
identity arguments, truncation and ambiguous commands stay unknown. Explicit
positives can survive an incomplete stream, but executor errors still exclude
those trials from rates. Native auditing checks evidence/boolean consistency and
that referenced lines exist in the sealed transcript; it reuses the saved
observations rather than running the current detection parser on historical data.

Claude Code is reachable through its matrix `-p --output-format stream-json --verbose`
template. Node-only fake subprocesses exercise that adapter and the CLI dry-run;
no real model, CLI compatibility or authentication was tested. The adapter does
not currently read Claude token/cache counters. See [the detection contract](metrics.md#l1--trigger-quality-activation).

## Judge spending and stop reasons

Paired Markdown and JSON additionally show `invocationCosts`: separate primary,
judge and combined populations. The original Agent A/B quality and cost tables
remain unchanged. Successful, failed and interrupted judge orders have independent
receipts and final/partial/unknown usage. Missing historical judge usage stays
unknown. See [all executor roles](#all-executor-roles).

Budget stops retain `session.stopCode` and safe reason text. Single-arm reports
show the same frozen `spendingBudget` limits/latest state as paired reports.
The native audit and any upgrade eligibility are separate decisions; all
single-arm, stopped and insufficient-evidence results remain ineligible.
The [single-arm schema](../schemas/single-arm-report.schema.json) and
[calibration command schema](../schemas/calibration-result.schema.json) describe
their machine envelopes.

## Cost accounting

Paired `eval` runs record descriptive agent costs in `tasks[].costs` and
`overall.costs` (cost schema 1, optional additions to manifest schema 4). The
terminal summary and `report eval <manifest.json>` show the same cost tables.
Reading a report makes no model call and does not change the manifest or verdict.

This page owns invocation populations, denominators and final/partial/unknown
coverage. [Planning](../guides/experiment-workflow.md#bound-calls-and-spending)
owns the spending-budget format and deadline settings, and
[metrics](metrics.md#costs-budgets-and-stopping) owns stopping semantics across
paired, calibration, trigger and judge calls. Absolute stop lines are separate from
relative adoption caps and provider invoices. Explicit null time limits with
Token-only observation are in the 0.15.0 package; 0.14.0 and earlier lack them.
Interrupted receipts can carry
`budgetStop: "SPENDING_BUDGET_REACHED"` with partial usage, without becoming graded
or completed evidence. Adapter readers and their spending-budget limitations belong
to the [capability table](../guides/experiment-workflow.md#executor-capabilities).

Native paired condition summaries may include `tokenCoverage.input/output`: the
number of surviving graded trials with final recorded usage for each field.
Missing legacy coverage stays unrecorded. This coverage does not change existing
`tokens` totals or verdicts; incomplete coverage cannot prove complete overhead.

### Two populations

- **Surviving graded pairs:** the same paired observations used by the quality
  statistics. A failure that was graded remains in this population and consumes
  cost. An execution, engagement or verifier error removes the entire pair.
- **All agent executor invocations:** every invoked agent run, including errors,
  configuration drift after a call, and the successful partner removed from the
  quality population. Successful tasks are the invocations that passed the
  verifier without an error, including partners excluded from paired statistics.

`notInvoked` records trial receipts refused before entering the underlying
executor, such as frozen-input guards or Git setup failures. They do not enter
spending totals. An executor invocation does not prove that a provider accepted
a request or billed it. These counts do not include the optional judge, earlier
calibration cohorts or another experiment's setup spending.

### All executor roles

New paired manifests and JSON reports add `invocationCosts`, independently of
the unchanged primary Agent's `overall.costs`. It contains `agent`, `judge` and
`total` populations and `judgeUsage: recorded | unknown | not-requested`;
see the [schema](../schemas/invocation-costs.schema.json). Each population retains
the five measures and final/partial/unknown coverage below. Judge `passes`
counts successfully parsed grading calls, so the combined `passes` is not a task
success rate and must not be used as the denominator of Agent cost per success.

Every judge order saves a version-1 `skillfit.judge-call` [receipt](../schemas/judge-call.schema.json) under
`<task>/judge-trial-<n>/call-1.json` or `call-2.json`. It retains the anonymous
prompt and hash, output, available raw output, executor, invocation/error state,
token coverage and monotonic elapsed interval. Invalid grading JSON still costs
an invocation and stops subsequent work. Failure/interruption retains final, partial or
unknown usage; it never becomes a free or successfully graded call. Missing
credentials for an explicitly enabled judge block before primary spending.

Reports and offline replay verify saved primary/judge receipts and their ledger.
Replay checks retained judge prompts/scores/usage; it never asks a judge to grade
again. Historical missing judge receipts keep judge/combined totals unknown and
cannot qualify for a complete native export. Legacy primary costs remain readable.
Calibration and trigger reports expose their own single-arm `usage` population;
they do not acquire a paired cost comparison.

The spending recorder checks before each invocation and after each retained
receipt. Execution errors or incomplete final usage stop even after the last
scheduled call; a reached limit prevents the next call. Stopped native sessions
preserve a controlled `stopCode` (`EXECUTION_FAILED`, `FINAL_USAGE_MISSING` or
`SPENDING_BUDGET_REACHED`) and safe reason text. No automatic retry or replacement
is added. Historical absence of `stopCode` is not reconstructed; a received
SIGINT/SIGTERM retains the interruption as the primary stop reason. Generation,
local verifier/setup work and another experiment's calls
are outside these executor token populations; input sealing has separate costs.

Each population records runs, successful tasks and five separate measures:
input tokens, cached input tokens, uncached input tokens, output tokens and
elapsed seconds. Elapsed time is measured around the agent invocation and
engagement check; it excludes fixture preparation, Git setup, verifier and judge
time. Timeout duration remains recorded even when token usage is unavailable.
New receipts measure this interval with `performance.now()` and retain wall
duration separately. Neither measure is active compute or billing time. Earlier
receipts remain unchanged. CLI timing anomalies retain spending and exclude the
pair as an execution error; see [execution timing](../guides/experiment-workflow.md).

### Cache and coverage

Matrix-defined JSON streams are read in ordinary CLI eval and CLI judging too,
independently of Skill-trigger detection. Codex inject, rules and MCP comparisons
can retain the same per-turn counters as installed/trigger mode. Only assistant
text is graded; raw stream evidence and partial failure counters are retained
separately. Ordinary parsing does not fabricate a trigger flag. Offline
`USAGE_CAPABILITY` checks block strict spending budgets when an adapter is known to
lack required counters, including an enabled judge. API and injected executors
retain unknown offline coverage; actual missing counters still stop after an
invocation, with no retry or guessed cache zeros. The
[capability table](../guides/experiment-workflow.md#executor-capabilities)
distinguishes Codex's complete reader set from Kimi's missing cache partition and
Claude's missing token reader. Historical receipts remain unchanged; this does not
recover token counts from old plain-text runs.

Starting in 0.21.1, Skillfit collects `final_answer` messages in order from
each completed turn in new Codex CLI runs. When a turn has no explicit final parts, it uses
the last completed item only if it is an unlabelled `agent_message`. A later
tool call, empty message or broken terminal item can leave a turn without
gradable text. Progress stays in the raw transcript. An unlabelled terminal
message is a fallback and cannot prove the author's intent. Replaying a
saved run still grades its recorded delivery without extracting a new one.

Cached input is the cache-read subset already included in input; adding it to
input would double-count. `uncachedInput = input - cachedInput` only when both
counts are present and `0 <= cachedInput <= input`. Uncached tokens can include
cache creation; these fields do not establish how a provider priced them.

The Codex stream parser sums per-turn `input_tokens`, `cached_input_tokens` and
`output_tokens`. It requires compatible cache counts on every completed turn to
report an input partition. A missing cache count is unknown; an explicit zero
is recorded as zero. Other executors can supply cache counts through the same
optional `TokenUsage.cachedInput` field. Existing surfaces without such counts
continue to report unknown cache coverage.

The Chat Completions API executor reads `usage.prompt_tokens_details.cached_tokens`
into `TokenUsage.cachedInput`, as documented by the
[official OpenAI API reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).
For a text-only evaluation using `SKILLFIT_API_FORMAT=responses`, the executor sends
the prompt to `/responses` and reads the cache count from `usage.input_tokens_details.cached_tokens`.
Set `SKILLFIT_API_BASE_URL` to the provider's API base URL. The default format is `chat-completions`.
The executor excludes intermediate commentary from grading. The optional API judge
(`SKILLFIT_JUDGE=1`) still requires `/chat/completions` even when the executor uses `/responses`.
See the [Responses API reference](https://developers.openai.com/api/reference/resources/responses/methods/create).
Both formats require a nonnegative safe integer no greater than a valid input total.
An explicit zero is preserved; missing, malformed, fractional, negative or
incompatible cache counts remain unknown. Input already includes cached tokens;
uncached input is still computed by subtraction, with no double counting.
This fixes new receipts only; historical unknown cache usage is not backfilled.

Each measure contains `knownTotal` and coverage counts `final`, `partial` and
`unknown`, which sum to its population's run count. A successful stream with
missing input/output usage on a completed turn retains available increments as
partial usage. A CLI timeout, nonzero exit or output limit retains captured
public stdout and any usable completed-turn usage in the error receipt with
`usageStatus: partial`. It does not inspect hidden reasoning or private session
logs to recover missing timeout usage. A generic failure with no usage records
unknown coverage. Complete legacy token totals only include final receipts.

When coverage is incomplete, an available sum is displayed as `>=` (a known
lower bound), and its percentage change is suppressed. When no usage was
recorded, it is displayed as `unrecorded`, rather than an exact zero. Complete
elapsed time can still be compared when token usage is unknown. Earlier v4
manifests without cost summaries remain readable and explicitly identify this
missing information; the report does not silently enrich them from local files.

### Failed API responses

API response parsing retains the public response and any valid reported usage
before rejecting a missing/non-text answer, malformed JSON or non-2xx status.
A complete response's supplied counters remain final for those fields even when
its answer cannot be graded. Missing fields stay unknown; malformed JSON cannot
establish usage. Neither a format failure nor an HTTP error proves the call was
free. Connection failures without a readable response still have unknown usage.

These errors remain ungraded execution failures and stop subsequent calls. Agent
responses are retained in `_transcript.jsonl`; failed API judge responses are in
their independent judge receipts. Request authorization headers/keys are not
added to the evidence. Reports/export/replay preserve the original counters,
with no API retry or new observation. Earlier unknown costs are not backfilled.

### Spending per success

For each measure and population:

```text
cost per success = sum of all spending in the population / successful tasks
change = treatment cost / baseline cost - 1
```

This includes unsuccessful runs' spending. For example, baseline uses 20 input
tokens and succeeds twice, while treatment uses 16 and succeeds once. Total
input falls 20%, but input per success increases 60% (10 to 16). Reporting only
successful runs' costs would hide this regression. With no successes the result
is `n/a`; a zero baseline or incomplete coverage also prevents a percentage
comparison. A partial total divided by a known positive success count remains a
lower bound.

These manifest summaries are observed costs on the declared tasks, without a cost confidence
interval or significance verdict. They are not a billing estimate. Input,
cache-read input, output and elapsed time remain separate; there is no blended
price or guessed dollar amount. All quality verdicts, pair exclusions, McNemar
tests and paired-bootstrap confidence intervals remain governed by the
[metrics protocol](metrics.md).

An explicitly predeclared version-2 `efficiency` component policy adds a separate
task-block interval for uncached input per success in `costs.efficiency`. Its
[fixed protocol](metrics.md#explicit-efficiency-acceptance-policy-version-2-unreleased)
and coverage gates do not change manifest accounting or the quality verdict.
It can support scoped savings with no observed correctness regression, not
equivalence, dollar savings or a general latency effect.

### Partial usage after a failed JSON CLI call

The matrix's `headless.partialUsageFromSessionLog` capability enables best-effort
recovery for failed Codex JSON invocations. Normal successes retain the public
`turn.completed.usage` authority documented in [non-interactive mode](https://developers.openai.com/codex/noninteractive/).
For a failure, the reader matches the public thread ID, canonical workspace and
invocation time window to one local session file at the matrix-defined location,
respecting the configured [CODEX_HOME state root](https://developers.openai.com/codex/config-advanced/).
It reads only cumulative numeric `token_count` values into the result; private
messages, reasoning text, auth/configuration bodies and unrelated sessions are
never emitted or copied. The internal rollout format is experimental: absent,
ambiguous, stale, malformed or decreasing counters stay unknown. It never guesses
an identity from file modification time or replaces a larger public counter.

`usageEvidence` in `_result.json` retains the thread ID, last counter timestamp,
original counter-record SHA-256, selected numeric tokens and partial scope. The
counter is cumulative, so successive snapshots are not summed. Reasoning output
is already included in output and is not added again. Recovery stays `partial`;
unrecorded pending work/retries and final billing remain unknown. Every execution
error remains excluded from quality and prevents adoption. Previously frozen
receipts are never rewritten; later metadata corrections belong in a separately
dated supplement.

## Portable replay

Export writes a fresh directory for paired, calibration and trigger runs, with or
without a judge. The package contains unchanged receipts, original pinned inputs,
the compiled implementation used by the experiment and a dependency-free replay
entry point. Export and replay make zero model calls. Replay executes trusted
local verifiers. Current-source model-identity additions retain per-call public
IDs, source locations and unknown coverage after relocation. They do not backfill
legacy data or prove the backend's identity; see
[model identity contract](metrics.md#public-model-identity-per-invocation). Frozen
historical packages keep their own runtime and detection/identity interpretation.

[Frozen measurement scope](#frozen-measurement-scope) is retained across paired,
trigger and calibration exports: new scope is checked against the original sealed
bench, selected task order and native/reviewed plans, and scope without its
required sealed declarations fails rather than taking the historical recovery
route. Legacy missing metadata stays unrecorded. Current-reader audit and the
package's pinned `reproduce.mjs` each interpret saved evidence with their own
runtime. Paired replay preserves each trial's `condition/trial-N` parent layout in
its disposable copy, so a verifier that derives the arm from the run directory
observes the same condition as during native execution.

For [self-test controls](../guides/bench-authoring.md#test-known-controls), export a native
suite directory, not its wrapper. It retains a null requested claim, mock identity,
unknown provider usage and ineligibility; replay executes saved verifiers, not
control actions or an executor.

### Preview, export and move

Follow [read, export and reproduce](../guides/experiment-workflow.md#read-share-and-reproduce)
for the command sequence. The operation contract is:

| Operation | Behavior |
| --- | --- |
| Export preview | No `--yes`, or explicit `--dry-run`: validate inputs and return the plan without writing. |
| Export apply | `--yes` stages/verifies files, claims a fresh destination outside the source run and all pinned input roots, and verifies it. Existing destinations, even empty ones, fail. |
| Failed transfer | An incomplete claimed destination is not success; preserve it for inspection and choose a fresh destination. |
| `reproduce.mjs --verify-only` | Check inventory, hashes and source-plan binding; execute no verifier. |
| `reproduce.mjs` | Use the pinned compiled CLI to regrade temporary delivery copies; start no model. Node >=22 and the verifier's external toolchains remain necessary. |
| Current CLI `report eval --replay` | Interpret packaged evidence with the current installed CLI; this is distinct from the pinned reproducer. |

SIGINT/SIGTERM is forwarded through the pinned cancellation context; the launcher
waits for managed processes and exits 130/143. Saved evidence stays read-only.
The package does not install the verifier's external toolchains.
Runtimes predating that cancellation support cannot be exported by this build.

The source must have sealed native evidence. A completed manifest must pass the
native evidence audit. Missing, changed or linked native artifacts reject export.
Inputs are [sealed before dispatch](../guides/experiment-workflow.md) and those
copies are exported even after the original bench/Skill/request directories change
or disappear. A declared but damaged snapshot is an error, never a silent fallback.
Older runs without snapshots still need matching original or recovered bench,
complete candidate/baseline resources, compiled implementation and original request.

Recover original files elsewhere and provide matching paths when necessary:

```bash
skillfit report eval ./runs/my-run --export ./exports/my-run --input-root bench=./recovered/bench --input-root target=./recovered/new-skill --input-root baseline-skill=./recovered/old-skill --input-root implementation=./recovered/dist --input-root request=./recovered/request.json --json
```

Only labels present in that run may be supplied; fingerprints must match exactly.
`request` names a file, all other labels name directories. `--bench <path>` is a
shortcut for the export's bench root; do not combine it with `--input-root bench`.
This recovers paths, not missing evidence or permission to change a cohort. Explicit
overrides do not bypass validation of a new run's declared input archive.

### Contents and machine contract

- `run/`: original native receipts, indices, plan, session and optional manifest
  or `_calibration.json`; judge runs also retain both review-call receipts.
- `inputs/bench`, `inputs/target`, optional `inputs/baseline-skill` and
  `inputs/request.json`: matching frozen inputs.
- `runtime/dist/`: unchanged compiled implementation. Minimal ESM package metadata
  is reconstructed from the native recorded version in `runtime/package.json`.
- `reproduce.mjs`, `README.md`, `replay-package.json`: replay and integrity index.

The descriptor uses `schemaVersion: 1`, `kind: "skillfit.replay-package"`,
`sourcePlanSha256`, `nativeStatus`, `hasManifest` and a relative-path-to-SHA-256
`files` map. It inventories every payload file except itself and Git internals.
New exports add `evaluationType: "paired" | "calibration" | "trigger"`, checked
against the frozen native plan. Older v1 descriptors without that field remain
readable. Extra, changed, missing and unsafe paths fail verification. Checksums
establish consistency with this index, not publisher identity; retain a trusted
external copy of the descriptor or its hash for provenance.

Export JSON uses `kind: "skillfit.eval-export"`, status `planned` or `exported`,
source/destination, native plan/status, inputs, payload-file count, source-byte
count (excluding generated metadata), `modelCalls: 0` and
`sharingReviewRequired: true`. `--json` stdout is one document; errors use the
evaluation error envelope and exit 2. Export cannot be mixed with `--replay`,
`--records` or `--policy`.

Current source also returns `inputSource: "sealed-snapshot"` for archived inputs
or `"original-or-recovered"` for historical runs. Native archives remain unchanged
inside `run/`; portable layout inputs/runtime are extra copies counted by the
export preview. Per-run snapshot copy time and storage are recorded separately
in the native plan and JSON assessment's `inputSnapshot.cost`.

### Evidence and sharing boundaries

Stopped or incomplete native runs can be exported with their partial/unknown
spending and remain stopped/incomplete and ineligible. An offline replay reproduces
saved outcomes and accounting; it creates no new observations, independent holdout
or upgrade authorization, and it cannot turn partial usage into a complete total or
invent unfinished task metrics. Statistical and acceptance policies are unchanged.

Calibration and trigger exports verify the single-arm plan, session, ledger,
receipts, task summaries and available usage. Replay regrades saved deliveries in
temporary directories with the pinned local verifier. Trigger observations remain
the recorded `triggered` values: replay starts no Agent and does not attempt new
discovery detection. The report uses `evidence.scope: "single-arm-native"`;
`verified` establishes consistency of retained observations, never a paired
improvement or adoption decision. Standalone historical summaries without a
sealed native run cannot be replayed or promoted into native exports.
An older single-arm run whose pinned implementation predates replay support
cannot produce an executable replay package; export explains that limitation
instead of replacing the original implementation with newer code.

Paired judge exports require separately sealed review-call receipts and full
invocation accounting; a run without them cannot claim a complete portable export.
Replay behavior and the unknown-cost rule are in [all executor roles](#all-executor-roles).

Legacy/redacted public archives retain their dated replay recipes and cannot be
relabeled as complete native exports.

Export only writes locally. It includes project files, prompts, outputs and paths;
review those contents before sharing. Global configuration/Skill trees are not
copied automatically, but paths and fingerprints already recorded in native plans
remain visible. Redaction changes the indexed package; keep the original evidence
and publish any reviewed redacted derivative with its own explicit recipe.
