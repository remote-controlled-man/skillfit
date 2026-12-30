import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { runBenchInit } from "./bench.js";
import { componentError, reportEvalComponent } from "./eval-component.js";
import { runEval } from "./eval.js";
import { runEvalCli } from "./eval-cli.js";
import { runEvalReport } from "./eval-report.js";
import { exportEvaluation } from "../evaluation/application/export.js";
import { CasePreflightFailed } from "./eval-preflight.js";
import { MockExecutor } from "../evaluation/execution/mock-executor.js";
import type { Executor } from "../agents/contracts.js";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
async function setup(t: TestContext, kind: "command" | "output" = "command") {
  const root = mkdtempSync(join(tmpdir(), "skillfit-preflight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bench = join(root, "bench"),
    skill = join(root, "new"),
    old = join(root, "old");
  await runBenchInit({ dir: bench, kind, yes: true, log: () => {} });
  for (const [dir, version] of [
    [skill, "new"],
    [old, "old"],
  ]) {
    mkdirSync(dir!);
    writeFileSync(
      join(dir!, "SKILL.md"),
      `---\nname: preflight-test\ndescription: Offline test.\n---\n${version}\n`,
    );
  }
  let calls = 0,
    judges = 0;
  const mock = new MockExecutor();
  const executor: Executor = {
    describe: () => mock.describe(),
    run: async (...args) => {
      calls++;
      return mock.run(...args);
    },
  };
  const judge: Executor = {
    describe: () => mock.describe(),
    run: async () => {
      judges++;
      throw new Error("judge must not run");
    },
  };
  const raw = read(join(bench, "bench.json"));
  const save = () => writeFileSync(join(bench, "bench.json"), JSON.stringify(raw));
  const base = {
    bench,
    skillPath: skill,
    trials: 1,
    maxCalls: 2,
    executor,
    judgeExecutor: null,
    runsRoot: join(root, "runs"),
    runGroup: "checked",
    yes: true,
    dryRun: false,
    log: () => {},
  };
  return {
    root,
    bench,
    skill,
    old,
    raw,
    save,
    base,
    judge,
    calls: () => calls,
    judges: () => judges,
    verifier: join(bench, raw.tasks[0].verifier.slice("node ".length)),
    oracle: join(bench, raw.tasks[0].oracle.slice("node ".length)),
  };
}

test("workflow dry run identifies selected expectations, evidence and unsupported capture before any calls", async (t) => {
  const f = await setup(t);
  const task = f.raw.tasks[0];
  writeFileSync(join(f.bench, task.fixture, "AGENTS.md"), "Allow local review.\n");
  writeFileSync(join(f.bench, task.fixture, "prior.json"), "{}\n");
  task.workflow = {
    question: "Did the final review run exactly once?",
    expectation: "One preview and one rule for the final files",
    tool: { command: "ocr", version: "1.14.4" },
    rules: "AGENTS.md",
    previousReview: "prior.json",
  };
  f.save();
  const output: string[] = [];
  await runEval({
    ...f.base,
    executor: { describe: () => ({ kind: "cli", model: "test model" }), run: f.base.executor.run },
    dryRun: true,
    log: (line) => output.push(line),
  });
  const plan = output.join("\n");
  assert.match(plan, /Did the final review run exactly once\?/);
  assert.match(plan, /One preview and one rule for the final files/);
  assert.match(plan, /ocr 1\.14\.4/);
  assert.match(plan, /_transcript\.jsonl.*final workspace/);
  assert.match(plan, /prior\.json/);
  assert.match(plan, /Unavailable.*Codex command events/);
  assert.match(plan, /2 planned; ceiling 2/);
  assert.equal(f.calls(), 0);
  assert.ok(!existsSync(f.base.runsRoot));
});

async function workflowReport(
  t: TestContext,
  statuses: readonly [string, string],
  options: { reportedError?: string; errorReason?: string; independentGrade?: boolean } = {},
) {
  const f = await setup(t);
  const task = f.raw.tasks[0];
  writeFileSync(join(f.bench, task.fixture, "AGENTS.md"), "Allow local review.\n");
  task.workflow = {
    question: "Was the final change reviewed?",
    expectation: "One completed local review",
    tool: { command: "ocr", version: "1.14.4" },
    rules: "AGENTS.md",
  };
  f.save();
  const source = readFileSync(f.verifier, "utf8");
  writeFileSync(
    f.verifier,
    source.replace(
      "console.log(JSON.stringify({ passed, checks }));\nprocess.exitCode = passed ? 0 : 1;",
      `let status = 'passed';
try { status = readFileSync(join(runDir, 'review-state.txt'), 'utf8'); } catch {}
const detail = {
  passed: 'Expected 1, observed 1 new round.',
  failed: 'Expected 1, observed 0 new rounds.',
  unknown: 'Missing command transcript.',
}[status];
const workflow = { functional: passed ? 'passed' : 'failed', checks: [
  {name: 'execution', status, detail}
] };
const grade = passed && (${options.independentGrade === true} || status !== 'failed');
console.log(JSON.stringify({ passed: grade, checks, workflow }));
const error = ${JSON.stringify(options.reportedError ?? null)};
if (status === 'unknown' && error)
  console.log(JSON.stringify({schemaVersion:1, kind:'skillfit.verifier-error', message:error,
    reason:${JSON.stringify(options.errorReason)}}));
process.exitCode = grade ? 0 : 1;`,
    ),
  );
  await runEval({
    ...f.base,
    executor: {
      describe: () => ({ kind: "mock", model: "workflow test" }),
      run: async (_prompt, dir) => {
        const baseline = basename(dirname(dir)) === "baseline";
        writeFileSync(join(dir, "index.js"), "export const add = (a,b) => a+b;\n");
        writeFileSync(join(dir, "review-state.txt"), statuses[baseline ? 0 : 1]);
        return { output: "done", tokens: { input: baseline ? 10 : 20, cachedInput: 4, output: 2 } };
      },
    },
  });
  const run = join(f.base.runsRoot, f.base.runGroup);
  const report = async () => {
    const output: string[] = [];
    await runEvalReport(run, (line) => output.push(line));
    return output.join("\n");
  };
  return { report, run };
}

test("paired report leads with the required review missed by both arms despite passing function checks", async (t) => {
  const f = await workflowReport(t, ["failed", "failed"]);
  const report = await f.report();
  const summary = report.split("## Workflow acceptance")[0]!;
  assert.match(summary, /Required workflow failed in both arms: example-task \/ trial 1/);
  assert.match(summary, /Function B\/T: passed\/passed/);
  assert.match(
    summary,
    /Baseline \(Failed\).*execution.*Expected 1, observed 0.*Treatment \(Failed\).*execution.*Expected 1, observed 0/,
  );
  assert.match(summary, /Next: inspect workflow activation and execution/);
  assert.doesNotMatch(summary, /No observed change: example-task/);
  assert.match(summary, /Graded pass\/fail pairs: 0 improved, 0 regressed, 1 unchanged/);
  for (const arm of ["baseline", "treatment"])
    assert.match(report, new RegExp(`example-task / ${arm} 1 \\| Passed \\| Unknown \\| Failed`));

  writeFileSync(join(f.run, "example-task", "baseline", "trial-1", "_verifier.txt"), "tampered");
  const unverified = await f.report();
  assert.match(unverified, /Evidence: unverified/);
  assert.match(unverified, /Next: inspect the audit findings/);
  assert.doesNotMatch(unverified, /Required workflow failed in both arms|## Workflow acceptance/);
});

test("the saved report preserves functional results when workflow evidence is missing", async (t) => {
  const f = await workflowReport(t, ["unknown", "unknown"], {
    reportedError: "Missing command transcript.",
  });
  const report = await f.report();
  const summary = report.split("## Workflow acceptance")[0]!;
  assert.match(summary, /Required workflow evidence missing in both arms: example-task \/ trial 1/);
  assert.match(
    summary,
    /Baseline \(Unknown\).*execution.*Missing command transcript.*Treatment \(Unknown\).*execution.*Missing command transcript/,
  );
  assert.match(summary, /Next: collect missing workflow evidence/);
  assert.match(summary, /Execution\/verifier errors B\/T: 1\/1/);
  assert.match(report, /## Workflow acceptance/);
  assert.match(report, /\| example-task \/ baseline 1 \| Passed \| Unknown \| Unknown \|/);
  assert.match(report, /execution.*Missing command transcript/);
  assert.match(report, /\[verifier\]\(example-task\/baseline\/trial-1\/_verifier\.txt\)/);
});

test("a separate verifier error keeps recovery ahead of workflow advice", async (t) => {
  const f = await workflowReport(t, ["unknown", "unknown"], {
    reportedError: "Functional command stopped by SIGTERM",
  });
  const report = await f.report();
  assert.match(report, /Next: inspect the execution\/verifier errors/);
  assert.match(report, /Execution\/verifier errors B\/T: 1\/1/);
  assert.match(report, /execution.*Missing command transcript/);
});

test("the saved report uses the verifier reason when evidence error wording changes", async (t) => {
  const f = await workflowReport(t, ["unknown", "unknown"], {
    reportedError: "This delivery needs more evidence to finish grading.",
    errorReason: "workflow-evidence-missing",
  });
  const report = await f.report();
  assert.match(report, /Next: collect missing workflow evidence/);
  assert.match(report, /\| example-task \/ treatment 1 \| Passed \| Unknown \| Unknown \|/);
  assert.match(report, /Execution\/verifier errors B\/T: 1\/1/);
});

test("paired workflow keeps direction and an independent cost warning", async (t) => {
  for (const [baseline, treatment, direction] of [
    ["passed", "failed", "regressed"],
    ["failed", "passed", "improved"],
  ] as const)
    await t.test(direction, async (t) => {
      const f = await workflowReport(t, [baseline, treatment], { independentGrade: true });
      const summary = (await f.report()).split("## Workflow acceptance")[0]!;
      assert.match(summary, new RegExp(`execution: ${direction}`));
      if (direction === "regressed") assert.match(summary, /Next: inspect the regressed tasks/);
      assert.doesNotMatch(summary, /in both arms|No observed change: example-task/);
    });
  await t.test("both workflows passed", async (t) => {
    const f = await workflowReport(t, ["passed", "passed"]);
    const report = await f.report();
    assert.match(report, /Next: review all-invocation spending/);
    assert.match(report, /COST_LIMIT_EXCEEDED/);
    assert.match(report, /No observed change: example-task/);
    assert.doesNotMatch(report, /Required workflow failed|Required workflow evidence missing/);
  });
});

test("grader load/runtime/reported errors block output and command tasks without an oracle or any executor call", async (t) => {
  for (const kind of ["command", "output"] as const)
    for (const [name, source] of [
      ["syntax", "const broken = ;"],
      ["runtime", "missingGraderFunction();"],
      ["dependency", "import './absent-grader-dependency.mjs';"],
      [
        "reported-zero-exit",
        "console.log(JSON.stringify({schemaVersion:1,kind:'skillfit.verifier-error',message:'grader unavailable'}));",
      ],
    ])
      await t.test(`${kind}: ${name}`, async (t) => {
        const f = await setup(t, kind);
        delete f.raw.tasks[0].oracle;
        writeFileSync(f.verifier, source!);
        f.save();
        await assert.rejects(runEval(f.base), (error) => {
          assert.ok(error instanceof CasePreflightFailed);
          const gate = error.preflight.checks.find(
            (c) => c.code === (kind === "command" ? "UNTOUCHED_FIXTURE" : "MISSING_OUTPUT"),
          );
          assert.equal(gate?.status, "FAIL");
          assert.match(gate!.evidence!.error!, /VERIFIER_(RUNTIME|REPORTED)_ERROR/);
          assert.notEqual(gate!.evidence!.exitCode, null);
          return true;
        });
        assert.equal(f.calls(), 0);
        assert.equal(f.judges(), 0);
        assert.ok(!existsSync(f.base.runsRoot));
      });
});

test("an oracle explicitly reporting an infrastructure error cannot pass by exiting zero", async (t) => {
  const f = await setup(t);
  writeFileSync(
    f.oracle,
    "console.log(JSON.stringify({schemaVersion:1,kind:'skillfit.verifier-error',message:'reference environment unavailable'}));",
  );
  await assert.rejects(runEval(f.base), (error) => {
    assert.ok(error instanceof CasePreflightFailed);
    const gate = error.preflight.checks.find((c) => c.code === "ORACLE");
    assert.equal(gate?.status, "FAIL");
    assert.equal(gate!.evidence!.exitCode, 0);
    assert.match(gate!.evidence!.error!, /VERIFIER_REPORTED_ERROR/);
    return true;
  });
  assert.equal(f.calls(), 0);
  assert.ok(!existsSync(f.base.runsRoot));
});

test("quoted verifier/oracle paths grade a real file repair, preserve failure/pass and replay without originals", async (t) => {
  const f = await setup(t);
  renameSync(f.verifier, join(f.bench, "tasks/example-task/check answer.mjs"));
  renameSync(f.oracle, join(f.bench, "tasks/example-task/reference/repair answer.mjs"));
  f.raw.tasks[0].verifier = 'node "tasks/example-task/check answer.mjs"';
  f.raw.tasks[0].oracle = "node 'tasks/example-task/reference/repair answer.mjs'";
  f.save();
  let calls = 0;
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "offline-quoted-repair" }),
    run: async (_p, dir) => {
      if (++calls === 2) writeFileSync(join(dir, "index.js"), "export const add = (a,b) => a+b;\n");
      return { output: "done", tokens: { input: 10, cachedInput: 4, output: 2 } };
    },
  };
  const base = { ...f.base, executor },
    preview = await runEvalCli({ ...base, dryRun: true });
  assert.ok("plan" in preview);
  const result = await runEvalCli(base, preview.plan.sha256);
  assert.equal(result.status, "completed");
  assert.ok("quality" in result);
  assert.equal(result.evidence.verified, true);
  assert.equal(result.quality.improvedPairs, 1);
  assert.equal(result.quality.regressedPairs, 0);
  const run = join(base.runsRoot, base.runGroup);
  const before = read(join(run, "example-task/baseline/trial-1/_result.json")),
    after = read(join(run, "example-task/treatment/trial-1/_result.json"));
  assert.equal(before.error, null);
  assert.equal(before.passed, false);
  assert.equal(after.error, null);
  assert.equal(after.passed, true);
  for (const dir of [f.bench, f.skill, f.old]) rmSync(dir, { recursive: true });
  const replay = await reportEvalComponent(run, { replay: true });
  assert.equal(replay.evidence.verified, true);
  assert.ok("costs" in replay);
  assert.deepEqual(replay.costs, result.costs);
  assert.ok("replayedDeliveries" in replay.evidence);
  assert.equal(replay.evidence.replayedDeliveries, 2);
  const output = join(f.root, "portable");
  await exportEvaluation(run, output, { yes: true, log: () => {} });
  rmSync(run, { recursive: true });
  const child = spawnSync(process.execPath, [join(output, "reproduce.mjs")], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(child.stdout).evidence.verified, true);
  assert.deepEqual(JSON.parse(child.stdout).costs, result.costs);
  assert.equal(calls, 2);
});

test("a grader exception after an invoked repair stops a budgeted run and retains final invocation costs", async (t) => {
  const f = await setup(t);
  delete f.raw.tasks[0].oracle;
  f.save();
  writeFileSync(
    f.verifier,
    "import{readFileSync}from'node:fs';import{join}from'node:path';if(readFileSync(join(process.argv[2],'index.js'),'utf8').includes('a + b'))throw new TypeError('grader broke on repaired input');console.log(JSON.stringify({passed:false}));process.exit(1);",
  );
  let calls = 0;
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "offline-grader-crash" }),
    run: async (_p, dir) => {
      calls++;
      writeFileSync(join(dir, "index.js"), "export const add = (a,b) => a + b;\n");
      return { output: "fixed", tokens: { input: 10, cachedInput: 4, output: 2 } };
    },
  };
  const result = await runEvalCli({
    ...f.base,
    executor,
    spendingBudget: {
      input: 100,
      cachedInput: 100,
      uncachedInput: 100,
      output: 100,
      durationSeconds: 100,
    },
  });
  assert.equal(result.status, "stopped");
  assert.equal(calls, 1);
  assert.equal(result.acceptance.eligibleForUpgrade, false);
  const receipt = read(
    join(f.base.runsRoot, f.base.runGroup, "example-task/baseline/trial-1/_result.json"),
  );
  assert.match(receipt.error, /VERIFIER_RUNTIME_ERROR/);
  assert.equal(receipt.usageStatus, "final");
  assert.deepEqual(receipt.tokens, { input: 10, cachedInput: 4, output: 2 });
  assert.ok("costs" in result);
  assert.equal(result.costs.populations!.attempts.baseline.metrics.input.knownTotal, 10);
  assert.equal(result.costs.populations!.attempts.baseline.metrics.input.coverage.final, 1);
  assert.ok(!existsSync(join(f.base.runsRoot, f.base.runGroup, "example-task/treatment/trial-1")));
});

