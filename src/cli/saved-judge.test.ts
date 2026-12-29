import { judgeSaved } from "../evaluation/application/saved-judge.js";
import type { Executor } from "../agents/contracts.js";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { runBenchInit } from "./bench.js";
import { runEval } from "./eval.js";
import { readEvaluationReport } from "./evaluation-report.js";

async function fixture(t: TestContext, outputs = ["left response", "right response"]) {
  const root = mkdtempSync(join(tmpdir(), "skillfit-judge-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bench = join(root, "bench"),
    skill = join(root, "skill"),
    run = join(root, "original"),
    rubric = join(root, "rubric.json");
  await runBenchInit({ dir: bench, yes: true, log: () => {} });
  const task = JSON.parse(readFileSync(join(bench, "bench.json"), "utf8")).tasks[0];
  writeFileSync(
    join(bench, task.fixture, "case.txt"),
    "first line\nindependent fact\nprivate tail\n",
  );
  mkdirSync(skill);
  writeFileSync(join(skill, "SKILL.md"), "# PRIVATE_SKILL");
  let count = 0;
  await runEval({
    skillPath: skill,
    bench,
    runsRoot: root,
    runGroup: "original",
    trials: 1,
    maxCalls: 2,
    executor: {
      describe: () => ({ kind: "mock", model: "offline" }),
      run: async () => ({ output: outputs[count++]! }),
    },
    judgeExecutor: null,
    yes: true,
    dryRun: false,
    log: () => {},
  });
  const spec = {
    schemaVersion: 1,
    tasks: [
      {
        id: task.id,
        criteria: "Check the example.",
        evidence: [{ file: "case.txt", start: 2, end: 2 }],
      },
    ],
  };
  writeFileSync(rubric, JSON.stringify(spec));
  const args = (judge: string) => [
    "judge",
    run,
    rubric,
    "--judge-agent",
    judge,
    "--runs-root",
    root,
    "--run-group",
    "opinions",
    "--max-calls",
    "2",
  ];
  const cli = (extra: string[], judge = "codex", env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [resolve("dist/cli.js"), ...args(judge), ...extra], {
      encoding: "utf8",
      cwd: root,
      env: {
        ...process.env,
        HOME: root,
        USERPROFILE: root,
        PATH: root,
        CURSOR_DATA_DIR: join(root, "unused"),
        ...env,
      },
    });
  const options = (executor: Executor) => ({
    run,
    rubric,
    judgeAgent: "codex",
    executor,
    runsRoot: root,
    runGroup: "opinions",
    maxCalls: 2,
    dryRun: true,
  });
  return { root, run, rubric, spec, cli, task, options, output: join(root, "opinions") };
}

test("judge previews only sealed answers, both orders, CLI readiness and a hard cap without writing", async (t) => {
  const f = await fixture(t);
  const result = f.cli(["--dry-run", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const { plan, status } = JSON.parse(result.stdout);
  assert.equal(status, "blocked");
  assert.equal(plan.plannedCalls, 2);
  assert.equal(plan.agentCalls, 0);
  assert.equal(plan.maxCalls, 2);
  assert.equal(plan.answers, 2);
  assert.equal(plan.pairs[0].evidenceRanges, 1);
  assert.match(plan.sha256, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(result.stdout, /PRIVATE_SKILL|left response|right response|private tail/);
  assert.equal(existsSync(f.output), false);
  assert.equal((await readEvaluationReport(f.run)).evidence.verified, true);
});

test("Cursor preview requires a named judge model and binds it without starting the CLI", async (t) => {
  const f = await fixture(t);
  const args = ["--dry-run", "--json"];
  const model = ["--judge-model", "example-high"];
  const blocked = f.cli([...model, ...args], "cursor");
  assert.equal(blocked.status, 0, blocked.stdout + blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).status, "blocked");
  const marker = join(f.root, "called");
  writeFileSync(
    join(f.root, process.platform === "win32" ? "cursor-agent.cmd" : "cursor-agent"),
    process.platform === "win32"
      ? '@echo bad > "%USERPROFILE%\\called"'
      : '#!/bin/sh\necho bad > "$HOME/called"\n',
    { mode: 0o755 },
  );
  const { plan, status, calls } = JSON.parse(f.cli([...model, ...args], "cursor").stdout);
  assert.equal(status, "planned");
  assert.equal(calls, 0);
  assert.equal(plan.executor.modelIntent.requested, "example-high");
  assert.equal(plan.login, "unchecked");
  assert.match(f.cli([...model, "--dry-run"], "cursor").stdout, /example-high/);
  for (const invalid of [
    [],
    ["--judge-model", "auto"],
    ["--judge-model=--force"],
    ["--judge-model", "a;ls"],
  ]) {
    const r = f.cli([...invalid, ...args], "cursor");
    assert.notEqual(r.status, 0);
    assert.match(JSON.parse(r.stdout).error, /--judge-model/);
  }
  assert.notEqual(f.cli([...model, ...args]).status, 0);
  const changed = f.cli(["--judge-model", "other", "--plan-sha", plan.sha256, "--json"], "cursor");
  assert.match(JSON.parse(changed.stdout).error, /plan changed/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(f.output), false);
});

function answer(quote: string) {
  return {
    correct: true,
    complete: true,
    grounded: true,
    target: "met",
    decision: "supported",
    findings: [
      {
        role: "main",
        status: "supported",
        origin: "unchanged",
        blocking: false,
        quote,
        evidence: ["E1"],
        why: "Matches fixture.",
      },
    ],
  };
}

function fakeCursor(root: string) {
  const file = join(root, "fake.cjs");
  writeFileSync(
    file,
    `
    const fs = require("node:fs");
    const path = require("node:path");
    const prompt = fs.readFileSync(0, "utf8");
    const args = process.argv.slice(2);
    const data = process.env.CURSOR_DATA_DIR;
    const pair = ["A","B"].map(k => fs.readFileSync("answer"+k+".md","utf8").trim());
    const credentials = Boolean(process.env.CURSOR_API_KEY || process.env.GROK_BUILD_API_KEY ||
      process.env.CURSOR_API_ENDPOINT || process.env.CURSOR_API_KEY_FILE || process.env.OPENAI_API_KEY);
    const isolated = !!data && fs.existsSync(data) && !fs.existsSync(path.join(data,"previous"));
    if (isolated) fs.writeFileSync(path.join(data,"previous"),"");
    fs.appendFileSync(path.join(__dirname,"calls"), JSON.stringify({args,prompt,pair,data,isolated,
      credentials,cwd:process.cwd(),files:fs.readdirSync(".").sort()})+"\\n");
    if (args.at(-1)==="broken") process.exit(9);
    const answer = ${answer.toString()};
    console.log(JSON.stringify({ A:answer(pair[0]), B:answer(pair[1]) }));
  `,
  );
  const windows = process.platform === "win32";
  writeFileSync(
    join(root, windows ? "cursor-agent.cmd" : "cursor-agent"),
    windows
      ? `@echo off\r\n"${process.execPath}" "${file}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`,
    { mode: 0o755 },
  );
  return () =>
    readFileSync(join(root, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
}

test("Cursor judge runs two isolated Ask sessions with anonymous input, no API key and unknown usage", async (t) => {
  const f = await fixture(t);
  const calls = fakeCursor(f.root);
  const cli = (args: string[]) =>
    f.cli(["--judge-model", "example-high", "--json", ...args], "cursor", {
      CURSOR_API_KEY: "test",
      GROK_BUILD_API_KEY: "test",
      CURSOR_API_ENDPOINT: "test",
      OPENAI_API_KEY: "test",
      CURSOR_API_KEY_FILE: "test",
    });
  const { plan } = JSON.parse(cli(["--dry-run"]).stdout);
  assert.equal(existsSync(join(f.root, "calls")), false);
  const run = cli(["--plan-sha", plan.sha256]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, "completed");
  assert.equal(report.calls, 2);
  assert.equal(report.pairs[0].consistent, true);
  const events = calls();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].pair, events[1].pair.slice().reverse());
  assert.notEqual(events[0].cwd, events[1].cwd);
  for (const event of events) {
    assert.deepEqual(event.args, [
      "--print",
      "--mode",
      "ask",
      "--trust",
      "--output-format",
      "text",
      "--model",
      "example-high",
    ]);
    assert.deepEqual(event.files, ["answerA.md", "answerB.md"]);
    assert.ok(
      event.prompt.includes("independent fact") &&
        event.prompt.indexOf(event.pair[0]) < event.prompt.indexOf(event.pair[1]),
    );
    assert.doesNotMatch(
      event.prompt,
      /PRIVATE_SKILL|private tail|baseline|treatment|_result|trial-1/,
    );
    assert.equal(event.credentials, false);
    assert.equal(event.isolated, true);
    assert.equal(existsSync(event.data), false);
  }
  assert.notEqual(events[0].data, events[1].data);
  const receipt = JSON.parse(readFileSync(join(f.output, "call-1.json"), "utf8"));
  assert.equal(receipt.modelIdentity.requested, "example-high");
  assert.equal(receipt.modelIdentity.status, "unrecorded");
  assert.equal(receipt.usageStatus, "unknown");
  assert.equal(receipt.tokens, null);
});

test("a failed Cursor process consumes one call, removes temporary data and never retries", async (t) => {
  const f = await fixture(t);
  const calls = fakeCursor(f.root);
  const cli = (args: string[]) => f.cli(["--judge-model", "broken", "--json", ...args], "cursor");
  const { plan } = JSON.parse(cli(["--dry-run"]).stdout);
  const run = cli(["--plan-sha", plan.sha256]);
  assert.notEqual(run.status, 0);
  assert.match(JSON.parse(run.stdout).error, /exited with code 9/);
  assert.equal(calls().length, 1);
  assert.equal(existsSync(calls()[0].data), false);
  assert.equal(existsSync(calls()[0].cwd), false);
  const report = JSON.parse(readFileSync(join(f.output, "review.json"), "utf8"));
  assert.equal(report.status, "stopped");
  assert.equal(report.calls, 1);
  assert.equal(existsSync(join(f.output, "call-2.json")), false);
});

test("a separate advisory judge sees only the selected excerpts and both anonymous orders", async (t) => {
  const f = await fixture(t);
  const requests: string[][] = [];
  const judge: Executor = {
    describe: () => ({ kind: "mock", model: "judge" }),
    run: async (prompt, cwd) => {
      const pair = ["A", "B"].map((x) =>
        readFileSync(join(cwd, "answer" + x + ".md"), "utf8").trim(),
      );
      requests.push(pair);
      assert.match(prompt, /independent fact/);
      assert.match(prompt, /Check the example/);
      assert.doesNotMatch(
        prompt,
        /PRIVATE_SKILL|private tail|baseline|treatment|_result|verifierPassed|trial-1/,
      );
      assert.ok(prompt.includes(pair[0]!) && prompt.includes(pair[1]!));
      return {
        output: JSON.stringify({ A: answer(pair[0]!), B: answer(pair[1]!) }),
        tokens: { input: 10, output: 2 },
        usageStatus: "final",
      };
    },
  };
  const opts = f.options(judge);
  const preview = await judgeSaved(opts);
  assert.equal(requests.length, 0);
  const result = await judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 });
  assert.equal(result.calls, 2);
  assert.deepEqual(requests[0], requests[1]!.slice().reverse());
  const report = JSON.parse(readFileSync(join(f.output, "review.json"), "utf8"));
  assert.equal(report.advisoryOnly, true);
  assert.equal(report.pairs[0].consistent, true);
  assert.deepEqual(
    result.pairs[0]!.orders.map((o) => o.baseline.findings[0]!.quote),
    ["left response", "left response"],
  );
  assert.equal(report.invocationCosts.judge.metrics.input.knownTotal, 20);
  assert.equal(report.invocationCosts.agent.runs, 0);
  assert.ok(!("acceptance" in report));
  assert.equal((await readEvaluationReport(f.run)).evidence.verified, true);
  await assert.rejects(
    judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 }),
    /already exists/,
  );
  assert.equal(requests.length, 2);
});

