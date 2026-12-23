import { escapeMarkdown, workflowCells } from "./workflow-report.js";
import { workflowStatus, type WorkflowSummary } from "../bench/gates/summary.js";
import { measurementScopeText } from "../evaluation/measurement/scope.js";
import { renderModelIdentityLines } from "../agents/observation/model-identity.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readEvaluationReport } from "./evaluation-report.js";
import type { EvalReportOptions } from "./eval-component.js";
import { agentEnvironmentReportLines } from "../agents/preflight-contract.js";
import { renderSingleArmReport } from "./eval-single-arm-report.js";
import {
  CONCLUSIVE_TASKS,
  CONCLUSIVE_TRIALS,
  formatP,
  formatPp1,
} from "../evaluation/measurement/report.js";
import {
  completeCost,
  renderCostLines,
  type CostMetric,
  type CostPopulation,
} from "../evaluation/measurement/costs.js";
import { renderInvocationCostLines } from "../evaluation/measurement/invocation-costs.js";
import {
  parseEvalReport,
  type Counts,
  type ReportRow,
  type ReportData,
} from "../evaluation/records/manifest.js";
export { parseEvalReport } from "../evaluation/records/manifest.js";

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

export function passRate(value: Pick<Counts, "passes" | "trials">): string {
  return `${value.passes}/${value.trials} (${value.trials === 0 ? "n/a" : `${Math.round((100 * value.passes) / value.trials)}%`})`;
}

function tableRow(value: ReportRow): string {
  return `| ${escapeMarkdown(value.id)} | ${passRate(value.baseline)} | ${passRate(value.treatment)} | ${value.baseline.errors}/${value.treatment.errors} | ${formatPp1(value.deltaPassRate)} | ${value.verdict} |`;
}

