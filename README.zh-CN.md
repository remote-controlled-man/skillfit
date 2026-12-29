<div align="center">

# <img src="docs/assets/skillfit-mark.svg" alt="" width="36" /> skillfit

**改了个 Skill，这版该不该合？**

skillfit 是一款 Skill A/B 测试工具，支持 Codex CLI、Claude Code 和 Kimi Code。<br>
用新旧版跑同一批任务，逐题对照通过情况、Token 用量和耗时。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](package.json)
[![CI](https://github.com/remote-controlled-man/skillfit/actions/workflows/ci.yml/badge.svg)](https://github.com/remote-controlled-man/skillfit/actions/workflows/ci.yml)
[![Zero runtime deps](https://img.shields.io/badge/runtime%20deps-0-blue)](package.json)
[![GitHub stars](https://img.shields.io/github/stars/remote-controlled-man/skillfit?style=flat)](https://github.com/remote-controlled-man/skillfit/stargazers)

[English](README.md) · [对比新旧版](#用自己的-skill-预览一道题) · [文档](docs/README.md) · [npm](https://www.npmjs.com/package/skillfit)

</div>

## 试跑离线演示

只需 Node.js 22 或更高版本。无需准备 Skill、密钥或登录账号，**模型调用为零**。

```bash
npx skillfit@0.22.0 demo
```

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/assets/skillfit-flow.mobile.zh-CN.svg">
    <img src="docs/assets/skillfit-flow.zh-CN.svg" alt="模拟演示中，新版通过的任务从 2 道增加到 4 道，但原本通过的更新日志任务失败了。" width="100%">
  </picture>
</p>

**为什么保留旧版？** 通过率从 40% 升到了 80%，新版却把代码评审意见写进了给用户看的更新日志。演示显示「自检通过」，说明 skillfit 抓住了这次退步。

<details>
<summary>查看终端输出、完整报告和失败原因</summary>

已安装 skillfit 时，可以直接运行这条命令。

```bash
skillfit demo
```

终端输出节选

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

每次演示都会新建 `runs/demo-…/report.md`。在 **Run evidence** 下找到 `summarize-s1`，查看 `not-a-review` 为什么没过。

[原题](benches/code-review/prompts/summarize-s1.md) · [旧版答案](benches/code-review/controls/summarize-s1.baseline.txt) · [新版答案](benches/code-review/controls/summarize-s1.treatment.txt) · [检查脚本](benches/code-review/verifiers/summarize-s1.mjs)

</details>

## 用自己的 Skill 预览一道题

**只有一份 Skill。** 选一道题，预览不装、安装各跑一次的计划。把路径换成包含 `SKILL.md` 的目录。

```bash
npx skillfit@0.22.0 compare ./my-skill
```

如果全局同名 Skill 可能影响两组，请[换用独立环境](docs/guides/experiment-workflow.md#check-the-profile)。从 0.22.0 起，可用 `skillfit auth login` 登录一次，后续评测复用这份专属 Codex 登录。

**有两个版本。** 把下面的路径换成两个完整的 Skill 目录，**旧版在前，新版在后**。两份 `SKILL.md` 里的 `name` 要相同，目录内容要有差异。

```bash
npx skillfit@0.22.0 compare ./skill-old ./skill-new
```

从菜单选一道题，或加上 [`--bench ./my-bench`](docs/guides/bench-authoring.md) 用自己的题。**`compare` 只预览**，不调用模型、不评分、不写文件。

- **怎样算通过？** 以 `review-r1` 为例，要找出全部三个缺陷，逐项标出应用补丁后的准确行号，并避开两类已知误报。
- **正式跑要调用几次？** 每组一次，最多两次，不加评审模型。Token 和费用没有封顶。
- **环境准备好了吗？** 先解决 `BLOCKED` 提示的问题，另行确认登录。输出的 `eval` 命令仍带 `--dry-run`，可以[核对计划再运行](docs/guides/experiment-workflow.md#plan-before-spending)。

<details>
<summary>直接指定题号或切换助手</summary>

在非交互式终端里，用 `--task` 指定题号。已安装 skillfit 时，可以直接这样预览。

```bash
skillfit compare ./skill-old ./skill-new --task review-r1 --dry-run
```

预览输出节选

```console
Calls        Old 1 + new 1 = 2 agent calls, ceiling 2, judge off
Live runs    Tokens and cost are uncapped.

Task         code-review / review-r1  ·  Review a pricing change against its spec
Pass         Find all 3 seeded defects (error handling, discount boundary, missing tests) with exact post-PR file:line citations. Avoid false positives about loop style, the percentOff calculation, or the roundCents import.
```

默认用 Codex。加 `--agent claude-code` 或 `--agent kimi-code` 可[切换助手](docs/guides/experiment-workflow.md#executor-capabilities)。用 `npx` 时，把输出命令里的 `skillfit` 换成 `npx skillfit@0.22.0`。

</details>

<details>
<summary>把真实修复变成下次能复用的题</summary>

把原始需求存到 `issue.md`，将 `fix_sha` 设为 `./project` 中包含修复和回归测试的提交号。`eval` 后面跟新版，`--baseline-skill` 后面跟旧版。

```bash
npx skillfit@0.22.0 eval ./skill-new --baseline-skill ./skill-old --prepare ./comparison --from-commit "$fix_sha" --source-dir ./project --prompt-file ./issue.md --agent codex --dry-run
```

核对文件和[本地检查](docs/reference/eval-component.md#prepare-a-first-revision-comparison)。把 `--dry-run` 换成 `--yes` 后会新建工作区并执行检查，默认使用 `node --test`。再预览这组对比。

```bash
npx skillfit@0.22.0 eval --request ./comparison/request.json --dry-run
```

只有另行[确认并执行真实评测](docs/guides/experiment-workflow.md#plan-before-spending)，才会调用模型并生成这份对比报告。运行结束后用下面的命令查看。

```bash
npx skillfit@0.22.0 report eval ./comparison/runs/revision-001
```

</details>

## 两版都通过了，还要看什么？

一次真实的 Codex 对比中，两版 `diagnosing-bugs` 都修好了同一个启动问题。新版总输入少了 **21%**，但未缓存输入翻倍，耗时增加 **34%**。新版开销超出预设上限，报告建议**保留旧版**。

<details>
<summary>查看 2026 年 11 月 17 日的对比数据</summary>

| 指标 | 旧版 | 新版 | 变化 |
| --- | ---: | ---: | ---: |
| 任务通过 | 1/1 | 1/1 | 0 个百分点 |
| 总输入 Token | 180,100 | 141,845 | −21.2% |
| 未缓存输入 Token | 11,268 | 22,677 | +101.3% |
| 输出 Token | 3,628 | 4,701 | +29.6% |
| 耗时（秒） | 142.309 | 191.288 | +34.4% |

[报告](docs/reference/evaluation-reports.md#human-comparison-summary)因开销超标给出 `reject`（不采纳）。这次只测了一道题，质量的统计结论仍是 `inconclusive`（证据不足）。

配对 `eval` 默认每题每版跑 **5 次**，8 道题共 80 次，另加可选的评审模型调用。

</details>

对比一次就可能发现问题。要判断[是否值得升级](docs/reference/eval-component.md#adoption-policy)，还需要用独立的任务验证。

## skillfit 还能帮我查什么？

| 想知道什么 | 从哪开始 |
| --- | --- |
| 助手读过我的 Skill 吗？ | `skillfit report` 查看本地使用记录。对比报告里还可以查[读取证据](docs/reference/evaluation-reports.md#skill-read-evidence)。 |
| 它真的执行了评审吗？ | [检查流程是否完成](docs/reference/evaluation-reports.md#workflow-acceptance)，或[复用 OpenCodeReview 记录](docs/guides/bench-authoring.md#draft-a-bench-from-an-ocr-workspace-archive)。 |
| 之前的结果能复验吗？ | 用可信的本地脚本[回放已保存的结果](docs/reference/evaluation-reports.md#portable-replay)，无需再调模型。 |
| 本机配置有问题吗？ | `skillfit doctor` 只读检查配置。另见[安装与迁移](docs/guides/selectable-codex.md)。 |

<details>
<summary>从源码构建，查看示例报告</summary>

这份[固定版本的源码](docs/README.md#choose-your-build)已包含 Codex 专属登录和对已有回答的独立评审。该提交早于版本更新，构建后显示 0.21.2。下面的源码示例均在构建后的仓库根目录运行。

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

读取模拟报告，不调用模型。

```bash
node dist/cli.js report eval docs/examples/eval-manifest.synthetic.json
```

[首次评测](docs/guides/first-real-eval.md) · [报告说明](docs/reference/evaluation-reports.md) · [统计边界](docs/reference/metrics.md)

</details>

<details>
<summary>对比两份 AGENTS.md 规则或 MCP 配置</summary>

先构建源码，再[准备两组项目配置](docs/guides/experiment-workflow.md#rules-and-mcp-overlays)。下例对比两份 MCP 配置。对可信服务，可先用 `skillfit mcp check` 查工具列表。

```text
context7-experiment/
├── skillfit-experiment.json
├── baseline/.codex/config.toml
└── treatment/.codex/config.toml
```

| 命令 | 作用 |
| --- | --- |
| `mcp check <spec>` | 启动或连接服务，列出工具但不调用。 |

```bash
node dist/cli.js eval ./context7-experiment --bench ./my-context7-bench --agent codex --trials 5 --dry-run
```

</details>

<details>
<summary>给 Codex 安装指定 Skill，或把配置迁移到另一台机器</summary>

在构建后的仓库里先预览，确认后再用 `--yes`。选择上游 Skill 需要联网，最后一条命令会实际安装。

```bash
node dist/cli.js setup codex --list
node dist/cli.js setup codex --skill vibe-coding --skill diagnosing-bugs
node dist/cli.js setup codex --skill vibe-coding --skill diagnosing-bugs --yes
```

[配置迁移包](docs/guides/selectable-codex.md#portable-bundles)用于同一种助手的跨机器迁移。分享前检查内容，符号链接只放行可信的源目录。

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

**遇到过 Skill 改完反而出错？** [分享一个脱敏案例](https://github.com/remote-controlled-man/skillfit/issues/165)，说说原任务、出错的地方和判断对错的办法。

---

[更新记录](CHANGELOG.md) · [反馈问题](https://github.com/remote-controlled-man/skillfit/issues) · [参与贡献](https://github.com/remote-controlled-man/skillfit/blob/main/CONTRIBUTING.md) · [安全报告](https://github.com/remote-controlled-man/skillfit/blob/main/SECURITY.md) · [MIT](LICENSE)
