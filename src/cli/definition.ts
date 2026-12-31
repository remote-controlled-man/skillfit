import { resolve } from "node:path";
import { VERSION } from "../shared/version.js";
import { DEFAULT_EVAL_TRIALS } from "./eval.js";

// Help and parseArgs declarations share this CLI-owned source.
export const CLI_COMMAND =
  process.argv[1] === resolve("dist/cli.js") ? "node dist/cli.js" : "skillfit";
const TITLE = `skillfit ${VERSION} — evidence-driven configuration for AI coding agents`;
const option = (text: string) => text;
const agent = option(
  "  --agent <id>        Target/source agent: claude-code | codex | kimi-code (default: detected; bundle and compare: codex)",
);
const judgeAgent = option(
  "  --judge-agent <id>  Drive a paired eval's blind judge (prefer a different family than --agent)",
);
const mode = option(
  "  --mode <mode>       Eval mode: inject (default) | installed (paired complete Skill) | trigger (single arm)",
);
const goal = option(
  "  --goal <goal>       Installed Skill pairs: auto (natural activation, default) | explicit (requested use) | workflow (shared rules and Skills)",
);
const baselineSkill = option(
  "  --baseline-skill <path>  With --mode installed, compare a previous Skill version against the target",
);
const request = option(
  "  --request <path>    Version 1 Skill revision request (JSON output; excludes positional eval options)",
);
const prepare = option(
  "  --prepare <dir>    Prepare a fresh revision workspace; requires --baseline-skill, --from-commit, --source-dir, --prompt-file and --agent (no model calls)",
);
const planSha = option(
  "  --plan-sha <hash>   Confirm an eval/calibration/self-test dry-run plan (also needs --run-group)",
);
const json = option(
  "  --json             Machine output for doctor, bench check/self-test/list/show/edit/remove, report, compare, eval and calibration",
);
const spendingBudget = option(
  "  --spending-budget <file>  Eval/calibration/drafting: input, cachedInput, uncachedInput, output, durationSeconds stop lines",
);
const executorTimeout = option(
  "  --executor-timeout-seconds <n|none>  Eval/calibration/drafting: executor deadline (integer 1–3600; none requires Token-only budget)",
);
const pairOrder = option(
  "  --pair-order <order>  Paired eval: baseline-first (default) | balanced",
);
const runsRoot = option(
  "  --runs-root <dir>   Eval/calibration/drafting/self-test output parent (default: ./runs)",
);
const runGroup = option(
  "  --run-group <name>  Fresh record group; reuse its name when confirming an eval preview",
);
const policy = option(
  "  --policy <path>    With paired report eval, assess against a policy (post-hoc changes cannot authorize adoption)",
);
const records = option(
  "  --records <dir>    With paired report eval, use native evidence from this run directory",
);
const replay = option(
  "  --replay           With report eval, audit receipts and regrade cloned deliveries; never call a model",
);
const exportDir = option(
  "  --export <dir>     With report eval, plan a portable package; --yes writes a fresh destination",
);
const inputRoot = option(
  "  --input-root <label=path>  With --export, recover pinned inputs from a matching copy (repeatable)",
);
const competeInstalled = option(
  "  --compete-installed With --mode trigger, copy other user-level Skills into each trial so recall is not an upper bound",
);
const input = option(
  "  --input <mode>      Paired eval or baseline calibration: snapshot (default) | workspace (CLI only)",
);
const bench = option(
  "  --bench <path>      Bench directory for compare or eval (default: bundled benches)",
);
const task = option(
  "  --task <id>        Select one case for compare or repeat for eval/calibration (manifest order); requests use taskIds",
);
const trials = option(
  `  --trials <n>        Repetitions per condition for eval (integer 1–20; default: ${DEFAULT_EVAL_TRIALS})`,
);
const maxCalls = option(
  "  --max-calls <n>     Call ceiling for eval / bench check --calibrate / bench add --decompose\n                     Also controls baseline calibration repetitions",
);
const profile = option('  --profile <name>    Profile for install (default: "recommended")');
const profilePath = option(
  "  --profile-path <dir>  Install a portable profile from a local directory",
);
const skill = option(
  "  --skill <name>     With uninstall, select a managed Skill (repeatable)\n                     With bundle export/setup codex, include or select a Skill (repeatable)",
);
const server = option(
  "  --server <name>    With mcp check, select a named server from the Agent configuration",
);
const from = option(
  "  --from <path>      With mcp apply, read a validated probe spec without starting the server",
);
const remove = option("  --remove           With mcp apply, remove the selected managed MCP entry");
const all = option(
  "  --all              With setup codex, select all catalog Skills (not an efficacy recommendation)",
);
const starter = option(
  "  --starter          With setup codex, select the legacy 13-Skill set (not evaluated as a set)",
);
const list = option("  --list             With setup codex, list choices without downloading");
const noRules = option("  --no-rules         With setup codex, skip the global AGENTS.md block");
const rules = option(
  "  --rules            With uninstall, remove the managed AGENTS.md rules block",
);
const allowSymlinkRoot = option(
  "  --allow-symlink-root <dir>  With bundle export, approve a specific Skill symlink source root (repeatable)",
);
const mcpExport = option(
  "  --mcp <name>       With bundle export, include a credential-free JSON MCP declaration (repeatable)",
);
const minSessions = option(
  "  --min-sessions <n>  With bundle export, default selection needs this many sessions (default: 2)",
);
const upstreamLock = option(
  "  --upstream-lock <path>  With bundle export, fetch listed GitHub Skills at pinned commits during setup",
);
const project = option(
  "  --project           With install/uninstall/mcp selection, use current-project instead of user-level config",
);
const dryRun = option("  --dry-run           Print the plan without writing anything");
const strict = option(
  "  --strict            With doctor, exit 1 on FAIL findings; with install --dry-run, fail on conflicts",
);
const yes = option("  --yes               Non-interactive mode (CI-friendly)");
const help = option("  --help, -h          Show help");
const versionFlag = option("  --version, -v       Show version");
const common = [help, versionFlag].join("\n");
const auth = `  skillfit auth login [--profile-path <dir>] [--dry-run | --yes]  Enable a dedicated Codex evaluation login
  skillfit auth status [--profile-path <dir>]  Check local login status without calling a model`;