function score(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function replicatedTaskCount(report: ReportData): number {
  return report.tasks.filter(
    (t) => Math.min(t.baseline.trials, t.treatment.trials) >= CONCLUSIVE_TRIALS,
  ).length;
}

function decisionNotes(report: ReportData): string[] {
  const notes: string[] = [];
  if (report.experiment && report.experiment.status !== "completed") {
    return [
      "No installation decision: the frozen experiment stopped or did not complete its declared calls. Inspect _session.json, _calls.jsonl and the error receipts; repair the inputs/environment, then declare a fresh run. Retain this run without adding replacement samples.",
    ];
  }
  if (report.executor.kind === "mock") {
    return ["No installation decision: this synthetic run only checks the harness."];
  }
  if (report.overall.baseline.trials === 0) {
    notes.push(
      "No installation decision: no graded pairs. Repair the execution or verifier environment first.",
    );
  } else if (report.overall.verdict === "inconclusive") {
    notes.push(
      "No installation recommendation from this run. Inconclusive means insufficient evidence to distinguish benefit from variation; it does not mean ineffective.",
    );
  } else {
    notes.push(
      report.overall.verdict === "effective"
        ? "The statistical quality result favors treatment on this bench; it does not by itself establish installation value."
        : "The statistical quality result favors baseline on this bench; review the regressions before enabling this configuration for these tasks.",
    );
  }
  notes.push(
    `Scope: ${report.bench.taskCount} evaluated task(s), this target hash and executor configuration. A single task does not establish general OSS contribution quality.`,
  );
  if (replicatedTaskCount(report) < CONCLUSIVE_TASKS) {
    notes.push(
      "No installation recommendation: this run is below 8 tasks × 5 graded pairs and is indicative. Freeze a varied task set and trial count before a separate validation run; do not keep adding trials until significance appears.",
    );
  }
  if (report.overall.baseline.errors + report.overall.treatment.errors > 0) {
    notes.push(
      "Executor/verifier errors removed pairs. Inspect the raw error receipts before spending more calls.",
    );
  }
  const saturated = report.tasks.filter(
    (t) => t.baseline.trials > 0 && t.baseline.passes / t.baseline.trials >= 0.9,
  );
  if (saturated.length > 0) {
    notes.push(
      `Observed baseline saturation: ${saturated.map((t) => t.id).join(", ")}. Retain these as regression controls; add independent real failures to measure lift.`,
    );
  }
  if (
    report.tasks.some(
      (t) => t.baseline.trials > 0 && t.baseline.passes === 0 && t.treatment.passes === 0,
    )
  ) {
    notes.push(
      "Some tasks failed in both arms. Inspect facet misses, dependencies and the issue-to-check contract before interpreting the pass-rate floor as task difficulty.",
    );
  }
  if (report.target.kind === "skill") {
    notes.push(
      report.baselineTarget
        ? "Skill revision comparison: baseline contains the previous complete Skill and treatment contains the target version. Results describe revision effects, not installation benefit over no Skill. A positive delta does not guarantee non-regression on unseen tasks. Inspect per-run read observations and separate positive/negative trigger tests."
        : report.skillDelivery
          ? "Complete Skill resources were installed only in treatment. Task outcomes include native discovery; inspect per-run activation/transcript receipts and run separate positive/negative trigger tests. Installation does not guarantee activation, and inherited agent configuration still applies."
          : "Activation is unmeasured by this paired run: Skill content was force-injected. Run separate trigger tests with relevant requests and negative controls before an installation decision.",
    );
  }
  if (report.baselineTarget) {
    const regressions = report.tasks.filter(
      (task) => task.deltaPassRate < 0 || (task.scoreDelta !== null && task.scoreDelta < 0),
    );
    if (regressions.length > 0) {
      notes.push(
        `Observed task regressions: ${regressions.map((task) => task.id).join(", ")}. Inspect their outcomes and checks before accepting the revision, even if the pooled verdict favors treatment.`,
      );
    }
  }
  if (!report.overall.baseline.tokens || !report.overall.treatment.tokens) {
    notes.push(
      "Token overhead is unavailable. Elapsed time or prompt-size estimates do not establish token cost.",
    );
  } else if (
    [report.overall.baseline, report.overall.treatment].some(
      (c) =>
        !c.tokenCoverage || c.tokenCoverage.input < c.trials || c.tokenCoverage.output < c.trials,
    )
  ) {
    notes.push(
      "Token coverage is partial or unrecorded. Available usage totals cannot establish complete token overhead.",
    );
  } else {
    notes.push(
      "Recorded token usage is shown below; it is not a billing estimate or a statistically established cost effect.",
    );
  }
  return notes;
}

type PairedEvaluation = Exclude<
  Awaited<ReturnType<typeof readEvaluationReport>>,
  { evaluationType: unknown }
>;
type PairedAssessment = Extract<PairedEvaluation, { quality: unknown }>;

function pairedWorkflowObservations(result: PairedAssessment) {
  if (!result.evidence.verified || !result.evidence.workflow?.length) return [];
  const rows = new Map(
    result.evidence.workflow.map((row) => [`${row.taskId}/${row.trial}/${row.arm}`, row]),
  );
  return (result.evidence.pairs ?? []).flatMap((pair) => {
    const prefix = `${pair.taskId}/${pair.trial}`;
    const baseline = rows.get(`${prefix}/baseline`);
    const treatment = rows.get(`${prefix}/treatment`);
    if (
      !baseline ||
      !treatment ||
      !pair.baseline.executorInvoked ||
      !pair.treatment.executorInvoked
    )
      return [];
    const status = workflowStatus(baseline);
    const shared = status !== "passed" && status === workflowStatus(treatment) ? status : null;
    const missingEvidenceErrors =
      shared === "unknown"
        ? Number(baseline.missingEvidenceError === true) +
          Number(treatment.missingEvidenceError === true)
        : 0;
    const changedChecks: typeof pair.changedChecks = [];
    if (pair.graded) {
      for (const check of baseline.checks) {
        const other = treatment.checks.find(({ name }) => name === check.name);
        if (
          other &&
          check.status !== "unknown" &&
          other.status !== "unknown" &&
          check.status !== other.status
        )
          changedChecks.push({
            name: check.name,
            change: other.status === "failed" ? "regressed" : "improved",
          });
      }
    }
    return [{ baseline, treatment, shared, missingEvidenceErrors, changedChecks }];
  });
}

type WorkflowObservations = ReturnType<typeof pairedWorkflowObservations>;

function observedTaskChanges(result: PairedAssessment, workflow: WorkflowObservations) {
  // A failed audit can retain partial pairs; only a verified audit supports trial attribution.
  const pairs = result.evidence.verified ? (result.evidence.pairs ?? []) : [];
  return result.quality.tasks.map((task) => {
    const taskPairs = pairs.filter((pair) => pair.taskId === task.id && pair.graded);
    const workflowPairs = workflow.filter((pair) => pair.baseline.taskId === task.id);
    const sharedFailure = workflowPairs.some((pair) => pair.shared === "failed");
    const sharedUnknown = workflowPairs.some((pair) => pair.shared === "unknown");
    const checks = (change: "improved" | "regressed") => [
      ...new Set([
        ...(change === "regressed" ? task.regressedFacets : task.improvedFacets).map((f) => f.name),
        ...[...taskPairs, ...workflowPairs].flatMap((pair) =>
          pair.changedChecks.filter((c) => c.change === change).map((c) => c.name),
        ),
      ]),
    ];
    const regressedChecks = checks("regressed"),
      improvedChecks = checks("improved");
    const regressed =
      (task.regressedPairs ?? 0) > 0 ||
      task.deltaPassRate < 0 ||
      (task.scoreDelta ?? 0) < 0 ||
      regressedChecks.length > 0 ||
      taskPairs.some((pair) => (pair.scoreDelta ?? 0) < 0);
    const improved =
      (task.improvedPairs ?? 0) > 0 ||
      task.deltaPassRate > 0 ||
      (task.scoreDelta ?? 0) > 0 ||
      improvedChecks.length > 0 ||
      taskPairs.some((pair) => (pair.scoreDelta ?? 0) > 0);
    const errors = task.baseline.errors + task.treatment.errors;
    const attributed = task.regressedPairs !== null && task.improvedPairs !== null;
    return {
      task,
      regressed,
      improved,
      errors,
      regressedChecks,
      improvedChecks,
      attributed,
      sharedFailure,
      sharedUnknown,
    };
  });
}

function comparisonEvidence(result: PairedAssessment, evidencePrefix: string): string[] {
  if (!result.evidence.verified)
    return [
      "Per-trial evidence is unavailable: native evidence is unverified. No trial paths are inferred from aggregate counts.",
      "",
    ];
  const pairs = result.evidence.pairs ?? [];
  const priority = (pair: (typeof pairs)[number]) =>
    pair.graded &&
    ((pair.baseline.passed && !pair.treatment.passed) ||
      (pair.scoreDelta ?? 0) < 0 ||
      pair.changedChecks.some((c) => c.change === "regressed"))
      ? 0
      : !pair.graded
        ? 1
        : 2;
  const lines = [
    "## Run evidence",
    "",
    evidencePrefix
      ? `Evidence links open the saved run under \`${evidencePrefix}\`.`
      : "Evidence references are relative to [run], the native run directory (inside a portable package: run/).",
    "",
  ];
  for (const pair of [...pairs].sort((a, b) => priority(a) - priority(b))) {
    const outcome = (arm: typeof pair.baseline) =>
      !arm.executorInvoked
        ? "not invoked (ungraded)"
        : arm.error !== null
          ? "error (ungraded)"
          : arm.passed
            ? "passed"
            : "failed";
    const checks = pair.changedChecks.map((c) => `${escapeMarkdown(c.name)}: ${c.change}`);
    lines.push(
      `- **${escapeMarkdown(pair.taskId)} / trial ${pair.trial}**: ${outcome(pair.baseline)} → ${outcome(pair.treatment)}${checks.length ? `; ${checks.join("; ")}` : ""}.`,
    );
    for (const arm of ["baseline", "treatment"] as const) {
      const prefix = `${pair.taskId}/${arm}/trial-${pair.trial}`;
      const references = [
        ["receipt", "_result.json"],
        ["output", "_output.md"],
        ["verifier", "_verifier.txt"],
        ["error", "_executor-error.txt"],
      ].flatMap(([label, file]) => {
        const relativePath = `${prefix}/${file}`;
        return existsSync(join(result.evidence.runDir, relativePath))
          ? [`[${label}](${evidencePrefix}${relativePath})`]
          : [];
      });
      lines.push(`  - ${arm}: ${references.join(" · ")}`);
    }
  }
  return [...lines, ""];
}

function workflowEvidence(result: PairedAssessment): string[] {
  const rows = result.evidence.verified ? result.evidence.workflow : undefined;
  if (!rows?.length) return [];
  const link = (name: string, path: string) =>
    `[${name}](${path.split("/").map(encodeURIComponent).join("/")})`;
  return [
    "## Workflow acceptance",
    "",
    "Functional checks, Skill reads, and workflow checks have separate evidence. Links are relative to the native run directory.",
    ...(result.evidence.skillReads?.length
      ? [
          "See [Skill read evidence](#skill-read-evidence) for the recorded read status and transcript diagnostics.",
        ]
      : []),
    "",
    "| Scenario / trial | Function | Skill read | Workflow | Checks | Evidence |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => {
      const { functional, status, checks } = workflowCells(row);
      const evidence = [
        row.verifier && link("verifier", row.verifier),
        row.transcript && link("command transcript", row.transcript),
        row.priorReview && link("prior review", row.priorReview),
        link("workspace", `${row.taskId}/${row.arm}/trial-${row.trial}`),
      ].filter(Boolean);
      const read = row.skillRead === null ? "Unknown" : row.skillRead ? "Observed" : "Not observed";
      return `| ${escapeMarkdown(row.taskId)} / ${row.arm} ${row.trial} | ${functional} | ${read} | ${status} | ${checks} | ${evidence.join(" · ")} |`;
    }),
    "",
  ];
}

