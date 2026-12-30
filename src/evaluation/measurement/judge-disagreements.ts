import type { EvidenceAudit } from "./acceptance.js";
import { incompleteReasoning, type SemanticOrder } from "./semantic-judge.js";
import { CONDITIONS } from "./paired-contract.js";

type Grade = NonNullable<EvidenceAudit["pairs"]>[number];
type Assessment = SemanticOrder["baseline"];

// Older findings have no persistent IDs. Compare structured claims as a multiset.
// Also check shared quotes so exchanging two attributions cannot look cosmetic.
function findingChanges(a: Assessment, b: Assessment) {
  function signatures(item: Assessment) {
    const claims: string[] = [],
      full: string[] = [];
    const byQuote = new Map<string, string[]>();
    for (const { quote, evidence, why, ...claim } of item.findings) {
      const key = JSON.stringify(claim);
      claims.push(key);
      full.push(JSON.stringify([key, quote, [...evidence].sort(), why]));
      const group = byQuote.get(quote) ?? [];
      group.push(key);
      byQuote.set(quote, group);
    }
    return { claims, full, byQuote };
  }
  const left = signatures(a),
    right = signatures(b);
  const differ = (x: string[], y: string[]) =>
    JSON.stringify(x.sort()) !== JSON.stringify(y.sort());
  if (differ(left.claims, right.claims)) return "assessment";
  for (const [quote, claims] of left.byQuote) {
    const other = right.byQuote.get(quote);
    if (other && differ(claims, other)) return "assessment";
  }
  return differ(left.full, right.full) ? "evidence-only" : "none";
}

function compareAnswer(grader: boolean, a: Assessment, b: Assessment) {
  const conclusion = a.target !== b.target || a.decision !== b.decision;
  const changed = ["correct", "complete", "grounded", "evidenceQuality", "limitation"] as const;
  const checks = changed.filter((field) => a[field] !== b[field]);
  const findings = findingChanges(a, b);
  const orderDifference = conclusion ? "conclusion" : checks.length ? "assessment" : findings;
  // This diagnostic is deliberately distinct from a judge score or the official verdict.
  const judge =
    conclusion || a.target === "unknown" || ["unknown", "disputed"].includes(a.decision)
      ? null
      : a.target === "met" && a.decision === "supported";
  return {
    grader,
    judge,
    agreement: judge === null ? "unresolved" : judge === grader ? "agree" : "disagree",
    targets: [a.target, b.target],
    decisions: [a.decision, b.decision],
    orderDifference,
    changedChecks: checks,
    findingsChanged: findings === "assessment",
    uncertainFinding: [a, b].some((o) =>
      o.findings.some((f) => f.origin === "unknown" || ["unknown", "disputed"].includes(f.status)),
    ),
  };
}

function change(baseline: boolean | null, treatment: boolean | null) {
  if (baseline === null || treatment === null) return "unresolved";
  return baseline === treatment ? "tied" : treatment ? "improved" : "regressed";
}

// A score or named-check regression remains an adoption concern even when
// both original pass bits were identical. Never cancel it with a judge gain.
function pairImpact(
  grader: ReturnType<typeof change>,
  judge: ReturnType<typeof change>,
  regression: boolean,
) {
  if (judge === "unresolved") return "unresolved";
  if (judge === "regressed") return "judge-regression";
  if (regression) return "regression-disputed";
  if (judge === "improved") return "judge-gain";
  if (grader === "improved") return "gain-disputed";
  return "unchanged";
}

export function analyzePair(grade: Grade, orders: SemanticOrder[]) {
  const side = (arm: keyof SemanticOrder) =>
    compareAnswer(grade[arm].passed, orders[0]![arm], orders[1]![arm]);
  const baseline = side("baseline"),
    treatment = side("treatment");
  const regressedChecks = grade.changedChecks
    .filter((c) => c.change === "regressed")
    .map((c) => c.name);
  const graderChange = change(baseline.grader, treatment.grader);
  const judgeChange = change(baseline.judge, treatment.judge);
  const graderRegression =
    graderChange === "regressed" || regressedChecks.length > 0 || (grade.scoreDelta ?? 0) < 0;
  const impact = pairImpact(graderChange, judgeChange, graderRegression);
  const structured = orders[0]!.baseline.evidenceQuality
    ? structuredComparison(orders, baseline, treatment)
    : undefined;
  return {
    taskId: grade.taskId,
    trial: grade.trial,
    baseline,
    treatment,
    impact,
    ...(structured ? { structured } : {}),
    graderChange,
    judgeChange,
    sharedMiss: [...baseline.targets, ...treatment.targets].every((t) => t === "missed"),
    graderRegression,
    scoreDelta: grade.scoreDelta,
    regressedChecks,
  };
}

