import { summarizeCitations, citationChange } from "../measurement/citations.js";
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { readComponentJson } from "../../shared/read-json.js";
import { sha256Text } from "../../shared/hash.js";
import { record } from "../../shared/json.js";
import { assessEvaluation } from "./assess.js";
import { savedJudgeOrder } from "./judge-audit.js";
import { savedAnswers, planPair, reviewedPair, auditCitations } from "./saved-answers.js";
import { analyzePair, summarizeDisagreements } from "../measurement/judge-disagreements.js";
import {
  explainPair,
  explainResults,
  reviewActions,
  reviewSignals,
} from "../measurement/review-explanation.js";

export function judgeReader(dir: string) {
  // Only open explicit inputs. A directory recorded by another host is never a read instruction.
  return (name: string) => {
    const path = join(dir, name);
    try {
      if (lstatSync(path).isFile()) return record(readComponentJson(path).value, name);
    } catch {
      /* Keep private JSON out of parse errors. */
    }
    throw new Error("Missing or invalid judge file: " + name);
  };
}

export function judgeBundle(dir: string) {
  const read = judgeReader(dir);
  const result = read("review.json");
  const plan = read("plan.json");
  const { sha256, ...data } = plan;
  if (
    plan.schemaVersion !== 1 ||
    plan.kind !== "skillfit.saved-judge-plan" ||
    sha256 !== sha256Text(JSON.stringify(data)) ||
    !same(result.plan, plan) ||
    result.schemaVersion !== 1 ||
    result.kind !== "skillfit.saved-judge-result" ||
    result.advisoryOnly !== true ||
    plan.advisoryOnly !== true
  )
    throw new Error("Judge plan mismatch. Check plan.json and review.json.");
  return { read, result, plan, sha256 };
}

export async function readJudgeReport(run: string, rubric: string, dir: string) {
  const { read, result, plan, sha256 } = judgeBundle(dir);
  if (result.status !== "completed")
    throw new Error("Completed judge run required. Both orders must be present.");
  const { manifest, audit, pairs, source, comparisonIdentity } = await savedAnswers(
    resolve(run),
    resolve(rubric),
  );
  const { run: recordedPath, ...identity } = record(plan.source, "judge source");
  const calls = pairs.length * 2;
  if (
    typeof recordedPath !== "string" ||
    !same({ ...identity, run: source.run }, source) ||
    !same(plan.orders, ["AB", "BA"]) ||
    plan.answers !== calls ||
    plan.plannedCalls !== calls ||
    !Number.isSafeInteger(plan.maxCalls) ||
    Number(plan.maxCalls) < calls ||
    result.calls !== calls ||
    !Array.isArray(result.pairs) ||
    result.pairs.length !== pairs.length ||
    !Array.isArray(plan.pairs) ||
    plan.pairs.length !== pairs.length
  )
    throw new Error("Judge inputs do not match the source run, rubric or pair count.");
  const planned = plan.pairs,
    reviewed = result.pairs;
  const { acceptance } = assessEvaluation(manifest, audit);
  const rows = pairs.map((pair, i) => {
    const label = pair.taskId + " trial " + pair.trial;
    const grade = audit.pairs?.find((p) => p.taskId === pair.taskId && p.trial === pair.trial);
    // Rebuild older receipts with their original summary-only citation scope.
    const legacy = !("citationAudit" in record(planned[i], "planned pair"));
    if (legacy && pair.structured) throw new Error("Missing structured plan for " + label);
    const expected = planPair(pair, legacy);
    if (!grade?.graded || !same(expected, planned[i]))
      throw new Error("Missing grade or mismatched judge input for " + label);
    const receipts = [1, 2].map((n) => "call-" + (2 * i + n) + ".json");
    const orders = receipts.map((file, index) => {
      const value = read(file);
      try {
        return savedJudgeOrder(value, pair, sha256, index, plan.executor, legacy);
      } catch {
        throw new Error("Invalid judge receipt or order for " + label + " in " + file);
      }
    });
    const review = reviewedPair(expected, orders);
    if (!same(reviewed[i], review))
      throw new Error("review.json contradicts judge receipts for " + label);
    const citationAudit = expected.citationAudit ?? auditCitations(pair);
    return {
      ...analyzePair(grade, orders),
      actions: reviewActions(pair),
      signals: reviewSignals(orders),
      failedChecks: pair.failedChecks,
      receipts,
      reviewRequired: review.reviewRequired,
      citations: expected.citations,
      savedCitationScope: legacy ? "summary" : "all",
      citationAudit,
      citationChange: citationChange(citationAudit),
    };
  });
  return {
    schemaVersion: 1,
    kind: "skillfit.judge-disagreements",
    advisoryOnly: true,
    planSha256: sha256,
    manifestSha256: source.manifestSha256,
    savedBenchSha256: source.benchSha256,
    comparisonSha256: sha256Text(
      JSON.stringify([comparisonIdentity(), source.rubricSha256, plan.judgeAgent, plan.executor]),
    ),
    savedDecision: acceptance.decision,
    explanation: explainResults(
      rows.map((p) => explainPair(p)),
      [acceptance.decision],
    ),
    reasons: acceptance.reasons,
    summary: summarizeDisagreements(rows),
    citationSummary: summarizeCitations(rows),
    pairs: rows,
  };
}