type CatalogPair = NonNullable<PairedAssessment["evidence"]["skillCatalogs"]>[number];

export function skillUseSummary(result: Pick<PairedAssessment, "identity" | "evidence">) {
  const { skillGoal, skillReads, verified } = result.evidence;
  if (!verified || !skillReads?.length) return;
  const expected = skillReads.filter((row) => result.identity.baseline || row.arm === "treatment");
  if (!expected.length) return;
  const observed = expected.filter((row) => row.status === "observed").length;
  const unknown = expected.filter((row) => row.status === "unknown").length;
  const labels = {
    auto: "Automatic activation",
    explicit: "Requested use",
    workflow: "Real workflow",
  };
  const label = skillGoal ? labels[skillGoal] : "Installed Skill";
  const counts = `${observed}/${expected.length} installed runs with a read observed, ${expected.length - observed - unknown} not observed, ${unknown} unknown.`;
  const limit =
    observed < expected.length
      ? " Without confirmed reads, you cannot attribute score changes in those runs to the Skill body."
      : " A read alone does not prove benefit.";
  const scope =
    skillGoal === "workflow" && !result.evidence.workflow?.length
      ? " No separate workflow checks recorded. Task scores alone cannot confirm the steps ran."
      : "";
  return label + " · " + counts + limit + scope;
}

export function catalogWarning(rows: CatalogPair[] = []): string | undefined {
  const differences = rows.filter((row) => row.status === "different");
  const first = differences[0];
  if (first?.status !== "different") {
    if (rows.some((row) => row.status === "unknown"))
      return "Catalog comparison unknown. Check the original native run and CODEX_HOME for matching session evidence.";
    return;
  }
  const { added, removed } = first.otherSkills;
  const countLabel = (n: number, label: string) => n && `${n} ${label}${n === 1 ? "" : "s"}`;
  const summary = [
    countLabel(added, "additional Skill"),
    countLabel(removed, "missing Skill"),
    countLabel(first.pluginSources.added, "additional plugin source"),
    countLabel(first.pluginSources.removed, "missing plugin source"),
    countLabel(first.changedDescriptions, "changed description"),
    first.unexpectedTarget &&
      (first.baseline?.sameNameElsewhere || first.treatment?.sameNameElsewhere
        ? "a same-name Skill outside the planned location"
        : "unexpected target visibility"),
  ]
    .filter(Boolean)
    .join(", ");
  const count = rows.length > 1 ? ` (${differences.length}/${rows.length} pairs affected)` : "";
  return `Attribution limited${count} — ${escapeMarkdown(first.taskId)} trial ${first.trial} shows ${summary} in treatment vs baseline. The comparison cannot isolate the Skill's effect.`;
}