const demo =
  "  skillfit demo                             Try a comparison with simulated answers (0 model calls)";
const judgeReport =
  "  skillfit report judge <run-dir> <rubric.json> <first-dir> --tiered [--second-judge <dir>] [--json]  Inspect disputed pairs offline\n" +
  "  skillfit report judge --rounds <rounds.json> [--json]  Explain repeated comparisons and prioritize review offline\n" +
  "  skillfit report judge <run-dir> <rubric.json> <judge-dir> [--json]  Compare saved grades and both judge orders offline\n" +
  "  skillfit report review <run-dir> <rubric.json> <index.json> <notes.md> [--json]  Audit transcribed blind reviews offline";
const savedJudge =
  "  skillfit judge <run-dir> <rubric.json>     Review sealed answer pairs with a separate advisory judge";
const compare = `  skillfit compare <skill>                   Preview one task without and with a Skill (0 model calls)
  skillfit compare <old-skill> <new-skill>  Preview one task with two versions of a Skill (0 model calls)`;

function page(usage: string, options: string, extra = ""): string {
  const body = [options, common].filter((part) => part !== "").join("\n");
  return `${TITLE}\n\nUsage:\n${usage}\n\nOptions:\n${body}${extra}`;
}

export const USAGE = `${TITLE}

Usage:
${demo}
${compare}
${savedJudge}
${judgeReport}
${auth}
  skillfit doctor [--agent <id>] [--json] [--strict]  Inspect current agent configuration health
  skillfit report [--agent <id>] [--json]   Skill usage receipts from local session history (read-only)
  skillfit eval <target-path> [options]     A/B-test a Skill, rules, or MCP setup against a bench
  skillfit mcp check <spec.json>            Handshake with a stdio or Streamable HTTP MCP server and audit its tool catalog
  skillfit mcp check --agent <id> --server <name> [--project] [--dry-run]  Select a server from existing Agent configuration
  skillfit mcp apply --agent <id> --server <name> (--from <probe.json> | --remove) [--project] [--dry-run] [--yes]  Apply one managed JSON MCP entry without contacting it
  skillfit bench <subcommand> [options]     Scaffold, inspect, edit and validate tasks
  skillfit install [options]                Inspect or apply a managed configuration profile
  skillfit uninstall [options]              Remove selected managed Skills or AGENTS.md rules
  skillfit setup codex [options]            Select verified upstream Skills and global Codex guidance
  skillfit bundle export <dir> [options]    Export Codex/Kimi rules, Skills and safe MCP declarations

Run skillfit <command> --help for that command's options.
${common}

Docs: https://github.com/remote-controlled-man/skillfit
`;

