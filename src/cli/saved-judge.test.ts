import { createHash } from "node:crypto";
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
    trials: outputs.length / 2,
    maxCalls: outputs.length,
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

function tierCli(f: Awaited<ReturnType<typeof fixture>>, ...args: string[]) {
  return spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], {
    cwd: f.root,
    encoding: "utf8",
    env: { ...process.env, HOME: f.root, USERPROFILE: f.root, PATH: f.root },
  });
}

test("tiered judge defaults to Grok, budgets only two anonymous orders and never starts a second judge implicitly", async (t) => {
  const f = await fixture(t);
  const calls = fakeCursor(f.root);
  const args = [
    "judge",
    f.run,
    f.rubric,
    "--runs-root",
    f.root,
    "--run-group",
    "opinions",
    "--max-calls",
    "2",
    "--json",
  ];
  const preview = tierCli(f, ...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const { plan } = JSON.parse(preview.stdout);
  assert.equal(plan.plannedCalls, 2);
  assert.equal(plan.executor.modelIntent.requested, "grok-4.7-medium");
  assert.equal(plan.tier.stage, "first");
  assert.equal(existsSync(f.output), false);
  const live = tierCli(f, ...args, "--plan-sha", plan.sha256);
  assert.equal(live.status, 0, live.stdout + live.stderr);
  assert.deepEqual(
    calls().map((c) => c.args.at(-1)),
    ["grok-4.7-medium", "grok-4.7-medium"],
  );
  assert.deepEqual(calls()[0].pair, calls()[1].pair.reverse());
});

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

function fakeCursor(root: string, customize = "") {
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
    const judge = quote => args.at(-1) === "structured-test"
      ? {...answer(quote),evidenceQuality:quote==="skillfit-ok"?"complete":"partial",limitation:"none"}
      : answer(quote);
    const response = { A:judge(pair[0]), B:judge(pair[1]) };
    ${customize}
    console.log(JSON.stringify(response));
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

test("citation audit counts each finding reference, locates wrong lines and keeps short matches distinct", async (t) => {
  const fact = { path: "case.txt", line: 2, quote: "independent fact" };
  const f = await fixture(t, [
    JSON.stringify({
      evidence: [fact],
      findings: [{ evidence: [fact, { ...fact, quote: "fact" }] }],
    }),
    JSON.stringify({
      findings: [
        {
          evidence: [
            { ...fact, line: 1 },
            { ...fact, quote: "missing claim" },
            { ...fact, path: "../private tail" },
            null,
          ],
        },
      ],
    }),
  ]);
  f.spec.tasks[0]!.evidence[0]!.start = 1;
  writeFileSync(f.rubric, JSON.stringify(f.spec));
  const result = f.cli(["--dry-run", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const pair = JSON.parse(result.stdout).plan.pairs[0];
  assert.deepEqual(pair.citations, { matched: 3, mismatch: 2, unknown: 2 });
  const { baseline, treatment } = pair.citationAudit;
  assert.deepEqual(
    baseline.map((c: { finding: number | null; reference: number; short: boolean }) => [
      c.finding,
      c.reference,
      c.short,
    ]),
    [
      [null, 1, false],
      [1, 1, false],
      [1, 2, true],
    ],
  );
  assert.deepEqual(
    treatment.map((c: { reason?: string }) => c.reason),
    ["wrong-line", "quote-not-found", "not-selected", "invalid"],
  );
  assert.deepEqual(treatment[0].alternateLines, [2]);
  assert.doesNotMatch(result.stdout, /private tail|independent fact|missing claim/);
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
  version = 1,
) {
  const f = await fixture(t, outputs);
  if (version !== 1) writeFileSync(f.rubric, JSON.stringify({ ...f.spec, schemaVersion: version }));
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
  assert.equal(result.explanation.review[0].priority, "decision");
  assert.equal(result.explanation.review[0].treatment.target, "met");
  assert.equal(result.explanation.review[0].treatment.decision, "split");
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

test("report judge locates nested mismatches and distinguishes a shared miss from justified blocking", async (t) => {
  const out = JSON.stringify({
    findings: [{ evidence: [{ path: "case.txt", line: 2, quote: "wrong quote" }] }],
  });
  const f = await reviewed(t, [out, out], () => ({ ...answer("wrong quote"), target: "missed" }));
  const result = f.report();
  assert.equal(result.citationSummary.findings, 2);
  assert.equal(result.citationSummary.mismatch, 2);
  assert.equal(result.citationSummary.matchedAtLeastEight, 0);
  assert.equal(result.pairs[0].reviewRequired, true);
  assert.equal(result.pairs[0].sharedMiss, true);
  const report = f.inspect().stdout;
  assert.match(report, /Shared target misses: example-task/);
  assert.match(report, /baseline.*finding 1.*ref 1.*case.txt:2.*quote-not-found/);
  assert.doesNotMatch(report, /wrong quote/);
});

async function blind(t: TestContext, outputs = ["private answer", "skillfit-ok"]) {
  const f = await fixture(t, outputs);
  return transcription(f);
}

function transcription(f: Awaited<ReturnType<typeof fixture>>) {
  const notes = join(f.root, "notes.md"),
    index = join(f.root, "index.json");
  writeFileSync(notes, "private note\n");
  const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const side = (arm: string) => ({
    answerSha256: hash(join(f.run, f.task.id, arm, "trial-1", "_output.md")),
    target: "met",
    decision: "supported",
    evidence: "complete",
    extras: ["other-defect"],
    risks: [] as string[],
  });
  const row = {
    taskId: f.task.id,
    trial: 1,
    noteLine: 1,
    baseline: side("baseline"),
    treatment: side("treatment"),
  };
  const data = {
    schemaVersion: 1,
    kind: "skillfit.blind-review",
    manifestSha256: hash(join(f.run, "manifest.json")),
    rubricSha256: hash(f.rubric),
    notesSha256: hash(notes),
    pairs: [row],
  };
  const inspect = (extra = ["--json"], input: unknown = data) => {
    writeFileSync(index, JSON.stringify(input));
    return spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), "report", "review", f.run, f.rubric, index, notes, ...extra],
      {
        cwd: f.root,
        encoding: "utf8",
        env: { ...process.env, HOME: f.root, USERPROFILE: f.root, PATH: f.root },
      },
    );
  };
  const report = (input: unknown = data) => {
    const result = inspect(["--json"], input);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.doesNotMatch(result.stdout, /private note|private answer|PRIVATE_SKILL/);
    return JSON.parse(result.stdout);
  };
  return { ...f, notes, row, data, inspect, report };
}

test("blind review separates evidence gains, missing risks, lost defects and unresolved judgments", async (t) => {
  const f = await blind(t);
  const before = await readEvaluationReport(f.run);
  f.row.baseline.evidence = "partial";
  f.row.baseline.risks = ["conditional"];
  const result = f.report();
  assert.equal(result.advisoryOnly, true);
  assert.equal(result.kind, "skillfit.review-disagreements");
  assert.equal(result.explanation.review[0].priority, "risk");
  assert.equal(result.pairs[0].graderChange, "improved");
  assert.equal(result.pairs[0].impact, "evidence-only");
  assert.match(f.inspect([]).stdout, /Material gains: none/);
  assert.deepEqual(result.pairs[0].lostRisks, ["conditional"]);
  assert.match(f.inspect([]).stdout, /conditional.*notes line 1/);
  f.row.baseline.evidence = "complete";
  assert.equal(f.report().pairs[0].impact, "gain-disputed");
  f.row.treatment.extras = [];
  assert.equal(f.report().pairs[0].impact, "regression");
  assert.equal(f.report().explanation.review[0].priority, "decision");
  f.row.treatment.extras = ["other-defect"];
  f.row.treatment.decision = "unknown";
  assert.equal(f.report().pairs[0].impact, "unresolved");
  f.row.treatment.decision = "supported";
  f.row.baseline.decision = "overblock";
  assert.equal(f.report().pairs[0].impact, "material-gain");
  f.row.baseline.decision = "supported";
  f.row.baseline.target = f.row.treatment.target = "missed";
  assert.equal(f.report().pairs[0].sharedMiss, true);
  assert.deepEqual(await readEvaluationReport(f.run), before);
});

test("blind review binds all answers and notes and separates optional offline grades from saved ones", async (t) => {
  const f = await blind(t);
  const revised = {
    ...f.data,
    comparisonBenchSha256: "a".repeat(64),
    pairs: [
      {
        ...f.row,
        baseline: { ...f.row.baseline, comparisonPass: true },
        treatment: { ...f.row.treatment, comparisonPass: true },
      },
    ],
  };
  const pair = f.report(revised).pairs[0];
  assert.equal(pair.graderChange, "tied");
  assert.equal(pair.savedChange, "improved");
  assert.equal(pair.baseline.savedPass, false);
  assert.equal(pair.baseline.grader, true);
  for (const input of [
    { ...f.data, pairs: [] },
    { ...f.data, comparisonBenchSha256: "a".repeat(64) },
    { ...f.data, pairs: [{ ...f.row, noteLine: 2 }] },
    { ...f.data, pairs: [{ ...f.row, treatment: f.row.baseline }] },
  ]) {
    assert.notEqual(f.inspect(["--json"], input).status, 0);
  }
  writeFileSync(f.notes, "other private note");
  const bad = f.inspect();
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /notes/i);
  assert.doesNotMatch(bad.stdout, /private note/);
});

test("blind review shows citation changes and local uncertainty separately from target hits", async (t) => {
  const f = await blind(
    t,
    ["wrong quote", "independent fact"].map((quote) =>
      JSON.stringify({ evidence: [{ path: "case.txt", line: 2, quote }] }),
    ),
  );
  const input = {
    ...f.data,
    pairs: [{ ...f.row, baseline: { ...f.row.baseline, limitation: "local" } }],
  };
  const p = f.report(input).pairs[0];
  assert.equal(p.citationChange, "improved");
  assert.equal(p.targetChange, "tied");
  assert.equal(p.decisionChange, "tied");
  assert.match(f.inspect([], input).stdout, /citations improved/);
  assert.match(f.inspect([], input).stdout, /saved checks failed: exact-answer/);
  assert.match(f.inspect([], input).stdout, /baseline.*local limitation/);
  f.row.treatment.decision = "overblock";
  assert.equal(f.report().pairs[0].impact, "regression");
});

test("report judge rechecks finding quotes in summary-only legacy records without rewriting review flags", async (t) => {
  const out = JSON.stringify({
    findings: [{ evidence: [{ path: "case.txt", line: 2, quote: "wrong quote" }] }],
  });
  const f = await reviewed(t, [out, out], () => answer("wrong quote"));
  // Both arms are identical. Restore the old prompt, plan digest and corresponding order.
  const load = (name: string) => JSON.parse(readFileSync(join(f.output, name), "utf8"));
  const save = (name: string, obj: unknown) =>
    writeFileSync(join(f.output, name), JSON.stringify(obj));
  const plan = load("plan.json"),
    review = load("review.json");
  delete plan.sha256;
  delete plan.pairs[0].citationAudit;
  plan.pairs[0].citations.mismatch = 0;
  const calls = [load("call-1.json"), load("call-2.json")];
  for (const c of calls) c.prompt = c.prompt.replace(/^([AB]): \{.*$/gm, "$1: []");
  const nonce = calls[0].prompt.match(/<<<END ANSWER B ([0-9a-f]{16})>>>/)[1];
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  plan.pairs[0].inputSha256 = sha(calls[0].prompt.replaceAll(nonce, "preview"));
  plan.sha256 = sha(JSON.stringify(plan));
  const seed = plan.sha256 + ":" + f.task.id + ":1";
  const first = parseInt(sha(seed).slice(0, 2), 16) % 2 === 0 ? "baseline" : "treatment";
  const second = first === "baseline" ? "treatment" : "baseline";
  calls.forEach((c, i) =>
    save("call-" + (i + 1) + ".json", {
      ...c,
      seed,
      promptSha256: sha(c.prompt),
      firstCondition: i === 0 ? first : second,
    }),
  );
  save("plan.json", plan);
  review.plan = plan;
  review.pairs[0].reviewRequired = false;
  save("review.json", review);
  const result = f.report();
  assert.equal(result.pairs[0].savedCitationScope, "summary");
  assert.equal(result.pairs[0].reviewRequired, false);
  assert.equal(result.citationSummary.mismatch, 2);
  assert.match(f.inspect().stdout, /summary-only/i);
});

function structuredAnswer(quote: string) {
  const base = answer(quote);
  const extra = (id: string, kind: string) => ({
    ...base.findings[0]!,
    role: "extra",
    id,
    kind,
    origin: "introduced",
  });
  return {
    ...base,
    evidenceQuality: "complete",
    limitation: "none",
    findings: [...base.findings, extra("key-overwrite", "defect")],
    extra,
  };
}

test("report judge aligns repeated rounds with verified answers and separate supplied grades", async (t) => {
  async function round(i: number) {
    const f = await reviewed(
      t,
      ["private answer " + i, "skillfit-ok"],
      (output, order) => {
        const { extra, ...a } = structuredAnswer(output);
        if (output !== "skillfit-ok") {
          a.limitation = order === 1 ? "local" : "none";
          a.findings.push(extra("compression", "risk"));
        }
        return a;
      },
      2,
    );
    const note = transcription(f);
    note.row.baseline.risks = ["compression"];
    note.row.baseline.extras = note.row.treatment.extras = ["key-overwrite"];
    const report = note.report();
    const supplied = {
      ...note.data,
      comparisonBenchSha256: report.savedBenchSha256,
      pairs: [
        {
          ...note.row,
          baseline: { ...note.row.baseline, comparisonPass: true },
          treatment: { ...note.row.treatment, comparisonPass: true },
        },
      ],
    };
    const entry = {
      run: f.run,
      rubric: f.rubric,
      judge: f.output,
      review: { rubric: f.rubric, index: join(f.root, "index.json"), notes: note.notes },
    };
    return { f, entry, note, supplied };
  }
  const first = await round(1),
    second = await round(2);
  first.note.report(first.supplied);
  const path = join(first.f.root, "rounds.json");
  function inspect(rounds: unknown[], json = true) {
    writeFileSync(
      path,
      JSON.stringify({
        schemaVersion: 1,
        rounds,
        checks: { extras: { "example-task": ["key-overwrite"] } },
      }),
    );
    return spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), "report", "judge", "--rounds", path, ...(json ? ["--json"] : [])],
      { encoding: "utf8", cwd: first.f.root, env: { ...process.env, PATH: first.f.root } },
    );
  }
  const rounds = [first.entry, second.entry];
  const result = inspect(rounds);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const r = JSON.parse(result.stdout);
  assert.equal(r.explanation.baseline.passes, 1);
  assert.equal(r.explanation.treatment.passes, 2);
  assert.equal(r.explanation.gains.length, 1);
  assert.equal(r.explanation.tasks, 1);
  assert.equal(r.explanation.review.length, 2);
  assert.equal(r.explanation.review[0].priority, "risk");
  assert.deepEqual(r.explanation.review[0].lostRisks, ["compression"]);
  assert.equal(r.rounds[0].saved.baseline, 0);
  assert.equal(r.rounds[0].supplied, true);
  assert.doesNotMatch(result.stdout, /private note|private answer|Matches fixture|PRIVATE_SKILL/);
  const text = inspect(rounds, false).stdout;
  assert.match(text, /1\/2 → 2\/2/);
  assert.match(text, /0 of 1 grader gains improved target detection or decision support/);
  assert.match(text, /full comparisons unresolved: 2\/2/i);
  assert.match(text, /supplied regrade/i);
  assert.match(text, /compression/);
  assert.equal(text.match(/Does this conditional risk matter/g)?.length, 1);
  assert.match(text, /Additional defects identified.*2\/2 → 2\/2/);
  assert.match(text, /R2.*call-2.json.*notes line 1/);
  assert.deepEqual(r.checks.extras.baseline, { count: 2, total: 2, unknown: 0 });
  assert.equal(r.explanation.changedActions, 0);
  assert.equal(r.explanation.knownActions, 0);
  assert.match(text, /actions.*unknown/i);
  second.note.row.baseline.extras = ["key-overwrite", "additional-loss"];
  second.note.report();
  const conflict = JSON.parse(inspect(rounds).stdout).explanation.review[0];
  assert.equal(conflict.round, 2);
  assert.equal(conflict.priority, "decision");
  assert.deepEqual(conflict.disputedDefects, ["additional-loss"]);
  assert.match(inspect(rounds, false).stdout, /additional-loss/);
  assert.match(inspect([first.entry, first.entry]).stdout, /duplicate/i);
  first.note.report({ ...first.supplied, comparisonBenchSha256: "a".repeat(64) });
  assert.match(inspect(rounds).stdout, /bench/i);
  assert.notEqual(inspect([{ ...first.entry, review: second.entry.review }]).status, 0);
});

