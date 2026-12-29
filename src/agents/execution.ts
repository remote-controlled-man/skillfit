import { executorTimeoutMs } from "./timeout.js";
import { getAgent, loadMatrix } from "./matrix.js";
import { findExecutable } from "./preflight.js";
import { isAbsolute } from "node:path";
import { ApiExecutor } from "./adapters/api.js";
import { probeCodexCatalog } from "./adapters/codex-usage.js";
import type { CatalogLookup } from "./observation/skill-catalog.js";
import { CliExecutor } from "./adapters/cli.js";
import { activeProfile, assertLoggedIn } from "./evaluation-profile.js";
import { probeVersion } from "./call-limits.js";
import { validateSkillInstallDir } from "../resources/installed-skill.js";
import type { EvaluationTarget } from "../resources/contracts.js";
import type { Executor } from "./contracts.js";

export function executorProfile(executor: Executor | null) {
  return executor instanceof CliExecutor ? executor.profile : undefined;
}

/** Only for a confirmed run. Never probe credentials while resolving a plan. */
export function prepareAgentSession(executor: Executor | null, judge: Executor | null = null) {
  const primary = executorProfile(executor),
    secondary = executorProfile(judge);
  if (secondary && secondary.dir !== primary?.dir) assertLoggedIn(secondary);
  if (!primary) return {};
  assertLoggedIn(primary);
  return {
    homeDir: primary.homeDir,
    env: primary.env,
    versionProbe: (argv: string[]) => probeVersion(argv, primary.env),
  };
}

/** Legacy reports may consult only the active profile, never a recorded home path. */
export const localSkillCatalog: CatalogLookup = (request) => {
  const sessions = getAgent("codex").sessions;
  const root = sessions?.homeOverride && process.env[sessions.homeOverride.env];
  if (root && !isAbsolute(root)) return;
  if (sessions) return probeCodexCatalog({ ...request, sessions });
};

export function resolveExecutor(
  agent: string | undefined,
  target: EvaluationTarget,
  installed = false,
  executorTimeoutSeconds?: number | null,
  installDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): Executor {
  if (agent) {
    const definition = getAgent(agent);
    return CliExecutor.forAgent(agent, {
      profile: activeProfile(agent),
      ...(executorTimeoutSeconds !== undefined
        ? { timeoutMs: executorTimeoutMs(executorTimeoutSeconds) }
        : {}),
      trustProjectConfig:
        target.kind === "mcp" && definition.headless.projectTrustConfigArg !== undefined,
      installedSkillComparison: installed && target.kind === "skill",
      ...(installed && definition.headless.streamJson ? { triggerSkillName: target.name } : {}),
      ...(installed && installDir
        ? { triggerSkillPaths: [`${validateSkillInstallDir(installDir)}/${target.name}/SKILL.md`] }
        : {}),
    });
  }
  if (executorTimeoutSeconds === null)
    throw new Error(
      "An API executor cannot disable its deadline; use a supported CLI with Token-only spending limits.",
    );
  return ApiExecutor.fromEnv(
    env,
    executorTimeoutSeconds === undefined ? {} : { timeoutMs: executorTimeoutSeconds * 1000 },
  );
}
export function resolveJudge(
  judgeAgent?: string,
  timeoutSeconds?: number | null,
  env: NodeJS.ProcessEnv = process.env,
): Executor | null {
  const flag = env["SKILLFIT_JUDGE"];
  if (!judgeAgent && (!flag || flag === "0" || flag === "false")) return null;
  if (judgeAgent) {
    return CliExecutor.forAgent(judgeAgent, {
      profile: activeProfile(judgeAgent),
      ...(timeoutSeconds === undefined ? {} : { timeoutMs: executorTimeoutMs(timeoutSeconds) }),
    });
  }
  if (timeoutSeconds === null)
    throw new Error(
      "An API judge cannot disable its deadline; use a supported CLI with Token-only spending limits.",
    );
  return new ApiExecutor({
    apiKey: env["SKILLFIT_JUDGE_API_KEY"] ?? env["SKILLFIT_API_KEY"] ?? env["OPENAI_API_KEY"],
    model: env["SKILLFIT_JUDGE_MODEL"] ?? env["SKILLFIT_API_MODEL"],
    baseUrl: env["SKILLFIT_JUDGE_BASE_URL"] ?? env["SKILLFIT_API_BASE_URL"],
    ...(timeoutSeconds === undefined ? {} : { timeoutMs: timeoutSeconds * 1000 }),
  });
}
export function installedObservation(agent: string): "skill-read" | "skill-tool" {
  return getAgent(agent).headless.streamJson?.wireShape === "codex-items"
    ? "skill-read"
    : "skill-tool";
}

/** Extra judges are scoped to the disposable directories created by judgePair. */
export function resolveSavedJudge(id: string, model?: string, injected?: Executor) {
  const definition = loadMatrix().savedJudges?.find((entry) => entry.id === id);
  if (!definition) {
    if (model !== undefined) throw new Error("--judge-model is not supported for " + id);
    const agent = getAgent(id);
    const judge = injected ?? resolveJudge(id);
    if (!judge) throw new Error("A judge is required.");
    const executable = injected
      ? "injected"
      : findExecutable(agent.headless.argv[0]!, executorProfile(judge)?.env);
    return { judge, executable };
  }
  if (!model || !/^[a-z0-9][a-z0-9._-]*$/i.test(model) || model.toLowerCase() === "auto")
    throw new Error("Select a fixed --judge-model ID from " + definition.argv[0] + " models.");
  const [binary, ...args] = definition.argv;
  const executable = injected ? "injected" : findExecutable(binary!);
  const judge =
    injected ??
    new CliExecutor({
      argv: [executable ?? binary!, ...args, model],
      label: id,
      shell: process.platform === "win32",
      requestedModel: model,
      judgeDataDirEnv: definition.dataDirEnv,
    });
  return { judge, executable };
}

/** Public execution seam; vendor wire options stay inside the adapter. */
export function createAgentExecutor(
  agent: string,
  options: {
    evaluation?: boolean;
    timeoutMs?: number | null;
    observedSkill?: { name: string; identities?: string[]; paths?: string[]; required?: boolean };
  } = {},
): Executor {
  return CliExecutor.forAgent(agent, {
    profile: options.evaluation ? activeProfile(agent) : undefined,
    timeoutMs: options.timeoutMs,
    ...(options.observedSkill &&
    (options.observedSkill.required || getAgent(agent).headless.streamJson)
      ? {
          triggerSkillName: options.observedSkill.name,
          triggerSkillIdentities: options.observedSkill.identities,
          triggerSkillPaths: options.observedSkill.paths,
        }
      : {}),
  });
}

export { DEFAULT_API_TIMEOUT_MS } from "./adapters/api.js";
