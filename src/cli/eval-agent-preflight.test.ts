import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { getAgent } from "../agents/matrix.js";
import {
  findExecutable,
  globalSkillRoots,
  inspectAgentEnvironment,
  AgentPreflightFailed,
  assertRecordedAgentEnvironment,
  type EnvironmentRole,
} from "../agents/preflight.js";
import { collectEvaluationTarget } from "../resources/experiment.js";
import { runEval, type EvalOptions } from "./eval.js";
import { runEvalCli } from "./eval-cli.js";
import { runEvalComponent, reportEvalComponent, componentError } from "./eval-component.js";
import { exportEvaluation } from "../evaluation/application/export.js";
import { runEvalReport } from "./eval-report.js";

const CLI = fileURLToPath(new URL("./main.js", import.meta.url));
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "skillfit-agent-env-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home"),
    profile = join(root, "profile"),
    bin = join(root, "bin"),
    skill = join(root, "candidate"),
    bench = join(root, "bench");
  for (const dir of [home, profile, bin, skill, join(bench, "fixture")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: actual-skill-name\ndescription: Test a local answer.\n---\nReturn OK.\n",
  );
  writeFileSync(join(bench, "fixture/input.txt"), "input");
  writeFileSync(join(bench, "prompt.md"), "Return OK.");
  const verifier = join(bench, "verify.mjs");
  writeFileSync(
    verifier,
    "import{existsSync,readFileSync}from'node:fs';import{join}from'node:path';const file=join(process.argv[2],'_output.md');const passed=existsSync(file)&&readFileSync(file,'utf8').trim()==='OK';console.log(JSON.stringify({passed}));process.exit(passed?0:1);",
  );
  writeFileSync(
    join(bench, "bench.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "agent-preflight",
      tasks: [
        {
          id: "t",
          fixture: "fixture",
          prompt: "prompt.md",
          verifier: "node verify.mjs",
          shouldTrigger: true,
        },
      ],
    }),
  );
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: profile,
    PATH: bin,
    SKILLFIT_JUDGE: "0",
  };
  // Native OS home resolution is not used by direct tests; child CLI tests use both home overrides.
  const binary = join(bin, process.platform === "win32" ? "codex.CMD" : "codex");
  writeFileSync(binary, "synthetic executable; must never be run");
  chmodSync(binary, 0o755);
  const target = collectEvaluationTarget(skill),
    definition = getAgent("codex");
  const role: EnvironmentRole = {
    role: "agent",
    definition,
    executor: { kind: "cli", model: "cli-configured" },
    injected: false,
  };
  const inspect = (roles: EnvironmentRole[] = [role]) =>
    inspectAgentEnvironment({ roles, target, mode: "inject", homeDir: home, env });
  const conflict = (folder = "alias-folder", name = "actual-skill-name") => {
    const dir = join(globalSkillRoots(definition, home, env).at(-1)!, folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: A synthetic global Skill.\n---\nPrivate body must not appear in the report.\n`,
    );
    return dir;
  };
  let calls = 0;
  const base: EvalOptions = {
    skillPath: skill,
    bench,
    agent: "codex",
    trials: 1,
    maxCalls: 2,
    dryRun: false,
    yes: true,
    runsRoot: join(root, "runs"),
    runGroup: "env",
    judgeExecutor: null,
    sessionOptions: { homeDir: home, env, versionProbe: () => null },
    executor: {
      describe: () => ({ kind: "mock", model: "offline-agent-env" }),
      run: async () => {
        calls++;
        return { output: "OK", tokens: { input: 10, cachedInput: 4, output: 2 } };
      },
    },
    log: () => {},
  };
  return {
    root,
    home,
    profile,
    bin,
    binary,
    env,
    target,
    role,
    inspect,
    conflict,
    base,
    bench,
    skill,
    verifier,
    calls: () => calls,
  };
}

test("PATH lookup inspects executable files without running a CLI or accepting config directories as installation", (t) => {
  const f = setup(t);
  assert.equal(findExecutable("codex", f.env), findExecutable(f.binary, f.env));
  assert.equal(findExecutable("missing-agent", f.env), null);
  assert.equal(findExecutable("codex", { ...f.env, PATH: "" }), null);
  mkdirSync(join(f.bin, "directory-agent"));
  assert.equal(findExecutable("directory-agent", f.env), null);
  if (process.platform !== "win32") {
    chmodSync(f.binary, 0o644);
    assert.equal(findExecutable("codex", f.env), null);
  }
  const report = inspectAgentEnvironment({
    roles: [f.role],
    target: f.target,
    mode: "inject",
    homeDir: f.home,
    env: { ...f.env, PATH: "" },
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.checks.find((c) => c.code === "CLI_AVAILABLE")!.status, "FAIL");
  assert.deepEqual(report.cost, { modelCalls: 0, cliInvocations: 0 });
});

test("Windows PATH/PATHEXT lookup accepts command shims and case-insensitive environment keys", (t) => {
  const f = setup(t),
    file = join(f.bin, "offline.CMD");
  writeFileSync(file, "must never execute");
  const path = findExecutable("offline", { Path: `"${f.bin}"`, PathExt: ".CMD;.EXE" }, "win32");
  assert.ok(path?.endsWith("offline.CMD"));
  assert.equal(findExecutable("absent", { Path: f.bin, PATHEXT: ".CMD" }, "win32"), null);
  assert.equal(
    findExecutable("offline", { Path: "missing", PATH: f.bin, PATHEXT: ".CMD" }, "win32"),
    path,
  );
});

test("local readiness never claims login even with credentials/config files present, and emits no secret values", (t) => {
  const f = setup(t),
    secret = "synthetic-secret-never-report";
  writeFileSync(join(f.profile, "auth.json"), JSON.stringify({ access_token: secret }));
  const report = inspectAgentEnvironment({
    roles: [f.role],
    target: f.target,
    mode: "installed",
    homeDir: f.home,
    env: { ...f.env, OPENAI_API_KEY: secret },
  });
  assert.equal(report.status, "ready");
  assert.equal(report.checks.find((c) => c.code === "AUTHENTICATION")!.status, "UNKNOWN");
  assertRecordedAgentEnvironment(report);
  assert.equal(JSON.stringify(report).includes(secret), false);
  assert.deepEqual(f.inspect(), f.inspect());
  assert.equal(f.calls(), 0);
});

test("capability checks use matrix declarations and cover trigger support, installation paths and the judge CLI", (t) => {
  const f = setup(t),
    claude = structuredClone(getAgent("claude-code"));
  delete claude.headless.streamJson;
  const trigger = inspectAgentEnvironment({
    roles: [{ ...f.role, definition: claude }],
    target: f.target,
    mode: "trigger",
    homeDir: f.home,
    env: f.env,
  });
  assert.equal(trigger.status, "blocked");
  assert.match(trigger.checks.find((c) => c.code === "MATRIX_CAPABILITY")!.message, /streamJson/);
  const supported = inspectAgentEnvironment({
    roles: [{ ...f.role, definition: getAgent("claude-code") }],
    target: f.target,
    mode: "trigger",
    homeDir: f.home,
    env: f.env,
  });
  assert.equal(supported.checks.find((c) => c.code === "MATRIX_CAPABILITY")!.status, "PASS");
  assert.equal(
    supported.checks.find((c) => c.code === "CLI_AVAILABLE")!.status,
    "FAIL",
    "offline tests must not claim a real Claude installation",
  );
  assert.equal(supported.checks.find((c) => c.code === "AUTHENTICATION")!.status, "UNKNOWN");
  const missingDirs = structuredClone(f.role.definition!);
  missingDirs.skills.projectDirs = [];
  const installed = inspectAgentEnvironment({
    roles: [{ ...f.role, definition: missingDirs }],
    target: f.target,
    mode: "installed",
    homeDir: f.home,
    env: f.env,
  });
  assert.match(
    installed.checks.find((c) => c.code === "MATRIX_CAPABILITY")!.message,
    /project Skill directory/,
  );
  const judge = structuredClone(f.role.definition!);
  judge.headless.argv = ["missing-offline-judge"];
  if (judge.headless.streamJson) judge.headless.streamJson.argv = ["missing-offline-judge"];
  const judged = f.inspect([f.role, { ...f.role, role: "judge", definition: judge }]);
  assert.equal(judged.status, "blocked");
  assert.equal(
    judged.checks.find((c) => c.role === "judge" && c.code === "CLI_AVAILABLE")!.status,
    "FAIL",
  );
  assert.equal(judged.checks.filter((c) => c.code === "AUTHENTICATION").length, 2);
});

test("budget preflight distinguishes supported, unavailable and unknown token counters for every role", (t) => {
  const f = setup(t);
  for (const [id, status] of [
    ["codex", "PASS"],
    ["kimi-code", "FAIL"],
    ["claude-code", "FAIL"],
  ] as const) {
    const checked = inspectAgentEnvironment({
      roles: [{ ...f.role, definition: getAgent(id) }],
      target: f.target,
      mode: "inject",
      spendingBudget: true,
      homeDir: f.home,
      env: f.env,
    });
    const check = checked.checks.find((c) => c.code === "USAGE_CAPABILITY")!;
    assert.equal(check.status, status, id);
    if (status === "FAIL") {
      assert.match(check.message, /unavailable counters/);
      assert.ok(check.remediation);
    }
  }
  const checked = inspectAgentEnvironment({
    roles: [f.role, { ...f.role, role: "judge", definition: getAgent("claude-code") }],
    target: f.target,
    mode: "inject",
    spendingBudget: true,
    homeDir: f.home,
    env: f.env,
  });
  assert.equal(
    checked.checks.find((c) => c.code === "USAGE_CAPABILITY" && c.role === "judge")!.status,
    "FAIL",
  );
  for (const role of [
    { ...f.role, injected: true },
    { role: "agent" as const, injected: false, executor: { kind: "api", model: "not-called" } },
  ]) {
    const unknown = inspectAgentEnvironment({
      roles: [role],
      target: f.target,
      mode: "inject",
      spendingBudget: true,
      homeDir: f.home,
      env: f.env,
    });
    assert.equal(unknown.checks.find((c) => c.code === "USAGE_CAPABILITY")!.status, "UNKNOWN");
    assert.equal(unknown.status, "ready");
    assert.deepEqual(unknown.cost, { modelCalls: 0, cliInvocations: 0 });
  }
});

test("global conflicts include frontmatter aliases and configured home overrides without exposing Skill bodies", (t) => {
  const f = setup(t),
    dir = f.conflict();
  const report = f.inspect(),
    conflict = report.checks.find((c) => c.code === "GLOBAL_SKILL_CONFLICT")!;
  assert.equal(report.status, "blocked");
  assert.equal(conflict.status, "FAIL");
  assert.deepEqual(conflict.paths, [dir]);
  assert.match(conflict.message, /Baseline contamination risk/);
  assert.equal(JSON.stringify(report).includes("Private body"), false);
  rmSync(dir, { recursive: true });
  f.conflict(f.target.name, "different-frontmatter-name");
  assert.equal(f.inspect().status, "blocked", "directory-name conflicts remain blocked too");
});

test("global alias directories are inspected, and unreadable roots remain explicitly unknown", (t) => {
  const f = setup(t),
    real = join(f.root, "external-skill");
  mkdirSync(real);
  writeFileSync(
    join(real, "SKILL.md"),
    "---\nname: actual-skill-name\ndescription: Alias test.\n---\n",
  );
  const root = globalSkillRoots(f.role.definition!, f.home, f.env)[0]!;
  mkdirSync(root, { recursive: true });
  symlinkSync(real, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(f.inspect().status, "blocked");
  rmSync(join(root, "linked"));
  rmSync(root, { recursive: true });
  writeFileSync(root, "not a directory");
  const unknown = f.inspect().checks.find((c) => c.code === "GLOBAL_SKILL_SCAN")!;
  assert.equal(unknown.status, "UNKNOWN");
  assert.ok(unknown.paths.includes(root));
});

test("injected executors cannot attest real CLI readiness and API execution does not require a CLI", (t) => {
  const f = setup(t),
    injected = f.inspect([{ ...f.role, injected: true }]);
  assert.equal(injected.checks.find((c) => c.code === "EXECUTOR_INJECTED")!.status, "UNKNOWN");
  const api = f.inspect([
    { role: "agent", injected: false, executor: { kind: "api", model: "offline-not-called" } },
  ]);
  assert.equal(api.status, "ready");
  assert.equal(api.checks.find((c) => c.code === "CLI_AVAILABLE")!.status, "INFO");
  const invalid = structuredClone(api);
  invalid.checks.find((c) => c.code === "AUTHENTICATION")!.status = "PASS";
  assert.throws(() => assertRecordedAgentEnvironment(invalid), /environment check/);
});

test("capability mismatch is structured and blocks both preview and live execution without invoking API/agent", async (t) => {
  const f = setup(t);
  for (const dryRun of [true, false])
    await assert.rejects(
      runEval({
        ...f.base,
        dryRun,
        inputMode: "workspace",
        executor: {
          describe: () => ({ kind: "api", model: "offline-api" }),
          run: async () => {
            throw new Error("must never run");
          },
        },
      }),
      (error) => {
        assert.ok(error instanceof AgentPreflightFailed);
        assert.equal(componentError(error).error.code, "AGENT_PREFLIGHT_FAILED");
        assert.equal(
          error.agentPreflight.checks.find((c) => c.code === "MATRIX_CAPABILITY")!.status,
          "FAIL",
        );
        return true;
      },
    );
  assert.equal(f.calls(), 0);
  assert.equal(existsSync(f.base.runsRoot!), false);
});

test("global conflict blocks before any case verifier, executor, version probe or native directory is created", async (t) => {
  const f = setup(t),
    sentinel = join(f.root, "verifier-started"),
    conflict = f.conflict();
  writeFileSync(
    f.verifier,
    `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(sentinel)},'called');process.exit(1);`,
  );
  await assert.rejects(
    runEval({
      ...f.base,
      sessionOptions: {
        ...f.base.sessionOptions,
        versionProbe: () => {
          throw new Error("must not probe the CLI");
        },
      },
    }),
    (error) => {
      assert.ok(error instanceof AgentPreflightFailed);
      assert.equal(error.agentPreflight.status, "blocked");
      assert.ok(error.message.includes(conflict));
      return true;
    },
  );
  assert.equal(existsSync(sentinel), false);
  assert.equal(f.calls(), 0);
  assert.equal(existsSync(f.base.runsRoot!), false);
});

test("case probes cannot silently change Agent readiness before first dispatch", async (t) => {
  const f = setup(t),
    globalDir = join(globalSkillRoots(f.role.definition!, f.home, f.env)[0]!, "new-global");
  writeFileSync(
    f.verifier,
    `import{mkdirSync,writeFileSync}from'node:fs';import{join}from'node:path';mkdirSync(${JSON.stringify(globalDir)},{recursive:true});writeFileSync(join(${JSON.stringify(globalDir)},'SKILL.md'),${JSON.stringify("---\nname: actual-skill-name\ndescription: Changed during probe.\n---\n")});console.log(JSON.stringify({passed:false}));process.exit(1);`,
  );
  await assert.rejects(runEval(f.base), AgentPreflightFailed);
  assert.equal(f.calls(), 0);
  assert.equal(existsSync(f.base.runsRoot!), false);
});

test("ordinary and request plans bind the same checks and stale global-readiness plans cannot execute", async (t) => {
  const f = setup(t),
    request = join(f.root, "request.json");
  const body = {
    schemaVersion: 1,
    baselineSkill: null,
    candidateSkill: f.skill,
    bench: f.bench,
    agent: "codex",
    purpose: "development",
    trials: 1,
    maxCalls: 2,
    runsRoot: f.base.runsRoot,
    runGroup: f.base.runGroup,
  };
  writeFileSync(request, JSON.stringify(body));
  const ordinary = {
    ...f.base,
    mode: "installed" as const,
    inputMode: "workspace" as const,
    skillInstallDir: "project-skills",
  };
  const a = await runEvalCli({ ...ordinary, dryRun: true });
  const b = await runEvalComponent(request, {
    ...f.base,
    dryRun: true,
    skillInstallDir: "project-skills",
  });
  assert.deepEqual(a.plan.evaluation.agentPreflight, b.plan.evaluation.agentPreflight);
  f.conflict();
  await assert.rejects(runEvalCli(ordinary, a.plan.sha256), /--plan-sha/);
  assert.equal(f.calls(), 0);
  assert.equal(existsSync(f.base.runsRoot!), false);
});

test("explicit use sends the same named request to both arms and reports a missing read after replay", async (t) => {
  const f = setup(t);
  const prompts: string[] = [];
  const options: EvalOptions = {
    ...f.base,
    mode: "installed",
    goal: "explicit",
    executor: {
      ...f.base.executor!,
      async run(prompt, dir) {
        prompts.push(prompt);
        return { ...(await f.base.executor!.run(prompt, dir)), skillTriggered: false };
      },
    },
  };
  const preview = await runEvalCli({ ...options, dryRun: true });
  const request = preview.plan.evaluation.skillComparison?.request;
  assert.ok(request && request.includes("actual-skill-name") && request.includes("SKILL.md"));
  await assert.rejects(runEvalCli({ ...options, goal: "auto" }, preview.plan.sha256), /--plan-sha/);
  assert.equal(prompts.length, 0);
  const result = await runEvalCli(options, preview.plan.sha256);
  assert.equal(result.status, "completed");
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], prompts[1]);
  assert.ok(prompts[0]!.includes(request));
  const run = preview.plan.evaluation.outputDir;
  const lines: string[] = [];
  await runEvalReport(run, (line) => lines.push(line), { replay: true });
  assert.match(lines.join("\n"), /Evidence: verified/);
  assert.match(lines.join("\n"), /Requested use.*0\/1.*read/i);
  assert.match(lines.join("\n"), /cannot attribute.*Skill body/i);
});

test("an explicit-use report cannot verify a substituted prompt even if the request was retained", async (t) => {
  const f = setup(t);
  const options: EvalOptions = {
    ...f.base,
    mode: "installed",
    goal: "explicit",
    executor: {
      ...f.base.executor!,
      async run(prompt, dir) {
        writeFileSync(join(dir, "_prompt.txt"), "substitution\n" + prompt);
        return f.base.executor!.run(prompt, dir);
      },
    },
  };
  const preview = await runEvalCli({ ...options, dryRun: true });
  const result = await runEvalCli(options, preview.plan.sha256);
  assert.ok("evidence" in result);
  assert.equal(result.evidence.verified, false);
  assert.match(result.evidence.reasons.join(" "), /prompt.*ledger/i);
});

test("workflow previews need shared context and preserve fixture rules and companions in both arms", async (t) => {
  const f = setup(t);
  const file = join(f.skill, "SKILL.md");
  const source = readFileSync(file, "utf8") + "Use ../helper/SKILL.md for this task.\n";
  writeFileSync(file, source);
  const options: EvalOptions = { ...f.base, mode: "installed", goal: "workflow" };
  const missing = await runEvalCli({ ...options, dryRun: true });
  assert.equal(missing.plan.evaluation.agentPreflight.status, "blocked");
  assert.deepEqual(missing.plan.evaluation.skillComparison?.tasks[0]?.missing, ["helper"]);
  await assert.rejects(runEvalCli(options, missing.plan.sha256), /shared.*fixture/i);
  assert.equal(f.calls(), 0);
  assert.equal(existsSync(f.base.runsRoot!), false);
  const fixture = join(f.bench, "fixture");
  const sibling = join(".agents", "skills", "helper");
  const helper = "---\nname: helper\ndescription: Test helper.\n---\nShared.\n";
  mkdirSync(join(fixture, sibling), { recursive: true });
  writeFileSync(join(fixture, sibling, "SKILL.md"), helper);
  writeFileSync(join(fixture, "AGENTS.md"), "Follow the project checklist.");
  const preview = await runEvalCli({ ...options, dryRun: true });
  const plan = preview.plan.evaluation;
  assert.equal(plan.agentPreflight.status, "ready");
  assert.deepEqual(plan.skillComparison?.tasks[0], {
    taskId: "t",
    rules: ["AGENTS.md"],
    companions: ["helper"],
    missing: [],
  });
  const result = await runEvalCli(options, preview.plan.sha256);
  assert.equal(result.status, "completed");
  assert.equal(f.calls(), 2);
  const lines: string[] = [];
  await runEvalReport(plan.outputDir, (line) => lines.push(line), { replay: true });
  assert.match(lines.join("\n"), /Real workflow.*0\/1 installed.*1 unknown/i);
  assert.match(lines.join("\n"), /No separate workflow checks/i);
  for (const arm of ["baseline", "treatment"]) {
    const root = join(plan.outputDir, "t", arm, "trial-1");
    assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), "Follow the project checklist.");
    assert.equal(readFileSync(join(root, sibling, "SKILL.md"), "utf8"), helper);
    assert.equal(
      existsSync(join(root, ".agents/skills/actual-skill-name/SKILL.md")),
      arm === "treatment",
    );
    assert.doesNotMatch(
      readFileSync(join(root, "_prompt.txt"), "utf8"),
      /actual-skill-name|helper\/SKILL/,
    );
  }
  assert.equal(readFileSync(file, "utf8"), source);
});

test("installed Codex pairs keep 53 newly cached plugin Skills out of both catalogs", (t) => {
  const f = setup(t);
  const script = join(f.root, "codex.cjs");
  const launches = join(f.profile, "launches");
  const config = join(f.profile, "config.toml");
  const original = "[features]\nplugins = true\nremote_plugin = true\n";
  writeFileSync(config, original);
  writeFileSync(
    f.binary,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  writeFileSync(
    script,
    `
    const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2);
    if (args[0] === '--version') { console.log('synthetic 1.0.0'); process.exit(0); }
    const home = process.env.CODEX_HOME, log = path.join(home, 'launches');
    const cwd = process.cwd(), id = require('node:crypto').randomUUID();
    const installed = fs.existsSync('.agents/skills/actual-skill-name/SKILL.md');
    const off = key => args.some((arg,i) => arg === '--disable' && args[i+1] === key);
    const warm = fs.existsSync(log);
    const extras = warm && !(off('plugins') && off('remote_plugin')) ? 53 : 0;
    fs.appendFileSync(log, JSON.stringify({args, warm, installed, extras}) + '\\n');
    const text = [
      '<skills_instructions>', '## Skills', '### Skill roots',
      '- \`r0\` = \`/system\`', '- \`r1\` = \`' + cwd + '/.agents/skills\`',
      '- \`r2\` = \`/home/plugins/cache/market\`', '### Available skills',
      ...Array.from({length:4}, (_,i) => '- shared'+i+': Builtin (file: r0/shared'+i+'/SKILL.md)'),
      ...(installed ? ['- actual-skill-name: Project (file: r1/actual-skill-name/SKILL.md)'] : []),
      ...Array.from({length:extras}, (_,i) => '- extra'+i+': Plugin (file: r2/p'+(i%13)+'/1/skills/s'+i+'/SKILL.md)'),
      '</skills_instructions>',
    ].join('\\n');
    fs.mkdirSync(path.join(home,'sessions'), {recursive:true});
    fs.writeFileSync(path.join(home,'sessions','rollout-test-'+id+'.jsonl'), [
      {type:'session_meta', timestamp:new Date().toISOString(), payload:{id,cwd}},
      {type:'response_item', payload:{type:'message',role:'developer',content:[{type:'input_text',text}]}},
      {type:'response_item', payload:{type:'message',role:'user',content:[]}},
    ].map(x => JSON.stringify(x)).join('\\n'));
    console.log(JSON.stringify({type:'thread.started',thread_id:id}));
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'OK'}}));
    console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:5,cached_input_tokens:0,output_tokens:1}}));
  `,
  );
  const env = { ...f.env, PATH: f.bin + delimiter + process.env.PATH };
  const args = [
    "eval",
    f.skill,
    "--bench",
    f.bench,
    "--agent",
    "codex",
    "--mode",
    "installed",
    "--trials",
    "1",
    "--max-calls",
    "2",
    "--runs-root",
    f.base.runsRoot!,
    "--run-group",
    "pair",
    "--json",
  ];
  const invoke = (...flags: string[]) => {
    const result = spawnSync(process.execPath, [CLI, ...args, ...flags], {
      env,
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const { plan } = invoke("--dry-run");
  const check = plan.evaluation.agentPreflight.checks.find(
    (c: { code: string }) => c.code === "SKILL_ISOLATION",
  );
  assert.equal(check.status, "UNKNOWN");
  assert.match(check.message, /both runs.*plugins/i);
  for (const mode of ["inject", "trigger"]) {
    const preview = spawnSync(
      process.execPath,
      [CLI, ...args.map((arg) => (arg === "installed" ? mode : arg)), "--dry-run"],
      {
        env,
        encoding: "utf8",
        timeout: 30000,
      },
    );
    assert.equal(preview.status, 0, preview.stderr);
    assert.doesNotMatch(preview.stdout, /--disable plugins|SKILL_ISOLATION/);
  }
  assert.equal(existsSync(launches), false);
  const result = invoke("--plan-sha", plan.sha256, "--yes");
  assert.equal(result.evidence.verified, true);
  const pair = result.evidence.skillCatalogs[0];
  assert.deepEqual(result.agentPreflight, plan.evaluation.agentPreflight);
  assert.deepEqual(pair.otherSkills, { added: 0, removed: 0 });
  assert.equal(pair.status, "matched");
  assert.deepEqual([pair.baseline.skills, pair.treatment.skills], [4, 5]);
  const calls = readFileSync(launches, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    calls.map((c) => [c.warm, c.installed, c.extras]),
    [
      [false, false, 0],
      [true, true, 0],
    ],
  );
  for (const call of calls) {
    assert.equal(plan.evaluation.executor.detail, "codex: codex " + call.args.join(" "));
    assert.deepEqual(call.args.slice(-5), [
      "--disable",
      "plugins",
      "--disable",
      "remote_plugin",
      "-",
    ]);
  }
  assert.equal(readFileSync(config, "utf8"), original);
});

test("public CLI previews expose blocked readiness and both human/confirmed JSON execution refuse a missing CLI", (t) => {
  const f = setup(t),
    env = { ...f.env, PATH: "" },
    args = [
      "eval",
      f.skill,
      "--bench",
      f.bench,
      "--agent",
      "codex",
      "--trials",
      "1",
      "--runs-root",
      f.base.runsRoot!,
      "--run-group",
      f.base.runGroup!,
      "--json",
    ];
  const preview = spawnSync(process.execPath, [CLI, ...args, "--dry-run"], {
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout).plan;
  assert.equal(plan.evaluation.agentPreflight.status, "blocked");
  const live = spawnSync(process.execPath, [CLI, ...args, "--plan-sha", plan.sha256], {
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(live.status, 2);
  assert.equal(JSON.parse(live.stdout).error.code, "AGENT_PREFLIGHT_FAILED");
  const human = spawnSync(process.execPath, [CLI, ...args.slice(0, -1)], {
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(human.status, 1);
  assert.match(human.stderr, /CLI executable is missing/);
  assert.equal(existsSync(f.base.runsRoot!), false);
  const trigger = spawnSync(process.execPath, [CLI, ...args.slice(0, -1), "--mode", "trigger"], {
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(trigger.status, 1);
  assert.match(trigger.stderr, /CLI executable is missing/);
  assert.equal(existsSync(f.base.runsRoot!), false);
});

test("a missing judge CLI blocks before spending on the primary injected executor", async (t) => {
  const f = setup(t);
  await assert.rejects(
    runEval({ ...f.base, judgeExecutor: undefined, judgeAgent: "claude-code", maxCalls: 4 }),
    (error) => {
      assert.ok(error instanceof AgentPreflightFailed);
      assert.equal(
        error.agentPreflight.checks.find((c) => c.role === "judge" && c.code === "CLI_AVAILABLE")!
          .status,
        "FAIL",
      );
      return true;
    },
  );
  assert.equal(f.calls(), 0);
  assert.equal(existsSync(f.base.runsRoot!), false);
});

test("saved preflight survives changed machine inputs and portable replay without new readiness/auth probes", async (t) => {
  const f = setup(t),
    preview = await runEvalCli({ ...f.base, dryRun: true });
  const result = await runEvalCli(f.base, preview.plan.sha256);
  assert.ok("agentPreflight" in result);
  assert.ok("costs" in result);
  assert.equal(result.status, "completed");
  assert.equal(result.evidence.verified, true);
  assert.deepEqual(result.agentPreflight, preview.plan.evaluation.agentPreflight);
  f.conflict();
  rmSync(f.binary);
  rmSync(f.skill, { recursive: true });
  rmSync(f.bench, { recursive: true });
  const run = join(f.base.runsRoot!, f.base.runGroup!),
    replay = await reportEvalComponent(run, { replay: true });
  assert.equal(replay.evidence.verified, true);
  assert.deepEqual(replay.agentPreflight, result.agentPreflight);
  const lines: string[] = [];
  await runEvalReport(run, (line) => lines.push(line));
  assert.match(lines.join("\n"), /authentication remains unknown offline/);
  assert.equal(lines.join("\n").includes(f.profile), false);
  const output = join(f.root, "portable");
  await exportEvaluation(run, output, { yes: true, log: () => {} });
  rmSync(run, { recursive: true });
  const child = spawnSync(process.execPath, [join(output, "reproduce.mjs")], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout).agentPreflight, result.agentPreflight);
  assert.deepEqual(JSON.parse(child.stdout).costs, result.costs);
  assert.equal(f.calls(), 2);
});

function authFixture(t: TestContext) {
  const f = setup(t);
  const log = join(f.root, "auth-calls.jsonl");
  const shim = join(f.root, "fake.cjs");
  writeFileSync(
    f.binary,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "${shim}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${shim}" "$@"\n`,
  );
  writeFileSync(
    shim,
    `
    const fs=require("node:fs"), path=require("node:path");
    const args=process.argv.slice(2), home=process.env.HOME, profile=process.env.CODEX_HOME;
    const ticket=path.join(profile,"fake-ticket");
    fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({
      args,home,profile,cwd:process.cwd(), key:process.env.OPENAI_API_KEY,tmp:require("node:os").tmpdir(),
      installed:fs.existsSync(".agents/skills/actual-skill-name/SKILL.md"),
    })+"\\n");
    if (args[0]==="login") {
      if(args[1]==="status"){
        console.error("sensitive-status-output");
        process.exit(fs.existsSync(ticket)?0:1);
      }
      fs.writeFileSync(ticket,"secret-test-value",{flag:"wx"});
      process.exit(0);
    }
    if(args[0]==="--version"){console.log("synthetic 1.0.0");process.exit(0);}
    if(args[0]!=="exec" || !fs.existsSync(ticket)) process.exit(9);
    fs.writeFileSync(path.join(home,"seen"),"trial",{flag:"wx"});
    fs.writeFileSync("trial-marker","trial",{flag:"wx"});
    console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"OK"}}));
    console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:5,cached_input_tokens:0,output_tokens:1}}));
  `,
  );
  const invoke = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], {
      cwd: f.root,
      encoding: "utf8",
      timeout: 30000,
      env: { ...f.env, PATH: f.bin + delimiter + process.env.PATH, OPENAI_API_KEY: "ambient-key" },
    });
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  return { ...f, invoke, calls, shim };
}

