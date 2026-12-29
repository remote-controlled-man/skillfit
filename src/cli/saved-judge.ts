import { judgeSaved, readJudgeReport } from "../evaluation/application/saved-judge.js";
import { withEvaluationInterrupts } from "./evaluation-host.js";
import type { parseArgs } from "node:util";
import type { CLI_OPTIONS } from "./definition.js";

type Flags = ReturnType<typeof parseArgs<{ options: typeof CLI_OPTIONS }>>["values"];
export async function runSavedJudge(positionals: string[], values: Flags) {
  try {
    const allowed = [
      "judge-agent",
      "judge-model",
      "max-calls",
      "run-group",
      "runs-root",
      "dry-run",
      "json",
      "plan-sha",
    ];
    for (const [flag, value] of Object.entries(values))
      if (value !== false && value !== undefined && !allowed.includes(flag))
        throw new Error(`--${flag} is unsupported by judge.`);
    if (
      positionals.length !== 3 ||
      !values["judge-agent"] ||
      !values["run-group"] ||
      !values["max-calls"]
    )
      throw new Error(
        "Usage: skillfit judge <run-dir> <rubric.json> --judge-agent <id> --run-group <fresh> --max-calls <n> --dry-run",
      );
    const options = {
      run: positionals[1]!,
      rubric: positionals[2]!,
      judgeAgent: values["judge-agent"],
      judgeModel: values["judge-model"],
      maxCalls: Number(values["max-calls"]),
      runsRoot: values["runs-root"],
      runGroup: values["run-group"],
      dryRun: values["dry-run"],
      planSha: values["plan-sha"],
    };
    const result = options.dryRun
      ? await judgeSaved(options)
      : await withEvaluationInterrupts(() => judgeSaved(options));
    const { plan } = result;
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else
      console.log(
        [
          `Saved-answer judge · ${result.status} · advisory only`,
          `${plan.answers} saved answers · ${plan.pairs.length} anonymous pairs · AB and BA`,
          `Primary calls: 0 · judge calls planned: ${plan.plannedCalls} · ceiling: ${plan.maxCalls} · actual: ${result.calls}`,
          `Judge: ${plan.judgeAgent} · ${plan.executable ? "CLI available" : "CLI unavailable"} · login and model family not verified by preview`,
          ...(plan.executor.modelIntent?.requested
            ? [
                `Requested model: ${plan.executor.modelIntent.requested} · check account usage and extra charges before confirming.`,
              ]
            : []),
          "Assess target, decision, attribution and extra findings. Citation counts: matched / mismatch / unknown.",
          ...plan.pairs.map(
            (p) =>
              `${p.taskId} · trial ${p.trial} · ${p.evidenceRanges} excerpts · citations ${p.citations.matched}/${p.citations.mismatch}/${p.citations.unknown} · 2 judge calls`,
          ),
          ...(result.pairs.length
            ? result.pairs.map(
                (p) =>
                  `${p.taskId} · trial ${p.trial} · ${p.consistent ? "orders agree" : "orders differ"} · ${p.reviewRequired ? "inspect evidence" : "no review flags"}`,
              )
            : [
                "Only confirm if the judge may receive both answers, the task, criteria and selected fixture text.",
                "No token or price limit. No primary reruns or changes to the saved verdict.",
              ]),
          "Plan SHA: " + plan.sha256,
          "Output: " + plan.outputDir,
          ...(result.status === "completed"
            ? [
                "Compare with saved grades offline: skillfit report judge <run-dir> <rubric.json> <judge-dir>",
              ]
            : []),
        ].join("\n"),
      );
  } catch (error) {
    judgeError(error, values.json);
  }
}

export async function runJudgeReport(positionals: string[], values: Flags) {
  try {
    const [, , run, rubric, dir] = positionals;
    if (
      positionals.length !== 5 ||
      !run ||
      !rubric ||
      !dir ||
      Object.entries(values).some(([k, v]) => k !== "json" && v !== false && v !== undefined)
    )
      throw new Error("Usage: skillfit report judge <run-dir> <rubric.json> <judge-dir> [--json]");
    const result = await readJudgeReport(run, rubric, dir);
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    console.log(formatJudgeReport(result));
  } catch (error) {
    judgeError(error, values.json);
  }
}