function catalogEvidence(rows: CatalogPair[] = []): string[] {
  if (!rows.length) return [];
  const arm = (value: CatalogPair["baseline"]) =>
    value
      ? `${value.skills} Skills, ${value.pluginSources} plugin sources, target ${value.target ? "listed" : "absent"}${value.sameNameElsewhere ? ", same name elsewhere" : ""} (${value.source === "receipt" ? "receipt, original" : "local"} session line ${value.line})`
      : "Unknown (no matching catalog)";
  return [
    "## Skill and plugin catalogs",
    "",
    "Codex opening catalogs show availability. They do not establish Skill reads or plugin calls. Counts exclude the planned project Skill only in the change columns. Plugin sources come from the listed Skill paths. Local sessions are outside the sealed run.",
    "",
    "| Task / trial | Baseline | Treatment | Other Skills | Plugin sources | Attribution check |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => {
      const changes =
        row.status === "unknown"
          ? "Unknown | Unknown | Unknown"
          : `+${row.otherSkills.added} / -${row.otherSkills.removed}${row.changedDescriptions ? ` (${row.changedDescriptions} descriptions changed)` : ""} | +${row.pluginSources.added} / -${row.pluginSources.removed} | ${row.status === "matched" ? "Catalogs match outside target" : "Attribution limited"}`;
      return `| ${escapeMarkdown(row.taskId)} / ${row.trial} | ${arm(row.baseline)} | ${arm(row.treatment)} | ${changes} |`;
    }),
    "",
  ];
}

function skillReadEvidence(result: PairedAssessment): string[] {
  const rows = result.evidence.verified ? result.evidence.skillReads : undefined;
  if (!rows?.length) return [];
  const statuses = { observed: "Observed", "not-observed": "Not observed", unknown: "Unknown" };
  const unavailable = {
    "missing-invocation": "No sealed Agent invocation with a terminal record.",
    "missing-transcript": "No sealed transcript was retained.",
    "missing-protocol": "No saved Skill-read detection protocol.",
    "unsupported-protocol":
      "The saved protocol is unsupported or does not bind the installed Skill.",
    "missing-workspace": "The original Agent work directory or its recorded alias is unavailable.",
    "unreadable-transcript": "The sealed transcript could not be read.",
  };
  const issues = {
    "invalid-event": "Malformed or unsupported transcript event",
    "unsupported-command": "Unsupported command for static Skill-read detection",
    "unconfirmed-skill-read": "Skill read command did not report successful completion",
    "unconfirmed-command-chain": "Command chain did not report successful completion",
    "missing-session-start": "Session start missing",
    "missing-turn-completion": "Turn completion missing",
    "unfinished-command": "Command completion missing",
    "invocation-failed": "Agent invocation ended with an error",
  };
  const at = (lines: number[]) => {
    if (!lines.length) return "";
    const extra = lines.length > 12 ? ` (+${lines.length - 12} in JSON)` : "";
    return ` (line${lines.length === 1 ? "" : "s"} ${lines.slice(0, 12).join(", ")})${extra}`;
  };
  return [
    "## Skill read evidence",
    "",
    "Saved read status is shown separately from offline diagnosis of sealed transcripts. Line numbers start at 1. Skill discovery in the Agent catalog and workflow execution are separate observations.",
    "",
    "| Task / arm / trial | Saved Skill read | Offline diagnosis | Evidence |",
    "| --- | --- | --- | --- |",
    ...rows.map(({ taskId, arm, trial, status, diagnostic, transcript }) => {
      const notes: string[] = [];
      if (diagnostic.source === "unavailable") notes.push(unavailable[diagnostic.reason]);
      else {
        if (diagnostic.status !== status)
          notes.push(`The offline detector reports ${statuses[diagnostic.status]}.`);
        if (diagnostic.status === "observed")
          notes.push(`Registered Skill read detected${at(diagnostic.eventLines)}.`);
        else if (diagnostic.complete)
          notes.push("Complete command trace. No registered Skill read detected.");
        else notes.push("No registered Skill read could be confirmed.");
        for (const issue of diagnostic.issues)
          notes.push(`${issues[issue.reason]}${at(issue.lines)}.`);
      }
      const link = transcript
        ? `[transcript](${transcript.split("/").map(encodeURIComponent).join("/")})`
        : "—";
      return `| ${escapeMarkdown(taskId)} / ${arm} ${trial} | ${statuses[status]} | ${notes.join(" ")} | ${link} |`;
    }),
    "",
  ];
}

function comparisonCosts(result: PairedAssessment): string[] {
  const costs = result.costs.populations;
  if (!costs)
    return [
      "### Invocation costs",
      "",
      "All-invocation accounting is unrecorded; no complete token or elapsed comparison is inferred.",
      "",
    ];
  const populations = costs.attempts;
  const total = (population: CostPopulation, metric: CostMetric) => {
    const measure = population.metrics[metric];
    if (population.runs === 0 || measure.coverage.final + measure.coverage.partial === 0)
      return "unrecorded";
    const value =
      metric === "durationSeconds" ? measure.knownTotal.toFixed(3) : String(measure.knownTotal);
    return `${completeCost(population, metric) ? "" : ">= "}${value}`;
  };
  const coverage = (population: CostPopulation, metric: CostMetric) => {
    const value = population.metrics[metric].coverage;
    return `${value.final}/${value.partial}/${value.unknown}`;
  };
  const lines = [
    "### Invocation costs",
    "",
    "All agent invocations, including errors and excluded partners. Coverage is final/partial/unknown; >= marks a lower bound.",
    `- Invoked B/T: ${populations.baseline.runs}/${populations.treatment.runs}; Not invoked B/T: ${costs.notInvoked.baseline}/${costs.notInvoked.treatment}.`,
    "",
    "| Measure | Baseline | Treatment | Observed total change | Coverage B/T |",
    "|---|---:|---:|---:|---|",
  ];
  const metrics: [CostMetric, string][] = [
    ["input", "Input tokens"],
    ["cachedInput", "Cached input tokens"],
    ["uncachedInput", "Uncached input tokens"],
    ["output", "Output tokens"],
    ["durationSeconds", "Elapsed seconds"],
  ];
  for (const [metric, label] of metrics) {
    const change = result.costs.changes?.attempts?.[metric]?.totalChangeFraction ?? null;
    const delta = change === null ? "n/a" : `${change > 0 ? "+" : ""}${(change * 100).toFixed(1)}%`;
    lines.push(
      `| ${label} | ${total(populations.baseline, metric)} | ${total(populations.treatment, metric)} | ${delta} | ${coverage(populations.baseline, metric)} / ${coverage(populations.treatment, metric)} |`,
    );
  }
  lines.push(
    "",
    "Descriptive totals only, not billing or a statistically established efficiency gain. Per-success measures and separate judge usage remain in Cost accounting below.",
    "",
  );
  return lines;
}