test("structured judge compares both anonymous orders directly with grades and flags lost conditional risks", async (t) => {
  const f = await reviewed(
    t,
    ["private answer", "skillfit-ok"],
    (output) => {
      const { extra, ...a } = structuredAnswer(output);
      if (output === "private answer") {
        a.limitation = "local";
        a.findings.push(extra("compression", "risk"));
      }
      return a;
    },
    2,
  );
  const before = await readEvaluationReport(f.run);
  const result = f.report();
  assert.equal(result.savedDecision, before.acceptance.decision);
  const p = result.pairs[0];
  assert.equal(p.graderChange, "improved");
  assert.equal(p.structured.impact, "gain-disputed");
  assert.deepEqual(p.structured.comparison.lostRisks, ["compression"]);
  assert.deepEqual(p.structured.comparison.lostExtras, []);
  assert.deepEqual(
    p.structured.baseline.map((n: { limitation: string }) => n.limitation),
    ["local", "local"],
  );
  assert.deepEqual(p.structured.treatment[0].extras, ["key-overwrite"]);
  assert.equal(result.explanation.advice, "keep-current");
  assert.equal(result.explanation.gains[0].coreChange, "tied");
  assert.deepEqual(result.explanation.review[0].lostRisks, ["compression"]);
  const firstPage = f.inspect().stdout.split("Structured review")[0]!;
  assert.match(firstPage, /Keep current/);
  assert.match(firstPage, /example-task#1.*compression.*call-1.json/);
  assert.doesNotMatch(firstPage, /private answer|Matches fixture/);
  assert.match(f.inspect().stdout, /Conditional risks no longer mentioned: .*compression/);
  const plan = JSON.parse(readFileSync(join(f.output, "plan.json"), "utf8"));
  assert.equal(plan.pairs[0].assessment, "structured-v2");
  const calls = [1, 2].map((i) =>
    JSON.parse(readFileSync(join(f.output, "call-" + i + ".json"), "utf8")),
  );
  assert.notEqual(calls[0].firstCondition, calls[1].firstCondition);
  for (const c of calls) {
    assert.match(c.prompt, /evidenceQuality/);
    assert.match(c.prompt, /limitation/);
    assert.doesNotMatch(
      c.prompt,
      /baseline|treatment|PRIVATE_SKILL|exact-answer|compression|key-overwrite/,
    );
  }
  assert.deepEqual(await readEvaluationReport(f.run), before);
});

test("a disputed extra cannot look like a gain or a missing risk when only its status changed", async (t) => {
  const f = await reviewed(
    t,
    ["left", "right"],
    (output, order) => {
      const { extra, ...a } = structuredAnswer(output);
      const item = extra("cost", "risk");
      if (output === "right") item.status = "unknown";
      a.findings.push(item);
      if (output === "right" && order === 2) a.findings.push(extra("possible-loss", "defect"));
      return a;
    },
    2,
  );
  const r = f.report().explanation;
  assert.deepEqual(r.rows[0].lostRisks, []);
  assert.deepEqual(r.rows[0].newDefects, []);
  assert.equal(r.review[0].unstableDifference, true);
  assert.equal(r.review[0].priority, "decision");
  assert.match(f.inspect().stdout, /unsettled/i);
});

test("structured judge withholds gains when swapping order changes scope or causal evidence", async (t) => {
  const f = await reviewed(
    t,
    ["left", "right"],
    (output, order) => {
      const { extra, ...a } = structuredAnswer(output);
      if (output === "left") a.evidenceQuality = order === 1 ? "partial" : "complete";
      if (output === "right") a.limitation = order === 1 ? "local" : "task";
      return a;
    },
    2,
  );
  const p = f.report().pairs[0];
  assert.equal(p.structured.impact, "unresolved");
  assert.equal(p.structured.comparison, null);
  assert.equal(p.reviewRequired, true);
  assert.equal(p.baseline.orderDifference, "assessment");
  assert.deepEqual(p.baseline.changedChecks, ["evidenceQuality"]);
  assert.deepEqual(p.treatment.changedChecks, ["limitation"]);
  assert.match(f.inspect().stdout, /Unresolved: example-task/);
});

test("structured judge treats unknown reasoning as unresolved even when both orders repeat the same gain", async (t) => {
  const f = await reviewed(
    t,
    ["left", "right"],
    (output) => {
      const { extra, ...a } = structuredAnswer(output);
      if (output === "left") a.target = "missed";
      else a.evidenceQuality = "unknown";
      return a;
    },
    2,
  );
  const p = f.report().pairs[0];
  assert.equal(p.structured.impact, "unresolved");
  assert.equal(p.reviewRequired, true);
  assert.match(f.inspect().stdout, /Material gains: none/);
});

test("structured judge rejects duplicate causes, missing scope and invalid excerpts without another call", async (t) => {
  const f = await fixture(t, ["same", "same"]);
  writeFileSync(f.rubric, JSON.stringify({ ...f.spec, schemaVersion: 2 }));
  const { extra, ...valid } = structuredAnswer("same");
  const invalid = [
    [
      { ...valid, findings: [...valid.findings, extra("key-overwrite", "risk")] },
      /distinct judge finding IDs/,
    ],
    [{ ...valid, limitation: undefined }, /limitation/],
    [
      { ...valid, findings: [valid.findings[0], { ...extra("test", "defect"), evidence: ["E9"] }] },
      /invalid judge evidence/,
    ],
    [
      { ...valid, findings: [valid.findings[0], extra("bad path", "risk")] },
      /distinct judge finding IDs/,
    ],
    [{ ...valid, findings: [valid.findings[0], extra("test", "unknown")] }, /finding kind/],
    [answer("same"), /evidence quality/],
  ] as const;
  for (const [i, [bad, expected]] of invalid.entries()) {
    let calls = 0;
    const opts = {
      ...f.options({
        describe: () => ({ kind: "mock", model: "offline" }),
        run: async () => {
          calls++;
          return { output: JSON.stringify({ A: valid, B: bad }) };
        },
      }),
      runGroup: "bad-" + i,
    };
    const { plan } = await judgeSaved(opts);
    await assert.rejects(judgeSaved({ ...opts, dryRun: false, planSha: plan.sha256 }), expected);
    assert.equal(calls, 1);
    assert.equal(
      JSON.parse(readFileSync(join(f.root, opts.runGroup, "review.json"), "utf8")).status,
      "stopped",
    );
  }
});

test("structured judge reports confirmed discoveries even on a shared miss and withholds unstable IDs", async (t) => {
  const run = (stable: boolean) =>
    reviewed(
      t,
      ["left", "right"],
      (output, order) => {
        const { extra, ...a } = structuredAnswer(output);
        a.target = "missed";
        if (output === "right")
          a.findings.push(extra(stable || order === 1 ? "read-error" : "throw-path", "defect"));
        return a;
      },
      2,
    );
  const f = await run(true);
  const p = f.report().pairs[0];
  assert.equal(p.sharedMiss, true);
  assert.equal(p.structured.impact, "material-gain");
  assert.deepEqual(p.structured.comparison.gainedExtras, ["read-error"]);
  assert.match(f.inspect().stdout, /new defects: read-error/);
  const changed = (await run(false)).report().pairs[0];
  assert.equal(changed.structured.impact, "unresolved");
  assert.equal(changed.treatment.orderDifference, "assessment");
  assert.equal(changed.reviewRequired, true);
});

test("Cursor stand-in runs the structured rubric in opposite orders, offline replay rejects edited labels", async (t) => {
  const f = await fixture(t, ["private answer", "skillfit-ok"]);
  writeFileSync(f.rubric, JSON.stringify({ ...f.spec, schemaVersion: 2 }));
  const calls = fakeCursor(f.root);
  const cli = (extra: string[]) =>
    f.cli(["--judge-model", "structured-test", "--json", ...extra], "cursor");
  const preview = cli(["--dry-run"]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(existsSync(join(f.root, "calls")), false);
  const { plan } = JSON.parse(preview.stdout);
  assert.equal(plan.plannedCalls, 2);
  assert.equal(plan.maxCalls, 2);
  assert.equal(plan.agentCalls, 0);
  const run = cli(["--plan-sha", plan.sha256]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const events = calls();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].pair, events[1].pair.slice().reverse());
  for (const event of events) {
    assert.deepEqual(event.files, ["answerA.md", "answerB.md"]);
    assert.doesNotMatch(event.prompt, /baseline|treatment|PRIVATE_SKILL|exact-answer|review.json/);
    assert.match(event.prompt, /"evidenceQuality":"complete","limitation":"none"/);
  }
  const inspect = () =>
    spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), "report", "judge", f.run, f.rubric, f.output, "--json"],
      {
        cwd: f.root,
        env: { ...process.env, HOME: f.root, USERPROFILE: f.root, PATH: f.root },
        encoding: "utf8",
      },
    );
  const result = inspect();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const p = JSON.parse(result.stdout).pairs[0];
  assert.equal(p.structured.impact, "evidence-only");
  assert.equal(p.structured.comparison.evidenceChange, "improved");
  const summary = join(f.output, "review.json");
  const edited = JSON.parse(readFileSync(summary, "utf8"));
  edited.pairs[0].orders[0].baseline.limitation = "local";
  writeFileSync(summary, JSON.stringify(edited));
  const tampered = inspect();
  assert.equal(tampered.status, 2);
  assert.match(tampered.stdout, /contradicts judge receipts/);
  assert.equal(calls().length, 2);
});