test("offline replay refuses a new verifier infrastructure error even when its nonzero exit matches the saved failure", async (t) => {
  const f = await setup(t),
    name = "SKILLFIT_OFFLINE_VERIFIER_ERROR",
    previous = process.env[name];
  delete f.raw.tasks[0].oracle;
  f.save();
  writeFileSync(
    f.verifier,
    `if(process.env.${name})throw new Error('replay grader unavailable');console.log(JSON.stringify({passed:false}));process.exit(1);`,
  );
  delete process.env[name];
  let calls = 0;
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "offline-replay-grader" }),
    run: async () => {
      calls++;
      return { output: "done", tokens: { input: 10, cachedInput: 4, output: 2 } };
    },
  };
  try {
    await runEval({ ...f.base, executor });
    const run = join(f.base.runsRoot, f.base.runGroup),
      path = join(run, "manifest.json"),
      original = readFileSync(path, "utf8");
    const saved = await reportEvalComponent(run);
    assert.equal(saved.evidence.verified, true);
    assert.ok("costs" in saved);
    process.env[name] = "1";
    const replay = await reportEvalComponent(run, { replay: true });
    assert.equal(replay.evidence.verified, false);
    assert.ok("costs" in replay);
    assert.match(
      replay.evidence.reasons.join(" "),
      /Replay verifier failed: VERIFIER_RUNTIME_ERROR/,
    );
    assert.equal(replay.acceptance.eligibleForUpgrade, false);
    assert.deepEqual(replay.costs, saved.costs);
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(calls, 2);
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
});

