import { dirname, isAbsolute, join } from "node:path";
import { findExecutable } from "../../../agents/preflight.js";
import type { EvaluationTarget, EvaluationTargetKind } from "../../../resources/contracts.js";
import type { InputMode } from "../../measurement/paired-contract.js";
import { NATIVE_DIFF_DIRECTORY } from "../../targets/native-diff.js";
import { applyOverlay, gitInit } from "../../targets/workspace.js";
import { OCR_PROJECT_DIRECTORY } from "./layout.js";
import {
  prepareOcrTrial,
  readOcrProjectRulesSha256,
  readOcrRuntime,
  verifyOcrBinary,
} from "./runtime.js";

interface OcrDelivery {
  inputMode: InputMode;
  targetKind: EvaluationTargetKind;
  installed: boolean;
}

function supportsOcrWorkspace({ inputMode, targetKind, installed }: OcrDelivery): boolean {
  return (
    process.platform !== "win32" &&
    inputMode === "workspace" &&
    (targetKind === "rules" || (targetKind === "skill" && installed))
  );
}

export function previewOcrWorkflow(options: {
  benchDir: string;
  fixtureDir: string;
  cliCodex: boolean;
  delivery: OcrDelivery;
  overlays: EvaluationTarget["overlays"];
  toolName: string;
  env: NodeJS.ProcessEnv;
}) {
  const { benchDir, fixtureDir, cliCodex, delivery, overlays, toolName, env } = options;
  const project = join(fixtureDir, OCR_PROJECT_DIRECTORY);
  const command = findExecutable(toolName, env);
  const rulesSources =
    delivery.targetKind === "rules"
      ? {
          baseline: join(overlays.baseline ?? project, "AGENTS.md"),
          treatment: join(overlays.treatment ?? project, "AGENTS.md"),
        }
      : undefined;
  const checks: {
    toolSha256?: string;
    functionalCommand?: string[];
    functionalCommandCheck?: "deferred" | "executable-only" | "unavailable";
  } = {};
  let problem: string | undefined;
  try {
    const origin = readOcrRuntime(benchDir, project, !!rulesSources);
    checks.toolSha256 = origin.binarySha256;
    checks.functionalCommand = origin.functionalCommand;
    const [functional] = origin.functionalCommand;
    if (!isAbsolute(functional) && functional.includes("/")) {
      checks.functionalCommandCheck = "deferred";
    } else {
      checks.functionalCommandCheck = findExecutable(functional, env)
        ? "executable-only"
        : "unavailable";
    }
    if (!cliCodex || !supportsOcrWorkspace(delivery))
      throw new Error(
        "The built-in template requires Codex workspace input on macOS or Linux, with installed Skill delivery or AGENTS.md rules overlays.",
      );
    if (rulesSources) {
      for (const dir of new Set([
        project,
        dirname(rulesSources.baseline),
        dirname(rulesSources.treatment),
      ]))
        readOcrProjectRulesSha256(dir);
    }
    if (!command) throw new Error("Local ocr executable not found on PATH.");
    verifyOcrBinary(command, origin.binarySha256);
    if (checks.functionalCommandCheck === "unavailable")
      throw new Error(`Functional command executable is unavailable: ${functional}`);
  } catch (error) {
    problem = (error as Error).message;
  }
  return {
    ...checks,
    ...(rulesSources ? { rulesSources } : {}),
    ...(command ? { toolPath: command } : {}),
    capture: problem ? ("unavailable" as const) : ("available" as const),
    reason:
      problem ??
      "Will match Codex command events with local OCR delegate responses and final file bytes.",
  };
}

export async function startOcrTrial(options: {
  benchDir: string;
  runDir: string;
  delivery: OcrDelivery;
  tool?: string;
  overlay?: string;
  skillInstallDir?: string;
}): Promise<{ gitInitialized: boolean; localToolPath?: string }> {
  const { benchDir, runDir, delivery, tool, overlay, skillInstallDir } = options;
  if (!supportsOcrWorkspace(delivery) || !tool)
    throw new Error("OCR trial has no planned local capture for this workspace delivery.");
  const project = join(runDir, OCR_PROJECT_DIRECTORY);
  const origin = readOcrRuntime(benchDir, project, delivery.targetKind === "rules");
  // Rules belong to the trial baseline. Restoring prepared business changes
  // afterwards preserves their untracked or modified status.
  if (overlay) applyOverlay(overlay, project);
  const gitInitialized = await gitInit(project);
  if (!gitInitialized) return { gitInitialized };
  const exclusions = skillInstallDir ? [...new Set([skillInstallDir, NATIVE_DIFF_DIRECTORY])] : [];
  return {
    gitInitialized,
    localToolPath: prepareOcrTrial(benchDir, runDir, tool, exclusions, origin),
  };
}