test("refuse an underfunded, stale, unsealed or out-of-scope review before any call", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "reviewer" }),
    run: async () => {
      calls++;
      return { output: "bad" };
    },
  };
  const opts = f.options(executor);
  const preview = await judgeSaved(opts);
  await assert.rejects(judgeSaved({ ...opts, maxCalls: 1 }), /exceeding --max-calls/);
  await assert.rejects(judgeSaved({ ...opts, runsRoot: f.run }), /outside/);
  await assert.rejects(judgeSaved({ ...opts, dryRun: false }), /plan-sha/);
  f.spec.tasks[0]!.criteria = "different";
  writeFileSync(f.rubric, JSON.stringify(f.spec));
  await assert.rejects(
    judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 }),
    /plan changed/,
  );
  f.spec.tasks[0]!.evidence[0]!.file = "../bench.json";
  writeFileSync(f.rubric, JSON.stringify(f.spec));
  await assert.rejects(judgeSaved(opts), /sealed fixture file/);
  writeFileSync(join(f.run, f.task.id, "treatment/trial-1/_output.md"), "edited");
  await assert.rejects(judgeSaved(opts), /Unverified source/);
  assert.equal(calls, 0);
  assert.equal(existsSync(f.output), false);
});

test("invalid evidence stops before the second order and retains the failed call and its cost", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "judge" }),
    run: async (_prompt, cwd) => {
      calls++;
      const a = answer(readFileSync(join(cwd, "answerA.md"), "utf8").trim());
      a.findings[0]!.evidence = ["E404"];
      return {
        output: JSON.stringify({ A: a, B: a }),
        tokens: { input: 15, output: 3 },
        usageStatus: "final",
      };
    },
  };
  const opts = f.options(executor);
  const preview = await judgeSaved(opts);
  await assert.rejects(
    judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 }),
    /invalid judge evidence/,
  );
  assert.equal(calls, 1);
  const stopped = JSON.parse(readFileSync(join(f.output, "review.json"), "utf8"));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.invocationCosts.judge.metrics.input.knownTotal, 15);
  assert.equal(stopped.pairs.length, 0);
  assert.equal(existsSync(join(f.output, "call-1.json")), true);
  assert.equal(existsSync(join(f.output, "call-2.json")), false);
});

