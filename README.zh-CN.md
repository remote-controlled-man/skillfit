<div align="center">

<img src="docs/assets/skillfit-mark.svg" alt="skillfit 图标" width="96" />

# skillfit

**比较 Skill 新旧版，决定这版要不要合。**

skillfit 用新旧两版跑同一批任务，报告任务结果、Token 消耗和耗时的变化。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](package.json)
[![CI](https://github.com/remote-controlled-man/skillfit/actions/workflows/ci.yml/badge.svg)](https://github.com/remote-controlled-man/skillfit/actions/workflows/ci.yml)
[![Zero runtime deps](https://img.shields.io/badge/runtime%20deps-0-blue)](package.json)
[![GitHub stars](https://img.shields.io/github/stars/remote-controlled-man/skillfit?style=flat)](https://github.com/remote-controlled-man/skillfit/stargazers)

[English](README.md) · [简体中文](README.zh-CN.md)

[文档目录](docs/README.md) · [快速开始](#改了个-skill这版该不该合) · [离线演示](#试跑离线演示) · [边界](#边界) · [Bench 指南](benches/README.md) · [评测报告](docs/reference/evaluation-reports.md) · [贡献](#贡献)

</div>

---

## 改了个 Skill，这版该不该合

### `diagnosing-bugs` 的一次真实对比

2026 年 11 月 17 日，Codex 用两版 Skill 各做了一次相同的开发任务，修复一个可复现的 Skillfit 启动问题。两版都通过，报告建议**保留旧版**（`reject`）。新版的总输入下降，但未缓存输入、输出和耗时都超过了允许的增幅。

| 指标 | 旧版 | 新版 | 变化 |
| --- | ---: | ---: | ---: |
| 任务通过 | 1/1 | 1/1 | 0 个百分点 |
| 总输入 Token | 180,100 | 141,845 | −21.2% |
| 未缓存输入 Token | 11,268 | 22,677 | +101.3% |
| 输出 Token | 3,628 | 4,701 | +29.6% |
| 耗时（秒） | 142.309 | 191.288 | +34.4% |

质量的统计判定是 `inconclusive`。这一对结果显示了这次任务的开销差异。要判断质量是否普遍改善，还需要独立验证。[如何读报告](docs/reference/evaluation-reports.md#human-comparison-summary)

### 试跑离线演示

通过率提高了，为什么还建议保留旧版？用 5 组模拟答案试一次。无需准备 Skill、安装 agent CLI 或登录，**模型调用为零**。

准备 Node.js 22 或更高版本，在能保存结果的目录里运行下面的命令。

```bash
npx skillfit@0.19.1 demo
```

如果已经安装了 skillfit 0.19.1，可以直接运行下面的命令。

```bash
skillfit demo
```

如果用的是这份源码，构建后运行 `node dist/cli.js demo`。每次运行都会显示摘要，并新建目录，把带证据链接的[完整报告](docs/reference/evaluation-reports.md#human-comparison-summary)保存到 `runs/demo-…/report.md`。

**抓住预设的回归，自检就算通过。** 模拟新版从 2/5 提升到 4/5，但在 `summarize-s1` 里把代码评审意见写进了面向用户的更新说明，导致原本通过的任务失败。因此示例建议保留旧版。判断自己的 Skill 还要做真实对比。

### 用自己的 Skill 预览一道题

从 skillfit 0.19.0 起，可以按 `demo` 末尾的提示继续。如果刚才用的是 `npx`，把下方命令中的 `skillfit` 换成 `npx skillfit@0.19.1`。如果用的是已构建的源码，换成 `node dist/cli.js`。

把路径换成两个完整的 Skill 目录，**旧版在前**。两份 `SKILL.md` 的 `name` 要相同，两个版本的内容要有差异。预览无需准备修复提交，也不需要登录。

```bash
skillfit compare ./skill-old ./skill-new
```

按编号或 ID 选题。比如评审类 Skill 可选 `review-r1`，回答需要给出文件依据，找齐 3 处预设缺陷，并避开验收脚本检查的误报项。在非交互环境或想跳过菜单时，直接指定题目 ID。

```bash
skillfit compare ./skill-old ./skill-new --task review-r1 --dry-run
```

`compare` **只做预览**，不执行验收脚本、不调用模型，也不创建运行目录。核对两个版本的指纹、题目和通过条件。计划让两版用相同的提示词和文件，**每版调用 agent 一次，总计两次封顶**，关闭模型裁判。一次调用是一个 agent 会话，调用上限不限制令牌数或费用。一对结果可以暴露回归，还不足以建议升级。

如果看到 `BLOCKED`，按提示解决问题后重新预览。默认使用 Codex，也可用 `--agent claude-code` 或 `--agent kimi-code` 选择已安装的其他 CLI。离线无法确认登录状态。环境检查通过后，按输出的 `eval` 命令查看完整预检。

如果代码评审和调试都不合适，用 `--bench ./my-bench` 选择[自己的题库](#自带-bench)，也可以从下面的真实修复开始。

从 0.19.1 起，自带题库的选题菜单会显示提示词摘要。选中后可以看到验收脚本检查什么，以及任务要求的工作流程。提示词中以 `Acceptance criteria` 或 `验收标准` 为标题的内容会单独列出，预检不展示评分参考文件的正文。

### 比较你自己的改动

准备 Node.js 22+、Codex CLI 和两个完整的 Skill 目录。两个版本的内容要有差异，`SKILL.md` 声明的 `name` 须相同。把 `fix_sha` 设为 `./project` 中包含回归测试的真实修复提交，把原始任务请求存入 `./issue.md`。

```bash
npx skillfit@0.19.1 eval ./skill-new --baseline-skill ./skill-old --prepare ./comparison --from-commit "$fix_sha" --source-dir ./project --prompt-file ./issue.md --agent codex --dry-run
```

检查计划，再把 `--dry-run` 换成 `--yes`，创建 `./comparison` 并执行本地检查。默认用 `node --test` 判分，准备阶段不会调用模型。接着预览生成的评测。

```bash
npx skillfit@0.19.1 eval --request ./comparison/request.json --dry-run
```

检查 `plan.evaluation.agentPreflight.status` 和两次任务调用的上限，每版各跑一次。预览如果提醒已全局安装同名 Skill，换到没有全局加载该 Skill 的独立 agent 环境。[准备干净的对比环境](docs/guides/first-real-eval.md#4-prepare-a-real-comparison)

确认这次开销后，把 `--dry-run` 换成 `--plan-sha`，并传入最新预览里的 `plan.sha256`。运行完成后读取报告，查看采用判断、任务结果和开销。

```bash
npx skillfit@0.19.1 report eval ./comparison/runs/revision-001
```

第一对结果可以暴露回归或开销增长。正式判断可采用需要独立验证。[准备评测、设定开销上限与验证](docs/reference/eval-component.md#prepare-a-first-revision-comparison)

## 不调用模型，试跑评测报告

要看[离线演示](#试跑离线演示)的每一步，可以分别运行检查、自检和报告命令。重复这三步时，把最后两条命令中的 `controls-001` 一起换成新名字。

```bash
npx skillfit@0.19.1 bench check code-review
npx skillfit@0.19.1 bench self-test code-review --suite existing-mock-arms --runs-root ./runs --run-group controls-001 --yes
npx skillfit@0.19.1 report eval ./runs/controls-001/existing-mock-arms
```

<p align="center">
  <img src="docs/assets/skillfit-report.svg" alt="两组柱和一枚比较标记，图中没有文字" width="720" />
</p>

`bench check` 用已知正确与已知错误的答案去跑内置 verifier，你可以直接看到 harness 的鉴别力：oracle 通过、空输出失败、mock 基线失败、mock 实验组通过。`bench self-test` 接着在合成对照上驱动完整的配对流水线——grader、精确 McNemar 判定、配对 bootstrap 区间、审计——再由 `report eval` 渲染出来。那份报告带有 **Synthetic harness run** 横幅：它证明流水线可用，不证明任何 Skill 有收益。给 self-test 加上 `--dry-run` 可只打印计划、不写任何文件。

## 边界

这是一次试点：8 个 workflow skill，每个 3 次实验运行，对照冻结的 Codex CLI 基线。样本量低于 8×5 的 indicative 门槛。每一个都多花 **9–27% 的 input token**，而且补丁式 harness 观察不到过程行为。[完整表格](#我们自己的数据)保留这些逐任务数字。

0.15.0 包包含文档中标为**当前源码**的测量功能，其中包括[离线自检协议 1](docs/guides/bench-authoring.md#test-known-controls)和显式选择的 [bench schema 2 / 冻结 measurementScope 1](benches/README.md#claims-and-measurement-scope)。schema 1 保持兼容且未记录声明；声明本身不证明 bench 能测出收益，不支持的 schema 2 目标会在 verifier、oracle 或模型调用前被拒绝。[能力表](docs/guides/experiment-workflow.md#executor-capabilities)说明适配器支持范围；[测量契约](docs/reference/metrics.md#public-model-identity-per-invocation)定义逐调用模型身份和旧数据的未知证据。

配对评测默认**5 次每组**：8 个任务会执行 80 次 agent，尚未包括可选 judge。8×5 是规模/采用下限，不是每项 bench 内精确检验判定的起点，也不保证统计功效。sampling 未固定，目前没有经验证的 MDE 规划器。花费前预览次数并设置 `--max-calls`。参见[有界实验流程](docs/guides/experiment-workflow.md#bound-calls-and-spending)。

## 安装

```bash
npx skillfit@0.19.1 --help
```

需要 Node.js 22+。npm 解析到包后，CLI 帮助在本地运行。[选择构建](docs/README.md#choose-your-build)涵盖 npm 包和源码版本、可用性检查及旧版发布文档。

## 为什么

安装一份配置，并不能说明它是否有助于你的任务。三项已发表的结果说明了直觉与测量能差多远：

- 精选 Skill 在 87 个任务、18 种模型与执行框架组合中，把平均通过率从 **33.9% 提升到 50.5%（+16.6pp）**——但组合层面的收益跨度为 **+4.1pp 到 +25.7pp**，所以这个总量对**你的**配置几乎说明不了什么（[SkillsBench v4](https://arxiv.org/abs/2602.12670v4)）。
- LLM 生成的仓库 context 文件让 agent **明显更贵，却没有变得更好**：成本在 **SWE-bench 上升 20%、CTXbench 上升 23%**（p < 0.001%），而解决率变化为 −0.5% 与 −2%、无显著效应（p = 87% 与 37%），并在 8 个设置中有 5 个出现下降（[Evaluating AGENTS.md v3](https://arxiv.org/abs/2602.11988v3) §4.2）。
- Snyk 在 2026 年 2 月 5 日的研究中发现，扫描的 **3,984 个公开 Skill 中有 36.82% 存在至少一种安全问题**（[ToxicSkills 研究结果](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/)）。

skillfit 提供配对 A/B 实验、确定性 verifier、统计判定和触发率测量。这些研究解释了工具的用途，不能验证 skillfit 本身，也不能预测你的任务会获得多少收益。

<p align="center">
  <img src="docs/assets/skillfit-flow.zh-CN.svg" alt="同一个任务分别使用基线组和实验组配置运行，再比较结果、Token 消耗与不确定性" width="100%" />
</p>

围绕你自己的任务编写 case：固定初始文件、写下任务请求、定义正确结果必须满足的条件。内置 bench 用来教格式；CLI 负责运行你的 case、对比结果和成本、保存证据。参见[case 编写指南](docs/guides/bench-authoring.md)。

## 用自己的 case 评估 Skill

在项目目录执行，指向你真正在用的 Skill——任何含 `SKILL.md` 且带 `name` 与 `description` frontmatter 的目录都可以。把下面的示例存成 `my-skill/SKILL.md`，也就是 `eval` 命令引用的那个路径：

```markdown
---
name: my-skill
description: When to load this skill, in one sentence
---

# My skill

The instructions the agent should follow.
```

然后脚手架一个 case 并预览评测：

```bash
npx skillfit@0.19.1 bench init my-bench --kind command --dry-run
npx skillfit@0.19.1 bench init my-bench --kind command --yes
npx skillfit@0.19.1 bench check ./my-bench --json
npx skillfit@0.19.1 eval ./my-skill --bench ./my-bench --mode installed --agent codex --trials 1 --max-calls 2 --runs-root ./runs --run-group first-eval --json --dry-run
```

测收益前先把教学用 fixture、prompt、verifier 和 oracle 换成真实任务。预览声明两次调用，实际不调用。检查 `plan.evaluation.agentPreflight.status`；离线登录状态仍未知。case 与运行记录分开放。继续阅读[第一次真实评测](docs/guides/first-real-eval.md)。

## 你能得到什么

花费前先选定问题；这些输出支持的结论不同：

| 问题 | 测量 | 边界 |
| --- | --- | --- |
| 任务质量是否变化？ | 配对结果、McNemar verdict 与按任务 bootstrap 区间 | `inconclusive` 不证明无效；小样本可能仍无法分辨 |
| 新版本能否降低成本？ | 预声明效率策略：所有调用的 uncached-input token / 成功任务数 | 需要完整用量、独立验证及无已观察回归；不估算美元，也不证明质量等价 |
| 是否观察到已安装 Skill 触发？ | 单臂 trigger 召回率、误触发率与未知覆盖 | 不能建立配对质量/成本收益或因果结论 |

下面这次历史 trigger 运行，在 Skill 已安装但未被点名时观察触发：

```console
$ node dist/cli.js eval ./skills/code-review --mode trigger --bench code-review --agent kimi-code

TASK        FIRE?  FIRED    UNKNOWN  ERRORS  PASS
review-r1   yes    1/3      0        0       3/3
review-r2   yes    0/3      0        0       3/3
review-r3   yes    0/3      0        0       3/3
explain-x1  no     0/3      0        0       3/3

Trigger recall      : 1/9 (11%) [95% CI 2%–44%]
False-trigger rate  : 0/3 (0%) [95% CI 0%–56%]
Precision           : 1/1 (100%) [95% CI 21%–100%]
F1                  : 0.20 (no CI: a harmonic mean of two proportions has no closed-form binomial interval)
```

9 次相关任务执行只记录到 1 次触发。表中的通过数来自同一已安装组，不是无 Skill 基线；这项单臂观测不能说明加载 Skill 是否改善结果。

<sub>2026-09-22 从源码检出在 Kimi Code 上针对当时的 4 任务 `code-review` bench 抓取。该 bench 之后新增了第 5 个任务；上面四行指标是用那次运行记录的每任务计数重新渲染的——运行是真实的，格式是当前的。</sub>

## 运行源码示例

使用 `node dist/cli.js …` 的示例在仓库根目录运行，可以直接引用 skillfit 自带的 bench、示例 manifest 和 `skills/` 目录。先构建一次：

```bash
git clone https://github.com/remote-controlled-man/skillfit.git
cd skillfit
git switch --detach e039e5ed4a24fd6814ea77538a07df77fa195c50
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

这个固定提交已包含自带题库的预检改进。该提交早于 0.19.1 的版本更新，构建后显示 0.19.0。要在自己的检出上开发，请按 [CONTRIBUTING.md](https://github.com/remote-controlled-man/skillfit/blob/main/CONTRIBUTING.md) 操作。

构建后的检查和预览都在离线运行，`doctor` 只读取配置。适配器覆盖 **Claude Code**、**OpenAI Codex CLI** 与 **Kimi Code**。[当前源码能力表](docs/guides/experiment-workflow.md#executor-capabilities)列出模式、触发记录读取、Token 和缓存限制，以及验证范围。

Schema、测量范围和采用下限集中在[边界](#边界)。

## 创建自己的 case

生成代码修改教学 case，再替换成真实任务的输入：

```bash
node dist/cli.js bench init my-bench --kind command --dry-run
node dist/cli.js bench init my-bench --kind command --yes
node dist/cli.js bench check my-bench
node dist/cli.js bench check my-bench --json
node dist/cli.js eval skills/skillfit --bench my-bench --agent codex --input workspace --trials 1 --max-calls 2 --dry-run
```

用 `bench add --freeze` 记录失败，或用 `--from-commit` 导入修复。[case 编写指南](docs/guides/bench-authoring.md)说明这两条路径、verifier 要求和离线校验。

真实花费前，0.15.0 包或已审查的源码构建可以通过 [bench self-test](docs/guides/bench-authoring.md#test-known-controls) 运行预先声明的正向、有害、零效果和错误 synthetic 对照。它不调用模型，检查的是配对流水线；不能建立模型质量、真实任务的统计功效或采用资格。

列出、查看 case 或预览修改。`--yes` 会备份并应用通过验证的变更；移除注册仍保留 case 文件。重复 `--task` 选择较小的运行范围：

```bash
node dist/cli.js bench list my-bench --json
node dist/cli.js bench show my-bench example-task --json
node dist/cli.js bench edit my-bench example-task --set shouldTrigger=true --json
node dist/cli.js eval skills/skillfit --bench my-bench --agent codex --task example-task --input workspace --trials 1 --max-calls 2 --dry-run
```

参见[case 管理](docs/guides/bench-authoring.md)。真实评测在调用前检查[case 完整性](docs/guides/experiment-workflow.md#plan-before-spending)和[Agent 环境](docs/guides/experiment-workflow.md#executor-capabilities)；预览成功本身不代表环境就绪。

### 评估真实开源任务

CLI 使用 `--input workspace` 直接检查和修改磁盘文件。API 执行器需要默认 snapshot 模式。校准与配对评测保持相同输入模式：

```bash
node dist/cli.js eval <skill-dir> --bench <bench-dir> --agent codex --input workspace --trials 5 --dry-run
node dist/cli.js bench check <bench-dir> --calibrate --agent codex --input workspace --trials 3 --dry-run
```

导入时用 `--prompt-file` 保留 issue 请求，避免修复提交信息泄露答案。参见[真实 OSS 流程](docs/guides/bench-authoring.md)或[固定的 mcp-use 示例](https://github.com/remote-controlled-man/skillfit/blob/17772db9b2f112a1e25d0284a76cf38860f7790b/benches/contrib/oss-mcp-use-utf8/README.md)。

### 用现成的 bench 比较 Skill 修订版本

比较 frontmatter 名称相同、指纹不同的两个完整版本。两组使用相同自然任务请求；修订效果与安装收益分开解释：

```bash
node dist/cli.js eval ./skill-new --baseline-skill ./skill-old --mode installed --bench ./my-bench --agent codex --trials 5 --dry-run
```

参见[修订比较与完整 Skill 交付](docs/guides/experiment-workflow.md#plan-before-spending)。

### Agent 评估组件

Agent 调用方可以预览版本 1 JSON 请求，再确认固定的计划执行：

```bash
node dist/cli.js eval --request ./request.json --dry-run
node dist/cli.js eval --request ./request.json --plan-sha <plan.sha256>
node dist/cli.js report eval ./runs/revision-validation-001 --json --replay
```

[组件契约](docs/reference/eval-component.md)定义质量与效率策略；`accept`、`reject`、`inconclusive` 与统计 verdict 分开。采纳需要完整的独立验证，工具不自动升级。

[实验计划](docs/guides/experiment-workflow.md#plan-before-spending)说明任务选择、组序和计划确认。`spendingBudget` / `--spending-budget` 可选，提供时**五个字段全部必填**；支持的计数、未知用量与在途超线见[花费边界](docs/guides/experiment-workflow.md#bound-calls-and-spending)。校准测基线难度，trigger 测发现能力，两者都不能证明配对收益。

### 测试规则与 MCP 配置

在 `skillfit-experiment.json` 旁准备基线组和实验组项目覆盖层。第一条命令预览，第二条会真实调用 agent；执行前先检查计划并确定调用预算：

```text
context7-experiment/
├── skillfit-experiment.json
├── baseline/.codex/config.toml
└── treatment/.codex/config.toml
```

```bash
node dist/cli.js eval ./context7-experiment --bench ./my-context7-bench --agent codex --trials 5 --dry-run
node dist/cli.js eval ./context7-experiment --bench ./my-context7-bench --agent codex --trials 5
```

先用 `skillfit mcp check` 做服务发现与工具目录检查，不调用工具。再按[规则与 MCP 流程](docs/guides/experiment-workflow.md#rules-and-mcp-overlays)测任务结果。Codex MCP 试验用单次运行的信任覆盖加载临时项目配置，不修改用户配置。

验证 OpenCodeReview（OCR）时，可以[把已有记录变成用例并离线回放](docs/guides/bench-authoring.md#draft-a-bench-from-an-ocr-workspace-archive)。从 `0.17.0` 起，还可以[用同一用例对比两份项目 `AGENTS.md`](docs/guides/experiment-workflow.md#compare-project-rules-with-an-imported-ocr-bench)，或者[查看 Skill 读取为何判为未知](docs/reference/evaluation-reports.md#skill-read-evidence)。

## 分享实验结果

先查看已有的合成报告，再换成自己运行打印的 manifest 或目录：

```bash
node dist/cli.js report eval docs/examples/eval-manifest.synthetic.json
```

Markdown 和 JSON 都能读取 paired、calibration、trigger 记录，包括不完整运行。生成报告不等于可以采纳。[报告参考](docs/reference/evaluation-reports.md)说明结果分享、报告状态和成本覆盖。

把 sealed 运行导出到全新可迁移目录。先预览，`--yes` 才写入：

```bash
node dist/cli.js report eval ./runs/my-run --export ./exports/my-run --json
node dist/cli.js report eval ./runs/my-run --export ./exports/my-run --yes --json
node ./exports/my-run/reproduce.mjs --verify-only
node ./exports/my-run/reproduce.mjs
```

[可迁移回放](docs/reference/evaluation-reports.md)验证保存的观察并执行可信本地 verifier，不调用模型。[固定输入](docs/guides/experiment-workflow.md#read-share-and-reproduce)保留原 case 与目标。[中断处理](docs/guides/experiment-workflow.md#read-share-and-reproduce)保留可用花费，未知用量仍为未知。

当前源码把任务输入放在 benches，把生成的观测放在显式运行目录。报告、导出和回放使用这些运行记录；旧研究文件留在固定 Git 提交中，不再作为发布前提。

## 命令一览

| 命令 | 干什么 | 写文件？ |
|---|---|---|
| `demo` | 离线试跑模拟对比 | 在 `./runs` 下新建目录，保存报告和证据 |
| `compare` | 用两个 Skill 版本预览一道题 | 只读，零模型调用 |
| `doctor` | 检查 agent 配置、无效 Skill、冲突和受支持的 MCP 声明 | 只读；`--strict` 只改变退出状态 |
| `report` | 汇总观察到的 Skill 使用情况，或读取已保存评测结果 | 只有 `report eval --export --yes` 写入全新回放目录 |
| `eval <target>` | 比较 Skill、规则或 MCP 覆盖层；trigger 模式观察 Skill 触发 | 保存运行记录；真实评测调用 agent/模型 |
| `mcp check <spec>` | 检查显式 probe spec 或[从 Agent 配置选择的 MCP 服务](docs/guides/experiment-workflow.md#inspect-an-mcp-server)，不调用工具 | 不写配置；会启动或连接服务 |
| `mcp apply` | [创建、更新或移除一个托管 JSON MCP 条目](docs/guides/experiment-workflow.md#apply-a-scoped-json-mcp-entry)，支持预览、备份与回滚 | 确认后写入；不启动服务或调用模型 |
| `bench` | 创建、查看、修改和校验任务；当前源码另有离线 `self-test` | 修改需要确认；校准/起草调用 agent 并保存输出；普通检查执行本地 verifier |
| `install` | 应用 profile，包含冲突检查、备份、写后验证和失败回滚 | 确认后写入；`--dry-run` 预览，加 `--strict` 让冲突失败 |
| `uninstall` | 卸载选定的托管 Skill 或 AGENTS.md 规则，检查漂移并保留恢复副本 | 确认后写入；`--dry-run` 不写文件 |
| `setup codex` | 选择固定版本 Skill 与全局触发指引，默认预览 | 仅 `--yes` 安装；选择源需要网络 |
| `bundle` | 导出 Codex/Kimi 规则、所选 Skill 与安全的 JSON MCP 声明，迁移到另一台机器 | 确认后写入；生成的安装器也先预览；不连接服务或调用模型 |

参数见 `node dist/cli.js <command> --help`，配置选项见[配置指南](docs/guides/selectable-codex.md)。未观察到 Skill 使用不等于无用。离线检查和回放仍会执行可信的本地 bench 代码。安装保留首份 `<file>.skillfit-bak`；回滚处理写入或验证失败，进程突然终止仍可能留下部分安装。

### 自带 bench

bench 包含 `bench.json`、fixtures 和确定性 verifier。参见[Bench 编写指南](docs/guides/bench-authoring.md)与[格式参考](benches/README.md)；内置 case 用于教格式，不是模型质量证明。

## 我们自己的数据

我们用 skillfit 的 harness 测了公开目录里的 8 个流行工作流 skill——4 个来自 `mattpocock/skills`，4 个来自 `addyosmani/agent-skills`，各自固定在 [codex-upstream-sources.json](profiles/codex-upstream-sources.json) 所记录的 commit——共 24 组 baseline/treatment 配对，Codex CLI，2026-07 冻结基线。其中 1 个在 3 次 treatment 中有 2 次出现回归测试资产信号；每个 skill 只有 3 次实验运行，低于 8×5 的 indicative 门槛，这次试点没有显示可靠的任务质量增益。这些实验不能验证当前的 67 个 Skill 目录，也不能验证原来的 13 个整套配置。报告标成 indicative 的运行也不是安装建议：

| Skill | 质量差值 | 输入 token | 结论 |
|---|---:|---:|---|
| `diagnosing-bugs` | 回归测试资产 +66.7pp（2/3 次）；任务质量不变 | +11.7% | 有限的历史产物信号 |
| `code-review` | +3.3pp（不稳定） | +9.1% | 证据不足 |
| `tdd` | 0.00pp | +9.2% | 无可测增益 |
| `doubt-driven-development` | 0.00pp | +20.7% | 无可测增益 |
| `security-and-hardening` | 0.00pp | +27.4% | 无可测增益，成本最高 |
| 其余 3 个 | 0.00pp | +14.7~17.0% | 无可测增益 |

这些是所记录任务上的结果，不是对所有工作流声称的检验。**harness 索取的是补丁，而不是给 agent 一个可写工作区，因此红-绿-重构这类过程行为不可观测——而 `tdd`、`diagnosing-bugs` 和 `code-review` 正是过程型 skill。**所以质量这一列是带已知缺口的零结果，不是反驳；成本这一列不依赖过程观测。回归测试产物不能证明过程顺序，0.00pp 也不能排除未测量的过程效应。基线饱和（8 个基线中有 6 个本来就是 100%）限制已观察到的质量提升空间，但完整成本且无已观察回归时，不会自动排除该任务的效率比较价值。

参见[原始研究记录](https://github.com/remote-controlled-man/skillfit/blob/5696bfa32cf28a5fc11d8d5da237f5d070a3cf17/evidence/README.md)与[已归档调试研究](https://github.com/remote-controlled-man/skillfit/blob/3a3ff415ccef1a3a45d1e2d2cc00d903ab7db850/docs/skill-evaluation-evidence.md)，了解各日期报告的范围和可用记录。这些作者运行记录不能建立第三方独立真实复现；离线 replay 验证的是已保存观测。

## 先看已经装上的

`report` 和 `doctor` 只读这台机器，不调用模型。

```bash
npx skillfit@0.19.1 report
npx skillfit@0.19.1 doctor
npx skillfit@0.19.1 doctor --json
npx skillfit@0.19.1 doctor --strict
```

JSON 输出是 `skillfit.doctor-report` [v1 文档](docs/schemas/doctor-report.schema.json)，包含 Agent 检测、Rules/Skills/MCP 检查及一致的汇总计数。默认情况下发现异常仍是建议信息并退出 0；`--strict` 在存在 FAIL 时显式退出 1，未知 Agent 仍退出 2。所有 doctor 模式都保持只读：不调用模型、不连接 MCP，也不修改配置。

```console
$ npx skillfit@0.19.1 report --agent codex

codex — 280 session(s), 280 transcript(s)
  skill                          FIRES  SESSIONS  LAST SEEN
  prflow                         85     19        2026-11-04
  code-review                    76     37        2026-11-04
  open-code-review-delegate      76     37        2026-11-04
  ponytail                       71     26        2026-11-04
  tdd                            57     25        2026-11-04
  diagnosing-bugs                31     19        2026-11-04
  codebase-design                21     8         2026-11-04
  awesome-design-doc             11     4         2026-11-04
  improve-codebase-architecture  6      5         2026-11-04
  vibe-coding                    6      4         2026-11-03
  to-spec                        5      2         2026-11-04
  ponytail-debt                  1      1         2026-10-29
  domain-modeling                0      0         —
  grill-with-docs                0      0         —
  grilling                       0      0         —
  setup-matt-pocock-skills       0      0         —
  to-tickets                     0      0         —
  installed: 17, observed firing: 12, no observed fire: 5
  no observed fire in retained history: domain-modeling, grill-with-docs, grilling, setup-matt-pocock-skills, to-tickets

Overall: 17 installed skill(s), 12 observed firing, 5 with no observed fire in retained history.
```

摘自 2026-11-04 的一份 Codex 历史。五个已安装 Skill 没有触发记录，这只是优先处理的信号，安装日期并不知道。`prflow` 是项目里的 Skill。Codex 会话记下了项目目录，所以它算作已安装。省略的目录体积那一行只统计用户目录。报告会区分原生 Skill 事件与 Codex 对已注册 `SKILL.md` 的读取命令。缺失历史代表未测量，不是零使用。评估建议先使用 `--dry-run`；触发观察不是任务质量结果，使用情况也不会自动卸载或升级 Skill。

## 可选择的 Codex 配置

先查看 67 个可安装源，再选择与任务相关的 Skill。`--starter` 选择尚未作为集合评测的 13 个 Skill，`--all` 选择全部 67 个。源哈希验证安装完整性，不代表收益。选择上游源需要网络，只有 `--yes` 安装：

```bash
node dist/cli.js setup codex --list
node dist/cli.js setup codex --skill vibe-coding --skill diagnosing-bugs
node dist/cli.js setup codex --skill vibe-coding --skill diagnosing-bugs --yes
```

[可选择配置指南](docs/guides/selectable-codex.md)说明来源、退役条目和证据限制。

### 可迁移的个人配置

默认导出至少在两次 Codex 会话中观察到的用户级 Skill 和当前全局指引；使用 `--agent kimi-code` 可改为迁移 Kimi Code 配置：

```bash
node dist/cli.js bundle export ./personal-codex --dry-run
node dist/cli.js bundle export ./personal-codex --yes
# transfer the personal-codex directory to the new machine
node ./personal-codex/setup.mjs --dry-run
node ./personal-codex/setup.mjs --yes
node dist/cli.js bundle export ./personal-kimi --agent kimi-code --skill example --mcp docs --dry-run
node dist/cli.js bundle export ./personal-kimi-linked --agent kimi-code --skill example --allow-symlink-root "$HOME/.local/share/my-skills" --dry-run
```

重复 `--mcp` 可选择不含凭据或本机路径的 JSON 声明；原生 Codex TOML 仍不支持。symlink Skill 默认仍拒绝。只对你批准的精确源目录重复使用 `--allow-symlink-root`；链接必须同时位于所选 Skill 和批准的根目录内，导出结果是普通文件而不是链接。这是同一 Agent 的跨机器迁移，不是 Agent 格式互转。完整 65 个 Skill 的上游目录可使用 `--upstream-lock`；其他选项参见[迁移配置](docs/guides/selectable-codex.md)和[源审计](https://github.com/remote-controlled-man/skillfit/blob/3a3ff415ccef1a3a45d1e2d2cc00d903ab7db850/docs/codex-upstream-audit.md)。

## 设计原则

- **使用原生配置。** 按各 agent 支持的规则与 Skill 路径写入，包括适用时的 `AGENTS.md`、`SKILL.md` 和 `.agents/skills/`；差异由 agent matrix 统一管理。
- **deny by default。** 只装 profile 显式声明的内容，按内容哈希锁定。
- **dry-run 优先。** 配置变更先预览再应用，替换已有配置时保留备份并验证。新建 bench、run、bundle 通过冲突检查保护已有输出。
- **诚实的数字。** 新的效果投稿需要固定版本且可分享的 manifest；部分旧报告没有可下载的原始 manifest。判定语义冻结在 [docs/reference/metrics.md](docs/reference/metrics.md)：显著性来自不一致对的 McNemar 精确检验，差值带配对 bootstrap 置信区间；低于 8 个任务 × 每组 5 次的运行标为 *indicative*，即使它在该 bench 内达到统计显著。

### 免责声明

与 Anthropic、OpenAI、Moonshot AI 或任何 agent 厂商无关联。评测结果依赖模型版本、harness 和任务——把它们当带日期的证据，不是永恒的真理。

## Roadmap

**下一步：** 在本项目不拥有的任务上做真实环境验证，并增加更多 Agent CLI 适配器。目前没有经过验证的最小可检测效应规划器，因此调用预算是用户自己的决定。

**尚未测量：** 67 个 Skill 的目录和 13 个 Skill 的入门集都未作为集合评测；内置 bench 用来教格式，不用来确立模型质量。适配器与 trigger 的验证边界见[能力表](docs/guides/experiment-workflow.md#executor-capabilities)。

已发布的行为和日期以[更新记录](CHANGELOG.md)为准，发布由[发布流程](docs/maintainers/releases.md)负责。

## 获取帮助

先查阅与你所用构建对应的[文档](docs/README.md)。遇到问题时，[搜索已有 issue 或新建一个](https://github.com/remote-controlled-man/skillfit/issues)，附上命令、预期与实际行为、skillfit 和 Node 版本、操作系统及相关 agent 版本。分享产物前检查私密内容。安全问题按 [SECURITY.md](https://github.com/remote-controlled-man/skillfit/blob/main/SECURITY.md) 报告。

## 贡献

按 [CONTRIBUTING.md](https://github.com/remote-controlled-man/skillfit/blob/main/CONTRIBUTING.md) 贡献真实工作 case、可复现证据和矩阵修正。[安全报告](https://github.com/remote-controlled-man/skillfit/blob/main/SECURITY.md)有独立渠道。

开发接手时，阅读[架构与维护](docs/maintainers/architecture.md)。公开任务见 [GitHub Issues](https://github.com/remote-controlled-man/skillfit/issues)。

## License

[MIT](LICENSE)
