/** Public read use case; Records owns persisted layout and version dispatch. */
import { localSkillCatalog } from "../../agents/execution.js";
import { readEvaluation as readRecords, type EvalReportOptions } from "../records/read.js";

export function readEvaluation(path: string, options: EvalReportOptions = {}) {
  return readRecords(path, options, localSkillCatalog);
}
export type { EvalReportOptions } from "../records/contracts.js";
