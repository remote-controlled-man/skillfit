import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { getAgent } from "../agents/matrix.js";
import { resolveBenchDir } from "../bench/location.js";
import { loadBench } from "../bench/read.js";
import {
  plannedEvalResult,
  prepareEvaluation,
  siblingSkillReferences,
} from "../evaluation/application/planning.js";
import { inspectSkillRevisions } from "../evaluation/application/preparation.js";
import { collectInstalledSkillTarget } from "../resources/installed-skill.js";
import { packagePath } from "../shared/package-root.js";
import { CLI_COMMAND } from "./definition.js";
import { functionalPreflight, goalDescriptions, skillComparisonLines } from "./eval-display.js";
import { parseSkillGoal, type SkillGoal } from "../evaluation/measurement/paired-contract.js";

const goalMenu = Object.entries(goalDescriptions).map(
  ([goal, label]) => `  --goal ${goal.padEnd(9)} ${label}`,
);

// Short descriptions for people choosing a task. Never add these hints to the agent prompt.
const bundled = ["code-review", "debugging"];
const guides = new Map<string, [string, string]>([
  [
    "review-r1",
    [
      "Review a pricing change against its spec",
      "Find all 3 seeded defects (error handling, discount boundary, missing tests) with exact post-PR file:line citations. Avoid false positives about loop style, the percentOff calculation, or the roundCents import.",
    ],
  ],
  [
    "review-r2",
    [
      "Review an invoice change against its spec",
      "Find all 3 seeded defects with evidence and avoid both known false positives.",
    ],
  ],
  [
    "review-r3",
    [
      "Review a pricing promotion change",
      "Find both seeded defects with evidence and avoid the known false positive.",
    ],
  ],
  [
    "explain-x1",
    ["Explain a utility library", "Describe what the utility removes and mention the tests."],
  ],
  [
    "summarize-s1",
    [
      "Write a changelog without reviewing the code",
      "Write 3 bullets covering at least 2 user-visible changes without review feedback.",
    ],
  ],
  [
    "ttl-cache",
    [
      "Fix a TTL cache",
      "Preserve falsy values, enforce fixed expiry and cleanup, and reject invalid TTLs.",
    ],
  ],
  [
    "debug-redaction",
    [
      "Fix a support report that leaks credentials",
      "Keep safe metadata, remove secrets from all artifacts and add a regression test that catches the original leak.",
    ],
  ],
  [
    "range-parser",
    [
      "Complete an integer range parser",
      "Handle mixed ranges, invalid input and size limits, with tests that catch the original bug.",
    ],
  ],
  [
    "async-queue",
    [
      "Fix an async task queue",
      "Preserve task order and results, isolate failures and signal idle only after work settles.",
    ],
  ],
  [
    "chunked-decoder",
    [
      "Fix a streaming frame decoder",
      "Handle split frames and UTF-8, empty frames, invalid lengths, drain and flush.",
    ],
  ],
  [
    "feat-slug",
    [
      "Implement a slug helper",
      "Pass the unchanged suite and handle separators, empty input and non-ASCII text.",
    ],
  ],
  [
    "explain-cache",
    [
      "Explain correct cache behavior",
      "Explain the deadline, lazy deletion and TTL contract without claiming a defect.",
    ],
  ],
  [
    "document-queue",
    [
      "Document correct queue behavior",
      "Explain ordering, rejection and idle timing without claiming a defect.",
    ],
  ],
]);

function excerpt(value: string, limit: number): string {
  const text = stripVTControlCharacters(value)
    .replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, " ")
    .trim();
  return text.length > limit
    ? text
        .slice(0, limit)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trimEnd() + "…"
    : text;
}