async function firstTier(t: TestContext, customize: string) {
  const f = await fixture(t, ["one", "two", "three", "four"]);
  const calls = fakeCursor(f.root, customize);
  const base = ["judge", f.run, f.rubric, "--runs-root", f.root];
  const args = [...base, "--run-group", "opinions", "--max-calls", "4", "--json"];
  const { plan } = JSON.parse(tierCli(f, ...args, "--dry-run").stdout);
  const result = tierCli(f, ...args, "--plan-sha", plan.sha256);
  const report = (...extra: string[]) =>
    tierCli(f, "report", "judge", f.run, f.rubric, f.output, "--tiered", ...extra);
  return { ...f, base, report, calls, result, plan };
}

const flip = `
  for(const [k,o] of Object.entries(response)) {
    if (o.findings[0].quote === "four" && k==="A") o.decision="overblock";
    o.findings[0].why = k;
  }`;

test("tiered report only routes the flipped trial, keeps wording and shared grader differences visible and leaves the saved decision alone", async (t) => {
  const f = await firstTier(t, flip);
  assert.equal(f.result.status, 0, f.result.stdout);
  const run = f.report("--json");
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const r = JSON.parse(run.stdout);
  assert.equal(r.savedDecision, (await readEvaluationReport(f.run)).acceptance.decision);
  assert.equal(r.advisoryOnly, true);
  assert.deepEqual(
    r.pairs.map((p: { needsReview: boolean }) => p.needsReview),
    [false, true],
  );
  assert.deepEqual(r.pairs[0].first.graderDisagreements, ["baseline", "treatment"]);
  assert.ok(r.pairs[1].reasons.includes("order-split"));
  assert.equal(r.sonnetCalls, 2);
  assert.equal(r.savedSonnetCalls, 2);
  assert.equal(r.calls, 0);
  assert.doesNotMatch(run.stdout, /PRIVATE_SKILL|private tail|Matches fixture/);
  assert.match(f.report().stdout, /example-task.*2.*order-split/);
  assert.equal(f.calls().length, 4);
});

