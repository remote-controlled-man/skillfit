import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { resolveBenchDir } from "../bench/location.js";
import { loadBench } from "../bench/read.js";
import { plannedEvalResult, prepareEvaluation } from "../evaluation/application/planning.js";
import { inspectSkillRevisions } from "../evaluation/application/preparation.js";
import { packagePath } from "../shared/package-root.js";
import { CLI_COMMAND } from "./definition.js";

// Short descriptions for people choosing a task. Never add these hints to the agent prompt.
const bundled = ["code-review", "debugging"];
const guides = new Map<string, [string, string]>([
  [
    "review-r1",
    [
      "Review a pricing change against its spec",
      "Find all 3 seeded defects with evidence and avoid both known false positives.",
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

async function choose(choices: ReturnType<typeof choicesFor>) {
  const menu = [
    "Pick one task that matches your Skill. Preview only, 0 model calls.",
    ...choices.flatMap(({ group, id, guide, prompt }, index) => [
      ...(group !== choices[index - 1]?.group ? [group] : []),
      `  ${String(index + 1).padStart(2)}  ${id.padEnd(17)} ${guide?.[0] ?? prompt}`,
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
      const value = answer.trim();
      if (!value) break;
      const choice = /^\d+$/.test(value)
        ? choices[Number(value) - 1]
        : choices.find((entry) => entry.id === value);
      if (choice) return choice;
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

export async function runCompare(
  old: string,
  candidate: string,
  taskId: string | undefined,
  options: { bench?: string; agent?: string; json?: boolean },
): Promise<string> {
  if (options.json && !taskId) throw new Error("compare --json requires one --task <id>.");
  for (const [label, path] of [
    ["Old", old],
    ["New", candidate],
  ] as const) {
    if (!existsSync(join(path, "SKILL.md")))
      throw new Error(
        `${label} Skill needs a directory containing SKILL.md. Check the path ${path}.`,
      );
  }
  if (!taskId) inspectSkillRevisions(old, candidate);
  const choices = choicesFor(options.bench);
  const choice = taskId ? choices.find((entry) => entry.id === taskId) : await choose(choices);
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
  const scopeBlocked = p.measurementScope?.assessment === "unsupported";
  const workflow = p.workflow?.[0];
  const blocked =
    p.agentPreflight.status === "blocked" || scopeBlocked || workflow?.capture === "unavailable";
  // eval lets local directories shadow bare bench names. Preserve the previewed source.
  const bench =
    bundled.includes(choice.group) && existsSync(choice.group) ? choice.dir : choice.group;
  const judgeEnabled = !["", "0", "false"].includes(process.env.SKILLFIT_JUDGE ?? "");
  const next = [
    `${CLI_COMMAND} eval ${argument(candidate)} --baseline-skill ${argument(old)} --mode installed`,
    `--bench ${argument(bench)} --task ${task.id} --agent ${agent}`,
    `--trials ${p.trials} --max-calls ${p.maxCalls} --pair-order ${p.pairOrder} --dry-run`,
  ].join(" ");
  return [
    "Skillfit compare  ·  dry-run only  ·  0 model calls",
    `Old          ${old}  (${p.baseline!.sha256.slice(0, 12)})`,
    `New          ${candidate}  (${p.target.sha256.slice(0, 12)})`,
    `Plan         Install ${p.target.name} separately for ${agent}, same prompt and files`,
    `Calls        Old ${p.trials} + new ${p.trials} = ${p.plannedCalls} agent calls, ceiling ${p.maxCalls}, judge off`,
    "",
    `Task         ${p.bench.name} / ${task.id}  ·  ${choice.guide?.[0] ?? task.prompt}`,
    `Pass         ${choice.guide?.[1] ?? "The local verifier must pass. Inspect the rules before running."}`,
    `Check        ${task.verifierKind === "command" ? "Files" : "Answer"} via ${task.verifier}`,
    ...(choice.guide
      ? []
      : [
          `Prompt       ${join(p.bench.dir, task.prompt)}`,
          ...(task.rubric ? [`Rubric       ${join(p.bench.dir, task.rubric)}`] : []),
        ]),
    ...(workflow
      ? [
          `Workflow     ${workflow.question} ${workflow.expectation}`,
          `Capture      ${workflow.capture} · ${workflow.reason}`,
        ]
      : []),
    "             No verifier ran. One pair cannot justify an upgrade.",
    "",
    `Environment  ${blocked ? "BLOCKED" : "Offline checks passed"} · login unknown (check separately)`,
    ...(scopeBlocked
      ? ["This task does not support a quality comparison. Choose a different task."]
      : []),
    ...p.agentPreflight.checks
      .filter((c) => c.status === "FAIL" || (c.status === "UNKNOWN" && c.code !== "AUTHENTICATION"))
      .map((c) =>
        [`[${c.status}]`, c.message, ...c.paths, c.remediation].filter(Boolean).join(" "),
      ),
    ...(blocked
      ? ["Next         Resolve the blockers and repeat this preview."]
      : [
          ...(judgeEnabled ? ["Set SKILLFIT_JUDGE=0 for the same two-call plan in eval."] : []),
          "Full preview (still offline)",
          judgeEnabled && process.platform !== "win32" ? `SKILLFIT_JUDGE=0 ${next}` : next,
        ]),
  ].join("\n");
}