const COMMAND_HELP: Record<string, string> = {
  judge: page(
    savedJudge + "\n" + judgeReport,
    [
      "  --review-from <dir> Preview Sonnet for disputed Grok pairs only, with a separate call ceiling",
      "  --supplement <dir>  Audit two original orders for one unstarted pair in a stopped screen",
      "  --judge-agent <id>  Explicit single judge: cursor | claude-code | codex | kimi-code",
      "  --judge-model <id>  Required for cursor only. Pick a fixed ID from cursor-agent models.",
      runsRoot,
      runGroup,
      maxCalls,
      dryRun,
      planSha,
      json,
    ].join("\n"),
    "\n\nDefault: Cursor grok-4.7-medium, two anonymous orders per pair. Review manually or opt into claude-sonnet-5-6-high with --review-from. Each stage needs --run-group, --max-calls and its own --dry-run before --plan-sha. No primary reruns or adoption changes.",
  ),
  auth: page(
    auth,
    [
      dryRun,
      "  --yes               Confirm profile selection. Codex may still require browser sign-in.",
    ].join("\n"),
    "\n\nLogin uses a private Codex profile under ~/.skillfit/eval. Pass --profile-path to reuse an existing signed-in evaluation directory in place. No credentials are copied. Preview with --dry-run. Status never starts login.",
  ),
  demo: page(
    demo,
    "",
    "\n\nRun the bundled code-review checks offline. Each run saves report.md and its evidence in a fresh directory under ./runs. No agent or login needed.",
  ),
  compare: page(
    compare,
    [goal, bench, task, agent, dryRun, json].join("\n"),
    `

Pass a directory containing SKILL.md. Only the second group gets the Skill.
For two versions, use complete directories with the same SKILL.md name and different contents.
If a global copy could affect both groups, repeat with a separate profile.
For Codex, enable a reusable evaluation profile with skillfit auth login.
Choose one task in a terminal or pass --task (required with --json).
Enter a task number for auto, or type "explicit 1" or "workflow 1" in the menu.
Auto keeps the task as written. Explicit asks both groups to use the named Skill if available.
Workflow checks for shared project context in your bench. Sibling references are hints only.
Check the read evidence before attributing any improvement to the Skill body.
Use --bench code-review or debugging for bundled tasks, or --bench ./my-bench.
Local previews quote the prompt and highlight an "Acceptance criteria" or "验收标准" heading.
The verifier grades the answer or files. The preview omits rubric contents.
Always a dry-run. Plans one agent call per group, capped at two, with no judge.
Live runs use tokens. This plan has no token or cost cap.
Example: skillfit compare ./my-skill --task review-r1`,
  ),
  doctor: page(
    "  skillfit doctor [--agent <id>] [--json] [--strict]  Inspect current agent configuration health",
    [agent, json, strict].join("\n"),
  ),
  report: page(
    `  skillfit report [--agent <id>] [--json]   Skill usage receipts from local session history (read-only)
  skillfit report eval <summary-or-run-dir>  Read paired, calibration or trigger reports (read-only)
  skillfit report eval <summary-or-run-dir> --json  Return a typed saved-evidence report for an Agent
  skillfit report eval <run-dir> --export <new-dir>  Plan a portable offline replay package
${judgeReport}
  skillfit report ocr-workspace <run-dir>... [--json]  Inspect historical OCR workspace evidence offline`,
    [agent, json, policy, records, replay, exportDir, inputRoot].join("\n"),
  ),
  eval: page(
    `  skillfit eval <target-path> [options]     A/B-test a Skill, rules, or MCP setup against a bench
  skillfit eval --request <request.json> --dry-run  Return a pinned JSON plan without calls
  skillfit eval --request <request.json> --plan-sha <sha256>  Run that plan and return JSON evidence`,
    [
      agent,
      judgeAgent,
      mode,
      goal,
      baselineSkill,
      request,
      prepare,
      planSha,
      json,
      spendingBudget,
      executorTimeout,
      pairOrder,
      runsRoot,
      runGroup,
      competeInstalled,
      input,
      bench,
      task,
      trials,
      maxCalls,
      dryRun,
      yes,
    ].join("\n"),
  ),
  mcp: page(
    `  skillfit mcp check <spec.json>            Handshake with a stdio or Streamable HTTP MCP server and audit its tool catalog
  skillfit mcp check --agent <id> --server <name> [--project] [--dry-run]  Select a server from existing Agent configuration
  skillfit mcp apply --agent <id> --server <name> (--from <probe.json> | --remove) [--project] [--dry-run] [--yes]  Apply one managed JSON MCP entry without contacting it`,
    [agent, server, project, from, remove, dryRun, yes].join("\n"),
  ),
  uninstall: page(
    "  skillfit uninstall --agent <id> (--skill <name> ... | --rules) [--project] [--dry-run] [--yes]",
    [agent, skill, rules, project, dryRun, yes].join("\n"),
  ),
  bench: page(
    `  skillfit bench init [dir] [--kind output|command]  Scaffold a text-output or code-editing case
  skillfit bench check [path-or-name] [--json]  Validate a local/bundled bench offline
  skillfit bench self-test <path-or-name> [--json]  Check declared synthetic controls through the paired pipeline; zero model calls
  skillfit bench check [path-or-name] --calibrate  Plus real baseline-difficulty runs (needs --agent)
  skillfit bench add <dir> --freeze ...     Freeze a real failure into a bench task (see below)
  skillfit bench add <dir> --from-commit <sha>  Mine a fix commit (parent = fixture, fix's tests = verifier)
  skillfit bench import-ocr <run-dir> <new-bench> [--verifier-cmd <command> | --template <trusted-bench>] [--dry-run | --yes]  Restore an archived OCR task start
  skillfit bench replay-ocr <bench> <run-dir>... [--json]  Compare retained OCR evidence for the generated task offline
  skillfit bench list <path-or-name> [--json]  List local/bundled cases without running verifiers
  skillfit bench show <path-or-name> <task-id> [--json]  Inspect one registered case
  skillfit bench edit <dir> <task-id> --set <field=value>  Plan a manifest edit (apply with --yes)
  skillfit bench remove <dir> <task-id>     Plan to unregister a case, preserving its files`,
    [
      agent,
      json,
      trials,
      maxCalls,
      input,
      planSha,
      runsRoot,
      runGroup,
      spendingBudget,
      executorTimeout,
      task,
      dryRun,
      yes,
    ].join("\n"),
    `

bench init options:
  --schema-version <1|2>  Explicit schema opt-in (default 1; schema 2 starter claims quality)
  --kind <kind>         output (default, grades a reply) | command (grades file edits)

bench self-test options:
  --controls <file>     Controls v1 file relative to the bench (default: controls.json)
  --suite <id>          Select declared suites (repeatable, controls-file order)
                       inject/installed only; trigger/rules/MCP/judge/drafting unsupported
                       JSON execution needs --run-group and the preview's --plan-sha

bench edit options:
  --set <field=value>   Change fixture, prompt, promptTrigger, verifier, verifierKind, verifierTimeoutSeconds,
                       oracle, rubric or shouldTrigger (repeatable)
  --unset <field>       Remove promptTrigger, verifierTimeoutSeconds, oracle, rubric or shouldTrigger (repeatable)
                       Edits/removals default to a plan; --yes backs up bench.json and applies

bench add --freeze options:
  --claim <quality|efficiency|activation>  Repeat for schema 2 tasks; required for freeze/from-commit
  --task <id>            Task id (required)
  --prompt <text>        Task prompt, or --prompt-file <path> (required)
  --verifier-cmd <cmd>   Command run in the task run dir; exit 0 = pass
  --expect <string>      Alternative: pass when the agent's final output contains <string>
  --decompose            Draft verifier.mjs + oracle.mjs with an agent (--agent <id>), gated by NOP + oracle checks
  --verifier-kind <k>    With --decompose: output (default, grades _output.md) | command (grades file state)
  --oracle <cmd>         Register an oracle (reference-solution) command for the new task
  --verifier-timeout-seconds <n>  Each verifier/oracle deadline (integer 1–3600; default: 120)
  --source-dir <dir>     Directory to snapshot as the fixture (default: cwd; git-tracked files only when inside a git repo)
  --include <path>       Select a file/subdirectory (repeatable; required outside Git; no symlinks)
  --should-trigger <yes|no>  Label for trigger-mode evaluation

bench add --from-commit options:
  --task <id>            Task id (default: fix-<short-sha>)
  --source-dir <dir>     Repository to mine (default: cwd)
  --include <dir>        Restrict the fixture to these paths (repeatable; required for large repos)
  --verifier-cmd <cmd>   Override the test command (default: node --test)
  --prompt-file <path>  Use the original issue request instead of the fix commit message
`,
  ),
  install: page(
    "  skillfit install [options]                Inspect or apply a managed configuration profile",
    [agent, profile, profilePath, project, dryRun, strict, yes].join("\n"),
  ),
  setup: page(
    "  skillfit setup codex [options]            Select verified upstream Skills and global Codex guidance",
    [skill, all, starter, list, noRules, dryRun, yes].join("\n"),
  ),
  bundle: page(
    "  skillfit bundle export <dir> [options]    Export Codex/Kimi rules, Skills and safe MCP declarations",
    [agent, skill, allowSymlinkRoot, mcpExport, minSessions, upstreamLock, dryRun, yes].join("\n"),
  ),
};