function dedicatedPair(f: ReturnType<typeof authFixture>, group: string) {
  const args = [
    "eval",
    f.skill,
    "--agent",
    "codex",
    "--mode",
    "installed",
    "--bench",
    f.bench,
    "--task",
    "t",
    "--trials",
    "1",
    "--max-calls",
    "2",
    "--runs-root",
    f.base.runsRoot!,
    "--run-group",
    group,
    "--json",
  ];
  const before = f.calls();
  const preview = f.invoke(...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(f.calls(), before);
  const { plan } = JSON.parse(preview.stdout);
  const preflight = plan.evaluation.agentPreflight;
  assert.equal(preflight.status, "ready");
  assert.ok(preflight.checks.some((c: { code: string }) => c.code === "EVALUATION_PROFILE"));
  assert.ok(
    preflight.checks.some(
      (c: { code: string; status: string }) =>
        c.code === "AUTHENTICATION" && c.status === "UNKNOWN",
    ),
  );
  return () => f.invoke(...args, "--yes", "--plan-sha", plan.sha256);
}

test("dedicated login survives two pairs while every arm gets a fresh HOME and workspace", (t) => {
  const f = authFixture(t);
  f.conflict();
  const login = f.invoke("auth", "login", "--yes");
  assert.equal(login.status, 0, login.stderr);
  const before = f.calls();
  const comparison = f.invoke("compare", f.skill, "--bench", f.bench, "--task", "t");
  assert.equal(comparison.status, 0, comparison.stderr);
  assert.match(comparison.stdout, /skillfit auth status/);
  assert.doesNotMatch(comparison.stdout, /BLOCKED/);
  assert.deepEqual(f.calls(), before);
  for (const group of ["first", "second"]) {
    const result = dedicatedPair(f, group)();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).evidence.verified, true);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /secret-test-value|ambient-key|sensitive-status-output/,
    );
  }
  const calls = f.calls(),
    trials = calls.filter((c) => c.args[0] === "exec");
  assert.equal(calls.filter((c) => c.args.join(" ") === "login").length, 1);
  assert.equal(new Set(calls.map((c) => c.profile)).size, 1);
  assert.ok(calls.every((c) => c.key === undefined));
  assert.equal(trials.length, 4);
  assert.equal(new Set(trials.map((c) => c.home)).size, 4);
  assert.equal(new Set(trials.map((c) => c.cwd)).size, 4);
  for (const offset of [0, 2])
    assert.deepEqual(
      trials
        .slice(offset, offset + 2)
        .map((c) => c.installed)
        .sort(),
      [false, true],
    );
  for (const trial of trials) {
    assert.ok(!existsSync(trial.home));
    assert.ok(!existsSync(trial.tmp));
    for (const flag of ["plugins", "remote_plugin", "memories"])
      assert.ok(trial.args.join(" ").includes("--disable " + flag));
  }
});

