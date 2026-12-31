import { assertModelIdentity } from "../../agents/observation/model-identity.js";
import assert from "node:assert/strict";
import { record } from "../../shared/json.js";
import type { SavedPair } from "./saved-answers.js";
import { semanticOrder, semanticPrompt, semanticScore } from "../measurement/semantic-judge.js";
import {
  judgeOrder,
  parseJudgeScores,
  type JudgeCallReceipt,
} from "../measurement/judge-protocol.js";
import { sha256Text } from "../../shared/hash.js";

/** Validate a retained judge receipt without executing a judge or reading current config. */
function readCall(value: unknown): JudgeCallReceipt {
  const r = record(value, "judge invocation receipt");
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.kind, "skillfit.judge-call");
  assert.ok(typeof r.taskId === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(r.taskId));
  assert.ok(Number.isSafeInteger(r.trial) && Number(r.trial) >= 1);
  assert.ok(r.callIndex === 1 || r.callIndex === 2);
  assert.equal(typeof r.seed, "string");
  assert.ok(r.firstCondition === "baseline" || r.firstCondition === "treatment");
  assert.equal(typeof r.prompt, "string");
  assert.equal(sha256Text(r.prompt as string), r.promptSha256);
  assert.equal(typeof r.output, "string");
  assert.ok(r.rawOutput === null || typeof r.rawOutput === "string");
  assert.equal(typeof r.executorInvoked, "boolean");
  assert.equal(typeof r.passed, "boolean");
  assert.ok(r.error === null || typeof r.error === "string");
  assert.equal(r.passed, r.error === null);
  assert.ok(["final", "partial", "unknown"].includes(String(r.usageStatus)));
  assert.ok(
    typeof r.durationSeconds === "number" &&
      Number.isFinite(r.durationSeconds) &&
      r.durationSeconds >= 0,
  );
  for (const key of ["startedAt", "finishedAt"])
    assert.ok(typeof r[key] === "string" && Number.isFinite(Date.parse(r[key] as string)));
  const timing = record(r.timing, "judge invocation timing");
  assert.equal(timing.clock, "performance.now");
  assert.equal(
    timing.wallDurationSeconds,
    (Date.parse(r.finishedAt as string) - Date.parse(r.startedAt as string)) / 1000,
  );
  if (timing.execution !== null) {
    const execution = record(timing.execution, "judge execution timing");
    assert.equal(execution.clock, "performance.now");
    assert.ok(
      typeof execution.elapsedMs === "number" &&
        Number.isFinite(execution.elapsedMs) &&
        execution.elapsedMs >= 0,
    );
    assert.ok(
      r.durationSeconds >= execution.elapsedMs / 1000 - 0.002,
      "Judge execution interval exceeds invocation duration.",
    );
  }
  if (r.tokens !== null) {
    const tokens = record(r.tokens, "judge tokens");
    for (const key of ["input", "cachedInput", "output"])
      if (tokens[key] !== undefined) {
        assert.ok(Number.isSafeInteger(tokens[key]) && Number(tokens[key]) >= 0);
      }
    if (typeof tokens.cachedInput === "number" && typeof tokens.input === "number")
      assert.ok(tokens.cachedInput <= tokens.input);
  }
  assertModelIdentity(
    r.modelIdentity,
    typeof r.rawOutput === "string" ? r.rawOutput : undefined,
    r.executor,
  );
  const executor = record(r.executor, "judge executor");
  assert.equal(typeof executor.kind, "string");
  assert.equal(typeof executor.model, "string");
  if (r.error === null) {
    assert.equal(r.executorInvoked, true);
  } else assert.equal(r.scores, null);
  return r as unknown as JudgeCallReceipt;
}

export function judgeCallReceipt(value: unknown): JudgeCallReceipt {
  const r = readCall(value);
  if (r.error === null) {
    const scores = parseJudgeScores(r.output);
    assert.deepEqual(
      r.scores,
      r.firstCondition === "baseline"
        ? { baseline: scores.a, treatment: scores.b }
        : { baseline: scores.b, treatment: scores.a },
    );
  }
  return r;
}

// Rebuild the exact prompt and arm assignment instead of trusting the labels in review.json.
export function inspectJudgeOrder(
  value: unknown,
  pair: SavedPair,
  planSha: string,
  index: number,
  executor: unknown,
  legacy: boolean,
) {
  const call = readCall(value);
  const seed = planSha + ":" + pair.taskId + ":" + pair.trial;
  const first = judgeOrder(seed)[index]!;

  assert.equal(call.taskId, pair.taskId);
  assert.equal(call.trial, pair.trial);
  assert.equal(call.callIndex, index + 1);
  assert.equal(call.seed, seed);
  assert.equal(call.firstCondition, first);
  const descriptor = record(executor, "judge executor");
  assert.deepEqual(call.executor, { ...descriptor, sampling: descriptor.sampling ?? null });
  const a = first === "baseline" ? pair.baselineOutput : pair.treatmentOutput;
  const b = first === "baseline" ? pair.treatmentOutput : pair.baselineOutput;
  // The final closing fence follows all untrusted task, evidence and answer text.
  const nonce = [...call.prompt.matchAll(/<<<END ANSWER B ([0-9a-f]{16})>>>/g)].at(-1)?.[1];
  assert.ok(nonce);
  assert.equal(
    call.prompt,
    semanticPrompt(pair.prompt, pair.criteria, pair.evidence, a, b, nonce, {
      legacy,
      structured: pair.structured,
    }),
  );
  const parse = () =>
    semanticOrder(
      call.output,
      a,
      b,
      pair.evidence.map((e) => e.id),
      first,
      pair.structured,
    );
  if (!call.passed) {
    // A recorded failure is never a vote. Distinguish a reproducible response
    // validation error from an executor interruption without exposing the text.
    if (call.executorInvoked && !call.budgetStop) {
      try {
        parse();
      } catch (error) {
        if (error instanceof Error && error.message === call.error)
          return {
            issue:
              call.error === "Judge quote missing from the corresponding answer."
                ? "invalid-quote"
                : "invalid-response",
          } as const;
      }
    }
    return { issue: "execution-error" } as const;
  }
  const order = parse();
  assert.deepEqual(call.scores, {
    baseline: semanticScore(order.baseline),
    treatment: semanticScore(order.treatment),
  });
  return { order };
}

export function savedJudgeOrder(...args: Parameters<typeof inspectJudgeOrder>) {
  const result = inspectJudgeOrder(...args);
  assert.ok(result.order);
  return result.order;
}