test("tiered Sonnet preview and execution select only disputed trials and bind the reviewed first pass", async (t) => {
  const f = await firstTier(t, flip);
  const args = [
    ...f.base,
    "--review-from",
    f.output,
    "--run-group",
    "second",
    "--max-calls",
    "2",
    "--json",
  ];
  const preview = tierCli(f, ...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const { plan } = JSON.parse(preview.stdout);
  assert.equal(plan.plannedCalls, 2);
  assert.deepEqual(
    plan.pairs.map((p: { trial: number }) => p.trial),
    [2],
  );
  assert.equal(plan.executor.modelIntent.requested, "claude-sonnet-5-6-high");
  assert.ok(plan.tier.selection[0].reasons.includes("order-split"));
  assert.equal(f.calls().length, 4);
  const small = tierCli(f, ...args.slice(0, -2), "1", "--json", "--dry-run");
  assert.match(small.stdout, /exceeding --max-calls/);
  const wrong = tierCli(f, ...args, "--plan-sha", f.plan.sha256);
  assert.match(wrong.stdout, /plan changed/);
  assert.equal(f.calls().length, 4);
  const live = tierCli(f, ...args, "--plan-sha", plan.sha256);
  assert.equal(live.status, 0, live.stdout + live.stderr);
  assert.deepEqual(
    f
      .calls()
      .slice(4)
      .map((c) => c.args.at(-1)),
    Array(2).fill("claude-sonnet-5-6-high"),
  );
  assert.deepEqual(f.calls().length, 6);
  assert.deepEqual(f.calls()[4].pair.sort(), ["four", "three"]);
  assert.deepEqual(f.calls()[4].pair, f.calls()[5].pair.reverse());
  const res = f.report("--second-judge", join(f.root, "second"), "--json");
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const r = JSON.parse(res.stdout);
  assert.equal(r.pairs[0].second, null);
  assert.equal(r.pairs[1].outcome, "manual");
  assert.equal(r.secondCallsRecorded, 2);
  const bad = f.report("--second-judge", f.output, "--json");
  assert.notEqual(bad.status, 0);
  assert.equal(f.calls().length, 6);
});

test("tiered review quarantines invalid quotations, does not replace a vote and still assesses later trials", async (t) => {
  const f = await firstTier(
    t,
    `
    if (pair[0]==="one") response.A.findings[0].quote="private invented quote";
  `,
  );
  assert.equal(f.calls().length, 4);
  const saved = JSON.parse(readFileSync(join(f.output, "review.json"), "utf8"));
  assert.equal(saved.status, "incomplete");
  assert.equal(saved.pairs.length, 1);
  const got = f.report("--json");
  assert.equal(got.status, 0, got.stdout + got.stderr);
  assert.doesNotMatch(got.stdout, /private invented quote/);
  const r = JSON.parse(got.stdout);
  assert.equal(r.firstValidCalls, 3);
  assert.equal(r.pairs[0].first.baseline, undefined);
  assert.deepEqual(r.pairs[0].reasons, ["invalid-quote"]);
  assert.equal(r.pairs[1].needsReview, false);
  assert.equal(r.sonnetCalls, 2);
  assert.notEqual(tierCli(f, "report", "judge", f.run, f.rubric, f.output).status, 0);
  const file = join(f.output, "call-1.json");
  const call = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...call, seed: "swapped" }));
  assert.notEqual(f.report("--json").status, 0);
});

