import { observedModelIdentity } from "../observation/model-identity.js";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { getAgent } from "../matrix.js";
import { withJudgeData, withTrialHome, type EvaluationProfile } from "../evaluation-profile.js";
import type { AgentSessions } from "../matrix.js";
import { killTree, treeSpawnOptions } from "../../shared/process-tree.js";
import { probeKimiSessionUsage } from "./kimi-usage.js";
import { probeCodexCatalog, probeCodexPartialUsage } from "./codex-usage.js";
import { ExecutorFailure, type TokenUsage } from "../contracts.js";
import { ExecutionDeadline, type ExecutionClock } from "../../shared/timing.js";
import { currentSignal as evaluationSignal } from "../../shared/cancellation.js";
import type {
  Executor,
  ExecutorDescriptor,
  ExecutorResult,
  ExecutorRunOptions,
} from "../contracts.js";
import {
  TriggerObserver,
  triggerDetection,
  type StreamWireShape,
  type DetectionOptions,
} from "../observation/trigger-detection.js";

export interface CliExecutorOptions {
  requestedModel?: string;
  judgeDataDirEnv?: string;
  profile?: EvaluationProfile;
  modelIdentitySurface?: "claude-assistant";
  argv: string[];
  label?: string;
  timeoutMs?: number | null;
  shell?: boolean;
  env?: NodeJS.ProcessEnv;
  promptVia?: "stdin" | "file";
  promptFile?: string;
  usageFromSessionLog?: boolean;
  partialUsageFromSessionLog?: boolean;
  sessions?: AgentSessions;
  /** Test fixture root; never lets process environment redirect offline tests. */
  homeDir?: string;
  triggerSkillName?: string;
  /** Parse structured output/usage independently of optional Skill detection. */
  streamJson?: boolean;
  triggerToolName?: string;
  wireShape?: StreamWireShape;
  triggerSkillKey?: string;
  triggerSkillIdentities?: string[];
  triggerSkillPaths?: string[];
  projectTrustConfigArg?: string;
  /** Injectable clocks for offline timing regression tests. */
  clock?: ExecutionClock;
}

import { DEFAULT_CLI_TIMEOUT_MS } from "../constants.js";
export { DEFAULT_CLI_TIMEOUT_MS } from "../constants.js";
const MAX_AGENT_OUTPUT_BYTES = 32 * 1024 * 1024;
const DEFAULT_PROMPT_FILE = "_prompt.txt";
const PROMPT_FILE_PLACEHOLDER = "{promptFile}";
const DEFAULT_TRIGGER_TOOL_NAME = "Skill";