for (const mode of ["inject", "installed", "trigger"] as const)
  test(`${mode}: a broken NOP gate blocks all agent/judge calls before run creation`, async (t) => {
    const f = await setup(t);
    f.raw.tasks[0].shouldTrigger = true;
    f.save();
    writeFileSync(f.verifier, "process.exit(0);");
    await assert.rejects(
      runEval({
        ...f.base,
        mode,
        skillInstallDir: "project-skills",
        ...(mode === "installed" ? { baselineSkillPath: f.old } : {}),
        ...(mode !== "trigger" ? { judgeExecutor: f.judge, maxCalls: 4 } : {}),
      }),
      (error) => {
        assert.ok(error instanceof CasePreflightFailed);
        assert.equal(error.preflight.status, "blocked");
        assert.ok(
          error.preflight.checks.some(
            (c) =>
              c.code === "UNTOUCHED_FIXTURE" && c.status === "FAIL" && c.evidence?.exitCode === 0,
          ),
        );
        assert.match(error.message, /already passes/);
        assert.match(error.message, /Remedy:/);
        return true;
      },
    );
    assert.equal(f.calls(), 0);
    assert.equal(f.judges(), 0);
    assert.ok(!existsSync(f.base.runsRoot));
  });

test("missing/empty output, unspawnable verifiers and failed oracles are hard gates with process evidence", async (t) => {
  for (const issue of ["missing", "empty", "spawn", "oracle-process", "oracle-verifier"] as const)
    await t.test(issue, async (t) => {
      const f = await setup(t, issue === "missing" || issue === "empty" ? "output" : "command");
      let code: string;
      if (issue === "missing" || issue === "empty") {
        delete f.raw.tasks[0].oracle;
        writeFileSync(
          f.verifier,
          issue === "missing"
            ? "process.exit(0);"
            : "import{existsSync}from'node:fs';import{join}from'node:path';process.exit(existsSync(join(process.argv[2],'_output.md'))?0:1);",
        );
        code = issue === "missing" ? "MISSING_OUTPUT" : "EMPTY_OUTPUT";
      } else if (issue === "spawn") {
        f.raw.tasks[0].verifier = "skillfit-no-such-verifier";
        code = "UNTOUCHED_FIXTURE";
      } else {
        writeFileSync(
          f.oracle,
          issue === "oracle-process"
            ? "console.error('reference failed');process.exit(7);"
            : "process.exit(0);",
        );
        code = "ORACLE";
      }
      f.save();
      await assert.rejects(runEval(f.base), (error) => {
        assert.ok(error instanceof CasePreflightFailed);
        const check = error.preflight.checks.find((c) => c.code === code && c.status === "FAIL");
        assert.ok(check?.evidence);
        assert.ok(check.remediation);
        assert.equal(check.taskId, "example-task");
        if (issue === "spawn") {
          assert.equal(check.evidence.exitCode, null);
          assert.ok(check.evidence.error);
        }
        if (issue === "oracle-process") {
          assert.equal(check.evidence.exitCode, 7);
          assert.match(check.evidence.output, /reference failed/);
        }
        assert.equal(componentError(error).error.code, "CASE_PREFLIGHT_FAILED");
        return true;
      });
      assert.equal(f.calls(), 0);
      assert.ok(!existsSync(f.base.runsRoot));
    });
});

