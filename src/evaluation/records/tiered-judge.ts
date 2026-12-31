import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { sha256Text } from "../../shared/hash.js";
import { record, text } from "../../shared/json.js";
import {
  FIRST_MODEL,
  SECOND_MODEL,
  triagePair,
  remainingDisputes,
} from "../measurement/judge-triage.js";
import { assessEvaluation } from "./assess.js";
import { inspectJudgeOrder } from "./judge-audit.js";
import { savedAnswers, planPair, reviewedPair } from "./saved-answers.js";
import { judgeBundle, judgeReader } from "./saved-judge-report.js";

type Source = Awaited<ReturnType<typeof savedAnswers>>;

function assertReceiptCount(dir: string, expected: number) {
  const names = readdirSync(dir).filter((name) => /^call-\d+\.json$/.test(name));
  if (names.length !== expected)
    throw new Error(
      "Judge receipt count disagrees with the batch. Check for missing or extra orders.",
    );
}

function readStage(
  source: Source,
  dir: string,
  screen?: { selected: Source["pairs"]; binding: object },
  supplement?: string,
) {
  const { read, plan, result, sha256 } = judgeBundle(dir);
  const { run, ...identity } = record(plan.source, "judge source");
  const executor = record(plan.executor, "judge executor");
  const model = screen ? SECOND_MODEL : FIRST_MODEL;
  // Accept a previous full Sonnet run for offline comparison only. A selective
  // second pass is bound to the exact initial receipts and routing decision.
  const subset = screen && plan.tier !== undefined;
  const inputs = subset ? screen.selected : source.pairs;
  if (
    plan.tier !== undefined &&
    !same(plan.tier, screen?.binding ?? { protocol: 1, stage: "first" })
  )
    throw new Error("Tiered judge stage or first-pass evidence mismatch.");
  const hashes: string[] = [];
  if (
    plan.judgeAgent !== "cursor" ||
    executor.kind !== "cli" ||
    executor.model !== model ||
    record(executor.modelIntent, "model intent").requested !== model
  )
    throw new Error("Expected Cursor judge " + model);
  const planned = 2 * inputs.length;
  const count = result.calls;
  const stopped = result.status === "stopped";
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > planned ||
    (!stopped && count !== planned)
  )
    throw new Error("Invalid recorded judge call count.");
  const calls = count + (supplement !== undefined ? 2 : 0);
  assertReceiptCount(dir, count);
  if (
    typeof run !== "string" ||
    !same({ ...identity, run: source.source.run }, source.source) ||
    !same(plan.orders, ["AB", "BA"]) ||
    plan.plannedCalls !== planned ||
    plan.answers !== planned ||
    !Number.isSafeInteger(plan.maxCalls) ||
    Number(plan.maxCalls) < planned ||
    !same(
      plan.pairs,
      inputs.map((p) => planPair(p)),
    ) ||
    (!stopped && result.status !== "completed" && !(result.status === "incomplete" && plan.tier)) ||
    !Array.isArray(result.pairs)
  )
    throw new Error("Tiered judge inputs or counts do not match the sealed answers and rubric.");
  const verified: ReturnType<typeof reviewedPair>[] = [];
  let validCalls = 0;
  const reviews = result.pairs;
  const extra = supplement === undefined ? null : judgeReader(text(supplement, "--supplement"));
  if (supplement !== undefined) assertReceiptCount(supplement, 2);
  const firstExtra = extra?.("call-1.json");
  const slot = inputs.findIndex(
    (p) => p.taskId === firstExtra?.taskId && p.trial === firstExtra.trial,
  );
  if (extra && (!stopped || 2 * slot < count))
    throw new Error("Supplement must match a wholly unstarted pair of a stopped batch.");
  let unassessed = 0;
  const pairs = inputs.map((pair, i) => {
    const { taskId, trial } = pair;
    const grade = source.audit.pairs?.find((g) => g.taskId === taskId && g.trial === trial);
    if (!grade?.graded) throw new Error("Missing grade for " + taskId);
    const expected = planPair(pair);
    const separate = i === slot && extra !== null;
    const files = [1, 2]
      .filter((n) => separate || 2 * i + n <= count)
      .map((n) => "call-" + (separate ? n : 2 * i + n) + ".json");
    const receipts = files.map((file) => (separate ? "supplement/" + file : file));
    const checked = files.map((file, j) => {
      const value = (separate ? extra : read)(file);
      hashes.push(sha256Text(JSON.stringify(value)));
      try {
        return inspectJudgeOrder(value, pair, sha256, j, plan.executor, false);
      } catch {
        throw new Error("Invalid judge receipt or order for " + taskId + " in " + file);
      }
    });
    const orders = checked.flatMap((c) => (c.order ? [c.order] : []));
    validCalls += orders.length;
    if (orders.length !== 2) {
      if (separate) throw new Error("Both supplement orders must be valid.");
      const reasons: string[] = [...new Set(checked.flatMap((c) => (c.issue ? [c.issue] : [])))];
      if (files.length !== 2) reasons.push("missing-order");
      if (reasons.includes("execution-error") || files.length !== 2) unassessed++;
      if (!stopped && reasons.includes("execution-error"))
        throw new Error("Unexpected execution failure for " + taskId);
      return { taskId, trial, receipts, reasons, valid: false as const };
    }
    if (!separate) verified.push(reviewedPair(expected, orders));
    return {
      taskId,
      trial,
      receipts,
      valid: true as const,
      ...triagePair(grade, orders, expected.citations),
    };
  });
  if (
    !same(verified, reviews) ||
    (!stopped && (result.status === "completed") !== (validCalls === calls))
  )
    throw new Error("Judge review contradicts receipts.");
  return {
    sha256,
    model,
    pairs,
    calls,
    validCalls,
    status: result.status,
    unassessed,
    digest: sha256Text(JSON.stringify([sha256, result.status, count, hashes])),
  };
}

