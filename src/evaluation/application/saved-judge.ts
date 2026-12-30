import type { Executor } from "../../agents/contracts.js";
import { resolveSavedJudge, executorProfile, prepareAgentSession } from "../../agents/execution.js";
import { judgePair, type JudgeCallReceipt } from "../execution/judge.js";
import { summarizeInvocationCosts } from "../measurement/invocation-costs.js";
import type { SemanticOrder } from "../measurement/semantic-judge.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { sha256Text } from "../../shared/hash.js";
import { text } from "../../shared/json.js";
import { assertEvaluationOutputLayout, physicalPath } from "../targets/output-layout.js";
import { savedAnswers, planPair, reviewedPair } from "../records/saved-answers.js";
import { validateCallBudget } from "../records/session.js";
import { RUN_GROUP_PATTERN } from "./constants.js";

interface Options {
  run: string;
  rubric: string;
  judgeAgent: string;
  judgeModel?: string;
  runsRoot?: string;
  runGroup: string;
  maxCalls: number;
  dryRun: boolean;
  planSha?: string;
  executor?: Executor;
}

export async function judgeSaved(options: Options) {
  const { runGroup, judgeAgent, dryRun, planSha } = options;
  if (!RUN_GROUP_PATTERN.test(runGroup)) throw new Error("Invalid judge run group.");
  if (dryRun ? planSha !== undefined : !planSha)
    throw new Error("Use --dry-run first, then confirm with --plan-sha.");
  const run = resolve(text(options.run, "run directory"));
  const outputDir = resolve(text(options.runsRoot ?? "runs", "--runs-root"), runGroup);
  const rubric = resolve(text(options.rubric, "rubric"));
  if (existsSync(outputDir)) throw new Error("Judge output already exists: " + outputDir);
  const { judge, executable } = resolveSavedJudge(
    text(judgeAgent, "--judge-agent"),
    options.judgeModel,
    options.executor,
  );
  const profile = executorProfile(judge);
  assertEvaluationOutputLayout(outputDir, {
    benchDir: run,
    targetDirs: [rubric],
    profileDirs: [profile?.dir],
  });
  const { source, pairs } = await savedAnswers(run, rubric);
  const plannedCalls = 2 * pairs.length;
  const maxCalls = validateCallBudget(plannedCalls, options.maxCalls);
  const data = {
    schemaVersion: 1,
    kind: "skillfit.saved-judge-plan",
    source,
    outputDir,
    physicalOutput: physicalPath(outputDir),
    judgeAgent,
    executor: judge.describe(),
    executable,
    profile: profile?.dir ?? null,
    login: "unchecked",
    advisoryOnly: true,
    agentCalls: 0,
    answers: 2 * pairs.length,
    orders: ["AB", "BA"],
    plannedCalls,
    maxCalls,
    pairs: pairs.map((p) => planPair(p)),
  };
  const plan = { ...data, sha256: sha256Text(JSON.stringify(data)) };
  if (dryRun) return { plan, status: executable ? "planned" : "blocked", calls: 0, pairs: [] };
  if (planSha !== plan.sha256)
    throw new Error("Judge plan changed. Review a new --dry-run before spending.");
  if (!executable) throw new Error("Judge CLI unavailable.");
  prepareAgentSession(null, judge);
  mkdirSync(resolve(outputDir, ".."), { recursive: true });
  mkdirSync(outputDir, { mode: 0o700 });
  const save = (file: string, value: unknown) =>
    writeFileSync(join(outputDir, file), JSON.stringify(value, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  save("plan.json", plan);
  const receipts: JudgeCallReceipt[] = [];
  const results: ReturnType<typeof reviewedPair>[] = [];
  const report = (status: string) => ({
    schemaVersion: 1,
    kind: "skillfit.saved-judge-result",
    advisoryOnly: true,
    plan,
    status,
    calls: receipts.length,
    invocationCosts: summarizeInvocationCosts([], receipts, true),
    pairs: results,
  });
  try {
    for (const [index, p] of pairs.entries()) {
      const orders: SemanticOrder[] = [];
      await judgePair(judge, {
        taskId: p.taskId,
        trial: p.trial,
        seed: plan.sha256 + ":" + p.taskId + ":" + p.trial,
        taskPromptText: p.prompt,
        rubricText: p.criteria,
        baselineOutput: p.baselineOutput,
        treatmentOutput: p.treatmentOutput,
        semantic: {
          structured: p.structured,
          evidence: p.evidence,
          onOrder: (order) => orders.push(order),
        },
        beforeCall: () => {
          if (receipts.length >= maxCalls) throw new Error("Judge ceiling reached");
        },
        onCall: (receipt) => {
          receipts.push(receipt);
          save("call-" + receipts.length + ".json", receipt);
        },
      });
      results.push(reviewedPair(plan.pairs[index]!, orders));
    }
  } catch (error) {
    save("review.json", report("stopped"));
    throw error;
  }
  const result = report("completed");
  save("review.json", result);
  return result;
}

export { readJudgeReport } from "../records/saved-judge-report.js";
export { readBlindReview } from "../records/blind-review.js";
export { readReviewRounds } from "../records/review-rounds.js";
