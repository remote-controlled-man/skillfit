# Author and check a bench

Build a small, independent case from work that actually failed. This guide takes
you from a fixture to an offline-checked bench; the [Bench format](../../benches/README.md)
owns paths, manifest fields, claims and verifier semantics. Use the
[current source build](../README.md#choose-your-build) for commands below.

## Choose a starter

```bash
node dist/cli.js bench init ./my-bench --kind command --dry-run
node dist/cli.js bench init ./my-bench --kind command --yes
node dist/cli.js bench check ./my-bench --json
```

The command starter supplies a synthetic repair, protected tests and an oracle.
It accepts equivalent repairs and checks behavior independently of candidate
edits. Without `--kind`, init creates a text-output starter. Replace teaching
content with a real case before interpreting efficacy. Schema 1 stays compatible
and unrecorded; select `--schema-version 2` explicitly for a new bench with
[declared claims](../../benches/README.md#claims-and-measurement-scope).

New tasks are generated under `tasks/<id>/`: `prompt.md`, optional
`prompt.trigger.md`, `fixture/`, `verify.mjs` and `reference/`. Inspect `bench.json`
to see the actual files and commands. Keep one dataset card at the root and task
instructions in their prompt; share real grading helpers under `verifiers/`
instead of copying them for each task. The loader also accepts older relative
layouts; moving files needs no format version or new CLI option.

## Freeze a real failure

Write the task as a teammate would ask it. Freeze only the files needed to
reproduce the failure; keep the answer and acceptance program outside fixtures.
Do not derive a confirmatory case from the Skill being measured.

```bash
node dist/cli.js bench add ./my-bench --freeze --task regression --prompt "Fix the observed regression" --verifier-cmd "node --test" --dry-run
```

Review, then apply with the CLI's confirmation or `--yes`. `--expect` creates a
text-output check; `--verifier-cmd` deliberately wraps a shell command inside a
Node verifier. Ordinary manifest commands remain shell-free. Freeze uses tracked
Git files and rejects Git/index failure rather than falling back to arbitrary
files. Outside Git, provide explicit `--include` paths. Capture rejects symlinks,
submodules, unsafe paths and more than 200 files / 1 MiB. Small self-contained
fixtures need no build or dependency installation; review them for secrets.
Only fixture files reach trial workspaces, never ground truth.

To mine an existing fix, use `bench add <dir> --from-commit <sha>` with optional
`--source-dir` and repeated `--include`. The parent becomes the fixture and the
fix's tests become the hidden verifier. The commit must change test and non-test
files; root/test-only commits are refused. The importer requires an executed
semantic failure witness, rejects protected test/vendor modifications and does
not accept a test merely being present but unregistered. Narrow a large project
to a self-contained slice instead of installing its dependencies during grading.

### Draft a bench from an OCR workspace archive

You can preview a supported
[OCR workspace archive](../reference/evaluation-reports.md#historical-ocr-workspace-report)
before writing a local draft. The commands below use a built source checkout.

```bash
node dist/cli.js bench import-ocr ./archived-run ./ocr-draft --dry-run
node dist/cli.js bench import-ocr ./archived-run ./ocr-draft --verifier-cmd 'python3 -m unittest discover -s tests' --yes
node dist/cli.js bench replay-ocr ./ocr-draft ./archived-run ./reviewed-run --json
```

The preview reads `prompt.txt`, the Git tree at the prepared commit, the
prepared file bodies, project `AGENTS.md`, and the bound prior-review evidence.
It checks the prepared hashes and reports paths and digests without writing the
output directory. An added file must be absent from the retained index. The
format does not recover a separate pre-run index. The supported overlay contains
ordinary UTF-8 additions and modifications. Missing or inconsistent evidence
blocks the draft instead of substituting the final worktree.

The built-in template ships in npm 0.16.5 and takes one project-specific input,
`--verifier-cmd`. Use
a command you trust that fails when the task's functional requirements are not
met. Skillfit runs it against a copy of the delivered files with its arguments
passed directly, without a shell or Git metadata. Use a trusted script if the check needs
shell features. Import and historical replay do not run it. Validate the
generated bench with `bench check`. The template does not include a reference
solution, so the check cannot establish that the task is winnable.

With Codex on macOS or Linux and workspace input, the built-in template supports
installed Skill delivery. The current source build adds
[AGENTS.md comparisons](experiment-workflow.md#compare-project-rules-with-an-imported-ocr-bench).
It restores the starting overlay and prior review in each disposable project,
captures local OCR delegate commands and checks final file bytes, including
untracked tests. Preview and verification measure final files against the
trial's starting Git commit, so staging or committing the delivery keeps its
review scope. Put the archived OCR executable version on PATH.

Dry-run and execution validate the same OCR recipe inputs. Dry-run checks the OCR
binary SHA-256 and the functional command's executable availability. Relative
executables resolve in the delivered project. The functional result stays
pending until grading. Regenerate a pre-versioned built-in draft with
`bench import-ocr` before scheduling a new trial. Historical replay can still use
the original drafts. A missing transcript or an incomplete preview leaves the
corresponding workflow check unknown.

Use `--template ./trusted-ocr-bench` in place of `--verifier-cmd` to keep a
trusted one-task recipe with custom launch, functional checks or a reference
answer. The existing recipe format uses `project/AGENTS.md` and
`.review/source.json` as workflow evidence paths.

`bench replay-ocr` verifies that each retained case matches the draft's task
inputs and reports each archive under its own recorded rules. It reads the
saved functional result and checks OCR evidence without executing the recipe
or any archived command. Keep the draft and archive private. Use the generated
bench with `eval --baseline-skill ... --dry-run` to review a comparison plan.

## Write and challenge the grader

Choose `output` to grade the final `_output.md`, or `command` to grade edits on
disk with a CLI executor. Use deterministic outcomes: no network, clocks,
randomness or reliance on traversal order. Try an empty answer, a plausible wrong
answer and a repair that attempts to alter the tests. Protect acceptance code
and require decoys to remain correct.

For a functioning verifier, exit 0 passes and nonzero fails. The last stdout
line may contain `passed` and named `checks`; exit status stays authoritative.
Use 2–8 checks to expose facets without letting arbitrary check counts dominate.
Commands receive the absolute trial directory as the last argument, with bench
root as cwd. Quoted arguments are supported, without shell expansion. Use a
real executable such as `node`, including on Windows; bare `.cmd` wrappers are
not portable. `verifierTimeoutSeconds` defaults to 120 and accepts integers
1–3600, independently of executor deadlines.

Spawn/timeout/output overflow and recognized grader infrastructure errors are
ungraded. A custom runtime can emit this explicit error line:

```json
{"schemaVersion":1,"kind":"skillfit.verifier-error","message":"Required grader tool could not be started."}
```

Malformed explicit errors also fail grading infrastructure. Candidate assertions
remain ordinary task grades. An infrastructure error cannot satisfy NOP or be
counted as a model failure; a live error excludes both arms of that pair while
retaining spending. [Bench format](../../benches/README.md#verifier-contract)
and the [error schema](../schemas/verifier-error.schema.json) own the contract.

Register an oracle that applies a reference repair to a disposable fixture copy.
**NOP** must fail; **Oracle** must pass with every named check green. Missing
oracles are warnings about unverified winnability, never proof the task works.

The source checkout includes `benches/contrib/ocr-workflow`, an example that
grades local command events and final files alongside functional checks. Its
offline demo runs the regular evaluation and report pipeline using fixed records.

## Label trigger tasks and controls

A trigger prompt describes files on disk rather than pasting their contents.
`shouldTrigger: true` marks relevant tasks; `false` marks plausible same-domain
negative controls. Aim for at least 30% negatives. Schema 2 activation claims
require labels and the selected set needs both positive and negative tasks.
Include decoys and make false positives cost a check required for passing.
Trigger delivery and observation vary by the selected agent's matrix capabilities;
see [workflow capabilities](experiment-workflow.md#executor-capabilities).

A `.skillfit-mock.json` can supply fixed text outputs for offline output-kind
probes; it cannot simulate edits for command graders. The marker is removed
before real execution. Fixed outputs do not prove a Skill helps a live agent.

## Test known controls

Full-pipeline controls use the separate `bench self-test` protocol 1 included
in the 0.15.0 package and the reviewed implementing source build.
Declare them in `controls.json` using the
[controls schema](../schemas/bench-controls.schema.json) and
[teaching example](../../benches/_self-test/example/controls.json).
They use the ordinary paired grader/statistics/audit path, with no agent API,
agent CLI, judge or drafter. Installed layout may use matrix paths, but execution
is synthetic and always ineligible for adoption.

```bash
node dist/cli.js bench self-test benches/_self-test/example --runs-root ./runs --run-group controls-001 --json --dry-run
node dist/cli.js bench self-test benches/_self-test/example --runs-root ./runs --run-group controls-001 --json --plan-sha <plan.sha256>
```

The `benches/_self-test/example` path above is relative to a source checkout. From
an installed package, resolve it through the package root — for npm,
`"$(npm root)/skillfit/benches/_self-test/example"` — because a nested name is
always read as a path and never as a bundled bench name. Top-level bundled benches
are addressable by name alone, so `bench self-test code-review --suite
existing-mock-arms` runs that bench's retained mock arms without any path.

Substitute the reviewed digest. JSON execution requires it and a fresh group;
`--yes` cannot bypass it. Preview runs no graders and creates no output. Both
commands must use identical inputs/settings. Changes need another preview.
Unknown versions/fields/actions, unsafe paths/symlinks and incompatible task
kinds refuse before outputs. Plans seal the complete bench, controls and answers.

Available actions are `output-file` (UTF-8 answer for an output task), `fixture`
(leave a command fixture unchanged), `oracle` (apply its local reference repair)
and `error` (a controlled executor stop). Declare expected status, verdict,
discordant pairs, rates and errors explicitly; they are not inferred from suite
names or copied from observations. Normal NOP/oracle gates still apply.

The teaching benefit has six improved and zero regressed pairs: effective with
p = 0.03125; harm reverses them; null has p = 1 and is inconclusive; the error
control stops after one invocation. The retained code-review mock arms have
three improved and one regressed pair, p = 0.625, inconclusive. These are fixed
pipeline examples. Expectations and stable failure codes appear in the
[self-test result schema](../schemas/bench-self-test.schema.json).
Read/export a native suite directory, not the wrapper. Replay reuses sealed
synthetic data; unknown provider usage stays unknown. The
[first evaluation](first-real-eval.md) shows the complete read/export/reproduce loop.

## Validate, then calibrate separately

```bash
node dist/cli.js bench check ./my-bench --json
```

Resolve every hard failure and explain warnings. The
[bench-check schema](../schemas/bench-check.schema.json) defines gate identifiers,
locations, remediation and bounded process evidence. Exit 0 allows warnings;
exit 1 means failed gates; exit 2 means incomplete/invalid checks. JSON checking
is offline and rejects `--calibrate`.

A separately authorized `bench check <dir> --calibrate --agent <id>` spends real
baseline calls. Preview with `--dry-run`, then bind `plan.planSha256`, not the
paired eval's `plan.sha256`. Baseline rates ≤10% or ≥90% diagnose floor/ceiling;
they do not establish validity or statistical power. No completed runs is a
failure, not a measured zero rate. See [metrics](../reference/metrics.md).

The adoption scale bar is 8 tasks × 5 trials per condition; fewer than 6 discordant pairs cannot produce a significant exact verdict. Neither threshold guarantees
power. Keep ordinary verifier probes, full controls and live calibration distinct.

## Manage and draft cases

Use `bench list/show` to inspect registrations. `bench edit <dir> <id> --set
field=value` and `bench remove <dir> <id>` preview first; `--yes` applies with
backup and validation. Removal keeps task files; the last teaching task cannot
be removed until another exists. Claims editing follows the
[format contract](../../benches/README.md#claims-and-measurement-scope).

When drafting is explicitly authorized, `bench add --freeze --decompose --agent
<id>` prepares one bounded drafting call. Review its plan/call limit first.
Generated verifier/oracle must pass NOP and oracle checks without modifying the
fixture. A rejected draft writes no registered task; retain failure costs and
identity. No retry or model upgrade is implicit. Changes during confirmation
invalidate preparation. This is authoring assistance, not independent evidence
for the Skill under test.

Before contributing, use the [contributed bench rules](https://github.com/remote-controlled-man/skillfit/blob/f506681edd0490a7690f2a96bd5b7e589f0bd5d0/benches/contrib/README.md):
state real origin, review frozen bytes and ground truth, run offline gates and
controls, explain remaining warnings, and distinguish any authorized live
calibration from offline checks.