export function screenFirst(source: Source, dir: string, supplement?: string) {
  const first = readStage(source, dir, undefined, supplement);
  const selected = source.pairs.filter((_, i) => first.pairs[i]!.reasons.length);
  const binding = {
    protocol: 1,
    stage: "second",
    firstPlanSha256: first.sha256,
    firstEvidenceSha256: first.digest,
    selection: first.pairs
      .filter((p) => p.reasons.length)
      .map(({ taskId, trial, reasons }) => ({ taskId, trial, reasons })),
  };
  return { first, selected, binding };
}

export async function readTieredReport(
  run: string,
  rubric: string,
  dir: string,
  secondDir?: string,
  supplement?: string,
) {
  const source = await savedAnswers(resolve(run), resolve(rubric));
  const screen = screenFirst(source, dir, supplement);
  const { first, selected } = screen;
  const second =
    secondDir === undefined
      ? undefined
      : readStage(source, text(secondDir, "--second-judge"), screen);
  const pairs = first.pairs.map((p) => {
    const needsReview = p.reasons.length > 0;
    const next = second?.pairs.find((s) => s.taskId === p.taskId && s.trial === p.trial) ?? null;
    const remaining: string[] = [];
    if (next) {
      if (p.valid && next.valid) remaining.push(...remainingDisputes(p, next));
      else remaining.push("incomplete-judgment");
    }
    const manual = p.reasons.some((x) => x === "execution-error" || x === "missing-order");
    let outcome = "screened";
    if (manual || remaining.length) outcome = "manual";
    else if (needsReview) outcome = next ? "corroborated" : "pending";
    return {
      taskId: p.taskId,
      trial: p.trial,
      first: p,
      second: next,
      needsReview,
      reasons: p.reasons,
      outcome,
      remaining,
    };
  });
  const sonnetCalls = selected.length * 2;
  return {
    schemaVersion: 1,
    kind: "skillfit.tiered-judge",
    advisoryOnly: true,
    calls: 0,
    savedDecision: assessEvaluation(source.manifest, source.audit).acceptance.decision,
    firstModel: FIRST_MODEL,
    secondModel: SECOND_MODEL,
    firstPlanSha256: first.sha256,
    firstValidCalls: first.validCalls,
    firstStatus: first.status,
    firstCallsRecorded: first.calls,
    unassessed: first.unassessed,
    secondPlanSha256: second?.sha256 ?? null,
    secondCallsRecorded: second?.calls ?? 0,
    secondStatus: second?.status ?? null,
    secondValidCalls: second?.validCalls ?? 0,
    sonnetCalls,
    savedSonnetCalls: 2 * pairs.length - sonnetCalls,
    pairs,
  };
}