function suggestedNextSteps(
  result: PairedEvaluation,
  hasRegressions: boolean,
  workflow: WorkflowObservations = [],
): string[] {
  const actions: string[] = [];
  const reasons = new Set(result.acceptance.reasons.map((reason) => reason.code));
  const errors =
    "quality" in result
      ? result.quality.tasks.reduce(
          (total, { baseline, treatment }) => total + baseline.errors + treatment.errors,
          0,
        )
      : 0;
  const missingEvidenceErrors = workflow.reduce(
    (total, pair) => total + pair.missingEvidenceErrors,
    0,
  );
  const onlyMissingEvidence =
    result.status === "completed" && errors > 0 && errors === missingEvidenceErrors;
  if (reasons.has("EXECUTION_ERRORS") && !onlyMissingEvidence)
    actions.push(
      "inspect the execution/verifier errors and retained receipts; repair the environment or inputs before declaring a fresh run. Keep stopped records intact.",
    );
  else if (result.status === "stopped" || result.status === "incomplete")
    actions.push(
      "inspect the retained session, ledger and stop reason before planning a fresh run. Keep this run intact; do not append replacement samples.",
    );
  if (workflow.some((pair) => pair.shared === "failed"))
    actions.push(
      "inspect workflow activation and execution in the affected trials before scheduling more calls.",
    );
  if (workflow.some((pair) => pair.shared === "unknown"))
    actions.push("collect missing workflow evidence for both arms before scheduling more calls.");
  if (
    "quality" in result &&
    result.evidence.skillCatalogs?.some((row) => row.status === "different")
  )
    actions.push(
      "align the Skill and plugin catalogs in both arms and check target visibility before attributing a change to the Skill.",
    );
  if (hasRegressions)
    actions.push("inspect the regressed tasks and checks before accepting this change.");
  if (
    "quality" in result &&
    result.evidence.skillGoal === "explicit" &&
    result.evidence.skillReads?.some(
      (row) => (result.identity.baseline || row.arm === "treatment") && row.status !== "observed",
    )
  )
    actions.push(
      "check the Skill read evidence and any missing dependencies before interpreting the requested-use comparison.",
    );
  if (reasons.has("COST_LIMIT_EXCEEDED"))
    actions.push(
      "review all-invocation spending per successful task against the declared cost limits.",
    );
  if (!result.evidence.verified)
    actions.push("inspect the audit findings; unverified records cannot authorize adoption.");
  if (
    "quality" in result &&
    (reasons.has("INSUFFICIENT_SCALE") || reasons.has("VALIDATION_NOT_DECLARED"))
  )
    actions.push(
      `plan a separate independent validation with at least ${result.acceptance.policy.minTasks} tasks × ${result.acceptance.policy.minTrialsPerTask} graded pairs per task, frozen before execution. Authorize its spending separately; do not add trials until significance.`,
    );
  if (result.acceptance.eligibleForUpgrade)
    actions.push(
      "review the candidate within the declared validation scope before any manual adoption.",
    );
  return actions.length
    ? actions
    : ["review the adoption conditions below before deciding whether to use this change."];
}