function judgeError(error: unknown, json: boolean) {
  if (!json) throw error;
  console.log(
    JSON.stringify({
      schemaVersion: 1,
      kind: "skillfit.saved-judge-error",
      status: "error",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  if (!process.exitCode) process.exitCode = 2;
}

function formatJudgeReport(report: Awaited<ReturnType<typeof readJudgeReport>>) {
  const { pairs, summary: s } = report;
  const { baseline: b, treatment: t, orderChanges: o } = s;
  const tasks = (impact: string) =>
    pairs
      .filter((p) => p.impact === impact)
      .map((p) => p.taskId + "#" + p.trial)
      .join(", ");
  const lines = [
    `Saved adoption: ${report.savedDecision} (unchanged) · advisory only · offline`,
    `Judge regressions: ${tasks("judge-regression") || "none"}`,
    `Grader regressions to recheck: ${tasks("regression-disputed") || "none"}`,
  ];
  for (const [key, label] of [
    ["judge-gain", "Judge gains"],
    ["gain-disputed", "Grader gains to recheck"],
    ["unresolved", "Unresolved"],
  ] as const) {
    const ids = tasks(key);
    if (ids) lines.push(label + ": " + ids);
  }
  const rate = (count: number, total: number) => (total ? count + "/" + total : "unknown");
  lines.push(
    "",
    "Passes (baseline → treatment)",
    `Grader: ${b.grader}/${pairs.length} → ${t.grader}/${pairs.length}`,
    `Judge: ${rate(b.judge, b.assessed)} → ${rate(t.judge, t.assessed)} · both orders require target met and decision supported`,
    `Grader / judge disagreements: ${s.disagreements}/${s.answers} answers · unresolved: ${s.unresolved}`,
    `Pair direction changes: ${s.directionChanges}/${pairs.length} · unresolved pairs: ${s.unresolvedPairs}`,
    `Order changes: ${o.conclusion} conclusion · ${o.assessment} assessment · ${o.evidenceOnly} evidence only`,
    `Saved review flags: ${pairs.filter((p) => p.reviewRequired).length}/${pairs.length} pairs · details below`,
  );
  const unique = (list: string[]) => [...new Set(list)].join(" → ");
  const outcome = (pass: boolean | null) => (pass === null ? "?" : pass ? "pass" : "fail");
  const names = (checks: string[]) =>
    checks.map((name) => JSON.stringify(name).slice(1, -1)).join(", ");
  for (const p of pairs) {
    const title = [`${p.taskId} trial ${p.trial}`, p.impact];
    if (p.graderChange !== p.judgeChange)
      title.push(`grader ${p.graderChange} → judge ${p.judgeChange}`);
    if (p.regressedChecks.length) title.push("checks down: " + names(p.regressedChecks));
    if (p.scoreDelta !== null && p.scoreDelta < 0)
      title.push("score " + Number(p.scoreDelta.toPrecision(4)));
    if (p.citations.mismatch || p.citations.unknown)
      title.push(`citations: ${p.citations.mismatch} mismatch, ${p.citations.unknown} unknown`);
    lines.push("", [...title, p.receipts.join(" / ")].join(" · "));
    for (const arm of ["baseline", "treatment"] as const) {
      const a = p[arm];
      const details = [...a.changedChecks, ...(a.findingsChanged ? ["findings"] : [])];
      const failed = names(p.failedChecks[arm]);
      const parts = [
        `  ${arm.padEnd(9)} grader ${outcome(a.grader)}` + (failed ? " (" + failed + ")" : ""),
        `judge ${outcome(a.judge)} (${unique(a.targets)}, ${unique(a.decisions)})`,
        a.agreement,
      ];
      if (a.orderDifference !== "none")
        parts.push(
          "order: " + a.orderDifference + (details.length ? " (" + details.join(", ") + ")" : ""),
        );
      if (a.uncertainFinding) parts.push("uncertain finding");
      lines.push(parts.join(" · "));
    }
  }
  if (report.reasons.length)
    lines.push(
      "",
      "Original policy checks (unchanged)",
      ...[...new Set(report.reasons.map((r) => r.message))].map((reason) => "- " + reason),
    );
  return lines.join("\n");
}