test("a stable total score cannot hide changed attribution", async (t) => {
  const f = await fixture(t);
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "judge" }),
    run: async (_prompt, cwd) => {
      const a = answer(readFileSync(join(cwd, "answerA.md"), "utf8").trim());
      a.findings[0]!.origin = "introduced";
      return {
        output: JSON.stringify({
          A: a,
          B: answer(readFileSync(join(cwd, "answerB.md"), "utf8").trim()),
        }),
      };
    },
  };
  const opts = f.options(executor);
  const preview = await judgeSaved(opts);
  await judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 });
  const report = JSON.parse(readFileSync(join(f.output, "review.json"), "utf8"));
  assert.equal(report.pairs[0].consistent, false);
  assert.equal(report.pairs[0].reviewRequired, true);
});

test("a judge may not quote a different answer or introduce an unsupported quote", async (t) => {
  const f = await fixture(t);
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "judge" }),
    run: async () => ({ output: JSON.stringify({ A: answer("invented"), B: answer("invented") }) }),
  };
  const opts = f.options(executor);
  const preview = await judgeSaved(opts);
  await assert.rejects(
    judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 }),
    /quote missing/,
  );
});

test("citation checks use only selected lines and distinguish a wrong quote from missing context", async (t) => {
  const outputs = ["independent fact", "unrelated assertion"].map((quote) =>
    JSON.stringify({
      reason: "Inspect",
      evidence: [
        { path: "case.txt", line: 2, quote },
        { path: "case.txt", line: 3, quote: "private tail" },
      ],
    }),
  );
  const f = await fixture(t, outputs);
  const result = f.cli(["--dry-run", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).plan.pairs[0].citations, {
    matched: 1,
    mismatch: 1,
    unknown: 2,
  });
});

