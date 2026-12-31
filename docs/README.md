# skillfit documentation

## Compare two versions of a Skill

| Start with | Next step | Model calls |
| --- | --- | --- |
| No Skill yet | [Run the simulated demo](../README.md#try-the-offline-demo) and inspect the failed check | None |
| One Skill directory | [Preview a task without and with the Skill](guides/experiment-workflow.md#preview-one-skill) | None |
| Two versions of the same `SKILL.md` | [Preview one task](../README.md#preview-one-task-with-your-skill) with `compare` | None |
| A bug fix with a regression test | [Create a reusable comparison](reference/eval-component.md#prepare-a-first-revision-comparison) with `eval --prepare` | None during preparation |
| A task and a budget | [Review the plan](guides/experiment-workflow.md#plan-before-spending) and decide whether to run it | Only when you execute the evaluation |
| Completed answers and a rubric | [Preview an independent review](reference/evaluation-reports.md#independent-review-of-saved-answers) or [inspect disagreements](reference/evaluation-reports.md#where-do-the-grader-and-judge-disagree) | Only when you execute the judge |
| A saved report | [Find regressions and costs](reference/evaluation-reports.md#human-comparison-summary) and [check the adoption criteria](reference/eval-component.md#adoption-policy) | None |

## Guides and reference

| Reader goal | Start here |
| --- | --- |
| Learn the complete workflow without model spending | [First evaluation](guides/first-real-eval.md) |
| Prepare and validate your own cases | [Bench authoring](guides/bench-authoring.md) |
| Compare project rules or MCP settings | [Configuration experiments](guides/experiment-workflow.md#rules-and-mcp-overlays) |
| Check whether the agent completed a required step | [Workflow acceptance](reference/evaluation-reports.md#workflow-acceptance) |
| Reuse a saved OCR run | [Import and replay the case](guides/bench-authoring.md#draft-a-bench-from-an-ocr-workspace-archive) or [compare project rules](guides/experiment-workflow.md#compare-project-rules-with-an-imported-ocr-bench) |
| Plan/run an experiment, handle stops and retain/clean outputs | [Evaluation workflow](guides/experiment-workflow.md) |
| Select Skills or move a Codex/Kimi configuration | [Agent configuration](guides/selectable-codex.md) |
| Integrate JSON requests/results | [Component contract](reference/eval-component.md) |
| Look up result fields, costs or replay formats | [Report reference](reference/evaluation-reports.md) |
| Find why a Skill read is unknown | [Skill-read evidence](reference/evaluation-reports.md#skill-read-evidence) |
| Understand statistical verdicts and adoption limits | [Metrics protocol](reference/metrics.md) |
| Change the code or understand module owners | [Architecture](maintainers/architecture.md) |
| Prepare a software publication | [Release procedure](maintainers/releases.md) |

## Choose your build

Use Node.js 22 or later. The examples here target [skillfit 0.24.0 on npm](https://www.npmjs.com/package/skillfit).
Run `npx skillfit@0.24.0 --help` to see the commands available in that package.

Source guides use `npm run build` and `node dist/cli.js`. The standalone driver and
the README source example pin the same [reviewed snapshot](https://github.com/remote-controlled-man/skillfit/tree/d0a4ba26759b32f83288b20e5bb8efa4eb643df2).
The snapshot reports 0.23.0 and includes the [tiered review workflow](reference/evaluation-reports.md#which-pairs-need-a-second-opinion) added before the 0.24.0 release.

For an older release, use its matching documentation, such as the
[0.13.1 guide](https://github.com/remote-controlled-man/skillfit/tree/4eaefde80f7e8a6b1e01939d3bd8a8b6418b75d6/docs)
and [publication record](https://github.com/remote-controlled-man/skillfit/blob/3a3ff415ccef1a3a45d1e2d2cc00d903ab7db850/docs/releases/0.13.1.md).

## Project resources

[Bench format](../benches/README.md) · [JSON schemas](schemas/) · [Examples](examples/) · [GitHub Issues](https://github.com/remote-controlled-man/skillfit/issues)

Retired pages, research files and earlier layouts stay in Git history:
[documentation snapshot](https://github.com/remote-controlled-man/skillfit/tree/5696bfa32cf28a5fc11d8d5da237f5d070a3cf17/docs),
[research files](https://github.com/remote-controlled-man/skillfit/tree/5696bfa32cf28a5fc11d8d5da237f5d070a3cf17/evidence),
[pre-task-local Bench inputs](https://github.com/remote-controlled-man/skillfit/tree/8d8ff24c7adddb0cc1e7f3653a56baddeefef363/benches).
Current builds ship no archive catalog or restore tool; saved runs use their own
sealed inputs.
