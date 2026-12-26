import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseCommand } from "../../shared/command.js";

import {
  parseTriggerDetection,
  type StreamWireShape,
  type TriggerDetection,
  type TriggerEvidence,
} from "./trigger-contract.js";

function normalizedPath(path: string): string {
  return posix.normalize(path.replace(/\\+/g, "/"));
}

interface ReadCommand {
  paths: string[];
  chained: boolean;
}

/** Split only top-level POSIX &&. Quoted text stays in its original argument. */
function splitAndChain(command: string, windowsShell: boolean): string[] | null {
  if (!command.includes("&")) return [command];
  // Escaped ampersands and backslashes can change the syntax after a wrapper unquotes them.
  if (!command.includes("&&") || /\\[\\&]/.test(command)) return null;
  const parts: string[] = [];
  let quote: "'" | '"' | null = null;
  let start = 0;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    const next = command[i + 1];
    if (
      char === "\\" &&
      quote !== "'" &&
      next !== undefined &&
      (next === quote || (!quote && /[\s'"]/.test(next)))
    ) {
      i++;
    } else if (quote) {
      if (char === quote) quote = null;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "&") {
      if (windowsShell || next !== "&") return null;
      parts.push(command.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  parts.push(command.slice(start));
  return !quote && parts.every((part) => part.trim()) ? parts : null;
}

/** Deliberately recognize only literal read commands, never evaluate shell text. */
function readPaths(command: string, depth: number, windowsShell: boolean): ReadCommand | null {
  if (depth > 2 || /[;|<>$`\r\n\0]/.test(command)) return null;
  if (command.trimStart().startsWith("#")) return { paths: [], chained: false };
  if (command.includes("#")) return null;
  const parts = splitAndChain(command, windowsShell);
  if (!parts) return null;
  const paths: string[] = [];
  let chained = parts.length > 1;
  for (const part of parts) {
    const read = readCommand(part, depth, windowsShell);
    if (!read) return null;
    chained ||= read.chained;
    for (const path of read.paths) paths.push(path);
  }
  return { paths, chained };
}

function readCommand(
  command: string,
  depth: number,
  windowsShell: boolean,
  plainCatOnly = false,
): ReadCommand | null {
  let args: string[];
  try {
    args = parseCommand(command);
  } catch {
    return null;
  }
  const executablePath = args.shift()!;
  if (plainCatOnly && (!/^(?:(?:\/usr)?\/bin\/)?cat$/.test(executablePath) || args.length !== 1))
    return null;
  if (!windowsShell && executablePath.includes("\\")) return null;
  const executable = executablePath
    .replaceAll("\\", "/")
    .split("/")
    .at(-1)!
    .replace(/\.exe$/i, "")
    .toLowerCase();
  if (["sh", "bash", "zsh", "powershell", "pwsh"].includes(executable)) {
    return args.length === 2 && ["-c", "-lc", "-command"].includes(args[0]!.toLowerCase())
      ? readPaths(args[1]!, depth + 1, ["powershell", "pwsh"].includes(executable))
      : null;
  }
  if (
    (executable === "type" && !windowsShell) ||
    ["echo", "printf", "write-output", "rg", "grep", "pwd", "true", "false"].includes(executable) ||
    (executable === "git" &&
      args[0] === "status" &&
      args.slice(1).every((arg) => arg === "--short" || arg === "-s"))
  )
    return { paths: [], chained: false };
  if (executable === "sed") {
    if (args[0] !== "-n" || !/^\d+(,\d+)?p$/.test(args[1] ?? "")) return null;
    args = args.slice(2);
  } else if (executable === "get-content") {
    const paths: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (["-raw", "-path", "-literalpath"].includes(arg.toLowerCase())) continue;
      if (arg.startsWith("-")) return null;
      paths.push(arg);
    }
    args = paths;
  } else if (executable === "cat") {
    args = args.filter((arg) => arg !== "--" && !/^-[AbenstuvET]+$/.test(arg));
  } else if (executable !== "type") return null;
  // Windows temp roots commonly contain literal 8.3 names such as RUNNER~1.
  // Only a drive-qualified Windows path makes that tilde unambiguously literal.
  return args.length &&
    args.every(
      (arg) =>
        !arg.startsWith("-") &&
        !/[*?\[\]{},()%]/.test(arg) &&
        (!arg.includes("~") || (windowsShell && /^[A-Za-z]:[\\/]/.test(arg))) &&
        !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(arg) &&
        !(!windowsShell && ["cat", "sed"].includes(executable) && arg.includes("\\")),
    )
    ? { paths: args, chained: false }
    : null;
}

// A POSIX list reports only the last exit status. Never infer a read from its
// command alone. Limit the extra syntax to literal cat commands so that shell
// control flow, output-producing builtins and quoted mentions stay ambiguous.
function confirmedCatList(
  command: string,
  output: unknown,
  { installedSkillBody: body, skillPaths, workspace }: DetectionOptions,
): ReadCommand | null {
  if (
    !command.includes(";") ||
    !body?.trim() ||
    typeof output !== "string" ||
    !output.includes(body) ||
    output.includes("cat: ")
  )
    return null;
  const wrapper = /^(?:(?:\/usr)?\/bin\/)?(?:ba|z)?sh[ \t]+-l?c[ \t]+(['"])(.*)\1$/.exec(
    command.trim(),
  );
  if (!wrapper && workspace.windowsShell) return null;
  const script = wrapper?.[2] ?? command;
  if (/[\\&|<>$`#\r\n\0]/.test(script) || (wrapper && script.includes(wrapper[1]!))) return null;
  const paths: string[] = [];
  for (const part of script.split(";")) {
    const read = readCommand(part, 0, false, true);
    if (read?.paths.length !== 1) return null;
    paths.push(read.paths[0]!);
  }
  return matchingRead(paths, skillPaths, workspace) ? { paths, chained: true } : null;
}

export function observesSkillRead(
  command: string,
  paths: readonly string[],
  workspace: ReadWorkspace,
): string | false | null {
  const reads = readPaths(command, 0, workspace.windowsShell);
  return reads ? matchingRead(reads.paths, paths, workspace) : null;
}

interface ReadWorkspace {
  workdir: string;
  aliases: readonly string[];
  windowsShell: boolean;
}

function matchingRead(
  reads: readonly string[],
  paths: readonly string[],
  { workdir, aliases }: ReadWorkspace,
): string | false | null {
  if (!paths.length) return null;
  if (!reads.length) return false;
  const resolve = (path: string, root = workdir) =>
    normalizedPath(/^(?:\/|[A-Za-z]:[\\/])/.test(path) ? path : `${root}/${path}`);
  const roots = [workdir, ...aliases];
  const expected = roots.flatMap((root) => paths.map((path) => resolve(path, root)));
  for (const path of reads)
    if (roots.some((root) => expected.includes(resolve(path, root)))) return path;
  return false;
}

export interface DetectionOptions {
  wireShape?: StreamWireShape;
  toolName: string;
  skillKey: string;
  identities: readonly string[];
  skillPaths: readonly string[];
  /** From the verified installation for this trial, never inferred from the command. */
  installedSkillBody?: string;
  workspace: ReadWorkspace;
  trackIssues?: boolean;
}

export interface SkillReadTraceIssue {
  reason:
    | "invalid-event"
    | "unsupported-command"
    | "unconfirmed-skill-read"
    | "unconfirmed-command-chain"
    | "missing-session-start"
    | "missing-turn-completion"
    | "unfinished-command"
    | "invocation-failed";
  lines: number[];
}

/** A missing/ambiguous observation is not a negative detection. */
export class TriggerObserver {
  private shape?: StreamWireShape;
  private invalid = false;
  private terminal = false;
  private started = false;
  private pendingCommands = new Map<string, { command: string; line: number }>();
  private issues?: Map<SkillReadTraceIssue["reason"], number[]>;
  private matched: string | null = null;
  private lines: number[] = [];
  constructor(private readonly options: DetectionOptions) {
    this.shape = options.wireShape;
    if (options.trackIssues) this.issues = new Map();
  }

  malformed(line?: number, reason: SkillReadTraceIssue["reason"] = "invalid-event"): void {
    this.invalid = true;
    if (this.issues) {
      const lines = this.issues.get(reason) ?? [];
      if (line !== undefined && lines.at(-1) !== line) lines.push(line);
      this.issues.set(reason, lines);
    }
  }
  private skill(args: unknown, line: number): void {
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        this.malformed(line);
        return;
      }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      this.malformed(line);
      return;
    }
    const identity = (args as Record<string, unknown>)[this.options.skillKey];
    if (typeof identity !== "string" || !identity) {
      this.malformed(line);
      return;
    }
    if (this.options.identities.includes(identity)) {
      this.matched ??= identity;
      this.lines.push(line);
    }
  }

  event(row: Record<string, unknown>, line: number): void {
    const inferred: StreamWireShape | undefined =
      typeof row.role === "string"
        ? "flat-tool-call"
        : [
              "thread.started",
              "turn.started",
              "turn.completed",
              "turn.failed",
              "item.started",
              "item.completed",
            ].includes(String(row.type))
          ? "codex-items"
          : ["assistant", "user", "system", "result", "stream_event"].includes(String(row.type))
            ? "content-blocks"
            : undefined;
    if (!inferred || (this.shape && inferred !== this.shape)) {
      this.malformed(line);
      return;
    }
    this.shape ??= inferred;
    if (inferred === "flat-tool-call") {
      if (!["assistant", "tool", "user", "system", "meta"].includes(String(row.role))) {
        this.malformed(line);
        return;
      }
      this.terminal = false;
      if (row.role !== "assistant") return;
      if (row.tool_calls !== undefined && !Array.isArray(row.tool_calls)) {
        this.malformed(line);
        return;
      }
      const calls = (row.tool_calls ?? []) as unknown[];
      for (const call of calls) {
        const fn =
          call && typeof call === "object" ? (call as Record<string, unknown>).function : null;
        if (!fn || typeof fn !== "object") {
          this.malformed(line);
          continue;
        }
        const f = fn as Record<string, unknown>;
        if (typeof f.name !== "string") {
          this.malformed(line);
          continue;
        }
        if (f.name === this.options.toolName) this.skill(f.arguments, line);
      }
      this.terminal =
        calls.length === 0 &&
        typeof row.content === "string" &&
        row.content.length > 0 &&
        (row.finish_reason === undefined ||
          row.finish_reason === "stop" ||
          row.finish_reason === "end_turn");
    } else if (inferred === "content-blocks") {
      if (row.type === "system" && row.subtype === "init") this.started = true;
      if (row.type === "result") {
        this.terminal = row.subtype === "success" && row.is_error === false;
        return;
      }
      this.terminal = false;
      if (row.type !== "assistant") return;
      const message = row.message as Record<string, unknown> | null;
      if (!message || !Array.isArray(message.content)) {
        this.malformed(line);
        return;
      }
      for (const block of message.content) {
        if (!block || typeof block !== "object") {
          this.malformed(line);
          continue;
        }
        if (!["text", "thinking", "redacted_thinking", "tool_use"].includes(block.type)) {
          this.malformed(line);
          continue;
        }
        if (block.type === "tool_use" && typeof block.name !== "string") this.malformed(line);
        if (block.type === "tool_use" && block.name === this.options.toolName)
          this.skill(block.input, line);
      }
    } else {
      if (row.type === "thread.started") this.started = true;
      this.terminal = row.type === "turn.completed";
      if (row.type !== "item.started" && row.type !== "item.completed") return;
      this.terminal = false;
      const item = row.item as Record<string, unknown> | null;
      if (!item || typeof item.type !== "string") {
        this.malformed(line);
        return;
      }
      if (item.type !== "command_execution") return;
      if (typeof item.command !== "string") {
        this.malformed(line);
        return;
      }
      if (row.type === "item.started") {
        if (typeof item.id === "string")
          this.pendingCommands.set(item.id, { command: item.command, line });
        else this.malformed(line);
        return;
      }
      if (typeof item.id === "string") {
        const startedCommand = this.pendingCommands.get(item.id);
        this.pendingCommands.delete(item.id);
        if (startedCommand !== undefined && startedCommand.command !== item.command) {
          this.malformed(line);
          return;
        }
      }
      const { installedSkillBody, workspace, skillPaths } = this.options;
      let command = readPaths(item.command, 0, workspace.windowsShell);
      command ??= confirmedCatList(item.command, item.aggregated_output, this.options);
      // Codex may double the backslashes in a quoted printf separator. Only retry
      // that syntax with a complete matching return, keeping every other guard.
      if (
        !command &&
        installedSkillBody?.trim() &&
        typeof item.aggregated_output === "string" &&
        item.aggregated_output.startsWith(installedSkillBody)
      ) {
        const normalized = item.command.replace(
          /&&[ \t]*printf[ \t]+'(?:[^'\\]|\\\\[nrt])*'/g,
          (separator) => separator.replaceAll("\\\\", "\\"),
        );
        const retry = readPaths(normalized, 0, workspace.windowsShell);
        if (retry?.chained && matchingRead(retry.paths, skillPaths, workspace)) command = retry;
      }
      if (!command) {
        this.malformed(line, "unsupported-command");
        return;
      }
      if (
        command.chained &&
        (item.exit_code !== 0 || (item.status !== undefined && item.status !== "completed"))
      ) {
        this.malformed(line, "unconfirmed-command-chain");
        return;
      }
      const read = matchingRead(command.paths, this.options.skillPaths, this.options.workspace);
      if (read === null) this.malformed(line);
      else if (read !== false) {
        // Older standalone events omit completion fields. An explicit failure
        // cannot confirm which of the requested files, if any, was read.
        if (
          (item.exit_code != null && item.exit_code !== 0) ||
          (item.status !== undefined && item.status !== "completed")
        ) {
          this.malformed(line, "unconfirmed-skill-read");
          return;
        }
        this.matched ??= this.options.identities[0] ?? null;
        this.lines.push(line);
      }
    }
  }

  finish(succeeded: boolean): TriggerEvidence {
    const complete =
      succeeded &&
      !!this.shape &&
      (this.shape === "flat-tool-call" || this.started) &&
      this.terminal &&
      this.pendingCommands.size === 0 &&
      !this.invalid;
    return {
      status: this.matched ? "observed" : complete ? "not-observed" : "unknown",
      complete,
      matchedIdentity: this.matched,
      eventLines: [...new Set(this.lines)],
    };
  }

  traceIssues(succeeded: boolean, lastLine: number): SkillReadTraceIssue[] {
    const issues = Array.from(this.issues ?? [], ([reason, lines]) => ({ reason, lines }));
    if (!this.started) issues.push({ reason: "missing-session-start", lines: [] });
    if (!this.terminal)
      issues.push({ reason: "missing-turn-completion", lines: lastLine ? [lastLine] : [] });
    if (this.pendingCommands.size)
      issues.push({
        reason: "unfinished-command",
        lines: [...this.pendingCommands.values()].map(({ line }) => line).sort((a, b) => a - b),
      });
    if (!succeeded) issues.push({ reason: "invocation-failed", lines: [] });
    return issues;
  }
}

export function codexSkillReadProtocol(
  declared: unknown,
  saved: unknown,
  identity: string,
  skillPath: string,
): TriggerDetection | null {
  const detection = parseTriggerDetection(declared);
  return detection?.wireShape === "codex-items" &&
    isDeepStrictEqual(detection, parseTriggerDetection(saved)) &&
    isDeepStrictEqual(detection.identities, [identity]) &&
    detection.skillPaths.includes(skillPath)
    ? detection
    : null;
}

/** Diagnose only the recorded Codex protocol, using paths from the sealed plan. */
export function diagnoseCodexSkillRead(
  transcript: string,
  detection: TriggerDetection,
  workdir: string,
  aliases: readonly string[],
  succeeded: boolean,
  installedSkillBody?: string,
) {
  const observer = new TriggerObserver({
    wireShape: "codex-items",
    toolName: "",
    skillKey: "",
    identities: detection.identities,
    skillPaths: detection.skillPaths,
    installedSkillBody,
    workspace: { workdir, aliases, windowsShell: !workdir.startsWith("/") },
    trackIssues: true,
  });
  let lastLine = 0;
  for (const [index, text] of transcript.split("\n").entries()) {
    if (!text.trim()) continue;
    lastLine = index + 1;
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      observer.malformed(lastLine);
      continue;
    }
    if (event && typeof event === "object" && !Array.isArray(event))
      observer.event(event as Record<string, unknown>, lastLine);
    else observer.malformed(lastLine);
  }
  const { status, complete, eventLines } = observer.finish(succeeded);
  return { status, complete, eventLines, issues: observer.traceIssues(succeeded, lastLine) };
}