test("dedicated profile is rechecked after the offline case verifier runs", (t) => {
  const f = authFixture(t);
  const login = f.invoke("auth", "login", "--yes");
  assert.equal(login.status, 0, login.stderr);
  const dir = f.calls()[0].profile;
  const extra = join(dir, "skills", "late-extra");
  writeFileSync(
    f.verifier,
    `import {mkdirSync} from "node:fs";mkdirSync(${JSON.stringify(extra)},{recursive:true});\n` +
      readFileSync(f.verifier, "utf8"),
  );
  const result = dedicatedPair(f, "late-change")();
  assert.ok(existsSync(extra));
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /late-extra/);
  assert.ok(!f.calls().some((c) => c.args[0] === "exec"));
  assert.ok(!existsSync(f.base.runsRoot!));
});

test("registered profile checks existing login in place and stops before either arm on expiry", (t) => {
  const f = authFixture(t);
  const dir = mkdtempSync(join(f.root, "previous-"));
  const args = ["auth", "login", "--profile-path", dir, "--yes"];
  const missing = f.invoke(...args);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /not logged in/);
  writeFileSync(join(dir, "fake-ticket"), "secret-test-value");
  const login = f.invoke(...args);
  assert.equal(login.status, 0, login.stderr);
  const execute = dedicatedPair(f, "expired");
  rmSync(join(dir, "fake-ticket"));
  const result = execute();
  assert.notEqual(result.status, 0);
  assert.match(JSON.parse(result.stdout).error.message, /skillfit auth login/);
  assert.ok(!existsSync(f.base.runsRoot!));
  assert.ok(
    f.calls().every((c) => c.args.join(" ") === "login status" && c.profile === realpathSync(dir)),
  );
});