test("decoded JSON quotes remain verifiable, and unknown attribution still needs review even when orders agree", async (t) => {
  const quote = 'input "x"\nthen "y"';
  const f = await fixture(
    t,
    ["one", "two"].map((side) => JSON.stringify({ reason: quote, side })),
  );
  const response = answer(quote);
  response.findings[0]!.origin = "unknown";
  const executor: Executor = {
    describe: () => ({ kind: "mock", model: "judge" }),
    run: async () => ({ output: JSON.stringify({ A: response, B: response }) }),
  };
  const opts = f.options(executor);
  const preview = await judgeSaved(opts);
  const result = await judgeSaved({ ...opts, dryRun: false, planSha: preview.plan.sha256 });
  assert.equal(result.pairs[0]!.consistent, true);
  assert.equal(result.pairs[0]!.reviewRequired, true);
});

async function reviewed(
  t: TestContext,
  outputs: string[],
  assess: (output: string, order: number) => ReturnType<typeof answer>,
) {
  const f = await fixture(t, outputs);
  let count = 0;
  const opts = f.options({
    describe: () => ({ kind: "mock", model: "offline" }),
    run: async (_, cwd) => {
      count++;
      const side = (label: string) =>
        assess(readFileSync(join(cwd, "answer" + label + ".md"), "utf8").trim(), count);
      return { output: JSON.stringify({ A: side("A"), B: side("B") }) };
    },
  });
  const { plan } = await judgeSaved(opts);
  await judgeSaved({ ...opts, dryRun: false, planSha: plan.sha256 });
  const inspect = (...extra: string[]) =>
    spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), "report", "judge", f.run, f.rubric, f.output, ...extra],
      {
        cwd: f.root,
        encoding: "utf8",
        env: { ...process.env, HOME: f.root, USERPROFILE: f.root, PATH: f.root },
      },
    );
  const report = () => {
    const result = inspect("--json");
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.doesNotMatch(result.stdout, /PRIVATE_SKILL|private tail|private answer|Matches fixture/);
    return JSON.parse(result.stdout);
  };
  return { ...f, inspect, report };
}

