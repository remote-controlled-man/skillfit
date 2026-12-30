import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { findExecutable } from "../../dist/agents/preflight.js";
import { loadMatrix } from "../../dist/agents/matrix.js";

function tool(name) {
  const path = findExecutable(name);
  if (!path) throw new Error(`Missing offline test tool: ${name}`);
  return path;
}

// Do not forward PATH, even the directory containing Node or npm. Global agent
// installs often live alongside them. Individual tests can add their own fakes.
function testPath(bin) {
  mkdirSync(bin);
  if (process.platform !== "win32") {
    symlinkSync(process.execPath, join(bin, "node"));
    // GNU tar starts gzip as a separate process when unpacking the test package.
    for (const name of ["npm", "git", "tar", "gzip", "sh"])
      symlinkSync(tool(name), join(bin, name));
    return bin;
  }
  // Windows runners cannot assume symlink privileges. Git needs its installation
  // directory and system tools include tar and taskkill.
  copyFileSync(process.execPath, join(bin, "node.exe"));
  writeFileSync(join(bin, "npm.cmd"), `@"${tool("npm.cmd")}" %*\r\n`);
  return [bin, dirname(tool("git")), join(process.env.SystemRoot, "System32")].join(delimiter);
}

const home = mkdtempSync(join(tmpdir(), "skillfit-offline-"));
try {
  // Start with an allowlist before any test module loads. A dedicated profile
  // is selected from os.homedir() before per-session overrides are considered.
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home,
    PATH: testPath(join(home, "bin")),
    NODE_OPTIONS: `--import=${new URL("./offline-fetch.mjs", import.meta.url)}`,
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
  };
  for (const key of [
    "SystemRoot",
    "ComSpec",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (process.platform === "win32") env.PATHEXT = ".COM;.EXE;.BAT;.CMD";
  const { agents, savedJudges = [] } = loadMatrix();
  for (const { argv } of [...agents.map((agent) => agent.headless), ...savedJudges]) {
    if (findExecutable(argv[0], env))
      throw new Error(`Refusing to expose ${argv[0]} to offline tests`);
  }
  const args = process.argv.slice(2);
  // Options alone must never enable Node's automatic discovery of tests in private workspaces.
  if (!args.some((arg) => /\.test\.m?js$/.test(arg)))
    args.push("dist/**/*.test.js", "tools/**/*.test.mjs");
  const child = spawnSync(process.execPath, ["--test", ...args], { env, stdio: "inherit" });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