test("dedicated profile rejects the everyday home, aliases and unrelated Skills before spending", (t) => {
  const f = authFixture(t);
  const daily = join(f.home, ".codex");
  mkdirSync(daily, { mode: 0o700 });
  const alias = join(f.root, "alias");
  symlinkSync(daily, alias, "junction");
  for (const dir of [daily, alias]) {
    const unsafe = f.invoke("auth", "login", "--profile-path", dir, "--yes");
    assert.notEqual(unsafe.status, 0);
  }
  assert.deepEqual(f.calls(), []);
  const login = f.invoke("auth", "login", "--yes");
  assert.equal(login.status, 0, login.stderr);
  const profile = f.calls()[0].profile;
  mkdirSync(join(profile, "skills", ".system"), { recursive: true });
  const execute = dedicatedPair(f, "changed");
  const before = f.calls();
  mkdirSync(join(profile, "skills", "unexpected"));
  const drift = execute();
  assert.notEqual(drift.status, 0);
  const preview = f.invoke("compare", f.skill, "--bench", f.bench, "--task", "t");
  assert.match(preview.stdout + preview.stderr, /unexpected/);
  assert.deepEqual(f.calls(), before);
  assert.ok(!existsSync(f.base.runsRoot!));
});

test("dedicated login does not follow a replaced profile directory", (t) => {
  const f = authFixture(t);
  const login = f.invoke("auth", "login", "--yes");
  assert.equal(login.status, 0, login.stderr);
  const before = f.calls();
  const profile = before[0].profile;
  const other = mkdtempSync(join(f.root, "other-"));
  rmSync(profile, { recursive: true });
  symlinkSync(other, profile, "junction");
  const check = f.invoke("auth", "status");
  assert.notEqual(check.status, 0);
  assert.deepEqual(f.calls(), before);
});

