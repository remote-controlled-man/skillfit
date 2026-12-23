import { executorDeadlineLabel } from "../agents/timeout.js";
import { join } from "node:path";
import {
  CONCLUSIVE_TASKS,
  CONCLUSIVE_TRIALS,
  renderSummary,
  type RunManifest,
} from "../evaluation/measurement/report.js";
import type { TriggerManifest } from "../evaluation/execution/activation.js";
import { renderTriggerSummary } from "./trigger-summary.js";
import { measurementScopeText } from "../evaluation/measurement/scope.js";
import { renderAgentEnvironment } from "../agents/preflight.js";
import type { Bench } from "../bench/contracts.js";
import type { EvaluationTarget, SkillBundle } from "../resources/contracts.js";
import type { Executor } from "../agents/contracts.js";
import type { InputMode } from "../evaluation/measurement/paired-contract.js";
import type { ResolvedEvalInputs } from "../evaluation/application/planning.js";
import type { EvalPresentation } from "../evaluation/application/evaluation.js";

export const goalDescriptions = {
  auto: "Automatic activation · Does the original task prompt a Skill read?",
  explicit: "Requested use · Does asking for the Skill help when a read is confirmed?",
  workflow: "Real workflow · What changes with the same project rules and companion Skills?",
};

export function skillComparisonLines(preview: ResolvedEvalInputs["preview"]) {
  const plan = preview.skillComparison;
  if (!plan) return [];
  const lines = [`Goal         ${goalDescriptions[plan.goal]}`];
  if (plan.request) {
    lines.push(
      `Both prompts ${plan.request}`,
      "Evidence     Check the read trace before interpreting any score difference.",
    );
  }
  for (const task of plan.tasks) {
    const label = plan.tasks.length > 1 ? task.taskId + " " : "";
    if (plan.goal === "workflow" || task.companions.length || task.rules.length)
      lines.push(
        `Shared       ${label}Project rules: ${task.rules.join(", ") || "none"}. Companion Skills: ${task.companions.join(", ") || "none"}.`,
      );
    for (const name of task.missing)
      lines.push(
        `[WARN]       ${label}Possible dependency ${name} missing from the shared fixture. Check ${preview.installDir}/${name}/SKILL.md before spending.`,
      );
    if (plan.goal === "workflow" && !preview.workflow?.some((row) => row.taskId === task.taskId))
      lines.push(`Scope        ${label}Task outcomes only. No separate workflow checks declared.`);
  }
  return lines;
}

export const functionalPreflight = {
  "executable-only": "checked executable availability only. Functional result pending.",
  deferred:
    "relative executable will be resolved in the delivered project. Functional result pending.",
  unavailable: "executable unavailable. Functional result pending.",
};