export function summarizeDisagreements(rows: ReturnType<typeof analyzePair>[]) {
  const answers = rows.flatMap((p) => CONDITIONS.map((arm) => p[arm]));
  const totals = (arm: keyof SemanticOrder) => ({
    grader: rows.filter((p) => p[arm].grader).length,
    judge: rows.filter((p) => p[arm].judge).length,
    assessed: rows.filter((p) => p[arm].judge !== null).length,
  });
  return {
    answers: answers.length,
    disagreements: answers.filter((a) => a.agreement === "disagree").length,
    unresolved: answers.filter((a) => a.judge === null).length,
    directionChanges: rows.filter(
      (p) => p.judgeChange !== "unresolved" && p.judgeChange !== p.graderChange,
    ).length,
    unresolvedPairs: rows.filter((p) => p.judgeChange === "unresolved").length,
    baseline: totals("baseline"),
    treatment: totals("treatment"),
    orderChanges: {
      conclusion: answers.filter((a) => a.orderDifference === "conclusion").length,
      assessment: answers.filter((a) => a.orderDifference === "assessment").length,
      evidenceOnly: answers.filter((a) => a.orderDifference === "evidence-only").length,
    },
  };
}

// Single, transcribed assessments have no order votes. Keep independent signals
// visible even when an apparent pass gain hides a loss on a different dimension.
interface AssessmentNote {
  target: "met" | "missed" | "unknown";
  decision: "supported" | "overblock" | "underblock" | "unknown" | "disputed";
  evidence: "complete" | "partial" | "unknown";
  extras: string[];
  risks: string[];
  grader: boolean;
  savedPass: boolean;
}

export function compareNotes(b: AssessmentNote, t: AssessmentNote) {
  const lostExtras = b.extras.filter((id) => !t.extras.includes(id));
  const gainedExtras = t.extras.filter((id) => !b.extras.includes(id));
  const lostRisks = b.risks.filter((id) => !t.risks.includes(id) && !t.extras.includes(id));
  const gainedRisks = t.risks.filter((id) => !b.risks.includes(id) && !b.extras.includes(id));
  const graderChange = change(b.grader, t.grader);
  const targetChange = change(
    b.target === "unknown" ? null : b.target === "met",
    t.target === "unknown" ? null : t.target === "met",
  );
  const justified = (a: AssessmentNote) =>
    ["unknown", "disputed"].includes(a.decision) ? null : a.decision === "supported";
  const decisionChange = change(justified(b), justified(t));
  const evidenceChange = change(
    b.evidence === "unknown" ? null : b.evidence === "complete",
    t.evidence === "unknown" ? null : t.evidence === "complete",
  );
  const core = [targetChange, decisionChange];
  const gain = core.includes("improved") || gainedExtras.length > 0;
  const loss = core.includes("regressed") || lostExtras.length > 0;
  function classify() {
    if (loss) return gain ? "mixed" : "regression";
    if (core.includes("unresolved") || (decisionChange === "tied" && b.decision !== t.decision))
      return "unresolved";
    if (gain) return "material-gain";
    if (evidenceChange === "improved" || evidenceChange === "regressed") return "evidence-only";
    if (graderChange === "improved") return "gain-disputed";
    if (graderChange === "regressed") return "regression-disputed";
    return "unchanged";
  }
  return {
    impact: classify(),
    graderChange,
    savedChange: change(b.savedPass, t.savedPass),
    targetChange,
    decisionChange,
    evidenceChange,
    sharedMiss: b.target === "missed" && t.target === "missed",
    lostExtras,
    gainedExtras,
    lostRisks,
    gainedRisks,
  };
}

// Compare root causes only after mapping both presentation orders back to each arm.
function structuredComparison(
  orders: SemanticOrder[],
  baseline: ReturnType<typeof compareAnswer>,
  treatment: ReturnType<typeof compareAnswer>,
) {
  const notes = (arm: keyof SemanticOrder, grader: boolean) =>
    orders.map((order) => {
      const a = order[arm];
      const ids = (kind: "defect" | "risk") =>
        a.findings
          .filter((f) => f.kind === kind && f.status === "supported")
          .map((f) => f.id!)
          .sort();
      return {
        target: a.target === "partial" ? ("unknown" as const) : a.target,
        decision: a.decision,
        evidence: a.evidenceQuality!,
        limitation: a.limitation!,
        extras: ids("defect"),
        risks: ids("risk"),
        grader,
        savedPass: grader,
      };
    });
  const left = notes("baseline", baseline.grader),
    right = notes("treatment", treatment.grader);
  const conflict =
    orders.some((o) => incompleteReasoning(o.baseline) || incompleteReasoning(o.treatment)) ||
    [baseline, treatment].some(
      (a) =>
        a.orderDifference === "conclusion" ||
        a.orderDifference === "assessment" ||
        a.uncertainFinding,
    );
  const comparison = conflict ? null : compareNotes(left[0]!, right[0]!);
  return {
    baseline: left,
    treatment: right,
    comparison,
    impact: comparison?.impact ?? "unresolved",
  };
}
