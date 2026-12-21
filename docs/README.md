# Documentation

## Choose your build

These pages target **0.19.0** and the reviewed source. Source guides use
Node >=22, `npm run build` and `node dist/cli.js`. The pinned
`npx skillfit@0.19.0` commands name the version these pages describe; the registry
is the source of truth for what is currently published. Superseded releases keep
their own documentation: see the
[0.13.1 documentation](https://github.com/remote-controlled-man/skillfit/tree/4eaefde80f7e8a6b1e01939d3bd8a8b6418b75d6/docs)
and its [publication record](https://github.com/remote-controlled-man/skillfit/blob/3a3ff415ccef1a3a45d1e2d2cc00d903ab7db850/docs/releases/0.13.1.md).
The standalone driver and pinned README source example use the
[reviewed source snapshot](https://github.com/remote-controlled-man/skillfit/tree/f1d566a0e1acc85dcde1fed581525a01512c8449),
which includes the one-task comparison preview.
The snapshot builds as 0.18.0 and contains the features targeted for 0.19.0.
Use this source snapshot to try the features while checking package availability
on npm.

## Find your task

| Reader goal | Start here |
| --- | --- |
| See a simulated regression and open its evidence | [Offline demo](../README.md#try-the-offline-demo) |
| Preview one task with two versions of your Skill | [Compare revisions](../README.md#preview-one-task-with-your-skill) |
| Learn the complete workflow without model spending | [First evaluation](guides/first-real-eval.md) |
| Prepare and validate your own cases | [Bench authoring](guides/bench-authoring.md) |
| Reuse a saved OCR run | [Import and replay the case](guides/bench-authoring.md#draft-a-bench-from-an-ocr-workspace-archive) or [compare project rules](guides/experiment-workflow.md#compare-project-rules-with-an-imported-ocr-bench) |
| Plan/run an experiment, handle stops and retain/clean outputs | [Evaluation workflow](guides/experiment-workflow.md) |
| Select Skills or move a Codex/Kimi configuration | [Agent configuration](guides/selectable-codex.md) |
| Integrate JSON requests/results | [Component contract](reference/eval-component.md) |
| Look up result fields, costs or replay formats | [Report reference](reference/evaluation-reports.md) |
| Find why a Skill read is unknown | [Skill-read evidence](reference/evaluation-reports.md#skill-read-evidence) |
| Understand statistical verdicts and adoption limits | [Metrics protocol](reference/metrics.md) |
| Change the code or understand module owners | [Architecture](maintainers/architecture.md) |
| Prepare a software publication | [Release procedure](maintainers/releases.md) |

CLI `--help` owns flags; [Bench format](../benches/README.md) owns task files and
claims. JSON schemas, executable examples and SVG assets remain under `schemas/`,
`examples/` and `assets/`. See [GitHub Issues](https://github.com/remote-controlled-man/skillfit/issues)
for public work.

Retired pages, research files and earlier layouts stay in Git history:
[documentation snapshot](https://github.com/remote-controlled-man/skillfit/tree/5696bfa32cf28a5fc11d8d5da237f5d070a3cf17/docs),
[research files](https://github.com/remote-controlled-man/skillfit/tree/5696bfa32cf28a5fc11d8d5da237f5d070a3cf17/evidence),
[pre-task-local Bench inputs](https://github.com/remote-controlled-man/skillfit/tree/8d8ff24c7adddb0cc1e7f3653a56baddeefef363/benches).
Current builds ship no archive catalog or restore tool; saved runs use their own
sealed inputs.