test("tiered stopped batches accept only independently audited orders for an unstarted pair", async (t) => {
  const f = await firstTier(
    t,
    `
    if(fs.readFileSync(path.join(__dirname,"calls"),"utf8").trim().split("\\n").length===2)
      response.B.findings[0].quote="invented";
  `,
  );
  const file = join(f.output, "review.json");
  const result = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(result.status, "incomplete");
  const supplement = join(f.root, "supplement");
  mkdirSync(supplement);
  for (const i of [1, 2]) {
    const original = join(f.output, "call-" + (i + 2) + ".json");
    writeFileSync(join(supplement, "call-" + i + ".json"), readFileSync(original));
    rmSync(original);
  }
  writeFileSync(file, JSON.stringify({ ...result, calls: 2, pairs: [], status: "stopped" }));
  const partial = f.report("--json");
  assert.equal(partial.status, 0, partial.stdout + partial.stderr);
  const before = JSON.parse(partial.stdout);
  assert.deepEqual(before.pairs[1].reasons, ["missing-order"]);
  assert.equal(before.savedSonnetCalls, 0);
  const inspect = () => f.report("--supplement", supplement, "--json");
  const good = inspect();
  assert.equal(good.status, 0, good.stdout + good.stderr);
  const r = JSON.parse(good.stdout);
  assert.equal(r.firstStatus, "stopped");
  assert.equal(r.firstCallsRecorded, 4);
  assert.equal(r.firstValidCalls, 3);
  assert.deepEqual(r.pairs[0].reasons, ["invalid-quote"]);
  assert.deepEqual(r.pairs[1].reasons, []);
  assert.equal(r.savedSonnetCalls, 2);
  assert.notEqual(f.report("--supplement", f.output).status, 0);
  const overlap = join(f.output, "call-3.json");
  writeFileSync(overlap, readFileSync(join(supplement, "call-1.json")));
  assert.match(inspect().stdout, /receipt count/);
  rmSync(overlap);
  const path = join(supplement, "call-2.json");
  const old = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...old, output: "private invalid replacement" }));
  const rejected = inspect();
  assert.notEqual(rejected.status, 0);
  assert.doesNotMatch(rejected.stdout, /private invalid replacement/);
  assert.equal(f.calls().length, 4);
});