function formatK(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

/**
 * Which run the plan text describes. A preview writes nothing; a dispatch is about
 * to spend, so it states the call budget in the slot where a preview disclaims writing.
 * State travels as this parameter rather than as substrings a caller strips afterwards.
 */
type PlanView = { mode: "preview" } | { mode: "live"; plannedCalls: number; maxCalls: number };

const callsLine = (view: Extract<PlanView, { mode: "live" }>) =>
  `Calls    : ${view.plannedCalls} planned; ceiling ${view.maxCalls}`;

function renderPlan(
  bench: Bench,
  target: EvaluationTarget,
  executor: Executor | null,
  judge: Executor | null,
  trials: number,
  runsRoot: string,
  runGroup: string,
  inputMode: InputMode,
  baselineTarget: EvaluationTarget | undefined,
  estimate: { baseline: number; treatment: number },
  view: PlanView,
): string {
  const lines: string[] = [];
  lines.push(view.mode === "preview" ? "Experiment plan (dry run)" : "Experiment plan");
  lines.push(
    `Target   : ${target.name} (${target.kind}, ${target.files.length} files, bundle sha256 ${target.sha256.slice(0, 12)}…)`,
  );
  if (baselineTarget) {
    lines.push(
      `Baseline : ${baselineTarget.name} (${baselineTarget.files.length} files, bundle sha256 ${baselineTarget.sha256.slice(0, 12)}…)`,
    );
    lines.push(
      "Compare  : previous Skill in baseline vs target Skill in treatment; measures revision effects, not benefit over no Skill",
    );
  } else if (inputMode === "workspace" && target.kind === "skill")
    lines.push(
      "Baseline : no Skill installed by the harness (inherited configuration still applies)",
    );
  if (target.kind !== "skill") {
    lines.push(
      "           applied as project files; treatment material is never injected into the prompt",
    );
  }
  lines.push(`Bench    : ${bench.name} @ ${bench.dir}`);
  lines.push(
    `           ${bench.tasks.length} task(s), content sha256 ${bench.contentSha256.slice(0, 12)}…`,
  );
  lines.push(
    `Input    : ${inputMode === "workspace" ? "workspace files on disk (no inline repository snapshot)" : "inline repository snapshot"}`,
  );
  lines.push(
    `Est. prompt: ~${formatK(estimate.baseline)} tokens/run baseline, ~${formatK(estimate.treatment)} treatment (the initial prompt only)`,
  );
  // Calling this "cost" invited a spending budget three orders of magnitude too
  // small: a measured OSS-task CLI session reached 0.7-1.0M input tokens per call
  // against a ~600-token prompt. The line now says what it measures and what it is not.
  lines.push(
    inputMode === "workspace"
      ? "             a live session reads far more than this; set --spending-budget or --max-calls from a pilot"
      : "             agent file reads and replies are not included; this is not a budget",
  );
  const descriptor = executor?.describe();
  lines.push(
    `Executor : ${descriptor ? `${descriptor.kind} (${descriptor.model})${descriptor.detail ? ` — ${descriptor.detail}` : ""}` : "unresolved (pass --agent or set SKILLFIT_API_KEY)"}`,
  );
  const judgeDescriptor = judge?.describe();
  lines.push(
    `Judge    : ${judgeDescriptor ? `${judgeDescriptor.kind} (${judgeDescriptor.model})` : "disabled"}`,
  );
  const totalRuns = bench.tasks.length * 2 * trials;
  lines.push(
    `Trials   : ${trials} per condition (${bench.tasks.length} task(s) × 2 conditions × ${trials} = ${totalRuns} runs)`,
  );
  if (bench.tasks.length < CONCLUSIVE_TASKS || trials < CONCLUSIVE_TRIALS) {
    lines.push(
      `Scale    : below ${CONCLUSIVE_TASKS} tasks × ${CONCLUSIVE_TRIALS} trials per condition; any result will be indicative for broader claims.`,
    );
  }
  lines.push("Tasks    :");
  for (const task of bench.tasks) {
    lines.push(
      `- ${task.id}: fixture ${task.fixture}, verifier \`${task.verifier}\`${task.rubric ? `, rubric ${task.rubric}` : ""}`,
    );
  }
  lines.push(
    `Output   : ${join(runsRoot, runGroup)}${view.mode === "preview" ? " (not created)" : ""}`,
  );
  lines.push(view.mode === "preview" ? "Dry run — nothing was written." : callsLine(view));
  return lines.join("\n");
}

function renderTriggerPlan(
  bench: Bench,
  skill: SkillBundle,
  executor: Executor | null,
  trials: number,
  runsRoot: string,
  runGroup: string,
  installDir: string | undefined,
  estimate: { baseline: number; treatment: number },
  view: PlanView,
): string {
  const lines: string[] = [];
  lines.push(
    view.mode === "preview" ? "Trigger experiment plan (dry run)" : "Trigger experiment plan",
  );
  lines.push(
    `Skill    : ${skill.name} (${skill.files.length} files, bundle sha256 ${skill.sha256.slice(0, 12)}…)`,
  );
  lines.push(
    `           installed into ${installDir ?? "unresolved"} of each run directory — never injected into the prompt`,
  );
  lines.push(`Bench    : ${bench.name} @ ${bench.dir}`);
  lines.push(
    `           ${bench.tasks.length} task(s), content sha256 ${bench.contentSha256.slice(0, 12)}…`,
  );
  const descriptor = executor?.describe();
  lines.push(
    `Executor : ${descriptor ? `${descriptor.kind} (${descriptor.model})${descriptor.detail ? ` — ${descriptor.detail}` : ""}` : "unresolved (pass --agent with a streamJson-capable CLI)"}`,
  );
  {
    const bodyTokens = estimate.treatment;
    lines.push(
      `Est. prompt: ~${formatK(estimate.baseline)} tokens/run; skill body ~${formatK(bodyTokens)} loads only if triggered (the initial prompt only)`,
    );
    lines.push(
      "             a live session reads far more than this; set --spending-budget or --max-calls from a pilot",
    );
  }
  lines.push(`Trials   : ${trials} per task (single arm: skill installed)`);
  lines.push("Tasks    :");
  for (const task of bench.tasks) {
    const label =
      task.shouldTrigger === undefined
        ? "unlabeled — skipped"
        : task.shouldTrigger
          ? "should trigger"
          : "should NOT trigger (negative control)";
    lines.push(`- ${task.id}: ${label}`);
  }
  lines.push(
    `Output   : ${join(runsRoot, runGroup)}${view.mode === "preview" ? " (not created)" : ""}`,
  );
  lines.push(view.mode === "preview" ? "Dry run — nothing was written." : callsLine(view));
  return lines.join("\n");
}

export function evaluationPlanLines(resolved: ResolvedEvalInputs): string[] {
  const {
    bench,
    target,
    baselineTarget,
    executor,
    judge,
    trials,
    runsRoot,
    runGroup,
    inputMode,
    skillInstallDir,
    promptEstimate,
    competitors,
  } = resolved;
  const {
    agentPreflight,
    plannedCalls,
    maxCalls,
    spendingBudget,
    pairOrder,
    executorTimeoutSeconds,
  } = resolved.preview;
  const scope = resolved.preview.measurementScope!;
  const result = [...resolved.notes],
    log = (line: string) => result.push(line);
  if (resolved.preview.mode === "trigger") {
    log(measurementScopeText(scope));
    log(
      renderTriggerPlan(
        bench,
        target as SkillBundle,
        executor,
        trials,
        runsRoot,
        runGroup,
        skillInstallDir,
        promptEstimate,
        { mode: "preview" },
      ),
    );
    log(renderAgentEnvironment(agentPreflight));
    log(
      "Case preflight: pending; required before execution. Dry run does not execute verifiers or oracles.",
    );
    log(
      competitors.length
        ? `Compete  : ${competitors.map((entry) => entry.name).join(", ")}`
        : "Compete  : alone (recall is an upper bound)",
    );
    log(`Calls    : ${plannedCalls} planned; ceiling ${maxCalls} (agent calls only)`);
    log(`Agent deadline: ${executorDeadlineLabel(executorTimeoutSeconds)} per invocation`);
    if (spendingBudget)
      log(
        `Spending stop lines: ${JSON.stringify(spendingBudget)}; ${spendingBudget.durationSeconds === null ? "checked during calls using delayed local Token snapshots; unknown updates cannot guarantee a cutoff" : "checked between calls"}, in-flight overshoot remains possible`,
      );
  } else {
    log(measurementScopeText(scope));
    log(
      renderPlan(
        bench,
        target,
        executor,
        judge,
        trials,
        runsRoot,
        runGroup,
        inputMode,
        baselineTarget,
        promptEstimate,
        { mode: "preview" },
      ),
    );
    log(renderAgentEnvironment(agentPreflight));
    log(
      "Case preflight: pending; required before execution. Dry run does not execute verifiers or oracles.",
    );
    log(
      `Calls    : ${plannedCalls} planned; ceiling ${maxCalls} (includes both judge orders when enabled)`,
    );
    log(`Pair order: ${pairOrder}; arms remain adjacent`);
    if (spendingBudget)
      log(
        `Spending stop lines: ${JSON.stringify(spendingBudget)}; ${spendingBudget.durationSeconds === null ? "checked during calls using delayed local Token snapshots; unknown updates cannot guarantee a cutoff" : "checked between calls"}, in-flight overshoot remains possible`,
      );
    log(
      `Agent deadline: ${executorDeadlineLabel(executorTimeoutSeconds)} per invocation in both arms`,
    );
    if (skillInstallDir) {
      result.push(...skillComparisonLines(resolved.preview));
      log(
        "Tool     : native untracked-file diff helper in both arms (version 1; environment correction)",
      );
      log(
        "Delivery : complete Skill resources installed " +
          (baselineTarget ? "in both conditions" : "only in treatment") +
          " at " +
          skillInstallDir +
          "/" +
          target.name,
      );
      log(
        "           identical prompts; native discovery is not guaranteed; inherited configuration still applies",
      );
    }
  }
  const workflow = resolved.preview.workflow;
  if (workflow?.some((row) => row.capture === "trigger-only")) {
    log(
      "Workflow acceptance: trigger mode observes Skill reads only. Review execution and coverage are unmeasured.",
    );
  } else if (workflow) {
    log("Workflow acceptance plan (outcomes pending)");
    for (const row of workflow) {
      log(`- ${row.taskId}: ${row.question}`);
      log(`  Expectation: ${row.expectation}`);
      log(
        row.toolSha256
          ? `  Tool: ${row.tool.command} (required SHA-256 ${row.toolSha256})`
          : `  Tool: ${row.tool.command} ${row.tool.version} (required version)`,
      );
      if (row.functionalCommand)
        log(`  Functional command argv: ${JSON.stringify(row.functionalCommand)}`);
      if (row.functionalCommandCheck)
        log(`  Functional preflight: ${functionalPreflight[row.functionalCommandCheck]}`);
      if (row.rulesSources) {
        log(`  Baseline AGENTS.md source: ${row.rulesSources.baseline}`);
        log(`  Treatment AGENTS.md source: ${row.rulesSources.treatment}`);
      }
      log(
        `  Evidence: _transcript.jsonl, final workspace, rules ${row.rulesSources ? row.rules + " in each trial" : row.fixture + "/" + row.rules}${row.previousReview ? `, prior review ${row.fixture}/${row.previousReview}` : ""}`,
      );
      if (row.runtime === "ocr-archive")
        log(
          "  OCR evidence: local delegate events, final file SHA-256, and the restored prior review receipt.",
        );
      log(`  ${row.capture === "unavailable" ? "Unavailable" : "Capture"}: ${row.reason}`);
    }
  }
  return result;
}

export function evaluationPresentation(log?: (line: string) => void): EvalPresentation {
  const output = log ?? (() => {});
  return {
    preview: (resolved, sha256) => {
      for (const line of evaluationPlanLines(resolved)) output(line);
      output(`Plan SHA : ${sha256}`);
      // The preview is where a reader decides whether to spend. Name the exact next
      // command per mode: JSON execution refuses to start without the plan hash, and
      // text execution confirms interactively.
      output(
        `Next     : text mode omits --dry-run and confirms interactively; JSON mode requires --plan-sha ${sha256} --run-group ${resolved.runGroup}.`,
      );
    },
    resolved: (resolved) => {
      for (const note of resolved.notes) output(note);
    },
    dispatch: (resolved) => {
      const {
        bench,
        target,
        baselineTarget,
        executor,
        judge,
        trials,
        runsRoot,
        runGroup,
        inputMode,
        skillInstallDir,
        promptEstimate,
        competitors,
      } = resolved;
      const { agentPreflight, plannedCalls, maxCalls } = resolved.preview;
      const view = { mode: "live", plannedCalls, maxCalls } as const;
      if (resolved.preview.mode === "trigger") {
        output(
          renderTriggerPlan(
            bench,
            target as SkillBundle,
            executor,
            trials,
            runsRoot,
            runGroup,
            skillInstallDir,
            promptEstimate,
            view,
          ),
        );
        output(
          competitors.length
            ? `Compete  : ${competitors.map((entry) => entry.name).join(", ")}`
            : "Compete  : alone (recall is an upper bound)",
        );
      } else
        output(
          renderPlan(
            bench,
            target,
            executor,
            judge,
            trials,
            runsRoot,
            runGroup,
            inputMode,
            baselineTarget,
            promptEstimate,
            view,
          ),
        );
      for (const line of skillComparisonLines(resolved.preview)) output(line);
      output(renderAgentEnvironment(agentPreflight));
    },
    completed: (manifest, resolved) =>
      output(
        "mode" in manifest
          ? renderTriggerSummary(
              manifest as TriggerManifest,
              join(resolved.runsRoot, resolved.runGroup, "manifest.json"),
            )
          : renderSummary(
              manifest as RunManifest,
              join(resolved.runsRoot, resolved.runGroup, "manifest.json"),
            ),
      ),
  };
}