function comparisonSummary(result: PairedEvaluation, evidencePrefix: string): string[] {
  const workflow = "quality" in result ? pairedWorkflowObservations(result) : [];
  const tasks = "quality" in result ? observedTaskChanges(result, workflow) : [];
  const regressions = tasks.filter((item) => item.regressed);
  const list = (items: typeof tasks) =>
    items.length ? items.map(({ task }) => escapeMarkdown(task.id)).join(", ") : "none recorded";
  const lines = [
    "## Comparison summary",
    "",
    `- State: ${result.status}`,
    `- Evidence: ${result.evidence.verified ? "verified" : "unverified"}`,
    `- Acceptance: ${result.acceptance.decision}; eligible for upgrade: ${result.acceptance.eligibleForUpgrade ? "yes" : "no"}; automatic upgrade: no`,
  ];
  if (!("quality" in result)) {
    const records: [string, string][] = [
      ["session", "_session.json"],
      ["ledger", "_calls.jsonl"],
      ["plan", "_plan.json"],
    ];
    const references = records.flatMap(([label, file]) =>
      existsSync(join(result.evidence.runDir, file)) ? [`[${label}](${file})`] : [],
    );
    lines.push(
      "- Graded comparison: unavailable; no completed paired result is retained.",
      `- Next: ${suggestedNextSteps(result, false)[0]}`,
      `- Retained records (unverified): ${references.join(" · ") || "none available"}. References are relative to [run], the native run directory.`,
      "",
    );
    return lines;
  }
  const hasRegressions = regressions.length > 0 || result.quality.regressedPairs > 0;
  const warning = catalogWarning(result.evidence.skillCatalogs);
  if (warning) lines.push(`- **${warning}**`);
  const use = skillUseSummary(result);
  if (use) lines.push(`- ${use}`);
  const nextSteps = suggestedNextSteps(result, hasRegressions, workflow);
  const observed = (change: "improved" | "regressed") => {
    const items = tasks.filter((item) => (change === "regressed" ? item.regressed : item.improved));
    const pairs =
      change === "regressed" ? result.quality.regressedPairs : result.quality.improvedPairs;
    if (items.length === 0 && pairs > 0)
      return `task-level attribution unrecorded (${pairs} ${change} pass/fail pairs)`;
    return `${list(items)}${pairs > 0 && tasks.some((item) => !item.attributed) ? "; paired attribution incomplete" : ""}`;
  };
  lines.push(
    `- Observed regressions: ${observed("regressed")}`,
    `- Observed improvements: ${observed("improved")}`,
    `- No observed change: ${list(tasks.filter((item) => item.attributed && !item.regressed && !item.improved && !item.sharedFailure && !item.sharedUnknown && item.task.baseline.trials > 0))}`,
    ...(tasks.some((item) => !item.attributed)
      ? [`- Pair attribution unrecorded: ${list(tasks.filter((item) => !item.attributed))}`]
      : []),
    `- Next: ${nextSteps[0]}`,
  );
  for (const { baseline, treatment, shared } of workflow) {
    if (!shared) continue;
    const issue =
      shared === "failed" ? "Required workflow failed" : "Required workflow evidence missing";
    const describe = (label: string, row: WorkflowSummary) => {
      const checks = row.checks
        .filter((check) => check.status === shared)
        .map(
          ({ name, detail }) =>
            `${escapeMarkdown(name)}: ${escapeMarkdown(detail.replaceAll(result.evidence.runDir, "[run]"))}`,
        );
      return `${label} (${shared === "failed" ? "Failed" : "Unknown"}): ${checks.join(" · ")}`;
    };
    lines.push(
      `- ${issue} in both arms: ${escapeMarkdown(baseline.taskId)} / trial ${baseline.trial}. Function B/T: ${baseline.functional}/${treatment.functional}. ${describe("Baseline", baseline)} | ${describe("Treatment", treatment)}`,
    );
  }
  if ("quality" in result) {
    const quality = result.quality;
    const pairs = quality.tasks.reduce((count, task) => count + task.baseline.trials, 0);
    const errors = quality.tasks.reduce(
      (counts, task) => [counts[0]! + task.baseline.errors, counts[1]! + task.treatment.errors],
      [0, 0],
    );
    lines.push(
      `- Execution/verifier errors B/T: ${errors[0]}/${errors[1]}; excluded from the quality comparison.`,
      `- Graded pass/fail pairs: ${quality.improvedPairs} improved, ${quality.regressedPairs} regressed, ${pairs - quality.improvedPairs - quality.regressedPairs} unchanged; error pairs excluded.`,
      `- Statistical quality verdict: ${quality.statisticalVerdict}. Observed changes alone do not establish a Skill effect or equivalence.`,
      "",
      "| Task | Observed change | Pass B/T | Errors B/T | Checks to inspect |",
      "|---|---|---|---|---|",
    );
    const priority = (item: (typeof tasks)[number]) =>
      item.regressed
        ? 0
        : item.errors
          ? 1
          : item.sharedFailure || item.sharedUnknown
            ? 2
            : item.improved
              ? 3
              : 4;
    for (const item of [...tasks].sort((a, b) => priority(a) - priority(b))) {
      const { task } = item;
      const changes = [
        item.regressed ? "regressed" : "",
        item.improved ? "improved" : "",
        item.sharedFailure ? "workflow failed in both arms" : "",
        item.sharedUnknown ? "workflow evidence missing in both arms" : "",
      ]
        .filter(Boolean)
        .join("; ");
      const checks = [
        ...item.regressedChecks.map((name) => `${escapeMarkdown(name)}: regressed`),
        ...item.improvedChecks.map((name) => `${escapeMarkdown(name)}: improved`),
      ];
      lines.push(
        `| ${escapeMarkdown(task.id)} | ${changes || (task.baseline.trials ? (item.attributed ? "no observed change" : "pair attribution unrecorded") : "ungraded")}${item.errors ? "; execution/verifier errors" : ""} | ${task.baseline.passes}/${task.baseline.trials} / ${task.treatment.passes}/${task.treatment.trials} | ${task.baseline.errors}/${task.treatment.errors} | ${checks.join("; ") || "none recorded"} |`,
      );
    }
    lines.push(
      "",
      ...workflowEvidence(result),
      ...catalogEvidence(result.evidence.skillCatalogs),
      ...skillReadEvidence(result),
      ...comparisonCosts(result),
      ...comparisonEvidence(result, evidencePrefix),
    );
  }
  lines.push(
    "## Suggested next steps",
    "",
    ...nextSteps.map((step) => `- ${step}`),
    "",
    "## Adoption conditions",
    "",
    ...result.acceptance.reasons.map(
      (reason) =>
        `- \`${reason.code}\`: ${escapeMarkdown(reason.message.replaceAll(result.evidence.runDir, "[run]"))}`,
    ),
    "",
  );
  return lines;
}

