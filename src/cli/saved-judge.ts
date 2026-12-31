import {
  judgeSaved,
  readJudgeReport,
  readTieredReport,
  readBlindReview,
  readReviewRounds,
} from "../evaluation/application/saved-judge.js";
import { withEvaluationInterrupts } from "./evaluation-host.js";
import type { parseArgs } from "node:util";
import type { CLI_OPTIONS } from "./definition.js";

type Flags = ReturnType<typeof parseArgs<{ options: typeof CLI_OPTIONS }>>["values"];
export async function runSavedJudge(positionals: string[], values: Flags) {
  try {
    const allowed = [
      "judge-agent",
      "judge-model",
      "review-from",
      "supplement",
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
      (values["judge-agent"] === undefined && values["judge-model"] !== undefined) ||
      (values["judge-agent"] !== undefined && values["review-from"] !== undefined) ||
      !values["run-group"] ||
      !values["max-calls"]
    )
      throw new Error(
        "Usage: skillfit judge <run-dir> <rubric.json> [--judge-agent <id> [--judge-model <id>]] --run-group <fresh> --max-calls <n> --dry-run",
      );
    const options = {
      run: positionals[1]!,
      rubric: positionals[2]!,
      judgeAgent: values["judge-agent"],
      judgeModel: values["judge-model"],
      reviewFrom: values["review-from"],
      supplement: values.supplement,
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
    const selection = plan.tier && "selection" in plan.tier ? plan.tier.selection : undefined;
    const routing =
      plan.tier && result.calls > 0
        ? await readTieredReport(
            options.run,
            options.rubric,
            options.reviewFrom ?? plan.outputDir,
            options.reviewFrom ? plan.outputDir : undefined,
            options.supplement,
          )
        : undefined;
    function details() {
      if (routing) return [formatTiers(routing)];
      if (!result.pairs.length)
        return [
          "Only confirm if the judge may receive both answers, the task, criteria and selected fixture text.",
          "No token or price limit. No primary reruns or changes to the saved verdict.",
        ];
      return result.pairs.map(
        (p) =>
          `${p.taskId} · trial ${p.trial} · ${p.consistent ? "orders agree" : "orders differ"} · ${p.reviewRequired ? "inspect evidence" : "no review flags"}`,
      );
    }
    if (values.json) console.log(JSON.stringify({ ...result, routing }, null, 2));
    else
      console.log(
        [
          `Saved-answer judge · ${result.status} · advisory only`,
          ...(plan.tier
            ? [
                plan.tier.stage === "first"
                  ? "Grok screening only · no automatic Sonnet calls"
                  : "Sonnet review · disputed pairs only",
              ]
            : []),
          `${plan.answers} saved answers · ${plan.pairs.length} anonymous pairs · AB and BA`,
          `Primary calls: 0 · judge calls planned: ${plan.plannedCalls} · ceiling: ${plan.maxCalls} · actual: ${result.calls}`,
          `Judge: ${plan.judgeAgent} · ${plan.executable ? "CLI available" : "CLI unavailable"} · login and model family not verified by preview`,
          ...(plan.executor.modelIntent?.requested
            ? [
                `Requested model: ${plan.executor.modelIntent.requested} · check account usage and extra charges before confirming.`,
              ]
            : []),
          ...(plan.pairs[0]?.assessment
            ? [
                "Structured v2 · evidence quality, scope of limitations, extra defects and conditional risks.",
              ]
            : []),
          "Assess target, decision, attribution and extra findings. Citation counts: matched / mismatch / unknown.",
          ...plan.pairs.map(
            (p, index) =>
              `${p.taskId} · trial ${p.trial} · ${p.evidenceRanges} excerpts · citations ${p.citations.matched}/${p.citations.mismatch}/${p.citations.unknown} · ${
                Object.values(p.citationAudit ?? {})
                  .flat()
                  .filter((c) => c.short && c.status === "matched").length
              } short matches · 2 judge calls` +
              (selection ? " · " + selection[index]!.reasons.join(", ") : ""),
          ),
          ...details(),
          "Plan SHA: " + plan.sha256,
          "Output: " + plan.outputDir,
          ...(result.status === "completed" && !routing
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
    const [, mode, run, rubric, dir, notes] = positionals;
    const blind = mode === "review";
    if (!blind && values.tiered) {
      if (
        positionals.length !== 5 ||
        !run ||
        !rubric ||
        !dir ||
        Object.entries(values).some(
          ([k, v]) =>
            !["tiered", "json", "second-judge", "supplement"].includes(k) &&
            v !== false &&
            v !== undefined,
        )
      )
        throw new Error(
          "Usage: skillfit report judge <run-dir> <rubric.json> <first-dir> --tiered [--json]",
        );
      const r = await readTieredReport(run, rubric, dir, values["second-judge"], values.supplement);
      return console.log(values.json ? JSON.stringify(r, null, 2) : formatTiers(r));
    }
    if (!blind && values.rounds !== undefined) {
      if (
        positionals.length !== 2 ||
        Object.entries(values).some(
          ([k, v]) => !["json", "rounds"].includes(k) && v !== false && v !== undefined,
        )
      )
        throw new Error("Usage: skillfit report judge --rounds <rounds.json> [--json]");
      const r = await readReviewRounds(values.rounds);
      if (values.json) return console.log(JSON.stringify(r, null, 2));
      const lines = [
        `Offline review · ${r.rounds.length} rounds · ${r.explanation.tasks} distinct tasks · descriptive only`,
        ...r.rounds.map(
          (x, i) =>
            `R${i + 1} saved adoption: ${x.savedDecision} · saved passes ${x.saved.baseline} → ${x.saved.treatment}${x.supplied ? " · using supplied regrade (unverified)" : ""}`,
        ),
        ...decisionLines(
          r.explanation,
          r.rounds.flatMap((x) => x.reasons),
        ),
        ...checkLines(r.checks),
        ...r.rounds.map(
          (x, i) =>
            `R${i + 1} order differences · ${x.summary.orderChanges.conclusion} conclusion · ${x.summary.orderChanges.assessment} assessment · ${x.summary.orderChanges.evidenceOnly} wording or references only`,
        ),
      ];
      return console.log(
        withPolicy(
          lines,
          r.rounds.flatMap((r) => r.reasons),
        ),
      );
    }
    if (
      positionals.length !== (blind ? 6 : 5) ||
      !run ||
      !rubric ||
      !dir ||
      Object.entries(values).some(([k, v]) => k !== "json" && v !== false && v !== undefined)
    )
      throw new Error(
        blind
          ? "Usage: skillfit report review <run-dir> <rubric.json> <index.json> <notes.md> [--json]"
          : "Usage: skillfit report judge <run-dir> <rubric.json> <judge-dir> [--json]",
      );
    if (blind) {
      const result = await readBlindReview(run, rubric, dir, notes!);
      return console.log(values.json ? JSON.stringify(result, null, 2) : formatReview(result));
    }
    const result = await readJudgeReport(run, rubric, dir);
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    console.log(formatJudgeReport(result));
  } catch (error) {
    judgeError(error, values.json);
  }
}

function formatTiers(r: Awaited<ReturnType<typeof readTieredReport>>) {
  type Stage = (typeof r.pairs)[number]["first"];
  const describe = (stage: Stage) => {
    if (!stage.valid) return "no double-order conclusion";
    const votes = (values: string[]) => [...new Set(values)].join(" / ");
    const side = (arm: typeof stage.baseline) =>
      votes(arm.targets) +
      " (" +
      votes(arm.decisions) +
      ")" +
      (arm.grounded.includes(false) ? " [check grounding]" : "");
    const mismatch = stage.graderDisagreements.join(", ");
    const uncertain = [...new Set([...stage.baseline.uncertain, ...stage.treatment.uncertain])];
    return [
      "baseline " + side(stage.baseline) + " vs treatment " + side(stage.treatment),
      "grader " + stage.graderChange + ", judge " + stage.judgeChange,
      ...(mismatch ? ["grader differs on " + mismatch] : []),
      ...(uncertain.length ? ["check " + uncertain.join(", ")] : []),
    ].join(" · ");
  };
  const count = r.pairs.filter((p) => p.needsReview).length;
  return [
    "Tiered review · offline analysis · 0 additional calls · saved adoption: " +
      r.savedDecision +
      " (unchanged)",
    r.firstModel +
      " · " +
      r.firstStatus +
      " · " +
      r.firstValidCalls +
      "/" +
      r.firstCallsRecorded +
      " valid receipts including supplements",
    count +
      "/" +
      r.pairs.length +
      " pairs flagged · " +
      (r.unassessed
        ? "second pass blocked by missing orders or execution errors"
        : r.sonnetCalls +
          " Sonnet calls if escalated · " +
          r.savedSonnetCalls +
          " saved vs " +
          2 * r.pairs.length +
          " for all pairs"),
    ...(r.secondPlanSha256
      ? [
          r.secondModel +
            " · " +
            r.secondStatus +
            " · " +
            r.secondValidCalls +
            "/" +
            r.secondCallsRecorded +
            " valid saved receipts · selection based on Grok and saved grades only",
        ]
      : []),
    ...r.pairs.flatMap((p) => [
      p.taskId +
        " trial " +
        p.trial +
        " · " +
        p.outcome +
        " · " +
        (p.reasons.join(", ") || "no escalation"),
      "  Grok: " + describe(p.first) + " · " + (p.first.receipts.join(", ") || "no receipts"),
      ...(p.second
        ? ["  Sonnet: " + describe(p.second) + " · " + p.second.receipts.join(", ")]
        : []),
      ...(p.remaining.length ? ["  Inspect: " + p.remaining.join(", ")] : []),
    ]),
    ...(count && !r.secondPlanSha256 && !r.unassessed
      ? [
          "Inspect flagged receipts manually or preview Sonnet separately:",
          "skillfit judge <run-dir> <rubric.json> --review-from <first-dir> " +
            (r.pairs.some((p) => p.first.receipts.some((f) => f.startsWith("supplement/")))
              ? "--supplement <dir> "
              : "") +
            "--run-group <fresh> --max-calls " +
            r.sonnetCalls +
            " --dry-run",
        ]
      : []),
    "Manual checks: " +
      (r.pairs
        .filter((p) => p.outcome === "manual")
        .map((p) => p.taskId + "#" + p.trial)
        .join(", ") || "none outstanding beyond pending pairs"),
    "No changes to grades or adoption. Inspect code for disputed behavior.",
  ].join("\n");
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
    ...decisionLines(report.explanation, report.reasons),
    citationHeadline(report.citationSummary),
    ...(pairs.some((p) => p.savedCitationScope === "summary")
      ? [
          "Legacy summary-only flags preserved. Citation counts include a fresh offline check of findings.",
        ]
      : []),
    `Shared target misses: ${
      pairs
        .filter((p) => p.sharedMiss)
        .map((p) => p.taskId + "#" + p.trial)
        .join(", ") || "none"
    }`,
    `Judge regressions: ${tasks("judge-regression") || "none"}`,
    `Grader regressions to recheck: ${tasks("regression-disputed") || "none"}`,
  ];
  if (pairs[0]?.structured) {
    const byImpact = (impact: string) =>
      pairs
        .filter((p) => p.structured?.impact === impact)
        .map((p) => p.taskId + "#" + p.trial)
        .join(", ") || "none";
    const risks = pairs.flatMap(
      (p) =>
        p.structured?.comparison?.lostRisks.map((id) => p.taskId + "#" + p.trial + " " + id) ?? [],
    );
    lines.splice(
      lines.indexOf(citationHeadline(report.citationSummary)) + 1,
      0,
      "Structured review · both orders",
      "Material gains: " + byImpact("material-gain"),
      "Regressions: " + byImpact("regression") + " · mixed: " + byImpact("mixed"),
      "Evidence only: " +
        byImpact("evidence-only") +
        " · disputed gains: " +
        byImpact("gain-disputed"),
      "Unresolved: " + byImpact("unresolved"),
      "Conditional risks no longer mentioned: " + (risks.join(", ") || "none"),
      "Target and decision only",
    );
  }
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
    if (p.structured) {
      title.push("structured " + p.structured.impact);
      const delta = p.structured.comparison;
      if (delta?.gainedExtras.length) title.push("new defects: " + delta.gainedExtras.join(", "));
      if (delta?.lostExtras.length) title.push("missing defects: " + delta.lostExtras.join(", "));
      if (delta?.gainedRisks.length) title.push("new risks: " + delta.gainedRisks.join(", "));
      if (delta?.lostRisks.length) title.push("missing risks: " + delta.lostRisks.join(", "));
    }
    if (p.graderChange !== p.judgeChange)
      title.push(`grader ${p.graderChange} → judge ${p.judgeChange}`);
    if (p.regressedChecks.length) title.push("checks down: " + names(p.regressedChecks));
    if (p.scoreDelta !== null && p.scoreDelta < 0)
      title.push("score " + Number(p.scoreDelta.toPrecision(4)));
    if (p.citationChange === "improved" || p.citationChange === "regressed")
      title.push("citations " + p.citationChange);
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
      if (p.structured) {
        const notes = p.structured[arm];
        parts.push(
          "evidence " + unique(notes.map((n) => n.evidence)),
          "limitation " + unique(notes.map((n) => n.limitation)),
        );
        for (const field of ["extras", "risks"] as const)
          if (notes.some((n) => n[field].length))
            parts.push(field + " " + unique(notes.map((n) => n[field].join(", ") || "none")));
      }
      lines.push(parts.join(" · "), ...citationFlags(arm, p.citationAudit[arm]));
    }
  }

  return withPolicy(lines, report.reasons);
}

type Review = Awaited<ReturnType<typeof readBlindReview>>;

type Explanation = Review["explanation"];
function checkLines(checks: Awaited<ReturnType<typeof readReviewRounds>>["checks"]) {
  if (!checks) return [];
  const lines = ["User-selected tasks · Judge observations"];
  const rate = (s: typeof checks.extras.baseline) =>
    s.count + "/" + (s.total - s.unknown) + (s.unknown ? " (" + s.unknown + " unknown)" : "");
  for (const [label, row] of [
    ["False blocks", checks.nonBlocking],
    ["Target misses", checks.defects],
    ["Additional defects identified", checks.extras],
  ] as const) {
    if (row.baseline.total)
      lines.push(label + " · " + rate(row.baseline) + " → " + rate(row.treatment));
  }
  return lines;
}
function decisionLines(summary: Explanation, reasons: Review["reasons"]) {
  const { baseline: b, treatment: t, pairs, gains, review, gainBreakdown: g } = summary;
  type Row = Explanation["rows"][number];
  const id = (p: Row) =>
    (summary.pairs > summary.tasks ? "R" + p.round + " " : "") + p.taskId + "#" + p.trial;
  const details = (p: Row) => {
    const data = [];
    if (p.targetChange !== "tied") data.push("target " + p.targetChange);
    if (p.decisionChange !== "tied") data.push("decision support " + p.decisionChange);
    if (p.lostDefects.length) data.push("missing defect IDs " + p.lostDefects.join(", "));
    if (p.newDefects.length) data.push("new defect IDs " + p.newDefects.join(", "));
    if (p.lostRisks.length) data.push("risk no longer mentioned " + p.lostRisks.join(", "));
    if (p.citationChange === "improved" || p.citationChange === "regressed")
      data.push("citations " + p.citationChange);
    if (p.baseline.quality !== p.treatment.quality)
      data.push("reasoning " + p.baseline.quality + " → " + p.treatment.quality);
    if (p.baseline.local) data.push("baseline caveat is local");
    if (p.baseline.taskLimit || p.treatment.taskLimit) data.push("task-wide limitation");
    if (p.actionChanged) data.push(p.actions.baseline + " → " + p.actions.treatment);
    if (p.checkRegression) data.push("saved grade, score or check declined");
    if (p.blockingUncertain) data.push("blocking claim needs verification");
    if (p.unstableDifference || p.uncertainIds.length)
      data.push(
        "extra findings unsettled" +
          (p.uncertainIds.length ? " (" + p.uncertainIds.join(", ") + ")" : ""),
      );
    if (p.conflict) {
      if (p.disputedDefects.length)
        data.push("notes and judge differ on defects " + p.disputedDefects.join(", "));
      if (p.disputedRisks.length)
        data.push("notes and judge differ on risks " + p.disputedRisks.join(", "));
      const differences = new Set(
        [p.baseline, p.treatment]
          .filter((a) => a.noteConflict)
          .map(
            (a) =>
              `notes ${a.blind?.target}/${a.blind?.decision} vs judge ${a.target}/${a.decision}`,
          ),
      );
      data.push(...differences);
      if (p.actions.baseline && !p.actionChanged && p.actions.treatment)
        data.push("both " + p.actions.baseline);
    }
    return data.join(" · ") || "cause unconfirmed · inspect saved checks";
  };
  const question = (p: Row) =>
    p.priority === "risk"
      ? "Does this conditional risk matter?"
      : p.priority === "criteria"
        ? "Which interpretation does the task require?"
        : "Does this change the outcome or require a fix?";
  const groups = new Map<string, Row[]>();
  for (const p of review) {
    const key = JSON.stringify([p.taskId, p.priority, p.lostRisks, p.lostDefects, p.newDefects]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }
  const queue = Array.from(groups.values()).flatMap((rows) => [
    "  " + rows[0]!.taskId + " · " + question(rows[0]!),
    ...rows.map(
      (p) =>
        `    ${id(p)} · ${details(p)} · ${[...(p.receipts ?? []), ...(p.noteLine ? ["notes line " + p.noteLine] : [])].join(" / ")}`,
    ),
  ]);
  const policy = new Set(reasons.map((r) => r.code));
  const why = [];
  if (policy.has("QUALITY_GAIN_UNPROVEN")) why.push("quality gain unproven");
  if (policy.has("INSUFFICIENT_SCALE")) why.push("too few graded pairs or tasks");
  if (policy.has("VALIDATION_NOT_DECLARED")) why.push("no predeclared validation");
  if (policy.has("POLICY_NOT_PREDECLARED")) why.push("policy not bound before execution");
  const rate = (arm: Explanation["baseline"]) =>
    arm.assessed ? `${arm.core}/${arm.assessed}` : "unknown";
  return [
    summary.advice === "keep-current"
      ? "Keep current · upgrade eligibility not established"
      : summary.advice === "inspect"
        ? "Inspect concerns before adopting"
        : "Eligible under the saved policy · advisory only",
    ...(why.length ? ["Policy: " + why.join(" · ")] : []),
    `Grader passes ${b.passes}/${pairs} → ${t.passes}/${pairs} · target met and decision supported ${rate(b)} → ${rate(t)} assessed`,
    `Review actions changed: ${summary.knownActions ? summary.changedActions + "/" + summary.knownActions : "unknown"} · ${pairs - summary.knownActions} unknown`,
    ...(gains.length
      ? [
          `${g.betterTargetOrDecision} of ${gains.length} grader gains improved target detection or decision support · ${g.uncertain} uncertain · ${g.additionalDefectSignals} with new defect IDs`,
        ]
      : []),
    ...gains.map((p) => `  + ${id(p)} · core ${p.coreChange} · ${details(p)}`),
    "Manual review by priority: " + (groups.size || "no priority items"),
    ...queue,
    ...(summary.sharedMisses.length
      ? ["Both missed the target: " + summary.sharedMisses.map(id).join(", ")]
      : []),
    ...(summary.fullComparisons
      ? [
          `Full comparisons unresolved: ${summary.fullUnresolved}/${summary.fullComparisons} · stable observations above remain advisory`,
        ]
      : []),
    "",
  ];
}

function citationHeadline(c: Review["citationSummary"]) {
  return `Citations: ${c.total} (${c.summary} summary, ${c.findings} findings) · ${c.matched} literal matches (${c.matchedAtLeastEight} at least 8 characters, ${c.shortMatches} short) · ${c.mismatch} mismatch · ${c.unknown} unknown`;
}

function citationFlags(arm: string, refs: Review["pairs"][number]["citationAudit"]["baseline"]) {
  return refs
    .filter((c) => c.status !== "matched" || c.short)
    .map((c) => {
      const location = c.finding === null ? "summary" : "finding " + c.finding;
      const path = c.file
        ? JSON.stringify(c.file).slice(1, -1) + ":" + c.line
        : "unverified location";
      const reason = c.reason ?? "short match (" + c.length + " characters)";
      const lines = c.alternateLines ? " · also found at line " + c.alternateLines.join(", ") : "";
      return `    ${arm} ${location} ref ${c.reference} · ${path} · ${reason}${lines}`;
    });
}

function formatReview(report: Review) {
  const {
    summary: { baseline: b, treatment: t },
    pairs,
  } = report;
  const id = (p: Review["pairs"][number]) => p.taskId + "#" + p.trial;
  const list = (match: (p: Review["pairs"][number]) => boolean) =>
    pairs.filter(match).map(id).join(", ") || "none";
  const gains = pairs
    .filter((p) => p.graderChange === "improved")
    .map((p) => {
      const flags = [id(p), p.impact];
      if (p.citationChange === "improved") flags.push("citations improved");
      if (p.baseline.limitation === "local") flags.push("local limitation");
      return flags.join(" ");
    });
  const lines = [
    "Saved adoption: " + report.savedDecision + " (unchanged) · advisory only · offline",
    ...decisionLines(report.explanation, report.reasons),
    "Transcribed blind notes · no judge orders · labels supplied by reviewer",
    "Saved passes: " + b.saved + " → " + t.saved + " / " + pairs.length,
    ...(report.comparisonBenchSha256
      ? ["Supplied regrade (unverified): " + b.grader + " → " + t.grader + " / " + pairs.length]
      : []),
    citationHeadline(report.citationSummary),
    "Grader gains: " + (gains.join(", ") || "none"),
    "Material gains: " + list((p) => p.impact === "material-gain"),
    "Unresolved: " + list((p) => p.impact === "unresolved"),
    "Shared target misses: " + list((p) => p.sharedMiss),
    "Regressions or mixed results: " +
      list((p) => p.impact === "regression" || p.impact === "mixed"),
    "Conditional risks no longer mentioned: " +
      (pairs
        .filter((p) => p.lostRisks.length)
        .map((p) => id(p) + " " + p.lostRisks.join(", "))
        .join(", ") || "none"),
  ];
  for (const p of pairs) {
    const flags = [
      id(p),
      p.impact,
      "grader " + p.graderChange,
      "target " + p.targetChange,
      "decision " + p.decisionChange,
      "evidence " + p.evidenceChange,
    ];
    if (p.citationChange === "improved" || p.citationChange === "regressed")
      flags.push("citations " + p.citationChange);
    if (p.lostRisks.length) flags.push("missing risk " + p.lostRisks.join(", "));
    lines.push("", [...flags, "notes line " + p.noteLine].join(" · "));
    for (const arm of ["baseline", "treatment"] as const) {
      const a = p[arm];
      const info = [
        arm,
        a.grader ? "pass" : "fail",
        "target " + a.target,
        "decision " + a.decision,
        "evidence " + a.evidence,
      ];
      if (report.comparisonBenchSha256) info.push(a.savedPass ? "saved pass" : "saved fail");
      const failed = p.savedFailedChecks[arm].map((name) => JSON.stringify(name).slice(1, -1));
      if (failed.length) info.push("saved checks failed: " + failed.join(", "));
      if (a.limitation) info.push(a.limitation + " limitation");
      if (a.extras.length) info.push("extra " + a.extras.join(", "));
      if (a.risks.length) info.push("conditional " + a.risks.join(", "));
      lines.push("  " + info.join(" · "), ...citationFlags(arm, p.citationAudit[arm]));
    }
  }
  return withPolicy(lines, report.reasons);
}

function withPolicy(lines: string[], reasons: Review["reasons"]) {
  if (reasons.length)
    lines.push(
      "",
      "Original policy checks (unchanged)",
      ...[...new Set(reasons.map((r) => r.message))].map((reason) => "- " + reason),
    );
  return lines.join("\n");
}
