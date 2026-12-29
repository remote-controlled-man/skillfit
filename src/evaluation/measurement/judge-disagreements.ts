import type { EvidenceAudit } from "./acceptance.js";
import type { SemanticOrder } from "./semantic-judge.js";
import { CONDITIONS } from "./paired-contract.js";

type Grade = NonNullable<EvidenceAudit["pairs"]>[number];
type Assessment = SemanticOrder["baseline"];

// Findings have no persistent IDs. Compare structured claims as a multiset.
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
  const changed = ["correct", "complete", "grounded"] as const;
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
  return {
    taskId: grade.taskId,
    trial: grade.trial,
    baseline,
    treatment,
    impact,
    graderChange,
    judgeChange,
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