test("warnings and unknown coverage are distinct, nonblocking and frozen for offline reporting", async (t) => {
  const f = await setup(t);
  delete f.raw.tasks[0].oracle;
  f.raw.tasks[0].shouldTrigger = true;
  f.save();
  writeFileSync(join(f.bench, "tasks/example-task/fixture/large.txt"), "x".repeat(66 * 1024));
  const lines: string[] = [];
  await runEval({ ...f.base, log: (line) => lines.push(line) });
  assert.equal(f.calls(), 2);
  const run = join(f.base.runsRoot, f.base.runGroup),
    report = read(join(run, "_plan.json")).details.casePreflight;
  assert.equal(report.status, "ready");
  assert.equal(report.summary.failures, 0);
  assert.ok(report.summary.warnings >= 2);
  assert.ok(report.summary.unknown >= 2);
  for (const [code, status] of [
    ["ORACLE", "UNKNOWN"],
    ["LIVE_DIFFICULTY", "UNKNOWN"],
    ["FIXTURE_SIZE", "WARN"],
    ["NEGATIVE_CONTROLS", "WARN"],
    ["MOCK_COVERAGE", "INFO"],
  ]) {
    assert.equal(report.checks.find((c: { code: string }) => c.code === code).status, status);
  }
  assert.equal(report.cost.modelCalls, 0);
  assert.ok(report.cost.durationMs >= 0);
  assert.match(lines.join("\n"), /\[UNKNOWN\] ORACLE/);
  assert.match(lines.join("\n"), /\[WARN\] FIXTURE_SIZE/);
  const saved = await reportEvalComponent(run, { replay: true });
  assert.ok("casePreflight" in saved);
  assert.deepEqual(saved.casePreflight, report);
  assert.equal(saved.acceptance.eligibleForUpgrade, false);
  assert.equal(f.calls(), 2);
});

