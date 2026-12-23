import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { runBenchSelfTest } from "../composition.js";
import { packagePath } from "../shared/package-root.js";
import { CLI_COMMAND } from "./definition.js";
import { passRate, renderPairedReport } from "./eval-report.js";
import { readEvaluationReport } from "./evaluation-report.js";

export async function runDemo(): Promise<string> {
  const test = await runBenchSelfTest({
    // Bare bench names can resolve to a local directory with its own verifier.
    dir: packagePath("benches", "code-review"),
    suites: ["existing-mock-arms"],
    runGroup: `demo-${randomBytes(6).toString("hex")}`,
    yes: true,
    presentation: {},
  });
  const suite = test.suites[0];
  if (test.status !== "passed" || suite?.status !== "passed") {
    const reason = test.error?.message || suite?.reasons.join(" ") || test.status;
    throw new Error(`Demo self-test failed: ${reason}`);
  }
  const report = await readEvaluationReport(suite.runDir);
  if (
    !("quality" in report) ||
    !report.evidence.verified ||
    report.identity.executor.kind !== "mock"
  )
    throw new Error("The demo did not produce a verified synthetic comparison.");

  // Adding a file inside the sealed suite would invalidate its evidence inventory.
  const path = join(dirname(suite.runDir), "report.md");
  writeFileSync(path, renderPairedReport(report, `${suite.id}/`), { flag: "wx" });

  const { tasks, improvedPairs, regressedPairs, statisticalVerdict } = report.quality;
  const pairs = tasks.reduce((n, task) => n + task.baseline.trials, 0);
  const rate = (arm: "baseline" | "treatment") =>
    passRate({ passes: tasks.reduce((n, task) => n + task[arm].passes, 0), trials: pairs });
  const regressions = tasks.flatMap((task) =>
    task.regressedFacets.flatMap(({ name }) =>
      name === "not-a-review"
        ? [
            `${task.id} regressed (${name}).`,
            "The candidate added code review feedback to a user-facing changelog.",
          ]
        : [`${task.id} regressed (${name}).`],
    ),
  );
  return [
    `Skillfit demo  ·  ${tasks.length} tasks  ·  ${test.harnessModelCalls} model calls`,
    "Synthetic self-test passed. The checks caught the expected changes.",
    "",
    `Pass rate    Baseline ${rate("baseline")}  →  Candidate ${rate("treatment")}`,
    `Outcomes     ${improvedPairs} improved, ${regressedPairs} regressed, ${pairs - improvedPairs - regressedPairs} unchanged`,
    "",
    report.acceptance.decision === "reject"
      ? "Keep the baseline in this example. The higher pass rate hides a regression."
      : "This example cannot authorize an upgrade.",
    ...regressions,
    `Quality evidence is ${statisticalVerdict}. These answers are simulated.`,
    "",
    `Full report  ${relative(process.cwd(), path)}`,
    "Next         Preview one task offline with your own Skill directories",
    `One Skill    ${CLI_COMMAND} compare ./my-skill`,
    `Two versions ${CLI_COMMAND} compare ./skill-old ./skill-new`,
  ].join("\n");
}
