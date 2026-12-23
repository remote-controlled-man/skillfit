import type { Condition } from "../../resources/contracts.js";
export type PairOrder = "baseline-first" | "balanced";

export type SkillGoal = "auto" | "explicit" | "workflow";

export function parseSkillGoal(value: unknown): SkillGoal {
  if (value === "auto" || value === "explicit" || value === "workflow") return value;
  throw new Error("Choose --goal auto, explicit or workflow.");
}

/** Keep each pair adjacent; alternate the first arm across both tasks and trials. */
export function pairConditions(
  order: PairOrder,
  taskIndex: number,
  trial: number,
): readonly Condition[] {
  return order === "balanced" && (taskIndex + trial - 1) % 2 === 1
    ? ["treatment", "baseline"]
    : ["baseline", "treatment"];
}

export type InputMode = "snapshot" | "workspace";

export const CONDITIONS: readonly Condition[] = ["baseline", "treatment"];
