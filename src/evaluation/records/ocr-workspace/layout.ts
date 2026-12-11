import { posix } from "node:path";
import type { WorkflowExpectation } from "../../../bench/contracts.js";

export const OCR_ARCHIVE_RUNTIME = "ocr-archive";
export const OCR_PROJECT_DIRECTORY = "project";

type Runtime = Pick<WorkflowExpectation, "runtime">;

export function isOcrArchive(workflow?: Runtime): boolean {
  return workflow?.runtime === OCR_ARCHIVE_RUNTIME;
}

// Recorded paths always use forward slashes. OCR execution uses this same
// layout on its supported POSIX hosts.
export function trialWorkdir(trialDir: string, workflow?: Runtime): string {
  return isOcrArchive(workflow) ? posix.join(trialDir, OCR_PROJECT_DIRECTORY) : trialDir;
}

export function recordedTrialLocation(path: unknown) {
  const parts = String(path).split(/[\\/]/);
  if (parts.at(-1) === OCR_PROJECT_DIRECTORY) {
    return { trialDir: parts.slice(-4, -1).join("/"), workdir: parts.slice(-4).join("/") };
  }
  const trialDir = parts.slice(-3).join("/");
  return { trialDir, workdir: trialDir };
}