// Characters that a shell would interpret as something other than literal argument text.
// Backslash is deliberately absent: every Windows path in the matrix contains them and cmd.exe treats
// them as separators, not escapes. Parentheses are absent too — a bare `(` after a command name is a
// syntax error in sh and a block opener in cmd.exe, not a way to run a second command, and rejecting
// them would break legitimate arguments such as a `node -e` expression. Every payload that actually
// injects (`a;rm`, `a&&rm`, `a|rm`, `x$(whoami)`, "a`id`") is caught by the set below.
const SHELL_UNSAFE = /[;&|<>`$\r\n]/;

/**
 * Quote an argument for a `shell: true` spawn.
 *
 * Arguments reach here from `src/matrix/agents.json` and from filenames skillfit chose — never from
 * user input today. The function is exported, though, and the previous version returned anything
 * without whitespace verbatim, so `a;rm`, `x$(whoami)` and `` a`id` `` all reached the shell
 * untouched. Quoting harder is not the answer either: inside double quotes a POSIX shell still
 * expands `$(...)` and backticks, and cmd.exe still expands `%VAR%`, so no single scheme is correct
 * for both. Unsafe characters are therefore rejected rather than escaped — a loud refusal beats a
 * silently injected command, and no command name, flag or path in the matrix contains any of them.
 */
export function quoteShellArg(arg: string): string {
  if (SHELL_UNSAFE.test(arg) || (process.platform === "win32" && /[%!^]/.test(arg))) {
    throw new Error(
      `Refusing to pass a shell-unsafe argument to a shell spawn: ${JSON.stringify(arg)} ` +
        "(contains a shell expansion or control character)",
    );
  }
  if (arg.length === 0) return '""';
  if (arg.startsWith('"') && arg.endsWith('"')) return arg;
  // TOML quoted keys in a project-trust override contain apostrophes. If left bare, a POSIX shell
  // consumes those quote characters before the CLI can parse the key; cmd.exe also needs the whole
  // value kept as one argument when a Windows workdir contains spaces.
  if (!/[\s']/.test(arg)) return arg;
  return `"${arg}"`;
}

export class CliExecutor implements Executor {
  private readonly requestedModel?: string;
  private readonly judgeDataDirEnv?: string;
  private readonly modelIdentitySurface?: "claude-assistant";
  private readonly argv: string[];
  private readonly label: string;
  private readonly timeoutMs: number | null;
  private readonly shell: boolean;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly promptVia: "stdin" | "file";
  private readonly promptFile: string;
  private readonly usageFromSessionLog: boolean;
  private readonly partialUsageFromSessionLog: boolean;
  private readonly sessions?: AgentSessions;
  private readonly homeDir?: string;
  readonly profile?: EvaluationProfile;
  private readonly triggerSkillName?: string;
  private readonly streamJson: boolean;
  private readonly triggerToolName: string;
  private readonly wireShape?: StreamWireShape;
  private readonly triggerSkillKey: string;
  private readonly triggerSkillIdentities: string[];
  private readonly triggerSkillPaths: string[];
  private readonly projectTrustConfigArg?: string;
  private readonly clock?: ExecutionClock;

  constructor(options: CliExecutorOptions) {
    if (options.argv.length === 0) {
      throw new Error("CliExecutor requires a non-empty argv command template");
    }
    if (options.promptVia === "file" && options.promptFile === "") {
      throw new Error('CliExecutor promptVia "file" requires a non-empty promptFile');
    }
    this.modelIdentitySurface = options.modelIdentitySurface;
    this.requestedModel = options.requestedModel;
    this.judgeDataDirEnv = options.judgeDataDirEnv;
    this.argv = [...options.argv];
    this.label = options.label ?? options.argv[0] ?? "cli";
    this.timeoutMs = options.timeoutMs === undefined ? DEFAULT_CLI_TIMEOUT_MS : options.timeoutMs;
    this.shell = options.shell ?? true;
    this.env = options.env;
    this.promptVia = options.promptVia ?? "stdin";
    this.promptFile = options.promptFile ?? DEFAULT_PROMPT_FILE;
    this.usageFromSessionLog = options.usageFromSessionLog ?? false;
    this.partialUsageFromSessionLog = options.partialUsageFromSessionLog ?? false;
    this.sessions = options.sessions;
    this.homeDir = options.homeDir;
    this.profile = options.profile;
    this.triggerSkillName = options.triggerSkillName;
    this.streamJson = options.streamJson ?? options.triggerSkillName !== undefined;
    this.triggerToolName = options.triggerToolName ?? DEFAULT_TRIGGER_TOOL_NAME;
    this.wireShape = options.wireShape;
    this.triggerSkillKey = options.triggerSkillKey ?? "skill";
    this.triggerSkillIdentities = [
      ...new Set([
        ...(options.triggerSkillName ? [options.triggerSkillName] : []),
        ...(options.triggerSkillIdentities ?? []),
      ]),
    ].sort();
    this.triggerSkillPaths = [...new Set(options.triggerSkillPaths ?? [])].sort();
    this.projectTrustConfigArg = options.projectTrustConfigArg;
    this.clock = options.clock;
    new ExecutionDeadline(this.timeoutMs, this.clock);
  }

  static forAgent(
    agentId: string,
    opts?: {
      triggerSkillName?: string;
      triggerSkillIdentities?: string[];
      triggerSkillPaths?: string[];
      trustProjectConfig?: boolean;
      installedSkillComparison?: boolean;
      profile?: EvaluationProfile;
      timeoutMs?: number | null;
    },
  ): CliExecutor {
    const agent = getAgent(agentId);
    const headless = agent.headless;
    const projectTrustConfigArg = opts?.trustProjectConfig
      ? headless.projectTrustConfigArg
      : undefined;
    if (opts?.trustProjectConfig && !projectTrustConfigArg) {
      throw new Error(`Agent "${agent.id}" has no project trust override in the matrix`);
    }
    const streamJson = headless.streamJson;
    if (opts?.triggerSkillName !== undefined && !streamJson?.argv.length) {
      throw new Error(
        `Agent "${agent.id}" has no headless streamJson command template; trigger detection is unavailable for it`,
      );
    }
    if (
      opts?.triggerSkillName !== undefined &&
      (!streamJson?.wireShape ||
        (streamJson.wireShape !== "codex-items" && !agent.sessions?.skillKey))
    ) {
      throw new Error(
        `Agent "${agent.id}" needs a matrix wireShape and Skill identity key for trigger detection`,
      );
    }
    if (!headless || headless.argv.length === 0) {
      throw new Error(`No default headless command template for agent "${agent.id}"`);
    }
    const argv = [...(streamJson?.argv ?? headless.argv)];
    if ((opts?.installedSkillComparison || opts?.profile) && streamJson?.installedSkillPluginArgs) {
      if (headless.promptVia !== "stdin" || argv.at(-1) !== "-")
        throw new Error(
          "Installed Skill plugin controls require a stdin CLI template ending in '-'.",
        );
      argv.splice(-1, 0, ...streamJson.installedSkillPluginArgs);
    }
    if (opts?.profile) argv.splice(-1, 0, ...opts.profile.disableMemory);
    return new CliExecutor({
      argv,
      profile: opts?.profile,
      modelIdentitySurface: streamJson?.modelIdentitySurface,
      streamJson: streamJson !== undefined,
      label: agent.id,
      timeoutMs: opts?.timeoutMs,
      promptVia: headless.promptVia,
      promptFile: headless.promptFile,
      usageFromSessionLog: headless.usageFromSessionLog ?? false,
      partialUsageFromSessionLog: headless.partialUsageFromSessionLog ?? false,
      sessions: agent.sessions,
      triggerSkillName: opts?.triggerSkillName,
      triggerToolName: streamJson?.triggerToolName,
      wireShape: streamJson?.wireShape,
      triggerSkillKey: agent.sessions?.skillKey,
      triggerSkillIdentities: opts?.triggerSkillIdentities,
      triggerSkillPaths:
        opts?.triggerSkillPaths ??
        (opts?.triggerSkillName
          ? agent.skills.projectDirs.map((dir) => `${dir}/${opts.triggerSkillName}/SKILL.md`)
          : []),
      projectTrustConfigArg,
    });
  }

  get supportsLiveTokenBudget(): boolean {
    return (
      this.streamJson &&
      this.wireShape === "codex-items" &&
      this.partialUsageFromSessionLog &&
      this.sessions?.wireShape === "codex-rollout"
    );
  }

  describe(): ExecutorDescriptor {
    // The headless CLI surfaces in the matrix expose no seed or temperature knob.
    return {
      kind: "cli",
      model: this.requestedModel ?? "cli-configured",
      modelIntent: { schemaVersion: 1, configured: null, requested: this.requestedModel ?? null },
      ...(this.modelIdentitySurface ? { modelIdentitySurface: this.modelIdentitySurface } : {}),
      detail: `${this.label}: ${this.argv.join(" ")}${this.projectTrustConfigArg ? " (trusts each disposable project for config loading)" : ""}`,
      sampling: null,
      ...(this.triggerSkillName && this.wireShape
        ? {
            triggerDetection: triggerDetection(
              this.wireShape,
              this.triggerSkillIdentities,
              this.triggerSkillPaths,
            ),
          }
        : {}),
    };
  }

  run(prompt: string, workdir: string, options?: ExecutorRunOptions): Promise<ExecutorResult> {
    const run = (env: NodeJS.ProcessEnv) => this.runWithEnvironment(prompt, workdir, options, env);
    if (this.judgeDataDirEnv) return withJudgeData(this.judgeDataDirEnv, run);
    return this.profile ? withTrialHome(this.profile, run) : run({ ...process.env, ...this.env });
  }

  private runWithEnvironment(
    prompt: string,
    workdir: string,
    options: ExecutorRunOptions | undefined,
    env: NodeJS.ProcessEnv,
  ): Promise<ExecutorResult> {
    if (
      (options?.tokenBudget && !this.supportsLiveTokenBudget) ||
      (this.timeoutMs === null && !options?.tokenBudget)
    ) {
      return Promise.reject(
        new ExecutorFailure(
          "Token-only/no-deadline execution requires supported during-call Token limits.",
          { output: "" },
          false,
        ),
      );
    }
    const signal = evaluationSignal();
    if (signal?.aborted)
      return Promise.reject(new ExecutorFailure(String(signal.reason), { output: "" }, false));
    const startedAtMs = Date.now();
    let argv = this.argv;
    if (this.projectTrustConfigArg) {
      if (!workdir || argv.at(-1) !== "-" || !this.projectTrustConfigArg.includes("{workdir}")) {
        return Promise.reject(
          new Error(
            'Project trust override requires a workdir and a stdin CLI template ending in "-"',
          ),
        );
      }
      if (/[\r\n'\"]/.test(workdir)) {
        return Promise.reject(
          new Error("Project trust override cannot encode quotes or newlines in the workdir path"),
        );
      }
      argv = [
        ...argv.slice(0, -1),
        "-c",
        this.projectTrustConfigArg.replaceAll("{workdir}", workdir),
        "-",
      ];
    }
    if (this.promptVia === "file") {
      if (!workdir) {
        return Promise.reject(new Error('CliExecutor promptVia "file" requires a workdir'));
      }
      writeFileSync(join(workdir, this.promptFile), prompt, "utf8");
      argv = argv.map((arg) => arg.split(PROMPT_FILE_PLACEHOLDER).join(this.promptFile));
    }
    const [command, ...args] = argv;
    if (!command) {
      return Promise.reject(new Error("CliExecutor has an empty command"));
    }
    const spawnArgv = this.shell ? [command, ...args].map(quoteShellArg) : [command, ...args];
    // Shell arguments have already been validated and quoted. Supply the command line directly
    // instead of asking Node to concatenate a separate argv, which is deprecated as DEP0190.
    const spawnCommand = this.shell ? spawnArgv.join(" ") : (spawnArgv[0] ?? command);
    const spawnArgs = this.shell ? [] : spawnArgv.slice(1);
    if (options?.pathPrepend)
      env.PATH = [options.pathPrepend, env.PATH].filter(Boolean).join(delimiter);
    return new Promise((resolvePromise, rejectPromise) => {
      const deadline = new ExecutionDeadline(this.timeoutMs, this.clock);
      const child = spawn(spawnCommand, spawnArgs, {
        cwd: workdir,
        shell: this.shell,
        env,
        ...treeSpawnOptions(),
      });
      let stdout = "";
      let stderr = "";
      let bytes = 0;
      let timedOut = false;
      let overflow = false;
      let stopping = false;
      let budgetSnapshot: ReturnType<typeof probeCodexPartialUsage>;
      let drainTimer: NodeJS.Timeout | undefined;
      const parseResult = (succeeded = false): ExecutorResult => ({
        modelIdentity: observedModelIdentity(
          stdout,
          this.describe().modelIntent,
          this.modelIdentitySurface,
        ),
        ...(this.streamJson
          ? parseStreamJsonTranscript(
              stdout,
              this.triggerSkillName,
              {
                wireShape: this.wireShape,
                toolName: this.triggerToolName,
                skillKey: this.triggerSkillKey,
                identities: this.triggerSkillIdentities,
                skillPaths: this.triggerSkillPaths,
                installedSkillBody: options?.installedSkillBody,
                workdir,
              },
              succeeded,
            )
          : { output: stdout, rawOutput: stdout }),
        executionTiming: deadline.snapshot(),
      });
      const failure = (message: string): ExecutorFailure => {
        const result = parseResult();
        if (this.partialUsageFromSessionLog && this.sessions) {
          const snapshot =
            probeCodexPartialUsage({
              sessions: this.sessions,
              stdout,
              workdir,
              startedAtMs,
              finishedAtMs: Date.now(),
              homeDir: this.homeDir,
              env,
            }) ?? budgetSnapshot;
          // Read once more after termination: retain observed in-flight overshoot, never
          // replace a more complete public counter with a smaller local snapshot.
          if (
            snapshot &&
            (["input", "cachedInput", "output"] as const).every(
              (key) => (snapshot.tokens[key] ?? 0) >= (result.tokens?.[key] ?? 0),
            )
          ) {
            result.tokens = snapshot.tokens;
            result.usageEvidence = snapshot.evidence;
          }
        }
        if (budgetSnapshot) result.budgetStop = "SPENDING_BUDGET_REACHED";
        return new ExecutorFailure(message, { ...result, usageStatus: "partial" });
      };
      let killDetail: string | undefined;
      const stopMessage = (): string => {
        const reason = budgetSnapshot
          ? "SPENDING_BUDGET_REACHED: reliable cumulative Token usage reached a stop line; retained usage is partial."
          : signal?.aborted
            ? (signal.reason as Error).message
            : overflow
              ? `"${command}" produced more than ${MAX_AGENT_OUTPUT_BYTES} bytes of output`
              : deadline.timingError
                ? `"${command}" execution timing anomaly: ${deadline.timingError}`
                : `"${command}" timed out after ${this.timeoutMs}ms`;
        return killDetail === undefined
          ? reason
          : `${reason} (process tree kill failed: ${killDetail})`;
      };
      const stopChild = (): void => {
        if (stopping) return;
        stopping = true;
        deadline.markTermination(timedOut);
        const kill = killTree(child);
        if (!kill.ok) killDetail = kill.detail;
        // A descendant that escaped the process group can retain a pipe after its parent dies.
        // Bound pipe draining too; the normal close handler still collects output first.
        drainTimer = setTimeout(() => {
          deadline.observe();
          clearTimers();
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          child.unref();
          rejectPromise(failure(stopMessage()));
        }, 2000);
      };
      const checkDeadline = (terminate = true): void => {
        deadline.observe();
        if (this.timeoutMs === null || (!timedOut && !deadline.timingError && !deadline.exceeded))
          return;
        timedOut ||= deadline.exceeded && deadline.timingError === null;
        if (terminate) stopChild();
      };
      const timer =
        this.timeoutMs === null
          ? undefined
          : setTimeout(() => {
              checkDeadline();
            }, this.timeoutMs);
      const checkTokenBudget = (): void => {
        if (stopping || !options?.tokenBudget || !this.sessions) return;
        const snapshot = probeCodexPartialUsage({
          sessions: this.sessions,
          stdout,
          workdir,
          startedAtMs,
          finishedAtMs: Date.now(),
          homeDir: this.homeDir,
          env,
        });
        if (!snapshot) return; // Missing/stale observations never imply zero or final usage.
        const { input, cachedInput, output } = snapshot.tokens;
        if (input === undefined || cachedInput === undefined || output === undefined) return;
        const values = { input, cachedInput, uncachedInput: input - cachedInput, output };
        if (
          (Object.keys(values) as (keyof typeof values)[]).some(
            (key) => values[key] >= options.tokenBudget![key],
          )
        ) {
          budgetSnapshot = snapshot;
          stopChild();
        }
      };
      const heartbeat = setInterval(() => {
        checkDeadline();
        checkTokenBudget();
      }, deadline.heartbeatMs);
      const onAbort = (): void => stopChild();
      const clearTimers = (): void => {
        clearTimeout(timer);
        clearInterval(heartbeat);
        clearTimeout(drainTimer);
        signal?.removeEventListener("abort", onAbort);
      };
      const take = (chunk: Buffer, sink: "stdout" | "stderr"): void => {
        checkDeadline();
        bytes += chunk.length;
        if (bytes > MAX_AGENT_OUTPUT_BYTES) {
          overflow = true;
          stopChild();
          return;
        }
        if (sink === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      };
      child.stdout.on("data", (chunk: Buffer) => take(chunk, "stdout"));
      child.stderr.on("data", (chunk: Buffer) => take(chunk, "stderr"));
      child.on("error", (error) => {
        clearTimers();
        deadline.observe();
        rejectPromise(
          new ExecutorFailure(`Failed to start "${command}": ${error.message}`, {
            output: "",
            executionTiming: deadline.snapshot(),
          }),
        );
      });
      child.on("close", (code) => {
        checkDeadline(false);
        clearTimers();
        if (budgetSnapshot || signal?.aborted) {
          rejectPromise(failure(stopMessage()));
          return;
        }
        if (overflow) {
          rejectPromise(
            failure(`"${command}" produced more than ${MAX_AGENT_OUTPUT_BYTES} bytes of output`),
          );
          return;
        }
        if (this.timeoutMs !== null && deadline.timingError) {
          rejectPromise(failure(`"${command}" execution timing anomaly: ${deadline.timingError}`));
          return;
        }
        if (timedOut) {
          rejectPromise(failure(`"${command}" timed out after ${this.timeoutMs}ms`));
          return;
        }
        if (code !== 0) {
          const detail =
            (this.streamJson ? terminalStreamError(stdout) : null) ?? stderr.trim().slice(0, 500);
          rejectPromise(
            failure(
              `"${command}" exited with code ${code ?? "null"}${detail ? `: ${detail}` : ""}`,
            ),
          );
          return;
        }
        const streamError = this.streamJson ? terminalStreamError(stdout, true) : null;
        if (streamError) {
          rejectPromise(failure(`"${command}" ended with a stream error: ${streamError}`));
          return;
        }
        const result = parseResult(true);
        if (
          options?.observeCatalog &&
          this.sessions?.wireShape === "codex-rollout" &&
          this.triggerSkillName &&
          this.triggerSkillPaths.length === 1 &&
          this.wireShape === "codex-items"
        ) {
          result.skillCatalog = probeCodexCatalog({
            sessions: this.sessions,
            stdout,
            workdir,
            skillName: this.triggerSkillName,
            skillPath: this.triggerSkillPaths[0]!,
            startedAtMs,
            finishedAtMs: Date.now(),
            homeDir: this.homeDir,
            env,
          });
        }
        // Capability from the matrix, not an agent name: this surface reports no usable token counts
        // in its transcript, so they are read from its session log afterwards. probeKimiSessionUsage
        // is currently the only implementation, which is why the flag is set on exactly one agent.
        if (this.usageFromSessionLog && result.tokens === undefined) {
          void probeKimiSessionUsage(workdir, startedAtMs, undefined, {
            ...process.env,
            ...this.env,
          })
            .then((usage) => {
              if (usage) result.tokens = { input: usage.input, output: usage.output };
              resolvePromise(result);
            })
            .catch(() => resolvePromise(result));
          return;
        }
        resolvePromise(result);
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      if (this.promptVia === "stdin" && !signal?.aborted) {
        // A child that exits before draining stdin makes the write fail (EPIPE on POSIX, EOF on
        // Windows). With no listener that surfaces as an uncaught exception rather than a rejection,
        // so the caller's catch never runs and the process dies mid-trial leaving a half-populated
        // run group behind. Reject instead, and kill the child so it cannot outlive the failure.
        child.stdin.on("error", (error: Error) => {
          // Killing the tree can close stdin too. Let close/the bounded drain
          // retain parsed usage instead of replacing cancellation with EPIPE.
          if (stopping) return;
          clearTimers();
          deadline.observe();
          const kill = killTree(child);
          rejectPromise(
            failure(
              `Failed to write the prompt to "${command}" on stdin: ${error.message}${kill.ok ? "" : ` (process tree kill failed: ${kill.detail})`}`,
            ),
          );
        });
        child.stdin.write(prompt, "utf8");
      }
      child.stdin.end();
    });
  }
}

/** Public terminal stream failures are more useful than leading startup warnings. */
function terminalStreamError(stdout: string, terminalOnly = false): string | null {
  let lastError: string | null = null;
  let terminalError: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line) as {
        type?: string;
        message?: unknown;
        error?: { message?: unknown };
        is_error?: boolean;
        errors?: unknown;
        result?: unknown;
      };
      if (event?.type === "turn.failed" && typeof event.error?.message === "string")
        terminalError = event.error.message;
      else if (event?.type === "result" && event.is_error === true)
        terminalError = Array.isArray(event.errors)
          ? event.errors.join("; ")
          : typeof event.result === "string"
            ? event.result
            : "Agent reported a failed result";
      else if (event?.type === "error" && typeof event.message === "string")
        lastError = event.message;
    } catch {
      /* Other output remains in the retained transcript. */
    }
  }
  return (terminalError ?? (terminalOnly ? null : lastError))?.trim().slice(0, 500) || null;
}

interface StreamJsonTranscript {
  output: string;
  skillTriggered?: boolean;
  rawOutput?: string;
  tokens?: TokenUsage;
  usageStatus?: "final" | "partial";
  triggerDetection?: ExecutorResult["triggerDetection"];
  triggerEvidence?: ExecutorResult["triggerEvidence"];
}

function parseStreamJsonTranscript(
  stdout: string,
  skillName: string | undefined,
  options: DetectionOptions,
  succeeded: boolean,
): StreamJsonTranscript {
  const textParts: string[] = [];
  const codexFinal: string[] = [];
  let codexFallback: string | undefined;
  const observer = skillName === undefined ? null : new TriggerObserver(options);
  let recognizedAny = false;
  let finalText: string | undefined;
  let tokens: TokenUsage | undefined;
  let usageTurns = 0;
  const totals = { input: 0, output: 0, cachedInput: 0 };
  const coverage = { input: 0, output: 0, cachedInput: 0 };
  for (const [index, rawLine] of stdout.split("\n").entries()) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      event = null;
    }
    if (typeof event !== "object" || event === null) {
      codexFallback = undefined;
      observer?.malformed();
      continue;
    }
    const record = event as Record<string, unknown>;
    observer?.event(record, index + 1);
    if (
      (!options.wireShape || options.wireShape === "flat-tool-call") &&
      record.role === "assistant"
    ) {
      recognizedAny = true;
      if (typeof record.content === "string" && record.content !== "") {
        textParts.push(record.content);
      }
    }
    if (
      (!options.wireShape || options.wireShape === "content-blocks") &&
      record.type === "result" &&
      typeof record.result === "string"
    ) {
      recognizedAny = true;
      finalText = record.result;
    }
    if (
      (!options.wireShape || options.wireShape === "content-blocks") &&
      record.type === "assistant"
    ) {
      recognizedAny = true;
      const message = record.message;
      const content =
        typeof message === "object" && message !== null
          ? (message as Record<string, unknown>).content
          : undefined;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== "object" || block === null) {
            continue;
          }
          const blockRecord = block as Record<string, unknown>;
          if (
            blockRecord.type === "text" &&
            typeof blockRecord.text === "string" &&
            blockRecord.text !== ""
          ) {
            textParts.push(blockRecord.text);
          }
        }
      }
    }
    if (options.wireShape && options.wireShape !== "codex-items") continue;
    if (
      record.type === "thread.started" ||
      record.type === "turn.started" ||
      record.type === "turn.failed"
    ) {
      recognizedAny = true;
      codexFinal.length = 0;
      codexFallback = undefined;
    }
    if (record.type === "turn.completed") {
      recognizedAny = true;
      // Older Codex item streams omit phase even on progress messages. Only
      // use the terminal message of a completed turn when no final parts exist.
      if (codexFinal.length) textParts.push(codexFinal.join("\n"));
      else if (codexFallback) textParts.push(codexFallback);
      codexFinal.length = 0;
      codexFallback = undefined;
      usageTurns++;
      const usage = record.usage;
      if (typeof usage === "object" && usage !== null) {
        const usageRecord = usage as Record<string, unknown>;
        const count = (value: unknown): number | undefined =>
          typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
        const input = count(usageRecord.input_tokens);
        const cachedInput = count(usageRecord.cached_input_tokens);
        const values = {
          input,
          output: count(usageRecord.output_tokens),
          cachedInput:
            input !== undefined && cachedInput !== undefined && cachedInput <= input
              ? cachedInput
              : undefined,
        };
        // Codex records per-turn increments. Missing fields on any completed turn prevent
        // treating the aggregate as complete; in particular missing cache counts are not zero.
        for (const field of ["input", "output", "cachedInput"] as const) {
          if (values[field] !== undefined) {
            totals[field] += values[field];
            coverage[field]++;
          }
        }
      }
    }
    if (record.type === "item.completed" || record.type === "item.started") {
      recognizedAny = true;
      codexFallback = undefined;
      const item = record.item;
      if (typeof item === "object" && item !== null) {
        const itemRecord = item as Record<string, unknown>;
        if (
          record.type === "item.completed" &&
          itemRecord.type === "agent_message" &&
          (itemRecord.status === undefined || itemRecord.status === "completed") &&
          typeof itemRecord.text === "string" &&
          itemRecord.text !== ""
        ) {
          if (itemRecord.phase === "final_answer") codexFinal.push(itemRecord.text);
          else if (itemRecord.phase === undefined || itemRecord.phase === null)
            codexFallback = itemRecord.text;
        }
      }
    }
  }
  let usageStatus: "final" | "partial" | undefined;
  if (usageTurns > 0) {
    tokens = {};
    for (const field of ["input", "output", "cachedInput"] as const) {
      if (coverage[field] > 0 && (field !== "cachedInput" || coverage[field] === usageTurns))
        tokens[field] = totals[field];
    }
    if (Object.keys(tokens).length === 0) tokens = undefined;
    usageStatus =
      coverage.input === usageTurns && coverage.output === usageTurns ? "final" : "partial";
  }
  const evidence = observer?.finish(succeeded);
  return {
    output: recognizedAny ? (textParts.length ? textParts.join("\n") : (finalText ?? "")) : stdout,
    ...(evidence
      ? {
          ...(evidence.status === "unknown"
            ? {}
            : { skillTriggered: evidence.status === "observed" }),
          triggerEvidence: evidence,
          ...(options.wireShape
            ? {
                triggerDetection: triggerDetection(
                  options.wireShape,
                  options.identities,
                  options.skillPaths,
                ),
              }
            : {}),
        }
      : {}),
    rawOutput: stdout,
    tokens,
    usageStatus,
  };
}