test("tiered routing catches uncertain blockers and masked target losses, then isolates remaining human checks", async (t) => {
  const f = await firstTier(
    t,
    `
    for(const side of Object.values(response)){
      if(side.findings[0].quote==="one"){
        side.findings[0].blocking=true;
        side.findings[0].status="unknown";
      }
      if(side.findings[0].quote==="three")side.decision="overblock";
      if(side.findings[0].quote==="four")side.target="missed";
    }
  `,
  );
  const r = JSON.parse(f.report("--json").stdout);
  assert.ok(r.pairs[0].reasons.includes("unsupported-blocker"));
  assert.ok(r.pairs[1].reasons.includes("mixed-outcome"));
  assert.equal(r.sonnetCalls, 4);
  assert.equal(r.savedSonnetCalls, 0);
  assert.match(f.report().stdout, /--review-from/);
  const saved = JSON.parse(f.result.stdout);
  assert.deepEqual(saved.routing.pairs, r.pairs);
});

test("tiered execution errors stop immediately, do not count absent orders as savings and cannot spend again", async (t) => {
  const f = await firstTier(t, "process.exit(9)");
  assert.notEqual(f.result.status, 0);
  assert.equal(f.calls().length, 1);
  const r = JSON.parse(f.report("--json").stdout);
  assert.equal(r.firstStatus, "stopped");
  assert.equal(r.savedSonnetCalls, 0);
  assert.equal(r.pairs[0].outcome, "manual");
  assert.equal(r.pairs[1].outcome, "manual");
  const p = tierCli(
    f,
    ...f.base,
    "--review-from",
    f.output,
    "--run-group",
    "second",
    "--max-calls",
    "4",
    "--dry-run",
    "--json",
  );
  assert.match(p.stdout, /Incomplete first pass/);
  assert.equal(f.calls().length, 1);
});