// Only quote the task the agent will see. A rubric can contain the answer key.
function requestPreview(dir: string, prompt: string, limit: number) {
  const source = join(realpathSync(dir), prompt);
  if (realpathSync(source) !== source)
    return { request: "Linked prompt. Inspect the prompt file." };
  const sections = readFileSync(source, "utf8").split(/(?=^#{1,6}[ \t]+)/m);
  const heading = /^#{1,6}[ \t]+(?:Acceptance criteria|验收标准)[ \t]*\r?\n/i;
  const index = sections.findIndex((section) => heading.test(section));
  const criteria =
    index < 0 ? "" : excerpt(sections.splice(index, 1)[0]!.replace(heading, ""), 480);
  const request = excerpt(sections.join("").replace(/^#{1,6}[ \t]+/, ""), limit);
  return {
    request: request || criteria || "Empty prompt. Check the prompt file.",
    criteria: request && criteria,
  };
}

function choicesFor(bench?: string) {
  return (bench === undefined ? bundled : [bench]).flatMap((name) => {
    // A local directory named "code-review" must never inherit the bundled pass criteria.
    const builtin = bundled.includes(name);
    const dir = builtin ? packagePath("benches", name) : resolveBenchDir(name);
    return loadBench(dir).tasks.map((task) => ({
      dir,
      id: task.id,
      group: name,
      guide: builtin ? guides.get(task.id) : undefined,
      prompt: task.prompt,
    }));
  });
}

async function choose(
  choices: ReturnType<typeof choicesFor>,
  old: string | undefined,
  candidate: string,
  goal?: SkillGoal,
) {
  const skills = old
    ? inspectSkillRevisions(old, candidate)
    : { candidate: collectInstalledSkillTarget(candidate), baseline: undefined };
  const references = siblingSkillReferences(skills.candidate, skills.baseline);
  const menu = [
    old
      ? "Pick one task for both Skill versions. Preview only, 0 model calls."
      : "Pick one task to compare without and with your Skill. Preview only, 0 model calls.",
    ...references.map(
      (name) =>
        `[WARN] Possible dependency ${name} (sibling reference). Check the selected fixture. Nothing is installed automatically.`,
    ),
    ...(goal
      ? [goalDescriptions[goal]]
      : [
          ...goalMenu,
          "Enter a task number for auto, or a goal and task together (e.g. explicit 1).",
        ]),
    ...choices.flatMap(({ group, id, guide, prompt, dir }, index) => [
      ...(group !== choices[index - 1]?.group ? [group] : []),
      `  ${String(index + 1).padStart(2)}  ${id.padEnd(17)} ${guide?.[0] ?? requestPreview(dir, prompt, 80).request}`,
    ]),
    ...(choices.some(({ id }) => /^\d+$/.test(id))
      ? ["Numbers select menu rows. Use --task for numeric IDs."]
      : []),
    `No fit? Use --bench ./my-bench or prepare a real fix with ${CLI_COMMAND} eval --prepare and --from-commit.`,
  ].join("\n");
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      `${menu}\nNo task selected. Repeat with --task ${choices[0]!.id} or another ID above.`,
    );
  console.log(menu);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.setPrompt("Task number or ID (Enter to cancel) > ");
  rl.prompt();
  try {
    for await (const answer of rl) {
      if (!answer.trim()) break;
      const parts = goal ? null : /^(auto|explicit|workflow)\s+(.+)$/.exec(answer.trim());
      const value = parts?.[2] ?? answer.trim();
      const choice = /^\d+$/.test(value)
        ? choices[Number(value) - 1]
        : choices.find((entry) => entry.id === value);
      if (choice) return { choice, goal: parts ? parseSkillGoal(parts[1]) : goal };
      console.log("Choose one of the listed numbers or task IDs.");
      rl.prompt();
    }
  } finally {
    rl.close();
  }
  throw new Error("Cancelled. No model calls made.");
}

// Quote paths for display in a POSIX shell or PowerShell. Never execute this text.
function argument(value: string): string {
  const path = value.startsWith("-") ? resolve(value) : value;
  if (/^[A-Za-z0-9_./-]+$/.test(path)) return path;
  return `'${path.replaceAll("'", process.platform === "win32" ? "''" : "'\\''")}'`;
}

// Keep the failed profile visible. A retry is an explicit, separate preview.
function profileRetry(agent: string, command: string): string[] {
  const definition = getAgent(agent);
  const override = definition.skills.userHomeOverride?.env;
  const windows = process.platform === "win32";
  const vars = [windows ? "USERPROFILE" : "HOME", ...(override ? [override] : [])];
  const reusable = definition.headless.runtime?.evaluationLogin;
  const next = [
    ...(reusable
      ? [`Next         Run ${CLI_COMMAND} auth login once, then repeat this preview.`]
      : []),
    `${reusable ? "Alternative " : "Next        "} Use a clean profile (${vars.join(" and ")}) for both groups. Check login there before a live run.`,
  ];
  if (windows) return [...next, `In that profile: ${command}`];
  const prefix = vars.map((v) => `${v}="$skillfit_home"`).join(" ");
  return [
    ...next,
    "             To preview in a fresh temporary directory, run this in the same shell.",
    `skillfit_home=$(mktemp -d) && ${prefix} ${command}`,
    `             Prefix the next eval command with ${prefix}`,
  ];
}

export async function runCompare(
  old: string | undefined,
  candidate: string,
  taskId: string | undefined,
  options: { bench?: string; agent?: string; json?: boolean; goal?: SkillGoal },
): Promise<string> {
  if (options.json && !taskId) throw new Error("compare --json requires one --task <id>.");
  for (const [label, path] of [
    ["Old Skill", old],
    [old ? "New Skill" : "Skill", candidate],
  ] as const) {
    if (path === undefined) continue;
    if (!existsSync(join(path, "SKILL.md")))
      throw new Error(`${label} needs a directory containing SKILL.md. Check the path ${path}.`);
  }
  const choices = choicesFor(options.bench);
  const { choice, goal } = taskId
    ? { choice: choices.find((entry) => entry.id === taskId), goal: options.goal }
    : await choose(choices, old, candidate, options.goal);
  if (!choice)
    throw new Error(
      `Unknown task "${taskId}". Choose one of: ${choices.map((c) => c.id).join(", ")}`,
    );
  const agent = options.agent ?? "codex";
  const { plan, resolved } = prepareEvaluation(
    {
      skillPath: candidate,
      baselineSkillPath: old,
      mode: "installed",
      goal,
      bench: choice.dir,
      taskIds: [choice.id],
      agent,
      pairOrder: "balanced",
      trials: 1,
      maxCalls: 2,
      judgeExecutor: null,
      dryRun: true,
      yes: false,
    },
    { kind: "legacy", fields: {} },
  );
  if (options.json) return JSON.stringify(plannedEvalResult(plan), null, 2);
  const p = plan.evaluation;
  const task = resolved.bench.tasks[0]!;
  const files = task.verifierKind === "command";
  const local = choice.guide ? undefined : requestPreview(p.bench.dir, task.prompt, 480);
  const scopeBlocked = p.measurementScope?.assessment === "unsupported";
  const workflow = p.workflow?.[0];
  const pass =
    choice.guide?.[1] ??
    (workflow
      ? "Both functional and workflow checks must pass."
      : `The verifier checks the ${files ? "final workspace" : "final answer (_output.md)"} and must exit 0.`);
  const blocked =
    p.agentPreflight.status === "blocked" || scopeBlocked || workflow?.capture === "unavailable";
  const conflict = p.agentPreflight.checks.find(
    (c) => c.code === "GLOBAL_SKILL_CONFLICT" && c.status === "FAIL",
  );
  // eval lets local directories shadow bare bench names. Preserve the previewed source.
  const bench =
    bundled.includes(choice.group) && existsSync(choice.group) ? choice.dir : choice.group;
  const judgeEnabled = !["", "0", "false"].includes(process.env.SKILLFIT_JUDGE ?? "");
  const selection = `--task ${task.id} --agent ${agent}` + (goal ? ` --goal ${goal}` : "");
  const next = [
    `${CLI_COMMAND} eval ${argument(candidate)}`,
    ...(old ? [`--baseline-skill ${argument(old)}`] : []),
    "--mode installed",
    `--bench ${argument(bench)} ${selection}`,
    `--trials ${p.trials} --max-calls ${p.maxCalls} --pair-order ${p.pairOrder} --dry-run`,
  ].join(" ");
  return [
    "Skillfit compare  ·  dry-run only  ·  0 model calls",
    ...(p.baseline
      ? [
          `Old          ${old}  (${p.baseline.sha256.slice(0, 12)})`,
          `New          ${candidate}  (${p.target.sha256.slice(0, 12)})`,
          `Plan         Install ${p.target.name} separately for ${agent}, same prompt and files`,
        ]
      : [
          `Skill        ${candidate}  (${p.target.sha256.slice(0, 12)})`,
          `Plan         ${agent} without and with ${p.target.name}, same prompt and files`,
        ]),
    `Calls        ${p.baseline ? "Old" : "Without"} ${p.trials} + ${p.baseline ? "new" : "with"} ${p.trials} = ${p.plannedCalls} agent calls, ceiling ${p.maxCalls}, judge off`,
    "Live runs    Tokens and cost are uncapped.",
    "",
    ...skillComparisonLines(p),
    ...(!goal && taskId ? goalMenu.slice(1) : []),
    "",
    `Task         ${p.bench.name} / ${task.id}  ·  ${choice.guide?.[0] ?? (files ? "File changes" : "Written answer")}`,
    ...(local ? [`Request      ${local.request}`] : []),
    ...(local?.criteria ? [`Criteria     ${local.criteria} (from prompt)`] : []),
    `Pass         ${pass}`,
    `Check        ${files ? "Files" : "Answer"} via ${task.verifier}`,
    ...(workflow?.functionalCommand
      ? [
          `Function     ${workflow.functionalCommand.map((arg) => (/^[a-zA-Z0-9_./-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ")}`,
        ]
      : []),
    ...(workflow?.functionalCommandCheck
      ? [`Preflight    ${functionalPreflight[workflow.functionalCommandCheck]}`]
      : []),
    ...(workflow
      ? [
          `Workflow     ${workflow.question}`,
          `Expected     ${workflow.expectation}`,
          `Capture      ${workflow.capture} · ${workflow.reason}`,
        ]
      : []),
    ...(choice.guide
      ? []
      : [
          `Prompt       ${join(p.bench.dir, task.prompt)}`,
          ...(task.rubric
            ? [`Rubric       ${join(p.bench.dir, task.rubric)} (reference only, judge off)`]
            : []),
        ]),
    p.baseline
      ? "             No verifier ran. One pair cannot justify an upgrade."
      : "             No verifier ran. One pair can only show what happened on this task.",
    "",
    `Environment  ${blocked ? "BLOCKED" : "Offline checks passed"} · login unknown (check separately)`,
    ...(scopeBlocked
      ? ["This task does not support a quality comparison. Choose a different task."]
      : []),
    ...p.agentPreflight.checks
      .filter(
        (c) =>
          c.code === "EVALUATION_PROFILE" ||
          c.status === "FAIL" ||
          (c.status === "UNKNOWN" && c.code !== "AUTHENTICATION"),
      )
      .flatMap((c) => {
        if (c.code === "EVALUATION_PROFILE" && c.status === "INFO")
          return [`Profile      ${c.paths[0]}`, `             ${c.message}`];
        if (c.code === "SKILL_ISOLATION")
          return [`Isolation    ${c.message}`, `             ${c.remediation}`];
        return c === conflict
          ? [
              "[FAIL] Both groups could load a global copy of this Skill. No global Skill was changed.",
              ...c.paths.map((path) => `       ${path}`),
            ]
          : [[`[${c.status}]`, c.message, ...c.paths, c.remediation].filter(Boolean).join(" ")];
      }),
    ...(conflict
      ? profileRetry(
          agent,
          `${CLI_COMMAND} compare ${old ? argument(old) + " " : ""}${argument(candidate)} --bench ${argument(choice.group)} ${selection} --dry-run`,
        )
      : blocked
        ? ["Next         Resolve the blockers and repeat this preview."]
        : [
            ...(judgeEnabled ? ["Set SKILLFIT_JUDGE=0 for the same two-call plan in eval."] : []),
            "Full preview (still offline)",
            judgeEnabled && process.platform !== "win32" ? `SKILLFIT_JUDGE=0 ${next}` : next,
          ]),
  ].join("\n");
}