test("only selected tasks are probed; trigger mode also skips unlabelled tasks", async (t) => {
  for (const trigger of [false, true])
    await t.test(String(trigger), async (t) => {
      const f = await setup(t);
      mkdirSync(join(f.bench, "tasks/unselected"), { recursive: true });
      writeFileSync(
        join(f.bench, "tasks/unselected/verify.mjs"),
        "console.log('must not be probed');process.exit(0);",
      );
      f.raw.tasks.push({
        ...f.raw.tasks[0],
        id: "unselected",
        verifier: "node tasks/unselected/verify.mjs",
      });
      if (trigger) f.raw.tasks[0].shouldTrigger = true;
      f.save();
      await runEval({
        ...f.base,
        ...(trigger
          ? ({
              mode: "trigger",
              skillInstallDir: "skills",
              maxCalls: 1,
              executor: {
                describe: () => ({ kind: "cli" as const, model: "offline-trigger" }),
                run: async (...args: Parameters<Executor["run"]>) => ({
                  ...(await f.base.executor.run(...args)),
                  skillTriggered: true,
                }),
              },
            } as const)
          : { taskIds: ["example-task"] }),
      });
      const report = read(join(f.base.runsRoot, f.base.runGroup, "_plan.json")).details
        .casePreflight;
      assert.deepEqual(report.bench.taskIds, ["example-task"]);
      assert.ok(!report.checks.some((c: { taskId: string }) => c.taskId === "unselected"));
      assert.equal(f.calls(), trigger ? 1 : 2);
    });
});

