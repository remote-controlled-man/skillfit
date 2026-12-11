import { realpathSync } from "node:fs";
import {
  TriggerObserver as TranscriptObserver,
  observesSkillRead as inspectSkillRead,
  type DetectionOptions as TranscriptOptions,
} from "./trigger-observer.js";

export {
  triggerDetection,
  parseTriggerDetection,
  parseTriggerEvidence,
} from "./trigger-contract.js";
export type { StreamWireShape, TriggerDetection, TriggerEvidence } from "./trigger-contract.js";

export type DetectionOptions = Omit<TranscriptOptions, "workspace" | "trackIssues"> & {
  workdir: string;
};

function nativeWorkspace(workdir: string) {
  const aliases: string[] = [];
  try {
    aliases.push(realpathSync(workdir));
  } catch {
    /* The logical workdir is still usable for literal path matching. */
  }
  return { workdir, aliases, windowsShell: process.platform === "win32" };
}

export function observesSkillRead(
  command: string,
  paths: readonly string[],
  workdir: string,
): string | false | null {
  return inspectSkillRead(command, paths, nativeWorkspace(workdir));
}

export class TriggerObserver extends TranscriptObserver {
  constructor({ workdir, ...options }: DetectionOptions) {
    super({ ...options, workspace: nativeWorkspace(workdir) });
  }
}
