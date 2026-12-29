<div align="center">

# <img src="docs/assets/skillfit-mark.svg" alt="" width="36" /> skillfit

**Should you merge that Skill change?**

skillfit is a command-line tool for A/B testing agent Skills in Codex CLI, Claude Code and Kimi Code.<br>
Run both versions on the same tasks. Compare pass rates, regressions, token use and time.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](package.json)
[![CI](https://github.com/remote-controlled-man/skillfit/actions/workflows/ci.yml/badge.svg)](https://github.com/remote-controlled-man/skillfit/actions/workflows/ci.yml)
[![Zero runtime deps](https://img.shields.io/badge/runtime%20deps-0-blue)](package.json)
[![GitHub stars](https://img.shields.io/github/stars/remote-controlled-man/skillfit?style=flat)](https://github.com/remote-controlled-man/skillfit/stargazers)

[简体中文](README.zh-CN.md) · [Compare versions](#preview-one-task-with-your-skill) · [Docs](docs/README.md) · [npm](https://www.npmjs.com/package/skillfit)

</div>

## Try the offline demo

All you need is Node.js 22+. No Skill, API key or agent login. **Zero model calls.**

```bash
npx skillfit@0.22.0 demo
```

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/skillfit-flow.mobile.en.svg">
    <img src="docs/assets/skillfit-flow.en.svg" alt="In the simulated demo the candidate passes 4 of 5 tasks, up from 2, but fails the changelog task." width="100%">
  </picture>
</p>

**Why keep the old version?** The pass rate rose from 40% to 80%, but the new version slipped code review comments into a changelog for users. The self-test passed because it caught that regression.

<details>
<summary>See the output, full report and failed check</summary>

If skillfit is already installed, use the shorter command.

```bash
skillfit demo
```

From the demo output

```console
Skillfit demo  ·  5 tasks  ·  0 model calls
Synthetic self-test passed. The checks caught the expected changes.

Pass rate    Baseline 2/5 (40%)  →  Candidate 4/5 (80%)
Outcomes     3 improved, 1 regressed, 1 unchanged

Keep the baseline in this example. The higher pass rate hides a regression.
summarize-s1 regressed (not-a-review).
The candidate added code review feedback to a user-facing changelog.
Quality evidence is inconclusive. These answers are simulated.
```

Each run creates a new `runs/demo-…/report.md`. Find `summarize-s1` under **Run evidence** to see why `not-a-review` failed.

[Task](benches/code-review/prompts/summarize-s1.md) · [Old answer](benches/code-review/controls/summarize-s1.baseline.txt) · [New answer](benches/code-review/controls/summarize-s1.treatment.txt) · [Verifier](benches/code-review/verifiers/summarize-s1.mjs)

</details>

## Preview one task with your Skill

**One Skill.** Choose a task to compare runs without and with the Skill. Point to the directory containing `SKILL.md`.

```bash
npx skillfit@0.22.0 compare ./my-skill
```

If a global copy could reach both groups, [use a separate profile](docs/guides/experiment-workflow.md#check-the-profile). With 0.22.0 or later, run `skillfit auth login` once to reuse a dedicated Codex login across evaluations.

**Two versions.** Point to two complete Skill directories, **old first**. Both `SKILL.md` files must declare the same `name` and the directories must differ.

```bash
npx skillfit@0.22.0 compare ./skill-old ./skill-new
```

Pick a task or add [`--bench ./my-bench`](docs/guides/bench-authoring.md) to use your own. **`compare` only previews.** It makes zero model calls and writes no results.

- **What counts as a pass?** On `review-r1`, find all three defects, cite their exact lines after the patch and avoid two known false positives.
- **How many calls?** One agent session per group, two total, judge off. There is no token or cost cap.
- **Ready to run?** Resolve any `BLOCKED` items and check login separately. The printed `eval` command still uses `--dry-run`. [Review the plan before spending](docs/guides/experiment-workflow.md#plan-before-spending).

<details>
<summary>Choose a task by ID or change agents</summary>

In a non-interactive shell, specify `--task`. With the CLI installed, run the following preview.

```bash
skillfit compare ./skill-old ./skill-new --task review-r1 --dry-run
```

An excerpt from the preview

```console
Calls        Old 1 + new 1 = 2 agent calls, ceiling 2, judge off
Live runs    Tokens and cost are uncapped.

Task         code-review / review-r1  ·  Review a pricing change against its spec
Pass         Find all 3 seeded defects (error handling, discount boundary, missing tests) with exact post-PR file:line citations. Avoid false positives about loop style, the percentOff calculation, or the roundCents import.
```

Codex is the default. Switch [agents](docs/guides/experiment-workflow.md#executor-capabilities) with `--agent claude-code` or `--agent kimi-code`. If you use `npx`, replace `skillfit` with `npx skillfit@0.22.0` in the printed commands.

</details>

<details>
<summary>Turn a real fix into a repeatable test</summary>

Put the original request in `issue.md`. Set `fix_sha` to a commit in `./project` that includes the fix and its regression tests. In `eval`, the new Skill comes first and `--baseline-skill` names the old one.

```bash
npx skillfit@0.22.0 eval ./skill-new --baseline-skill ./skill-old --prepare ./comparison --from-commit "$fix_sha" --source-dir ./project --prompt-file ./issue.md --agent codex --dry-run
```

Review the files and [local checks](docs/reference/eval-component.md#prepare-a-first-revision-comparison). Replace `--dry-run` with `--yes` to create a new workspace and run the checks (default `node --test`). Then preview the pair.

```bash
npx skillfit@0.22.0 eval --request ./comparison/request.json --dry-run
```

The preview makes no model calls. After you [confirm and run the evaluation](docs/guides/experiment-workflow.md#plan-before-spending), open the report.

```bash
npx skillfit@0.22.0 report eval ./comparison/runs/revision-001
```

</details>

## What if both versions pass?

In a real Codex run, both versions of `diagnosing-bugs` fixed the same startup bug. Total input fell **21%**, but uncached input doubled and the fix took **34% longer**. The new version exceeded the cost limits. The report recommended **keeping the old version**.

<details>
<summary>See the numbers from November 17, 2026</summary>

| Measure | Old | New | Change |
| --- | ---: | ---: | ---: |
| Tasks passed | 1/1 | 1/1 | 0 pp |
| Total input tokens | 180,100 | 141,845 | −21.2% |
| Uncached input tokens | 11,268 | 22,677 | +101.3% |
| Output tokens | 3,628 | 4,701 | +29.6% |
| Elapsed seconds | 142.309 | 191.288 | +34.4% |

The [report](docs/reference/evaluation-reports.md#human-comparison-summary) recommended `reject` on cost grounds. With one task, the statistical verdict on quality was `inconclusive`.

Paired `eval` defaults to **5 trials per version**. Eight tasks mean 80 agent sessions before optional judges.

</details>

One pair can expose a regression. A [recommendation to upgrade](docs/reference/eval-component.md#adoption-policy) requires independent validation.

## More ways to use skillfit

| Question | Start here |
| --- | --- |
| Did the agent read my Skill? | `skillfit report` shows local usage. In paired runs, inspect the [Skill read evidence](docs/reference/evaluation-reports.md#skill-read-evidence). |
| Did it actually run the review? | [Check the workflow](docs/reference/evaluation-reports.md#workflow-acceptance) or [reuse an OpenCodeReview run](docs/guides/bench-authoring.md#draft-a-bench-from-an-ocr-workspace-archive). |
| Can I reproduce a result? | [Replay a saved run](docs/reference/evaluation-reports.md#portable-replay) with trusted local checks and no model calls. |
| Is my setup working? | `skillfit doctor` checks local configuration without changing it. [Setup and migration](docs/guides/selectable-codex.md) |

<details>
<summary>Build from source and open a sample report</summary>

This [pinned snapshot](docs/README.md#choose-your-build) includes dedicated Codex logins and independent review of saved answers. It reports 0.21.2 because it predates the version bump. Run the source examples below from the built checkout.

```bash
git clone https://github.com/remote-controlled-man/skillfit.git
cd skillfit
git switch --detach 62f505ce9282b377efc02e93321f0293cf489fb7
npm ci
npm run build
node dist/cli.js --help
node dist/cli.js bench check benches/code-review
node dist/cli.js bench check benches/debugging
node dist/cli.js eval --help
node dist/cli.js doctor
node dist/cli.js eval skills/skillfit --bench code-review --agent codex --dry-run
node dist/cli.js install --agent codex --dry-run
```

Read a synthetic report without calling a model.

```bash
node dist/cli.js report eval docs/examples/eval-manifest.synthetic.json
```

[First evaluation](docs/guides/first-real-eval.md) · [Report reference](docs/reference/evaluation-reports.md) · [Statistical limits](docs/reference/metrics.md)

</details>

<details>
<summary>Compare AGENTS.md rules or MCP setups</summary>

Build from source and [prepare both configurations](docs/guides/experiment-workflow.md#rules-and-mcp-overlays). This example compares MCP settings. Use `skillfit mcp check` only with a server you trust.

```text
context7-experiment/
├── skillfit-experiment.json
├── baseline/.codex/config.toml
└── treatment/.codex/config.toml
```

| Command | Effect |
| --- | --- |
| `mcp check <spec>` | Starts or connects to the server and lists tools without calling them. |

```bash
node dist/cli.js eval ./context7-experiment --bench ./my-context7-bench --agent codex --trials 5 --dry-run
```

</details>

<details>
<summary>Install selected Codex Skills or move a setup to another machine</summary>

From the built checkout, preview each change before using `--yes`. Selecting upstream Skills needs network access. The last command installs the selected Skills.

```bash
node dist/cli.js setup codex --list
node dist/cli.js setup codex --skill vibe-coding --skill diagnosing-bugs
node dist/cli.js setup codex --skill vibe-coding --skill diagnosing-bugs --yes
```

[Portable bundles](docs/guides/selectable-codex.md#portable-bundles) move settings between machines running the same agent. Inspect the files before sharing. Only allow symlinks under a trusted source directory.

```bash
node dist/cli.js bundle export ./personal-codex --dry-run
node dist/cli.js bundle export ./personal-codex --yes
# transfer the personal-codex directory to the new machine
node ./personal-codex/setup.mjs --dry-run
node ./personal-codex/setup.mjs --yes
node dist/cli.js bundle export ./personal-kimi --agent kimi-code --skill example --mcp docs --dry-run
node dist/cli.js bundle export ./personal-kimi-linked --agent kimi-code --skill example --allow-symlink-root "$HOME/.local/share/my-skills" --dry-run
```

</details>

**Caught a real Skill regression?** [Share a sanitized example](https://github.com/remote-controlled-man/skillfit/issues/165) with the task, what went wrong and how to check it.

---

[Changelog](CHANGELOG.md) · [Issues](https://github.com/remote-controlled-man/skillfit/issues) · [Contributing](https://github.com/remote-controlled-man/skillfit/blob/main/CONTRIBUTING.md) · [Security](https://github.com/remote-controlled-man/skillfit/blob/main/SECURITY.md) · [MIT](LICENSE)