test("dry-run stays side-effect-free and declares pending preflight rather than claiming checks passed", async (t) => {
  const f = await setup(t),
    sentinel = join(f.root, "probe-started");
  writeFileSync(
    f.verifier,
    `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(sentinel)},'unexpected');process.exit(0);`,
  );
  await runEval({
    ...f.base,
    dryRun: true,
    onPlan: (plan) => {
      assert.deepEqual(plan.casePreflight, {
        schemaVersion: 1,
        scope: "offline-case-integrity",
        required: true,
        status: "pending",
      });
    },
  });
  assert.equal(f.calls(), 0);
  assert.ok(!existsSync(sentinel));
  assert.ok(!existsSync(f.base.runsRoot));
});

test("missing mock coverage is unknown; malformed markers and overflowing mock probes block evaluation", async (t) => {
  for (const issue of ["absent", "omitted-arm", "malformed", "overflow-probe"] as const)
    await t.test(issue, async (t) => {
      const f = await setup(t, "output"),
        marker = join(f.bench, "tasks/example-task/fixture/.skillfit-mock.json");
      if (issue === "absent") rmSync(marker);
      else if (issue === "omitted-arm") writeFileSync(marker, "{}");
      else if (issue === "malformed") writeFileSync(marker, "{");
      else {
        const source = readFileSync(f.verifier, "utf8");
        writeFileSync(
          f.verifier,
          "import{readFileSync as readProbe}from'node:fs';import{join as probePath}from'node:path';let overflow=false;try{overflow=readProbe(probePath(process.argv[2],'_output.md'),'utf8')==='overflow';}catch{}if(overflow){process.stdout.write('x'.repeat(9*1024*1024));setInterval(()=>{},1000);await new Promise(()=>{});}\n" +
            source,
        );
        writeFileSync(marker, JSON.stringify({ baseline: { output: "overflow" } }));
      }
      if (issue === "malformed" || issue === "overflow-probe") {
        await assert.rejects(runEval(f.base), (error) => {
          assert.ok(error instanceof CasePreflightFailed);
          assert.ok(
            error.preflight.checks.some(
              (c) =>
                c.code === (issue === "malformed" ? "MOCK_MARKER" : "MOCK_BASELINE") &&
                c.status === "FAIL",
            ),
          );
          return true;
        });
        assert.equal(f.calls(), 0);
        assert.ok(!existsSync(f.base.runsRoot));
      } else {
        await runEval(f.base);
        const report = read(join(f.base.runsRoot, f.base.runGroup, "_plan.json")).details
          .casePreflight;
        assert.equal(
          report.checks.find(
            (c: { code: string }) =>
              c.code === (issue === "absent" ? "MOCK_COVERAGE" : "MOCK_BASELINE"),
          ).status,
          "UNKNOWN",
        );
        assert.equal(f.calls(), 2);
      }
    });
});

