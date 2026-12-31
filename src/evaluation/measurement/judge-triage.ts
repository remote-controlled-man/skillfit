import { analyzePair } from "./judge-disagreements.js";
import { CONDITIONS } from "./paired-contract.js";
import { reviewSignals } from "./review-explanation.js";
import type { SemanticOrder } from "./semantic-judge.js";

export const FIRST_MODEL = "grok-4.7-medium";
export const SECOND_MODEL = "claude-sonnet-5-6-high";

// Compare direction separately from individual pass bits. A shared grading
// disagreement stays visible even when it cannot distinguish the two versions.
export function triagePair(
  grade: Parameters<typeof analyzePair>[0],
  orders: SemanticOrder[],
  citations: { mismatch: number; unknown: number },
) {
  const pair = analyzePair(grade, orders);
  const signals = reviewSignals(orders);
  const reasons = new Set<string>();
  const graderDisagreements = CONDITIONS.filter((arm) => pair[arm].agreement === "disagree");
  for (const arm of CONDITIONS) {
    const result = pair[arm];
    if (result.orderDifference === "conclusion") reasons.add("order-split");
    if (
      orders.some((o) => o[arm].findings.some((f) => f.blocking)) &&
      result.changedChecks.some((k) => k === "grounded" || k === "correct")
    )
      reasons.add("unstable-blocker");
    if (
      result.targets.some((x) => x === "unknown" || x === "partial") ||
      result.decisions.some((x) => x === "disputed" || x === "unknown")
    )
      reasons.add("unresolved");
    if (orders.some((o) => o[arm].limitation === "task" || o[arm].evidenceQuality === "unknown"))
      reasons.add("insufficient-evidence");
  }
  if (signals.blockingUncertain) reasons.add("unsupported-blocker");
  if (signals.unstableDifference) reasons.add("unstable-findings");
  if (citations.mismatch || citations.unknown) reasons.add("citation-gap");
  if (pair.graderRegression && pair.judgeChange !== "regressed") reasons.add("grader-regression");
  if (pair.judgeChange !== "unresolved" && pair.judgeChange !== pair.graderChange)
    reasons.add("direction-conflict");
  if (
    pair.judgeChange === "tied" &&
    (pair.baseline.targets[0] !== pair.treatment.targets[0] ||
      pair.baseline.decisions[0] !== pair.treatment.decisions[0])
  )
    reasons.add("mixed-outcome");
  if (
    pair.structured?.comparison?.lostExtras.length ||
    pair.structured?.comparison?.lostRisks.length
  )
    reasons.add("lost-finding");
  const side = (arm: keyof SemanticOrder) => ({
    targets: pair[arm].targets,
    decisions: pair[arm].decisions,
    orderDifference: pair[arm].orderDifference,
    grounded: orders.map((o) => o[arm].grounded),
    evidence: orders.map((o) => o[arm].evidenceQuality ?? null),
    uncertain: signals.uncertainByArm[arm],
  });
  return {
    reasons: [...reasons],
    graderDisagreements,
    graderChange: pair.graderChange,
    lostFindings: [
      ...(pair.structured?.comparison?.lostExtras ?? []),
      ...(pair.structured?.comparison?.lostRisks ?? []),
    ].sort(),
    judgeChange: pair.judgeChange,
    baseline: side("baseline"),
    treatment: side("treatment"),
  };
}

type View = ReturnType<typeof triagePair>;

export function remainingDisputes(first: View, second: View) {
  const reasons = new Set<string>();
  for (const p of [first, second]) {
    for (const reason of p.reasons) {
      if (!["direction-conflict", "grader-regression", "lost-finding"].includes(reason))
        reasons.add(reason);
    }
  }
  for (const arm of CONDITIONS) {
    if (
      first[arm].targets[0] !== second[arm].targets[0] ||
      first[arm].decisions[0] !== second[arm].decisions[0]
    )
      reasons.add("judge-disagreement");
  }
  if (first.lostFindings.join("/") !== second.lostFindings.join("/"))
    reasons.add("judge-disagreement");
  return [...reasons];
}