export function renderEvalMarkdown(
  report: ReportData,
  introduction: readonly string[] = [],
): string {
  const lines = [`# skillfit evaluation: ${escapeMarkdown(report.target.name)}`, ""];
  if (report.executor.kind === "mock") {
    lines.push(
      "> **Synthetic harness run.** These numbers do not measure an agent or Skill effect.",
      "",
    );
  }
  lines.push(...introduction, measurementScopeText(report.measurementScope), "");
  lines.push(
    `- Run: ${escapeMarkdown(report.runGroup)} (${escapeMarkdown(report.createdAt)})`,
    `- Target: ${escapeMarkdown(report.target.kind)}; SHA-256 \`${report.target.sha256}\``,
    ...(report.baselineTarget
      ? [
          `- Baseline Skill: ${escapeMarkdown(report.baselineTarget.name)} (previous version); SHA-256 \`${report.baselineTarget.sha256}\``,
        ]
      : []),
    `- Bench: ${escapeMarkdown(report.bench.name)} (${report.bench.taskCount} ${report.bench.taskCount === 1 ? "task" : "tasks"}); SHA-256 \`${report.bench.sha256}\``,
    `- Executor: ${escapeMarkdown(report.executor.kind)} / ${escapeMarkdown(report.executor.model)}`,
    `- Trials: ${report.trials} per condition`,
    `- Input: ${report.inputMode ?? "snapshot (legacy manifest; not recorded)"}`,
    ...(report.skillDelivery
      ? [
          "- Delivery: complete Skill installed " +
            (report.baselineTarget ? "in both conditions" : "in treatment") +
            " at " +
            escapeMarkdown(report.skillDelivery.installDir),
        ]
      : []),
    ...(report.experiment
      ? [
          `- Session: ${report.experiment.status}; ${report.experiment.callsStarted}/${report.experiment.plannedCalls} calls started, ${report.experiment.callsFinished} finished; ceiling ${report.experiment.maxCalls}`,
          `- Frozen plan SHA-256: \`${report.experiment.planSha256}\``,
        ]
      : []),
    "",
    "| Task | Baseline | Treatment | Errors B/T | Δpass | Verdict |",
    "|---|---:|---:|---:|---:|---|",
    ...report.tasks.map(tableRow),
    tableRow(report.overall),
    "",
    "## Statistical readout",
    "",
    `- Overall verdict: **${report.overall.verdict}** — ${escapeMarkdown(report.overall.verdictReason)}`,
    `- Discordant pairs: ${report.overall.improved} improved, ${report.overall.regressed} regressed; McNemar exact p=${formatP(report.overall.mcnemarP)}`,
  );
  if (report.overall.deltaCi) {
    const ci = report.overall.deltaCi;
    lines.push(
      `- Δpass 95% paired-bootstrap CI (${ci.resamples} resamples): [${formatPp1(ci.lo)}, ${formatPp1(ci.hi)}]`,
    );
    lines.push(
      `- Observed Δpass CI half-width: ±${((ci.hi - ci.lo) * 50).toFixed(1)}pp; not a validated minimum detectable effect.`,
    );
  } else {
    lines.push("- Δpass 95% CI: n/a (no graded pairs)");
  }
  if (report.overall.scoreDeltaCi) {
    const ci = report.overall.scoreDeltaCi;
    lines.push(
      `- Δscore 95% paired-bootstrap CI (${ci.resamples} resamples): [${formatPp1(ci.lo)}, ${formatPp1(ci.hi)}]`,
    );
  }
  if (
    (report.overall.deltaCi && report.overall.deltaCi.lo === report.overall.deltaCi.hi) ||
    (report.overall.scoreDeltaCi &&
      report.overall.scoreDeltaCi.lo === report.overall.scoreDeltaCi.hi)
  ) {
    lines.push(
      "- The bootstrap interval collapsed on the observed tasks; this does not establish zero uncertainty or validated effect resolution.",
    );
  }
  if (replicatedTaskCount(report) < CONCLUSIVE_TASKS) {
    lines.push(
      `- Scale: ${report.bench.taskCount} ${report.bench.taskCount === 1 ? "task" : "tasks"} × ${report.trials} ${report.trials === 1 ? "trial" : "trials"} per condition; below the conclusive bar (${CONCLUSIVE_TASKS} tasks × ${CONCLUSIVE_TRIALS} trials). Treat broader claims as indicative even if the within-bench verdict is statistically significant.`,
    );
    lines.push(
      `- Completed scale: ${replicatedTaskCount(report)} task(s) have at least ${CONCLUSIVE_TRIALS} graded pairs after exclusions.`,
    );
  }
  if (report.overall.treatment.skillReads) {
    lines.push(
      "",
      "## Native Skill-read observations",
      "",
      "| Task / arm | Read observed | Read unobserved | Unknown |",
      "|---|---:|---:|---:|",
    );
    for (const item of [...report.tasks, report.overall])
      for (const arm of ["baseline", "treatment"] as const) {
        const reads = item[arm].skillReads;
        if (reads)
          lines.push(
            `| ${escapeMarkdown(item.id)} / ${arm} | ${reads.observed} | ${reads.unobserved} | ${reads.unknown} |`,
          );
      }
    lines.push(
      "",
      "Observed means a long-body read was detected. Unobserved means no body read was detected; the description may still have been in the catalog. Counts cover surviving graded pairs only. A read does not establish benefit. These are not trigger precision or recall.",
      ...(introduction.includes("## Skill read evidence")
        ? []
        : [
            "Per-trial reasons and line references require verified native receipts and sealed transcripts.",
          ]),
      "",
    );
  }
  lines.push(
    "",
    "## Checks and graded scores",
    "",
    "| Task | Baseline mean check score | Treatment mean check score | Δscore |",
    "|---|---:|---:|---:|",
    ...report.tasks.map(
      (t) =>
        `| ${escapeMarkdown(t.id)} | ${score(t.baseline.meanScore)} | ${score(t.treatment.meanScore)} | ${t.scoreDelta === null ? "n/a" : formatPp1(t.scoreDelta)} |`,
    ),
  );
  for (const task of report.tasks) {
    if (task.facets.length === 0) continue;
    lines.push(
      "",
      `### ${escapeMarkdown(task.id)}`,
      "",
      "| Check | Baseline pass rate (graded observations) | Treatment pass rate (graded observations) |",
      "|---|---:|---:|",
      ...task.facets.map(
        (f) =>
          `| ${escapeMarkdown(f.name)} | ${f.baselineTrials === 0 ? "n/a" : `${score(f.baselinePassRate)} (n=${f.baselineTrials})`} | ${f.treatmentTrials === 0 ? "n/a" : `${score(f.treatmentPassRate)} (n=${f.treatmentTrials})`} |`,
      ),
    );
  }
  if (report.tasks.every((t) => t.facets.length === 0)) {
    lines.push("", "No per-check observations recorded.");
  }
  lines.push(
    "",
    "## Installation decision and next steps",
    "",
    ...decisionNotes(report).map((note) => `- ${escapeMarkdown(note)}`),
  );
  if (report.overall.baseline.tokens && report.overall.treatment.tokens) {
    const cell = (c: Counts, field: "input" | "output"): string =>
      `${c.tokens![field]} (${c.tokenCoverage ? `${c.tokenCoverage[field]}/${c.trials} runs` : "coverage unrecorded"})`;
    lines.push(
      "",
      "| Recorded token totals (field coverage) | Baseline | Treatment |",
      "|---|---:|---:|",
      `| Input | ${cell(report.overall.baseline, "input")} | ${cell(report.overall.treatment, "input")} |`,
      `| Output | ${cell(report.overall.baseline, "output")} | ${cell(report.overall.treatment, "output")} |`,
    );
  }
  lines.push("", ...renderModelIdentityLines(report.modelIdentities));
  lines.push("", "## Cost accounting", "");
  if (report.overall.costs) lines.push(...renderCostLines(report.overall.costs));
  else
    lines.push(
      "Cache partitions and all-invocation costs were not recorded in this legacy manifest. Missing usage is unknown; the report does not infer it from prompt size or treat it as zero.",
    );
  if (report.invocationCosts) lines.push("", ...renderInvocationCostLines(report.invocationCosts));
  lines.push("", "## Warnings", "");
  if (report.warnings.length === 0) lines.push("- None");
  else lines.push(...report.warnings.map((warning) => `- ${escapeMarkdown(warning)}`));
  lines.push(
    "",
    "The verdict follows [the skillfit metrics protocol](https://github.com/remote-controlled-man/skillfit/blob/main/docs/reference/metrics.md). Review the pinned manifest before comparing runs.",
    "",
  );
  return lines.join("\n");
}