test("existing run groups are rejected before executing any offline probe or overwriting evidence", async (t) => {
  const f = await setup(t),
    run = join(f.base.runsRoot, f.base.runGroup),
    sentinel = join(f.root, "probe-started");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "kept"), "original");
  writeFileSync(
    f.verifier,
    `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(sentinel)},'unexpected');process.exit(0);`,
  );
  await assert.rejects(runEval(f.base), /already exists/);
  assert.equal(readFileSync(join(run, "kept"), "utf8"), "original");
  assert.ok(!existsSync(sentinel));
  assert.equal(f.calls(), 0);
});

test("probe mutations of bench or either Skill cannot silently change the approved inputs", async (t) => {
  for (const which of ["bench", "candidate", "baseline"])
    await t.test(which, async (t) => {
      const f = await setup(t);
      const target =
        which === "bench"
          ? join(f.bench, "tasks/example-task/prompt.md")
          : join(which === "candidate" ? f.skill : f.old, "SKILL.md");
      writeFileSync(
        f.verifier,
        `import{appendFileSync}from'node:fs';appendFileSync(${JSON.stringify(target)},'changed');process.exit(1);`,
      );
      delete f.raw.tasks[0].oracle;
      f.save();
      await assert.rejects(
        runEval({
          ...f.base,
          mode: "installed",
          baselineSkillPath: f.old,
          skillInstallDir: "skills",
        }),
        (error) => {
          assert.ok(error instanceof CasePreflightFailed);
          assert.ok(
            error.preflight.checks.some((c) => c.code === "INPUT_CHANGED" && c.status === "FAIL"),
          );
          return true;
        },
      );
      assert.equal(f.calls(), 0);
      assert.ok(!existsSync(f.base.runsRoot));
    });
});

