import { inspectCitations } from "../measurement/citations.js";
import {
  compareOrders,
  semanticPrompt,
  type SemanticOrder,
} from "../measurement/semantic-judge.js";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { loadBench, selectBenchTasks } from "../../bench/read.js";
import { keys, numeric, record, text } from "../../shared/json.js";
import { readComponentJson } from "../../shared/read-json.js";
import { hashFileSet, sha256Text } from "../../shared/hash.js";
import { auditEvaluation } from "./audit.js";
import { parseEvalReport } from "./manifest.js";
import { verifyInputSnapshot } from "./input-snapshot.js";

// Only the original task, explicitly selected fixture lines and final answers cross
// into the judge prompt. In particular, _prompt.txt may contain the target Skill.
export async function savedAnswers(run: string, rubricPath: string) {
  const manifest = readComponentJson(join(run, "manifest.json"));
  const report = parseEvalReport(manifest.value);
  if (report.experiment?.status !== "completed")
    throw new Error("Expected a completed native paired run.");
  const audit = await auditEvaluation(manifest.value, run);
  if (!audit.verified) throw new Error("Unverified source run: " + audit.reasons.join(" "));
  const native = record(readComponentJson(join(run, "_plan.json")).value, "plan");
  const snapshot = verifyInputSnapshot(run, native);
  const root = snapshot?.roots.get("bench");
  const entry = snapshot?.entries.find((e) => e.label === "bench");
  if (!root || !entry) throw new Error("A sealed bench snapshot is required.");
  const bench = selectBenchTasks(
    loadBench(root),
    report.tasks.map((t) => t.id),
  );
  const index = readComponentJson(join(run, "_artifacts.json"));
  const files = record(record(index.value, "artifacts").files, "files");
  const rubric = readComponentJson(rubricPath);
  const spec = record(rubric.value, "rubric");
  keys(spec, ["schemaVersion", "tasks"], "rubric");
  if (
    (spec.schemaVersion !== 1 && spec.schemaVersion !== 2) ||
    !Array.isArray(spec.tasks) ||
    spec.tasks.length !== bench.tasks.length
  )
    throw new Error("Expected a schemaVersion 1 or 2 rubric with one entry per evaluated task.");
  const rules = spec.tasks.map((t) => record(t, "rubric task"));
  const pairs = [];
  for (const task of bench.tasks) {
    const rule = rules.find((r) => r.id === task.id);
    if (!rule) throw new Error("Missing rubric for " + task.id);
    keys(rule, ["id", "criteria", "evidence"], task.id);
    const criteria = text(rule.criteria, task.id + " criteria");
    if (!Array.isArray(rule.evidence) || !rule.evidence.length)
      throw new Error("Missing evidence for " + task.id);
    const evidence = rule.evidence.map((v, i) => {
      const range = record(v, "range");
      keys(range, ["file", "start", "end"], "range");
      const file = text(range.file, "file");
      const path = posix.join(task.fixture.replaceAll("\\", "/"), file);
      if (
        file.split("/").some((part) => !part || part === ".." || part === ".") ||
        /[\\:\r\n]/.test(file) ||
        !entry.files.includes(path)
      )
        throw new Error("Evidence must be a sealed fixture file: " + file);
      const lines = readFileSync(join(root, path), "utf8").split(/\r?\n/);
      if (lines.at(-1) === "") lines.pop();
      const start = numeric(range.start, file + " start", 1, lines.length, true);
      const end = numeric(range.end, file + " end", start, lines.length, true);
      const excerpt = text(lines.slice(start - 1, end).join("\n"), file);
      return { id: "E" + (i + 1), file, start, end, excerpt };
    });
    const prompt = text(readFileSync(join(root, task.prompt), "utf8"), "task prompt");
    for (let trial = 1; trial <= report.trials; trial++) {
      const read = (arm: string) => {
        const prefix = task.id + "/" + arm + "/trial-" + trial + "/";
        const receipt = record(
          readComponentJson(join(run, prefix, "_result.json")).value,
          "receipt",
        );
        if (receipt.error !== null) throw new Error("No successful delivery for " + prefix);
        const path = prefix + "_output.md";
        if (typeof files[path] !== "string") throw new Error("Missing sealed answer: " + path);
        const output = text(readFileSync(join(run, path), "utf8"), path);
        if (sha256Text(output) !== files[path]) throw new Error("Answer hash mismatch: " + path);
        const failedChecks = Array.isArray(receipt.checks)
          ? receipt.checks.filter((c) => !c.pass).map((c): string => c.name)
          : [];
        return { output, failedChecks };
      };
      const baseline = read("baseline"),
        treatment = read("treatment");
      pairs.push({
        structured: spec.schemaVersion === 2,
        taskId: task.id,
        trial,
        prompt,
        criteria,
        evidence,
        baselineOutput: baseline.output,
        treatmentOutput: treatment.output,
        failedChecks: { baseline: baseline.failedChecks, treatment: treatment.failedChecks },
      });
    }
  }
  return {
    manifest: manifest.value,
    audit,
    // A grader-only revision may change the bench hash. Bind the actual task
    // inputs separately before comparing explicitly supplied regrades.
    comparisonIdentity: () =>
      sha256Text(
        JSON.stringify({
          target: report.target,
          baseline: report.baselineTarget,
          executor: report.executor,
          agent: native.agent,
          input: report.inputMode,
          delivery: report.skillDelivery,
          trials: report.trials,
          scope: report.measurementScope,
          tasks: bench.tasks.map((task) => {
            const prefix = task.fixture.replaceAll("\\", "/") + "/";
            return [
              task.id,
              hashFileSet(
                root,
                [task.prompt, ...entry.files.filter((f) => f.startsWith(prefix))].sort(),
              ),
              entry.directories.filter((d) => d.startsWith(prefix)),
              entry.executableFiles.filter((f) => f.startsWith(prefix)),
            ];
          }),
        }),
      ),
    source: {
      run,
      manifestSha256: manifest.sha256,
      artifactsSha256: index.sha256,
      benchSha256: report.bench.sha256,
      agent: native.agent ?? null,
      rubricSha256: rubric.sha256,
    },
    pairs,
  };
}

export type SavedPair = Awaited<ReturnType<typeof savedAnswers>>["pairs"][number];

export function auditCitations(p: SavedPair) {
  return {
    baseline: inspectCitations(p.baselineOutput, p.evidence),
    treatment: inspectCitations(p.treatmentOutput, p.evidence),
  };
}

export function planPair(p: SavedPair, legacy = false) {
  const citationAudit = auditCitations(p);
  const citations = { matched: 0, mismatch: 0, unknown: 0 };
  for (const checks of Object.values(citationAudit))
    for (const check of checks) if (!legacy || check.finding === null) citations[check.status]++;
  return {
    ...(p.structured ? { assessment: "structured-v2" } : {}),
    taskId: p.taskId,
    trial: p.trial,
    evidenceRanges: p.evidence.length,
    citations,
    ...(legacy ? {} : { citationAudit }),
    inputSha256: sha256Text(
      semanticPrompt(
        p.prompt,
        p.criteria,
        p.evidence,
        p.baselineOutput,
        p.treatmentOutput,
        "preview",
        { legacy, structured: p.structured },
      ),
    ),
  };
}

export function reviewedPair(pair: ReturnType<typeof planPair>, orders: SemanticOrder[]) {
  const comparison = compareOrders(orders);
  const { taskId, trial, citations } = pair;
  return {
    taskId,
    trial,
    ...comparison,
    reviewRequired: comparison.reviewRequired || citations.mismatch > 0 || citations.unknown > 0,
  };
}