test("report judge shows disputed grader regressions offline without changing adoption", async (t) => {
  const f = await reviewed(t, ["skillfit-ok", "private answer"], answer);
  const before = await readEvaluationReport(f.run);
  const result = f.report();
  assert.equal(result.kind, "skillfit.judge-disagreements");
  assert.equal(result.advisoryOnly, true);
  assert.equal(result.savedDecision, "reject");
  assert.equal(result.summary.disagreements, 1);
  const pair = result.pairs[0];
  assert.equal(pair.impact, "regression-disputed");
  assert.deepEqual(pair.regressedChecks, ["exact-answer"]);
  assert.equal(pair.baseline.agreement, "agree");
  assert.equal(pair.treatment.agreement, "disagree");
  assert.equal(pair.treatment.grader, false);
  assert.equal(pair.treatment.judge, true);
  assert.deepEqual(pair.receipts, ["call-1.json", "call-2.json"]);
  const text = f.inspect();
  assert.match(text.stdout, /Saved adoption: reject.*unchanged/i);
  assert.match(text.stdout, /example-task.*regression-disputed/);
  assert.match(text.stdout, /exact-answer/);
  assert.doesNotMatch(text.stdout, /private answer|Matches fixture/);
  assert.deepEqual(await readEvaluationReport(f.run), before);
});

test("report judge separates changed evidence from a changed decision and withholds the pair direction", async (t) => {
  const f = await reviewed(t, ["left answer", "right answer"], (output, order) => {
    const a = answer(order === 1 ? output : output.split(" ")[0]!);
    if (output.startsWith("right") && order === 2) a.decision = "overblock";
    return a;
  });
  const result = f.report();
  const p = result.pairs[0];
  assert.equal(p.impact, "unresolved");
  assert.equal(p.baseline.orderDifference, "evidence-only");
  assert.equal(p.baseline.agreement, "disagree");
  assert.equal(p.treatment.orderDifference, "conclusion");
  assert.equal(p.treatment.agreement, "unresolved");
  assert.equal(p.treatment.judge, null);
  assert.deepEqual(p.treatment.decisions, ["supported", "overblock"]);
  assert.equal(result.summary.treatment.assessed, 0);
  assert.equal(result.summary.disagreements, 1);
  assert.equal(result.summary.unresolved, 1);
  assert.equal(result.summary.orderChanges.conclusion, 1);
  assert.equal(result.summary.orderChanges.evidenceOnly, 1);
  assert.equal(p.reviewRequired, true);
  assert.match(f.inspect().stdout, /supported.*overblock/);
});

test("report judge keeps assessment changes and unresolved claims visible without inventing a pass or a regression", async (t) => {
  const f = await reviewed(t, ["skillfit-ok", "right answer"], (output, order) => {
    const a = answer(output);
    if (output === "skillfit-ok") {
      if (order === 2) {
        a.grounded = false;
        a.findings[0]!.origin = "introduced";
      }
    } else {
      a.target = "unknown";
      a.decision = "disputed";
    }
    return a;
  });
  const p = f.report().pairs[0];
  assert.equal(p.impact, "unresolved");
  assert.equal(p.graderRegression, true);
  assert.equal(p.baseline.orderDifference, "assessment");
  assert.deepEqual(p.baseline.changedChecks, ["grounded"]);
  assert.equal(p.baseline.findingsChanged, true);
  assert.equal(p.treatment.orderDifference, "none");
  assert.equal(p.treatment.judge, null);
  assert.match(f.inspect().stdout, /grounded.*findings/);
});