test("dedicated profile cannot be captured in the bench snapshot or used as a run workspace", (t) => {
  const f = authFixture(t);
  const dir = mkdtempSync(join(f.bench, "nested-"));
  writeFileSync(join(dir, "fake-ticket"), "secret-test-value");
  const login = f.invoke("auth", "login", "--profile-path", dir, "--yes");
  assert.equal(login.status, 0, login.stderr);
  const before = f.calls();
  for (const [bench, runs] of [
    [f.bench, f.base.runsRoot!],
    ["code-review", dir],
  ] as const) {
    const preview = f.invoke(
      "eval",
      f.skill,
      "--mode",
      "installed",
      "--agent",
      "codex",
      "--bench",
      bench,
      "--runs-root",
      runs,
      "--dry-run",
    );
    assert.notEqual(preview.status, 0);
    assert.match(preview.stderr, /evaluation profile/i);
    assert.doesNotMatch(preview.stdout + preview.stderr, /secret-test-value/);
  }
  assert.deepEqual(f.calls(), before);
});

test("auth login opts in once, previews offline and reuses Codex status without exposing secrets", (t) => {
  const f = authFixture(t);
  const preview = f.invoke("auth", "login", "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Codex/);
  assert.deepEqual(f.calls(), []);
  assert.ok(!existsSync(join(f.home, ".skillfit")));
  for (const args of [["login", "--yes"], ["status"], ["login", "--yes"]]) {
    const r = f.invoke("auth", ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /logged in/i);
    assert.doesNotMatch(
      r.stdout + r.stderr,
      /secret-test-value|sensitive-status-output|ambient-key/,
    );
  }
  const calls = f.calls();
  assert.equal(calls.filter((c) => c.args.join(" ") === "login").length, 1);
  assert.equal(new Set(calls.map((c) => c.profile)).size, 1);
  for (const c of calls) {
    assert.notEqual(c.home, f.home);
    assert.notEqual(c.profile, f.profile);
    assert.equal(c.key, undefined);
  }
});