export async function runEvalReport(
  inputPath: string,
  log: (line: string) => void = console.log,
  options: EvalReportOptions = {},
): Promise<void> {
  const result = await readEvaluationReport(inputPath, options);
  if ("evaluationType" in result) {
    log(renderSingleArmReport(result));
    return;
  }
  log(renderPairedReport(result));
}

export function renderPairedReport(result: PairedEvaluation, evidencePrefix = ""): string {
  const root = result.evidence.runDir;
  const safe = (message: string) => escapeMarkdown(message.replaceAll(root, "[run]"));
  const lines: string[] = [];
  if (result.manifest) {
    const path = result.manifest.path;
    if (statSync(path).size > MAX_MANIFEST_BYTES)
      throw new Error(`Evaluation manifest exceeds ${MAX_MANIFEST_BYTES} bytes`);
    lines.push(
      renderEvalMarkdown(
        {
          ...parseEvalReport(JSON.parse(readFileSync(path, "utf8"))),
          modelIdentities: result.modelIdentities,
        },
        comparisonSummary(result, evidencePrefix),
      ),
    );
  } else {
    lines.push(
      `# skillfit evaluation: ${result.status} run`,
      "",
      ...comparisonSummary(result, evidencePrefix),
      `- State: ${result.status}`,
      "- No completed paired comparison is available. Retained spending is not a quality verdict.",
    );
    if (result.session?.stopReason)
      lines.push(`- Stop reason: ${safe(String(result.session.stopReason))}`);
    if ("startedAgentDispatches" in result.costs)
      lines.push(
        `- Started agent dispatches: ${result.costs.startedAgentDispatches}`,
        `- Missing or invalid invocation receipts: ${result.costs.invocationsWithUnknownReceipts}`,
      );
    lines.push("", "## Retained costs", "", ...renderCostLines(result.costs.populations));
    lines.push("", ...renderInvocationCostLines(result.invocationCosts));
  }
  if (!result.manifest) lines.push("", ...renderModelIdentityLines(result.modelIdentities));
  lines.push(
    "",
    "## Evidence and acceptance",
    "",
    `- State: ${result.status}`,
    `- Native evidence: ${result.evidence.verified ? "verified" : "unverified"}`,
    `- Acceptance: ${result.acceptance.decision}`,
    `- Eligible for upgrade: ${result.acceptance.eligibleForUpgrade ? "yes" : "no"}`,
    "- Automatic upgrade: no",
  );
  for (const reason of result.acceptance.reasons)
    lines.push(`- ${reason.code}: ${safe(reason.message)}`);
  for (const reason of result.evidence.reasons) lines.push(`- Audit: ${safe(reason)}`);
  lines.push(
    ...agentEnvironmentReportLines(result.agentPreflight).map((line) => `- ${safe(line)}`),
  );
  if (result.casePreflight) {
    const gate = result.casePreflight as {
      status?: unknown;
      summary?: { failures?: unknown; warnings?: unknown; unknown?: unknown };
    };
    if (
      typeof gate.status === "string" &&
      gate.summary &&
      [gate.summary.failures, gate.summary.warnings, gate.summary.unknown].every(
        (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
      )
    ) {
      lines.push(
        `- Case preflight: ${safe(gate.status)}; ${gate.summary.failures} failure(s), ${gate.summary.warnings} warning(s), ${gate.summary.unknown} unknown(s)`,
      );
    } else
      lines.push(
        "- Case preflight: invalid or unavailable metadata; inspect the unverified JSON record.",
      );
  }
  if (result.inputSnapshot) {
    const archive = result.inputSnapshot as {
      cost?: { durationMs?: unknown; files?: unknown; bytes?: unknown };
    };
    if (
      archive.cost &&
      [archive.cost.files, archive.cost.bytes, archive.cost.durationMs].every(
        (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
      )
    ) {
      lines.push(
        `- Sealed input cost: ${archive.cost.files} files; ${archive.cost.bytes} bytes; ${archive.cost.durationMs}ms local sealing; 0 model calls`,
      );
    } else
      lines.push(
        "- Sealed input cost: invalid or unavailable metadata; no copy-cost total inferred.",
      );
  }
  return lines.join("\n") + "\n";
}