test("report judge surfaces a hidden regression even if both answers failed the grader", async (t) => {
  const f = await reviewed(t, ["left answer", "right answer"], (output) => {
    const a = answer(output);
    if (output.startsWith("right")) {
      a.decision = "overblock";
      a.target = "partial";
    }
    return a;
  });
  const p = f.report().pairs[0];
  assert.equal(p.impact, "judge-regression");
  assert.equal(p.graderRegression, false);
  assert.equal(p.judgeChange, "regressed");
  assert.equal(p.graderChange, "tied");
  assert.equal(p.baseline.agreement, "disagree");
  assert.equal(p.treatment.agreement, "agree");
  assert.match(f.inspect().stdout, /Judge regressions.*example-task/);
});

test("report judge preserves direction when both answers are reclassified and distinguishes a justified block from meeting the target", async (t) => {
  const f = await reviewed(t, ["left answer", "right answer"], (output, order) => {
    const a = answer(output);
    if (order === 2) a.findings[0]!.why = "A different explanation.";
    return a;
  });
  const r = f.report();
  assert.equal(r.pairs[0].reviewRequired, false);
  assert.equal(r.summary.orderChanges.evidenceOnly, 2);
  assert.equal(r.summary.directionChanges, 0);
  assert.equal(r.pairs[0].impact, "unchanged");
  assert.equal(r.summary.disagreements, 2);
  assert.match(f.inspect().stdout, /direction changes: 0\/1/i);
  const blocked = await reviewed(t, ["one", "two"], (output) => {
    const a = answer(output);
    if (output === "one") a.target = "missed";
    return a;
  });
  const p = blocked.report().pairs[0];
  assert.equal(p.impact, "judge-gain");
  assert.equal(p.baseline.judge, false);
  assert.deepEqual(p.baseline.decisions, ["supported", "supported"]);
});

test("report judge rejects changed claim attribution even with the same counts and unchanged overall decision", async (t) => {
  const f = await reviewed(t, ["left answer", "right answer"], (output, order) => {
    const a = answer(output.split(" ")[0]!);
    const main = a.findings[0]!;
    const second = { ...main, quote: "answer", origin: "introduced" };
    if (order === 2) [main.origin, second.origin] = [second.origin, main.origin];
    a.findings.push(second);
    return a;
  });
  const r = f.report();
  assert.equal(r.summary.orderChanges.evidenceOnly, 0);
  assert.equal(r.summary.orderChanges.assessment, 2);
  assert.equal(r.pairs[0].baseline.findingsChanged, true);
});

test("report judge rejects partial, mismatched or edited inputs and never prints the underlying judge content", async (t) => {
  const f = await reviewed(t, ["left response", "private answer"], answer);
  const fail = (pattern: RegExp, ...args: string[]) => {
    const result = f.inspect("--json", ...args);
    assert.equal(result.status, 2);
    assert.match(JSON.parse(result.stdout).error, pattern);
    assert.doesNotMatch(result.stdout + result.stderr, /private answer|Matches fixture/);
  };
  fail(/Usage/, "--yes");
  const call = join(f.output, "call-2.json");
  const receipt = readFileSync(call, "utf8");
  const summary = join(f.output, "review.json");
  const report = readFileSync(summary, "utf8");
  const edited = JSON.parse(report);
  edited.pairs[0].orders[0].baseline.target = "missed";
  writeFileSync(summary, JSON.stringify(edited));
  fail(/review.json contradicts/);
  writeFileSync(summary, JSON.stringify({ ...edited, status: "stopped" }));
  fail(/completed judge/i);
  writeFileSync(summary, report);
  rmSync(call);
  fail(/call-2.json/);
  writeFileSync(call, readFileSync(join(f.output, "call-1.json")));
  fail(/call-2.json/);
  writeFileSync(call, JSON.stringify({ ...JSON.parse(receipt), output: "private answer" }));
  fail(/call-2.json/);
  writeFileSync(call, receipt);
  writeFileSync(f.rubric, JSON.stringify(f.spec) + "\n");
  fail(/rubric/);
  writeFileSync(f.rubric, JSON.stringify(f.spec));
  writeFileSync(join(f.run, f.task.id, "treatment/trial-1/_output.md"), "edited");
  fail(/Unverified source/);
});