export function helpFor(command: string): string | undefined {
  return COMMAND_HELP[command];
}

export function helpCorpus(): string {
  return Object.values(COMMAND_HELP).join("\n");
}

export const CLI_OPTIONS = {
  controls: { type: "string" },
  suite: { type: "string", multiple: true },
  agent: { type: "string" },
  "judge-agent": { type: "string" },
  "judge-model": { type: "string" },
  rounds: { type: "string" },
  tiered: { type: "boolean" },
  "review-from": { type: "string" },
  "second-judge": { type: "string" },
  supplement: { type: "string" },
  mode: { type: "string" },
  goal: { type: "string" },
  "baseline-skill": { type: "string" },
  request: { type: "string" },
  prepare: { type: "string" },
  "plan-sha": { type: "string" },
  "spending-budget": { type: "string" },
  "executor-timeout-seconds": { type: "string" },
  "pair-order": { type: "string" },
  "runs-root": { type: "string" },
  "run-group": { type: "string" },
  policy: { type: "string" },
  records: { type: "string" },
  replay: { type: "boolean", default: false },
  "compete-installed": { type: "boolean", default: false },
  input: { type: "string" },
  bench: { type: "string" },
  trials: { type: "string" },
  "max-calls": { type: "string" },
  profile: { type: "string" },
  "profile-path": { type: "string" },
  skill: { type: "string", multiple: true },
  "allow-symlink-root": { type: "string", multiple: true },
  server: { type: "string" },
  mcp: { type: "string", multiple: true },
  all: { type: "boolean", default: false },
  starter: { type: "boolean", default: false },
  list: { type: "boolean", default: false },
  "no-rules": { type: "boolean", default: false },
  "min-sessions": { type: "string" },
  "upstream-lock": { type: "string" },
  task: { type: "string", multiple: true },
  set: { type: "string", multiple: true },
  unset: { type: "string", multiple: true },
  export: { type: "string" },
  "input-root": { type: "string", multiple: true },
  prompt: { type: "string" },
  "prompt-file": { type: "string" },
  freeze: { type: "boolean", default: false },
  "from-commit": { type: "string" },
  template: { type: "string" },
  from: { type: "string" },
  remove: { type: "boolean", default: false },
  include: { type: "string", multiple: true },
  "source-dir": { type: "string" },
  "verifier-cmd": { type: "string" },
  expect: { type: "string" },
  oracle: { type: "string" },
  decompose: { type: "boolean", default: false },
  "verifier-kind": { type: "string" },
  "verifier-timeout-seconds": { type: "string" },
  kind: { type: "string" },
  "schema-version": { type: "string" },
  claim: { type: "string", multiple: true },
  "should-trigger": { type: "string" },
  calibrate: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  project: { type: "boolean", default: false },
  rules: { type: "boolean", default: false },
  strict: { type: "boolean", default: false },
  yes: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
  version: { type: "boolean", short: "v", default: false },
} as const;
