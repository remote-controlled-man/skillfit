import { runEvaluation } from "../composition.js";
import { evaluationPresentation } from "./eval-display.js";
import { catalogWarning, skillUseSummary } from "./eval-report.js";
import type { EvalOptions } from "../evaluation/application/options.js";

/** Preserve each entry's confirmation and display contract. */
export async function runEvalCli(
  options: EvalOptions,
  expectedPlanSha256?: string,
  context: object = {},
) {
  const log = options.dryRun ? options.log : (options.log ?? console.log);
  const result = await runEvaluation(
    { ...options, log },
    expectedPlanSha256,
    { kind: "legacy", fields: context },
    evaluationPresentation(log),
  );
  if ("quality" in result && "skillCatalogs" in result.evidence) {
    const warning = catalogWarning(result.evidence.skillCatalogs);
    if (warning) log?.(warning);
  }
  if ("quality" in result && "identity" in result && "skillReads" in result.evidence) {
    const use = skillUseSummary(result);
    if (use) log?.(use);
  }
  return result;
}