test("request preflight failures produce JSON-only per-case diagnostics without starting an agent CLI", async (t) => {
  const f = await setup(t);
  writeFileSync(f.verifier, "process.exit(0);");
  const cli = fileURLToPath(new URL("./main.js", import.meta.url)),
    request = join(f.root, "request.json");
  writeFileSync(
    request,
    JSON.stringify({
      schemaVersion: 1,
      baselineSkill: f.old,
      candidateSkill: f.skill,
      bench: f.bench,
      agent: "codex",
      purpose: "development",
      trials: 1,
      maxCalls: 2,
      runsRoot: f.base.runsRoot,
      runGroup: f.base.runGroup,
    }),
  );
  // Shadow the real agent even if the gate regresses; this test cannot reach it.
  const bin = join(f.root, "bin"),
    sentinel = join(f.root, "fake-agent-started");
  mkdirSync(bin);
  const fake = join(bin, process.platform === "win32" ? "codex.cmd" : "codex");
  writeFileSync(
    fake,
    process.platform === "win32"
      ? `@echo offline>"${sentinel}"\r\n@exit /b 1\r\n`
      : `#!${process.execPath}\nimport{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(sentinel)},'unexpected');process.exit(1);\n`,
  );
  chmodSync(fake, 0o755);
  const invoke = (args: string[]) =>
    spawnSync(process.execPath, [cli, "eval", "--request", request, ...args], {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        HOME: f.root,
        USERPROFILE: f.root,
        CODEX_HOME: join(f.root, "codex"),
        SKILLFIT_JUDGE: "0",
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      },
    });
  const preview = invoke(["--dry-run"]);
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout).plan;
  const executed = invoke(["--yes", "--plan-sha", plan.sha256]);
  assert.equal(executed.status, 2, executed.stderr);
  assert.match(executed.stderr, /Case preflight: blocked/);
  const result = JSON.parse(executed.stdout);
  assert.equal(result.error.code, "CASE_PREFLIGHT_FAILED");
  assert.equal(result.casePreflight.status, "blocked");
  assert.ok(
    result.casePreflight.checks.some(
      (c: { code: string; status: string }) =>
        c.code === "UNTOUCHED_FIXTURE" && c.status === "FAIL",
    ),
  );
  assert.equal(result.acceptance.eligibleForUpgrade, false);
  assert.equal(result.acceptance.automaticUpgrade, false);
  assert.ok(!existsSync(f.base.runsRoot));
  assert.ok(!existsSync(sentinel));
});