test("tiered screening escalates a blocker whose grounding flips but never spends on a stale first pass", async (t) => {
  const f = await firstTier(
    t,
    `
    for(const [key,a] of Object.entries(response)){
      a.findings[0].blocking=true;
      if(a.findings[0].quote==="one") a.grounded=key==="A";
    }
  `,
  );
  const screen = JSON.parse(f.report("--json").stdout);
  assert.deepEqual(screen.pairs[0].reasons, ["unstable-blocker"]);
  assert.equal(screen.sonnetCalls, 2);
  const args = [
    ...f.base,
    "--review-from",
    f.output,
    "--run-group",
    "second",
    "--max-calls",
    "2",
    "--json",
  ];
  const { plan } = JSON.parse(tierCli(f, ...args, "--dry-run").stdout);
  const path = join(f.output, "call-1.json");
  const receipt = JSON.parse(readFileSync(path, "utf8"));
  // Reformatting this valid JSON response preserves its parsed orders and scores.
  receipt.output += " ";
  writeFileSync(path, JSON.stringify(receipt));
  const attempt = tierCli(f, ...args, "--plan-sha", plan.sha256);
  assert.notEqual(attempt.status, 0);
  assert.match(attempt.stdout, /plan changed/);
  assert.equal(f.calls().length, 4);
  assert.equal(existsSync(join(f.root, "second")), false);
});
