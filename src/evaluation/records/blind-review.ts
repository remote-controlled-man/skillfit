import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { sha256Text } from "../../shared/hash.js";
import { keys, numeric, record } from "../../shared/json.js";
import { readComponentJson } from "../../shared/read-json.js";
import { summarizeCitations, citationChange } from "../measurement/citations.js";
import { compareNotes } from "../measurement/judge-disagreements.js";
import { assessEvaluation } from "./assess.js";
import { auditCitations, savedAnswers } from "./saved-answers.js";
import { explainPair, explainResults, reviewActions } from "../measurement/review-explanation.js";

function choice<T extends string>(value: unknown, options: readonly T[]): T {
  const found = options.find((o) => o === value);
  if (!found) throw new Error("Expected a review label from " + options.join(", ") + ".");
  return found;
}

function ids(value: unknown) {
  if (
    !Array.isArray(value) ||
    !value.every(
      (id): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id),
    ) ||
    new Set(value).size !== value.length
  )
    throw new Error("Expected distinct review finding IDs.");
  return value;
}

function readNote(value: unknown, output: string, savedPass: boolean, comparison: boolean) {
  const v = record(value, "review arm");
  keys(
    v,
    [
      "answerSha256",
      "target",
      "decision",
      "evidence",
      "extras",
      "risks",
      "limitation",
      "comparisonPass",
    ],
    "review arm",
  );
  if (v.answerSha256 !== sha256Text(output)) throw new Error("Review answer hash mismatch.");
  if (comparison ? typeof v.comparisonPass !== "boolean" : "comparisonPass" in v)
    throw new Error("Comparison grades require a bench digest and one pass bit per answer.");
  const extras = ids(v.extras),
    risks = ids(v.risks);
  if (risks.some((id) => extras.includes(id)))
    throw new Error("A review finding cannot also be a conditional risk.");
  return {
    answerSha256: v.answerSha256,
    savedPass,
    grader: typeof v.comparisonPass === "boolean" ? v.comparisonPass : savedPass,
    target: choice(v.target, ["met", "missed", "unknown"]),
    decision: choice(v.decision, ["supported", "overblock", "underblock", "unknown", "disputed"]),
    evidence: choice(v.evidence, ["complete", "partial", "unknown"]),
    limitation: v.limitation === undefined ? null : choice(v.limitation, ["local", "task"]),
    extras,
    risks,
  };
}

// An explicit local transcription, never a substitute for verified AB/BA receipts.
export async function readBlindReview(run: string, rubric: string, index: string, notes: string) {
  const { manifest, audit, pairs, source } = await savedAnswers(resolve(run), resolve(rubric));
  let component;
  try {
    component = readComponentJson(index);
  } catch {
    throw new Error("Invalid review index.");
  }
  const data = record(component.value, "review index");
  keys(
    data,
    [
      "schemaVersion",
      "kind",
      "manifestSha256",
      "rubricSha256",
      "notesSha256",
      "comparisonBenchSha256",
      "pairs",
    ],
    "review index",
  );
  const entries = data.pairs;
  if (
    data.schemaVersion !== 1 ||
    data.kind !== "skillfit.blind-review" ||
    data.manifestSha256 !== source.manifestSha256 ||
    data.rubricSha256 !== source.rubricSha256 ||
    !Array.isArray(entries) ||
    entries.length !== pairs.length
  )
    throw new Error("Review index must match the run, rubric and pair count.");
  const comparison = data.comparisonBenchSha256;
  if (
    "comparisonBenchSha256" in data &&
    (typeof comparison !== "string" || !/^[0-9a-f]{64}$/.test(comparison))
  )
    throw new Error("Invalid comparison bench digest.");
  const stat = statSync(notes);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024)
    throw new Error("Expected a review notes file up to 16 MiB.");
  const raw = readFileSync(notes, "utf8");
  if (sha256Text(raw) !== data.notesSha256) throw new Error("Review notes hash mismatch.");
  const lines = raw.split(/\r?\n/);
  const rows = pairs.map((pair) => {
    const { taskId, trial } = pair;
    const grade = audit.pairs?.find((p) => p.taskId === taskId && p.trial === trial);
    if (!grade?.graded) throw new Error("Missing saved grade for " + taskId + " trial " + trial);
    const row = record(
      entries.find((r) => r?.taskId === taskId && r.trial === trial),
      "review pair",
    );
    keys(row, ["taskId", "trial", "noteLine", "baseline", "treatment"], "review pair");
    const noteLine = numeric(row.noteLine, "notes line", 1, lines.length, true);
    if (!lines[noteLine - 1]?.trim()) throw new Error("Empty review notes line.");
    const baseline = readNote(
      row.baseline,
      pair.baselineOutput,
      grade.baseline.passed,
      comparison !== undefined,
    );
    const treatment = readNote(
      row.treatment,
      pair.treatmentOutput,
      grade.treatment.passed,
      comparison !== undefined,
    );
    const citationAudit = auditCitations(pair);
    return {
      taskId,
      trial,
      noteLine,
      actions: reviewActions(pair),
      baseline,
      treatment,
      ...compareNotes(baseline, treatment),
      savedFailedChecks: pair.failedChecks,
      citationAudit,
      citationChange: citationChange(citationAudit),
    };
  });
  const { acceptance } = assessEvaluation(manifest, audit);
  const totals = (arm: "baseline" | "treatment") => ({
    saved: rows.filter((p) => p[arm].savedPass).length,
    grader: rows.filter((p) => p[arm].grader).length,
  });
  return {
    schemaVersion: 1,
    kind: "skillfit.review-disagreements",
    advisoryOnly: true,
    savedDecision: acceptance.decision,
    explanation: explainResults(
      rows.map((p) => explainPair(p)),
      [acceptance.decision],
    ),
    reasons: acceptance.reasons,
    manifestSha256: source.manifestSha256,
    rubricSha256: source.rubricSha256,
    indexSha256: component.sha256,
    notesSha256: data.notesSha256,
    savedBenchSha256: source.benchSha256,
    comparisonBenchSha256: typeof comparison === "string" ? comparison : null,
    summary: { baseline: totals("baseline"), treatment: totals("treatment") },
    citationSummary: summarizeCitations(rows),
    pairs: rows,
  };
}
