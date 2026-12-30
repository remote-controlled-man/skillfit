import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadMatrix } from "../../dist/agents/matrix.js";

const runner = fileURLToPath(new URL("./offline-tests.mjs", import.meta.url));
const profiles = new URL("../../dist/agents/evaluation-profile.js", import.meta.url);
const preflight = new URL("../../dist/agents/preflight.js", import.meta.url);
const { agents, savedJudges = [] } = loadMatrix();
const commandsUnderTest = [
  ...agents.map((agent) => agent.headless.argv[0]),
  ...savedJudges.map((judge) => judge.argv[0]),
];

function loggedIn(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "skillfit-parent-")));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const profile = join(home, "profile");
  const root = join(home, ".skillfit", "eval", "codex");
  const calls = join(home, "calls");
  mkdirSync(profile, { mode: 0o700 });
  mkdirSync(join(root, "home"), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, "active.json"), JSON.stringify({ dir: profile }));
  const win = process.platform === "win32";
  const binary = join(home, win ? "codex.cmd" : "codex");
  writeFileSync(
    binary,
    win
      ? `@echo %1>>"${calls}"\r\n@if "%1"=="login" exit /b 0\r\n@if "%1"=="--version" exit /b 0\r\n@exit /b 78\r\n`
      : `#!/bin/sh\necho "$1" >> "${calls}"\ncase "$1" in login|--version) exit 0;; *) exit 78;; esac\n`,
    { mode: 0o700 },
  );
  for (const name of commandsUnderTest) {
    if (name !== "codex")
      writeFileSync(join(home, win ? name + ".cmd" : name), readFileSync(binary), { mode: 0o700 });
  }
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: profile,
    PATH: home + delimiter + process.env.PATH,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  const run = (args, extra = {}) =>
    spawnSync(process.execPath, args, {
      env: { ...env, ...extra },
      encoding: "utf8",
      timeout: 60000,
    });
  // Confirm that this parent really selects the dedicated profile and resolves
  // our fake. Only the fixture directory is searchable for the control login.
  const control = run(
    [
      "--input-type=module",
      "--eval",
      `
    import assert from "node:assert/strict";
    import { realpathSync } from "node:fs";
    import { activeProfile, assertLoggedIn } from "${profiles}";
    import { findExecutable } from "${preflight}";
    assert.equal(realpathSync.native(findExecutable("codex")), realpathSync.native(${JSON.stringify(binary)}));
    const profile = activeProfile("codex");
    assert.equal(profile.dir, process.env.CODEX_HOME);
    assertLoggedIn(profile);
  `,
    ],
    { PATH: home },
  );
  assert.equal(control.status, 0, control.stderr);
  const commands = () => readFileSync(calls, "utf8").trim().split(/\s+/);
  assert.deepEqual(commands(), ["login"]);
  return { home, commands, run };
}

test("direct preflight tests never probe or execute a signed-in parent agent", (t) => {
  const { commands, run } = loggedIn(t);
  const child = run([
    "--test",
    "--test-reporter=tap",
    "--test-name-pattern=request preflight failures|calibration preview fingerprints|strict calibration exposes",
    "dist/cli/bench-calibration.test.js",
    "dist/cli/eval-preflight.test.js",
  ]);
  assert.deepEqual(commands(), ["login"]);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stdout, /# pass 3\b/);
});

test("offline runner discards the parent login, binaries, API credentials and Judge settings", (t) => {
  const { home, commands, run } = loggedIn(t);
  const probe = join(home, "probe.test.mjs");
  const result = join(home, "home.txt");
  const secrets = {
    OPENAI_API_KEY: "fake",
    SKILLFIT_API_KEY: "fake",
    SKILLFIT_JUDGE: "codex",
    CURSOR_DATA_DIR: home,
  };
  writeFileSync(
    probe,
    `
    import assert from "node:assert/strict";
    import { writeFileSync } from "node:fs";
    import { homedir } from "node:os";
    import { activeProfile } from "${profiles}";
    import { findExecutable } from "${preflight}";
    assert.equal(activeProfile("codex"), undefined);
    for (const name of ${JSON.stringify(commandsUnderTest)})
      assert.equal(findExecutable(name), null);
    assert.equal(homedir(), process.env.USERPROFILE);
    for (const key of ${JSON.stringify(["CODEX_HOME", ...Object.keys(secrets)])})
      assert.equal(process.env[key], undefined);
    await assert.rejects(fetch("data:,no-network"), /offline/i);
    await assert.rejects(fetch("http://127.0.0.1:0/v1/responses"), /offline/i);
    writeFileSync(${JSON.stringify(result)}, homedir());
  `,
  );
  const child = run([runner, probe], secrets);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.deepEqual(commands(), ["login"]);
  const isolated = readFileSync(result, "utf8");
  assert.notEqual(isolated, home);
  assert.equal(existsSync(isolated), false);
  writeFileSync(probe, "process.exit(1);");
  assert.equal(run([runner, probe]).status, 1);
});
