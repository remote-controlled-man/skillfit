import { dirname, resolve } from "node:path";
import { readComponentJson } from "../../shared/read-json.js";
import { keys, record, text } from "../../shared/json.js";
import { explainPair, explainResults } from "../measurement/review-explanation.js";
import { readBlindReview } from "./blind-review.js";
import { readJudgeReport } from "./saved-judge-report.js";

// Only the user's explicit list supplies paths. Do not trust saved report
// summaries or resolve any directories named inside a historical receipt.
export async function readReviewRounds(file: string) {
  const spec = record(readComponentJson(file).value, "round list");
  keys(spec, ["schemaVersion", "rounds", "checks"], "round list");
  if (spec.schemaVersion !== 1 || !Array.isArray(spec.rounds) || !spec.rounds.length)
    throw new Error("Expected a schemaVersion 1 list of review rounds.");
  const path = (v: unknown) => resolve(dirname(file), text(v, "round input path"));
  const rounds = [],
    rows = [];
  let grading: string | undefined, identity: string | undefined;
  const seen = new Set<string>();
  for (const [i, value] of spec.rounds.entries()) {
    const entry = record(value, "round");
    keys(entry, ["run", "rubric", "judge", "review"], "round");
    const run = path(entry.run);
    const result = await readJudgeReport(run, path(entry.rubric), path(entry.judge));
    if (seen.has(result.manifestSha256)) throw new Error("Duplicate source run in review rounds.");
    seen.add(result.manifestSha256);
    let blind;
    if (entry.review !== undefined) {
      const r = record(entry.review, "review");
      keys(r, ["rubric", "index", "notes"], "review");
      blind = await readBlindReview(run, path(r.rubric), path(r.index), path(r.notes));
      if (blind.manifestSha256 !== result.manifestSha256)
        throw new Error("Review and judge must use the same source run.");
    }
    const bench = blind?.comparisonBenchSha256 ?? result.savedBenchSha256;
    grading ??= bench;
    identity ??= result.comparisonSha256;
    if (grading !== bench)
      throw new Error(
        "Different grading benches. Supply matched regrades or inspect rounds separately.",
      );
    if (identity !== result.comparisonSha256)
      throw new Error(
        "Different versions, tasks, fixtures, rubric or executor. Inspect rounds separately.",
      );
    for (const p of result.pairs) {
      const note = blind?.pairs.find((b) => p.taskId === b.taskId && p.trial === b.trial);
      if (blind && !note) throw new Error("Missing matching blind review.");
      rows.push(explainPair(p, i + 1, note));
    }
    rounds.push({
      manifestSha256: result.manifestSha256,
      planSha256: result.planSha256,
      comparisonSha256: result.comparisonSha256,
      savedBenchSha256: result.savedBenchSha256,
      comparisonBenchSha256: bench,
      supplied: !!blind?.comparisonBenchSha256,
      indexSha256: blind?.indexSha256,
      notesSha256: blind?.notesSha256,
      saved: {
        baseline: result.summary.baseline.grader,
        treatment: result.summary.treatment.grader,
      },
      savedDecision: result.savedDecision,
      reasons: result.reasons,
      summary: result.summary,
    });
  }
  return {
    schemaVersion: 1,
    kind: "skillfit.review-rounds",
    advisoryOnly: true,
    checks: spec.checks === undefined ? undefined : taskChecks(rows, spec.checks),
    rounds,
    explanation: explainResults(
      rows,
      rounds.map((r) => r.savedDecision),
    ),
  };
}

// Denominators come from the study design, never from which answers passed.
function taskChecks(rows: ReturnType<typeof explainPair>[], input: unknown) {
  const checks = record(input, "checks");
  keys(checks, ["nonBlocking", "defects", "extras"], "checks");
  const ids = new Set(rows.map((p) => p.taskId));
  function list(value: unknown, valid: (s: string) => boolean) {
    if (
      !Array.isArray(value) ||
      !value.length ||
      new Set(value).size !== value.length ||
      !value.every((v): v is string => typeof v === "string" && valid(v))
    )
      throw new Error("Expected distinct, known task IDs or valid additional finding IDs.");
    return value;
  }
  const nonBlocking =
    checks.nonBlocking === undefined ? [] : list(checks.nonBlocking, (id) => ids.has(id));
  const defects = checks.defects === undefined ? [] : list(checks.defects, (id) => ids.has(id));
  const extras = new Map<string, string[]>();
  for (const [task, value] of Object.entries(
    checks.extras === undefined ? {} : record(checks.extras, "extras"),
  )) {
    if (!ids.has(task)) throw new Error("Unknown task for additional defects.");
    extras.set(
      task,
      list(value, (id) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)),
    );
  }
  function both(
    observe: (row: (typeof rows)[number], arm: "baseline" | "treatment") => (boolean | null)[],
  ) {
    function count(arm: "baseline" | "treatment") {
      const values = rows.flatMap((p) => observe(p, arm));
      return {
        count: values.filter(Boolean).length,
        total: values.length,
        unknown: values.filter((v) => v === null).length,
      };
    }
    return { baseline: count("baseline"), treatment: count("treatment") };
  }
  return {
    nonBlocking: both((p, arm) =>
      nonBlocking.includes(p.taskId)
        ? [p[arm].supported === null ? null : p[arm].decision === "overblock"]
        : [],
    ),
    defects: both((p, arm) =>
      defects.includes(p.taskId) ? [p[arm].met === null ? null : !p[arm].met] : [],
    ),
    extras: both((p, arm) =>
      (extras.get(p.taskId) ?? []).map((id) => {
        if (p[arm].uncertainIds.includes(id)) return null;
        const votes = p[arm].defectIds?.map((ids) => ids.includes(id));
        return !votes || votes.some((v) => v !== votes[0]) ? null : votes[0]!;
      }),
    ),
    tasks: { nonBlocking, defects, extras: Object.fromEntries(extras) },
  };
}
