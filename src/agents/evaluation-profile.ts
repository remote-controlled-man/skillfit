import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { physicalPath } from "../shared/output-path.js";
import { getAgent, type AgentDef } from "./matrix.js";

export interface EvaluationProfile {
  dir: string;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  login: string[];
  status: string[];
  disableMemory: string[];
}

// Keep the selection outside projects, benches, receipts and the agent's own config.
function location(id: string) {
  const root = join(physicalPath(homedir()), ".skillfit", "eval", id);
  return { root, selection: join(root, "active.json") };
}

function checkProfileContents(agent: AgentDef, dir: string) {
  const rules = agent.rules.userHomeOverride;
  const reserved = [
    rules?.relativePath,
    rules?.overrideRelativePath,
    ...agent.hooks.userFiles.map((p) => basename(p)),
    ...agent.subagents.userDirs.map((p) => basename(p)),
  ];
  for (const name of reserved) {
    if (name && lstatSync(join(dir, name), { throwIfNoEntry: false }))
      throw new Error("Dedicated profile contains extra agent configuration: " + join(dir, name));
  }
  const settings = agent.headless.runtime?.settings?.homeOverride;
  if (settings) {
    const file = join(dir, settings.relativePath);
    const st = lstatSync(file, { throwIfNoEntry: false });
    if (st && !st.isFile()) throw new Error("Expected a regular settings file: " + file);
  }
  const override = agent.skills.userHomeOverride;
  if (!override) return;
  const root = join(dir, override.relativePath);
  const st = lstatSync(root, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isDirectory()) throw new Error("Expected a private Skill directory: " + root);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name !== ".system" || !entry.isDirectory())
      throw new Error(
        "Dedicated profile contains an unexpected Skill entry: " + join(root, entry.name),
      );
  }
}

function profile(id: string, dir: string): EvaluationProfile {
  const agent = getAgent(id);
  const auth = agent.headless.runtime?.evaluationLogin;
  const settings = agent.headless.runtime?.settings;
  if (!auth || !settings?.homeOverride) throw new Error("No dedicated login for this agent.");
  const { root } = location(id);
  if (physicalPath(root) !== root)
    throw new Error("Evaluation profile storage cannot be a link: " + root);
  const homeDir = join(root, "home");
  if (
    dir === physicalPath(homedir()) ||
    dir === physicalPath(dirname(join(homedir(), settings.file.slice(2)))) ||
    dir === physicalPath(homeDir)
  )
    throw new Error("Select a dedicated evaluation directory, not your everyday agent home.");
  checkProfileContents(agent, dir);
  const env: NodeJS.ProcessEnv = {
    ...baseEnvironment(),
    HOME: homeDir,
    USERPROFILE: homeDir,
    [settings.homeOverride.env]: dir,
  };
  return { dir, homeDir, env, ...auth };
}

function baseEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // Do not inherit API credentials, provider overrides or the user's CLI configuration.
  for (const key of [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "ComSpec",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "TERM",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

/** Use the normal CLI login, but keep per-order trust and project data disposable. */
export async function withJudgeData<T>(
  dataDirEnv: string,
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const env = baseEnvironment();
  for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const dir = mkdtempSync(join(tmpdir(), "skillfit-judge-data-"));
  try {
    return await run({ ...env, [dataDirEnv]: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function withTrialHome<T>(
  profile: EvaluationProfile,
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  privateDirectory(profile.dir);
  const home = mkdtempSync(join(tmpdir(), "skillfit-eval-home-"));
  try {
    const tmp = join(home, "tmp");
    mkdirSync(tmp, { mode: 0o700 });
    return await run({
      ...profile.env,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
    });
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

function privateDirectory(path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (
    !st?.isDirectory() ||
    physicalPath(path) !== path ||
    (process.platform !== "win32" && ((st.mode & 0o077) !== 0 || st.uid !== process.getuid?.()))
  )
    throw new Error(
      "Use a private evaluation directory (mode 0700), not a link or shared folder: " + path,
    );
}

export function activeProfile(id: string): EvaluationProfile | undefined {
  if (!getAgent(id).headless.runtime?.evaluationLogin) return;
  const { root, selection } = location(id);
  const st = lstatSync(selection, { throwIfNoEntry: false });
  if (!st) return;
  privateDirectory(root);
  if (!st.isFile()) throw new Error("Invalid evaluation profile selection: " + selection);
  let dir: unknown;
  try {
    dir = JSON.parse(readFileSync(selection, "utf8")).dir;
  } catch {
    /* Never echo malformed selection data. */
  }
  if (typeof dir !== "string" || physicalPath(dir) !== dir)
    throw new Error("Invalid evaluation profile path in " + selection);
  privateDirectory(dir);
  const selected = profile(id, dir);
  privateDirectory(selected.homeDir);
  return selected;
}

function authCommand(p: EvaluationProfile, interactive = false) {
  const [command, ...args] = interactive ? p.login : p.status;
  const windows = process.platform === "win32";
  const result = spawnSync(windows ? [command, ...args].join(" ") : command!, windows ? [] : args, {
    cwd: p.dir,
    env: p.env,
    stdio: interactive ? "inherit" : "ignore",
    shell: windows,
    timeout: interactive ? undefined : 15000,
  });
  if (result.error || result.status === null)
    throw new Error("Cannot run Codex login. Check the CLI installation and PATH.");
  return result.status === 0;
}

export function assertLoggedIn(p: EvaluationProfile) {
  if (!authCommand(p))
    throw new Error(
      "Codex evaluation login unavailable. Run skillfit auth login before evaluating.",
    );
}

export async function manageLogin(
  action: "login" | "status",
  options: {
    dryRun: boolean;
    yes: boolean;
    path?: string;
    log: (line: string) => void;
    confirm: (q: string) => Promise<boolean>;
  },
) {
  const id = "codex";
  const { root, selection } = location(id);
  const active = activeProfile(id);
  const dir =
    options.path !== undefined ? resolve(options.path) : (active?.dir ?? join(root, "profile"));
  if (options.path !== undefined && lstatSync(dir).isSymbolicLink())
    throw new Error("Select the real evaluation directory, not a link.");
  const canonical = physicalPath(dir);
  if (options.path !== undefined || lstatSync(dir, { throwIfNoEntry: false }))
    privateDirectory(options.path !== undefined ? canonical : dir);
  const p = profile(id, canonical);
  options.log("Codex evaluation profile: " + p.dir);
  if (action === "status") {
    if (!active && !options.path)
      throw new Error("No dedicated evaluation profile. Run skillfit auth login.");
    assertLoggedIn(p);
  } else {
    if (active && p.dir !== active.dir)
      throw new Error("A different profile is already selected in " + selection);
    options.log(
      options.path !== undefined
        ? "Check the existing login and reuse it in place. No interactive login or credential copy."
        : "Check the dedicated login and start Codex login only if needed. No credentials are copied.",
    );
    options.log(
      options.dryRun
        ? "Preview only. No writes, CLI invocations or model calls."
        : "No model calls.",
    );
    if (options.dryRun) return;
    if (
      !active &&
      !options.yes &&
      !(await options.confirm("Enable this dedicated profile? [y/N] "))
    )
      return;
    for (const path of [root, p.homeDir, p.dir]) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      privateDirectory(path);
    }
    if (!authCommand(p)) {
      if (options.path !== undefined)
        throw new Error("Existing profile is not logged in. Selection unchanged.");
      if (!authCommand(p, true)) throw new Error("Codex login failed.");
      assertLoggedIn(p);
    }
    if (!active) {
      writeFileSync(selection, JSON.stringify({ dir: p.dir }) + "\n", { flag: "wx", mode: 0o600 });
      if (activeProfile(id)?.dir !== p.dir) throw new Error("Could not verify profile selection.");
    }
  }
  options.log("Logged in according to Codex. Server validity is not checked.");
}
