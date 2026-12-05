import { posix } from "node:path";
import { realpathSync } from "node:fs";
import { parseCommand } from "../../shared/command.js";

import {
  triggerDetection,
  type StreamWireShape,
  type TriggerDetection,
  type TriggerEvidence,
} from "./trigger-contract.js";
export {
  triggerDetection,
  parseTriggerDetection,
  parseTriggerEvidence,
} from "./trigger-contract.js";
export type { StreamWireShape, TriggerDetection, TriggerEvidence } from "./trigger-contract.js";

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
function readPaths(
  command: string,
  depth = 0,
  windowsShell = process.platform === "win32",
): ReadCommand | null {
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

function readCommand(command: string, depth: number, windowsShell: boolean): ReadCommand | null {
  let args: string[];
  try {
    args = parseCommand(command);
  } catch {
    return null;
  }
  const executablePath = args.shift()!;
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

export function observesSkillRead(
  command: string,
  paths: readonly string[],
  workdir: string,
): string | false | null {
  const reads = readPaths(command);
  return reads ? matchingRead(reads.paths, paths, workdir) : null;
}

function matchingRead(
  reads: readonly string[],
  paths: readonly string[],
  workdir: string,
): string | false | null {
  if (!paths.length) return null;
  if (!reads.length) return false;
  const resolve = (path: string, root = workdir) =>
    normalizedPath(/^(?:\/|[A-Za-z]:[\\/])/.test(path) ? path : `${root}/${path}`);
  const roots = [workdir];
  try {
    roots.push(realpathSync(workdir));
  } catch {
    /* Offline Windows/synthetic paths need not exist on this host. */
  }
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
  workdir: string;
}

/** A missing/ambiguous observation is not a negative detection. */
export class TriggerObserver {
  private shape?: StreamWireShape;
  private invalid = false;
  private terminal = false;
  private started = false;
  private pendingCommands = new Map<string, string>();
  private matched: string | null = null;
  private lines: number[] = [];
  constructor(private readonly options: DetectionOptions) {
    this.shape = options.wireShape;
  }

  malformed(): void {
    this.invalid = true;
  }
  private skill(args: unknown, line: number): void {
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        this.malformed();
        return;
      }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      this.malformed();
      return;
    }
    const identity = (args as Record<string, unknown>)[this.options.skillKey];
    if (typeof identity !== "string" || !identity) {
      this.malformed();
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
      this.malformed();
      return;
    }
    this.shape ??= inferred;
    if (inferred === "flat-tool-call") {
      if (!["assistant", "tool", "user", "system", "meta"].includes(String(row.role))) {
        this.malformed();
        return;
      }
      this.terminal = false;
      if (row.role !== "assistant") return;
      if (row.tool_calls !== undefined && !Array.isArray(row.tool_calls)) {
        this.malformed();
        return;
      }
      const calls = (row.tool_calls ?? []) as unknown[];
      for (const call of calls) {
        const fn =
          call && typeof call === "object" ? (call as Record<string, unknown>).function : null;
        if (!fn || typeof fn !== "object") {
          this.malformed();
          continue;
        }
        const f = fn as Record<string, unknown>;
        if (typeof f.name !== "string") {
          this.malformed();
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
        this.malformed();
        return;
      }
      for (const block of message.content) {
        if (!block || typeof block !== "object") {
          this.malformed();
          continue;
        }
        if (!["text", "thinking", "redacted_thinking", "tool_use"].includes(block.type)) {
          this.malformed();
          continue;
        }
        if (block.type === "tool_use" && typeof block.name !== "string") this.malformed();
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
        this.malformed();
        return;
      }
      if (item.type !== "command_execution") return;
      if (typeof item.command !== "string") {
        this.malformed();
        return;
      }
      if (row.type === "item.started") {
        if (typeof item.id === "string") this.pendingCommands.set(item.id, item.command);
        else this.malformed();
        return;
      }
      if (typeof item.id === "string") {
        const startedCommand = this.pendingCommands.get(item.id);
        this.pendingCommands.delete(item.id);
        if (startedCommand !== undefined && startedCommand !== item.command) {
          this.malformed();
          return;
        }
      }
      const command = readPaths(item.command);
      if (
        !command ||
        (command.chained &&
          (item.exit_code !== 0 || (item.status !== undefined && item.status !== "completed")))
      ) {
        this.malformed();
        return;
      }
      const read = matchingRead(command.paths, this.options.skillPaths, this.options.workdir);
      if (read === null) this.malformed();
      else if (read !== false) {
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
}
