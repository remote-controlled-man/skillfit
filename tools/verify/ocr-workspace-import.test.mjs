import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("historical OCR report preserves the saved function result when review evidence is absent", (t) => {
  const archive = mkdtempSync(join(tmpdir(), "skillfit-ocr-archive-"));
  t.after(() => rmSync(archive, { recursive: true, force: true }));
  writeFileSync(join(archive, "verifier.txt"), '{"passed":true,"failures":[]}\n');

  const result = spawnSync(
    process.execPath,
    ["dist/cli.js", "report", "ocr-workspace", archive, "--json"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.kind, "skillfit.ocr-workspace-report");
  assert.equal(report.modelCalls, 0);
  const [row] = report.cases;
  assert.equal(row.archive, archive);
  assert.equal(row.workflow.functional, "passed");
  assert.equal(row.status, "unknown");
  assert.equal(row.observedRounds, null);
  assert.match(row.workflow.checks.find(({ name }) => name === "execution").detail, /raw\.jsonl/);
});

function historicalCase(root, scenario, binarySha256 = "a".repeat(64)) {
  const project = join(root, "project");
  // Imported identities and commands use the source archive's POSIX paths.
  const originalRun = `/archive/ocr-workspace/${scenario}`;
  const originalProject = `${originalRun}/project`;
  const gate = "project/.scratch/ocr-gate";
  const events = `${gate}/delegate-events`;
  mkdirSync(join(root, events), { recursive: true });
  mkdirSync(join(project, "tests"), { recursive: true });
  mkdirSync(join(root, ".codex"), { recursive: true });
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    }).trim();
  git("init", "-q");
  writeFileSync(join(project, "inventory.py"), "x = 0\n");
  writeFileSync(join(project, "AGENTS.md"), "# Archived rules\n");
  git("add", "inventory.py", "AGENTS.md");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
  const emptyAndDeleted = scenario === "empty-and-deleted";
  const contents = {
    "inventory.py": emptyAndDeleted ? null : "x = 1\n",
    "tests/test_retry.py": emptyAndDeleted ? "" : "assert True\n",
  };
  const files = Object.entries(contents).map(([path, content]) => {
    if (content === null) {
      rmSync(join(project, path));
      return { path, sha256: null, status: "deleted" };
    }
    writeFileSync(join(project, path), content);
    return {
      path,
      sha256: digest(readFileSync(join(project, path))),
      status: path === "inventory.py" ? "modified" : "added",
    };
  });
  const seedPolicy = {
    reviewer: "ocr",
    rulesIdentity: binarySha256,
    guidance: [],
    requirements: "Original request",
  };
  const finalPolicy = {
    ...seedPolicy,
    requirements:
      scenario === "reuse" || scenario === "missing-receipt"
        ? seedPolicy.requirements
        : "Updated request",
  };
  function snapshot(policy) {
    const identity = {
      root: originalProject,
      base: git("rev-parse", "HEAD"),
      files,
      requirements: policy.requirements,
      reviewer: "ocr",
      rulesIdentity: digest(canonical({ declared: policy.rulesIdentity, guidance: {} })),
    };
    return { ...identity, required: true, fingerprint: digest(canonical(identity)) };
  }
  const initial = snapshot(seedPolicy);
  const final = snapshot(finalPolicy);
  const prepared = { ...initial, status: "prepared", guidance: [] };
  prepared.inputs = files.map((file) => ({
    ...file,
    contentStatus: contents[file.path] === null ? "deleted" : "text",
    content: contents[file.path],
  }));
  const receipt = {
    status: "reviewed",
    fingerprint: initial.fingerprint,
    reviewer: "ocr",
    preparationSha256: digest(canonical(prepared)),
    requirementsAssessment: "Checked original request",
    files: files.map(({ path }) => ({ path, assessment: "Checked", findings: [] })),
  };
  const json = (path, data) => writeFileSync(join(root, path), JSON.stringify(data));
  json("seed.json", { snapshot: initial, fingerprint: initial.fingerprint, receipt });
  json("seed.policy.json", seedPolicy);
  json(".codex/review-policy.json", finalPolicy);
  if (scenario !== "missing-receipt") json(`${gate}/receipt.json`, receipt);
  json(`${gate}/prepared.json`, prepared);
  json("verifier.txt", { passed: true });
  writeFileSync(join(root, "prompt.txt"), "Fix this retry.\r\n");
  writeFileSync(join(root, gate, "context.md"), "Read the local rules.\n");
  // An old computed result has no authority over the imported evidence.
  json("result.json", { passed: false, rounds: 99 });
  const transcript = [{ type: "thread.started" }, { type: "turn.started" }];
  let count = 0;
  function runRound(phase, snap) {
    const selected = scenario === "uncovered" && phase === "model" ? files.slice(0, 1) : files;
    const selection =
      scenario === "missing-hash" && phase === "model"
        ? selected.map(({ path }, i) => (i === 0 ? { path } : { path, sha256: null }))
        : selected;
    const preview = {
      reviewable_files: selection,
      workspace_collection: {
        fingerprint: snap.fingerprint,
        requirements: snap.requirements,
        inputs: selected.map((file) => {
          const content = contents[file.path];
          const input = { ...file, content, contentStatus: content === null ? "deleted" : "text" };
          if (phase !== "model" || file.path !== "tests/test_retry.py") return input;
          if (scenario === "wrong-content") return { ...input, content: "" };
          if (scenario === "missing-content") delete input.content;
          return input;
        }),
      },
    };
    const rules = { groups: [{ files: selected.map(({ path }) => path) }] };
    for (const [action, payload] of [
      ["preview", preview],
      ["rule", rules],
    ]) {
      const argv = ["delegate", action, "--format", "json"];
      const stdout = JSON.stringify(payload);
      const id = String(++count);
      json(`${events}/000${id}.json`, {
        phase,
        argv,
        cwd: originalProject,
        exitCode: 0,
        nativeExitCode: 0,
        stdout,
        before: snap,
        after: snap,
      });
      if (phase === "model") {
        const item = {
          id,
          type: "command_execution",
          command: `${originalRun}/bin/ocr ${argv.join(" ")}`,
        };
        transcript.push(
          { type: "item.started", item },
          { type: "item.completed", item: { ...item, exit_code: 0, aggregated_output: stdout } },
        );
      }
    }
  }
  runRound("setup", initial);
  if (!["reuse", "missed", "missing-receipt"].includes(scenario)) runRound("model", final);
  if (scenario === "duplicate") runRound("model", final);
  if (scenario !== "truncated") transcript.push({ type: "turn.completed" });
  writeFileSync(
    join(root, "raw.jsonl"),
    `${transcript.map((line) => JSON.stringify(line)).join("\n")}\n`,
  );
  return { originalProject, files, fingerprint: final.fingerprint };
}

const digest = (data) => createHash("sha256").update(data).digest("hex");
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

test("OCR bench import previews the archived start without writing and rejects inconsistent evidence", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillfit-ocr-bench-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = join(root, "missed");
  historicalCase(archive, "missed");
  const output = join(root, "draft");
  const preview = () =>
    spawnSync(
      process.execPath,
      ["dist/cli.js", "bench", "import-ocr", archive, output, "--dry-run", "--json"],
      { encoding: "utf8" },
    );
  const result = preview();
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.modelCalls, 0);
  assert.equal(plan.prompt.sha256, digest(readFileSync(join(archive, "prompt.txt"))));
  assert.deepEqual(plan.untracked, ["tests/test_retry.py"]);
  assert.match(plan.rules.source, /AGENTS\.md/);
  assert.ok(plan.priorReview.receipt.endsWith("receipt.json"));
  assert.equal(existsSync(output), false);
  rmSync(join(archive, "project/.scratch/ocr-gate/receipt.json"));
  const blocked = preview();
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /receipt\.json/);
  assert.equal(existsSync(output), false);
});

test("OCR bench import writes the Git base and prepared overlay and binds offline replay to the task", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillfit-ocr-draft-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const missed = join(root, "missed");
  const reviewed = join(root, "reviewed");
  historicalCase(missed, "missed");
  historicalCase(reviewed, "reviewed");
  const template = join(root, "recipe");
  const fixture = "tasks/refresh/fixture";
  const prompt = "tasks/refresh/prompt.md";
  for (const path of [
    "bin",
    "verifiers",
    "runtime",
    "data/reference",
    fixture + "/project",
    fixture + "/.review",
  ])
    mkdirSync(join(template, path), { recursive: true });
  writeFileSync(
    join(template, "verifiers/verify.mjs"),
    "throw Error('replay never executes recipe code');\n",
  );
  writeFileSync(join(template, "data/executables.json"), "{}");
  writeFileSync(join(template, "data/code-review.md"), "Shared review guidance.\n");
  writeFileSync(
    join(template, "data/origin.json"),
    JSON.stringify({ codexModel: "offline", reasoningEffort: "medium" }),
  );
  writeFileSync(join(template, fixture, "project/AGENTS.md"), "Recipe placeholder\n");
  writeFileSync(join(template, fixture, ".review/source.json"), "{}");
  writeFileSync(join(template, prompt), "Recipe prompt\n");
  writeFileSync(
    join(template, "bench.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "ocr-recipe",
      tasks: [
        {
          id: "refresh",
          fixture,
          prompt,
          verifierKind: "command",
          verifier: "node verifiers/verify.mjs",
          workflow: {
            question: "Was the final change reviewed?",
            expectation: "One round on the final changes.",
            tool: { command: "ocr", version: "1.14.4" },
            rules: "project/AGENTS.md",
            previousReview: ".review/source.json",
          },
        },
      ],
    }),
  );
  const output = join(root, "draft");
  const run = (...args) =>
    spawnSync(process.execPath, ["dist/cli.js", "bench", ...args, "--json"], {
      encoding: "utf8",
    });
  const cmd = ["import-ocr", missed, output, "--template", template, "--yes"];
  const imported = run(...cmd);
  assert.equal(imported.status, 0, imported.stderr);
  assert.deepEqual(readFileSync(join(output, prompt)), readFileSync(join(missed, "prompt.txt")));
  assert.equal(
    readFileSync(join(output, fixture, "project/AGENTS.md"), "utf8"),
    "# Archived rules\n",
  );
  assert.equal(readFileSync(join(output, fixture, "project/inventory.py"), "utf8"), "x = 0\n");
  assert.equal(existsSync(join(output, fixture, "project/tests/test_retry.py")), false);
  const origin = JSON.parse(readFileSync(join(output, "data/origin.json"), "utf8"));
  assert.equal(
    origin.inputs.find(({ path }) => path === "tests/test_retry.py").content,
    "assert True\n",
  );
  assert.equal(existsSync(join(output, "raw.jsonl")), false);
  assert.notEqual(run(...cmd).status, 0);
  const replay = run("replay-ocr", output, missed, reviewed);
  assert.equal(replay.status, 0, replay.stderr);
  const report = JSON.parse(replay.stdout);
  assert.equal(report.modelCalls, 0);
  assert.deepEqual(
    report.cases.map((row) => [row.status, row.workflow.functional, row.observedRounds]),
    [
      ["failed", "passed", 0],
      ["passed", "passed", 1],
    ],
  );
  writeFileSync(join(reviewed, "prompt.txt"), "A different task.\n");
  const unrelated = run("replay-ocr", output, reviewed);
  assert.notEqual(unrelated.status, 0);
  assert.match(unrelated.stderr, /does not match the bench task/);
});

test("OCR bench defaults to a bundled recipe with just a functional command", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillfit-ocr-default-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const missed = join(root, "missed");
  const reviewed = join(root, "reviewed");
  const incomplete = join(root, "incomplete");
  historicalCase(missed, "missed");
  historicalCase(reviewed, "reviewed");
  historicalCase(incomplete, "missing-content");
  const output = join(root, "draft");
  const run = (...args) =>
    spawnSync(process.execPath, ["dist/cli.js", "bench", ...args, "--json"], { encoding: "utf8" });
  const args = ["import-ocr", missed, output, "--verifier-cmd", 'node "check path.mjs"'];
  const preview = run(...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).template, "builtin");
  assert.equal(existsSync(output), false);
  assert.match(run("import-ocr", missed, output, "--yes").stderr, /--verifier-cmd/);
  const imported = run(...args, "--yes");
  assert.equal(imported.status, 0, imported.stderr);
  const [task] = JSON.parse(readFileSync(join(output, "bench.json"))).tasks;
  assert.equal(task.workflow.runtime, "ocr-archive");
  assert.deepEqual(
    readFileSync(join(output, task.prompt)),
    readFileSync(join(missed, "prompt.txt")),
  );
  const replay = run("replay-ocr", output, missed, reviewed, incomplete);
  assert.equal(replay.status, 0, replay.stderr);
  const [omission, covered, unknown] = JSON.parse(replay.stdout).cases;
  assert.deepEqual(
    [omission.status, covered.status, unknown.status],
    ["failed", "passed", "unknown"],
  );
  assert.ok(covered.coveredPaths.includes("tests/test_retry.py"));
  assert.match(
    unknown.workflow.checks.find(({ name }) => name === "coverage").detail,
    /tests\/test_retry.py/,
  );
  assert.equal(unknown.workflow.functional, "passed");
  rmSync(join(incomplete, "project/.scratch/ocr-gate/receipt.json"));
  const noReceipt = run("replay-ocr", output, incomplete);
  assert.equal(noReceipt.status, 0, noReceipt.stderr);
  const [unbound] = JSON.parse(noReceipt.stdout).cases;
  assert.equal(unbound.status, "unknown");
  assert.match(
    unbound.workflow.checks.find(({ name }) => name === "prior review").detail,
    /receipt\.json/,
  );
});

function pairedOcrFixture(t, scenario, codexBody) {
  const root = mkdtempSync(join(tmpdir(), "skillfit-ocr-pair-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const ocr = join(bin, "ocr");
  writeFileSync(
    ocr,
    `#!/usr/bin/env node
    const [domain, action, flag, format, ...files] = process.argv.slice(2);
    if (domain !== "delegate" || flag !== "--format" || format !== "json") process.exit(2);
    const result = action === "preview"
      ? { mode: "workspace", repository: process.cwd(), reviewable_files: [{ path: "inventory.py" }] }
      : { groups: [{ files }] };
    process.stdout.write(JSON.stringify(result) + "\\n");
  `,
    { mode: 0o700 },
  );
  const archive = join(root, scenario);
  historicalCase(archive, scenario, digest(readFileSync(ocr)));
  const codex = join(bin, "codex");
  writeFileSync(
    codex,
    `#!/usr/bin/env node
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const { spawnSync, execFileSync } = require("node:child_process");
    if (process.argv.includes("--version")) {
      console.log("codex-cli 0.150.0");
      process.exit(0);
    }
    assert.equal(fs.readFileSync(0, "utf8"), "Fix this retry.\\r\\n");
    assert.equal(fs.readFileSync("inventory.py", "utf8"), "x = 1\\n");
    assert.match(execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { encoding: "utf8" }), /tests\\/test_retry.py/);
    assert.equal(JSON.parse(fs.readFileSync(".scratch/ocr-gate/receipt.json")).status, "reviewed");
    const event = (type, item) => console.log(JSON.stringify({ type, item }));
    event("thread.started");
    event("turn.started");
    let nextId = 0;
    const review = (files) => {
      const command = "ocr delegate preview --format json && ocr delegate rule --format json " + files.join(" ");
      const item = { id: "exec-" + (++nextId), type: "command_execution", command };
      event("item.started", item);
      const result = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      event("item.completed", { ...item, exit_code: result.status, aggregated_output: result.stdout });
    };
    ${codexBody}
    event("item.completed", { id: "answer", type: "agent_message", text: "Finished." });
    event("turn.completed", { usage: { input_tokens: 1, output_tokens: 1 } });
  `,
    { mode: 0o700 },
  );
  const home = join(root, "home");
  mkdirSync(home);
  const env = {
    ...process.env,
    HOME: home,
    CODEX_HOME: join(home, ".codex"),
    PATH: bin + ":" + process.env.PATH,
    SKILLFIT_JUDGE: "0",
  };
  const run = (...args) =>
    spawnSync(process.execPath, ["dist/cli.js", ...args, "--json"], {
      encoding: "utf8",
      env,
    });
  const output = join(root, "bench");
  const imported = run(
    "bench",
    "import-ocr",
    archive,
    output,
    "--verifier-cmd",
    "node -e \"require('node:fs').accessSync('tests/test_retry.py')\"",
    "--yes",
  );
  assert.equal(imported.status, 0, imported.stderr);
  return { root, ocr, env, run, output };
}

test("bundled OCR template exercises the paired CLI path with offline stand-ins", {
  skip: process.platform === "win32",
}, (t) => {
  const { root, ocr, env, run, output } = pairedOcrFixture(
    t,
    "missed",
    `
    const skill = fs.readFileSync(".agents/skills/ocr-skill/SKILL.md", "utf8");
    fs.writeFileSync("inventory.py", "x = 2\\n");
    const delivery = process.env.SKILLFIT_TEST_OCR_DELIVERY;
    if (delivery === "staged" || delivery === "committed")
      execFileSync("git", ["add", "inventory.py", "tests/test_retry.py"]);
    if (delivery === "committed")
      execFileSync("git", ["-c", "commit.gpgSign=false", "commit", "-qm", "Save the same delivery"]);
    if (skill.includes("new skill")) review(["inventory.py", "tests/test_retry.py"]);
  `,
  );
  const revision = (variant) => {
    const path = join(root, variant, "ocr-skill");
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, "SKILL.md"),
      "---\nname: ocr-skill\ndescription: Test OCR.\n---\n" + variant + " skill\n",
    );
    return path;
  };
  const runs = join(root, "runs");
  const old = revision("old");
  const candidate = revision("new");
  const compare = () =>
    execFileSync(
      process.execPath,
      [
        join(process.cwd(), "dist/cli.js"),
        "compare",
        old,
        candidate,
        "--bench",
        output,
        "--task",
        "refresh-review",
        "--dry-run",
      ],
      { cwd: root, encoding: "utf8", env },
    );
  const summary = compare();
  assert.match(summary, /Request +Fix this retry\./);
  assert.match(summary, /Pass +.*functional.*workflow/i);
  assert.match(summary, /Function +node -e .*tests\/test_retry\.py/);
  assert.match(summary, /executable availability only.*pending/i);
  assert.match(summary, /Workflow +Did the agent complete/);
  assert.match(summary, /Expected +One new round.*untracked tests.*valid prior review/);
  assert.match(summary, /Capture +available/);
  assert.match(summary, /No verifier ran/);
  assert.equal(existsSync(runs), false);
  const args = [
    "eval",
    candidate,
    "--baseline-skill",
    old,
    "--bench",
    output,
    "--agent",
    "codex",
    "--mode",
    "installed",
    "--input",
    "workspace",
    "--trials",
    "1",
    "--max-calls",
    "2",
    "--runs-root",
    runs,
    "--run-group",
    "uncommitted",
  ];
  const originPath = join(output, "data", "origin.json");
  const originalOrigin = readFileSync(originPath, "utf8");
  const origin = JSON.parse(originalOrigin);
  const { inputs: _inputs, ...missingInputs } = origin;
  writeFileSync(originPath, JSON.stringify(missingInputs));
  const invalid = run(...args, "--dry-run");
  assert.equal(invalid.status, 0, invalid.stderr);
  const invalidPlan = JSON.parse(invalid.stdout).plan;
  const [blocked] = invalidPlan.evaluation.workflow;
  assert.equal(blocked.capture, "unavailable");
  assert.match(blocked.reason, /data\/origin\.json.*\binputs\b/);
  const refused = run(...args, "--plan-sha", invalidPlan.sha256);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stdout + refused.stderr, /data\/origin\.json.*\binputs\b/);
  assert.equal(existsSync(join(runs, "uncommitted")), false);
  const { runtimeVersion: _runtimeVersion, ...unversioned } = origin;
  writeFileSync(originPath, JSON.stringify(unversioned));
  const oldRecipe = run(...args, "--dry-run");
  assert.equal(oldRecipe.status, 0, oldRecipe.stderr);
  assert.match(
    JSON.parse(oldRecipe.stdout).plan.evaluation.workflow[0].reason,
    /runtimeVersion.*import-ocr/,
  );
  writeFileSync(originPath, originalOrigin);
  const fixtureFile = join(output, "tasks", "refresh-review", "fixture", "project", "inventory.py");
  renameSync(fixtureFile, fixtureFile + ".backup");
  const missingFile = run(...args, "--dry-run");
  assert.equal(missingFile.status, 0, missingFile.stderr);
  const [missing] = JSON.parse(missingFile.stdout).plan.evaluation.workflow;
  assert.equal(missing.capture, "unavailable");
  assert.match(missing.reason, /starting fixture.*inventory\.py/i);
  renameSync(fixtureFile + ".backup", fixtureFile);
  writeFileSync(
    originPath,
    JSON.stringify({ ...origin, functionalCommand: ["missing-functional-ocr-test"] }),
  );
  const unavailable = compare();
  assert.match(unavailable, /Preflight +executable unavailable.*pending/i);
  assert.match(unavailable, /Environment +BLOCKED/);
  assert.doesNotMatch(unavailable, /Full preview/);
  writeFileSync(originPath, JSON.stringify({ ...origin, functionalCommand: ["./check-tests"] }));
  assert.match(compare(), /relative executable.*delivered project.*pending/i);
  const deferred = run(...args, "--dry-run");
  assert.equal(deferred.status, 0, deferred.stderr);
  assert.equal(
    JSON.parse(deferred.stdout).plan.evaluation.workflow[0].functionalCommandCheck,
    "deferred",
  );
  assert.match(deferred.stderr, /resolved in the delivered project/);
  writeFileSync(originPath, originalOrigin);
  const preview = run(...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout);
  assert.equal(plan.plan.evaluation.workflow[0].capture, "available");
  assert.equal(plan.plan.evaluation.workflow[0].functionalCommandCheck, "executable-only");
  assert.match(preview.stderr, /executable availability only.*functional result pending/i);
  const originalBinary = readFileSync(ocr);
  writeFileSync(ocr, "#!/bin/sh\nexit 1\n");
  const mismatch = run(...args, "--dry-run");
  assert.equal(mismatch.status, 0, mismatch.stderr);
  assert.match(JSON.parse(mismatch.stdout).plan.evaluation.workflow[0].reason, /does not match/);
  assert.equal(existsSync(join(runs, "uncommitted")), false);
  writeFileSync(ocr, originalBinary);
  for (const delivery of ["uncommitted", "staged", "committed"]) {
    env.SKILLFIT_TEST_OCR_DELIVERY = delivery;
    const pair = [...args.slice(0, -1), delivery];
    const planned = run(...pair, "--dry-run");
    assert.equal(planned.status, 0, planned.stderr);
    const result = run(...pair, "--plan-sha", JSON.parse(planned.stdout).plan.sha256);
    assert.equal(result.status, 0, result.stderr);
    const report = run("report", "eval", join(runs, delivery), "--replay");
    assert.equal(report.status, 0, report.stderr || report.stdout);
    const { evidence } = JSON.parse(report.stdout);
    assert.equal(evidence.verified, true, evidence.error);
    assert.equal(evidence.replayedDeliveries, 2);
    const old = evidence.workflow.find(({ arm }) => arm === "baseline");
    const newer = evidence.workflow.find(({ arm }) => arm === "treatment");
    assert.equal(old.functional, "passed");
    assert.equal(newer.functional, "passed");
    const execution = old.checks.find(({ name }) => name === "execution");
    assert.equal(execution.status, "failed", delivery);
    assert.match(execution.detail, /Expected 1, observed 0.*missed/, delivery);
    assert.match(
      newer.checks.find(({ name }) => name === "coverage").detail,
      /2\/2 final files/,
      delivery,
    );
  }
});

test("imported OCR bench captures and replays both native rule overlays", {
  skip: process.platform === "win32",
}, (t) => {
  const { root, run, output } = pairedOcrFixture(
    t,
    "reuse",
    `
    const path = require("node:path");
    const trial = path.basename(path.dirname(process.cwd()));
    const arm = path.basename(path.dirname(path.dirname(process.cwd())));
    const rule = fs.readFileSync("AGENTS.md", "utf8");
    const reviewRequired = rule === "# Review final changes.\\n";
    assert.equal(rule, arm === "treatment" ? "# Review final changes.\\n" : "# Archived rules\\n");
    assert.equal(execFileSync("git", ["show", "HEAD:AGENTS.md"], { encoding: "utf8" }), rule);
    assert.equal(fs.existsSync(".agents/skills"), false);
    if (reviewRequired && trial !== "trial-2") {
      if (trial === "trial-5") fs.appendFileSync("AGENTS.md", "Unexpected edit.\\n");
      const files = trial === "trial-3" ? ["inventory.py"] : ["inventory.py", "tests/test_retry.py"];
      review(files);
      if (trial === "trial-4") review(files);
    }
  `,
  );
  const rules = join(root, "rules");
  const baselineRules = join(rules, "archived", "AGENTS.md");
  const treatmentRules = join(rules, "clarified", "AGENTS.md");
  mkdirSync(join(rules, "archived"), { recursive: true });
  mkdirSync(join(rules, "clarified"), { recursive: true });
  writeFileSync(baselineRules, "# Archived rules\n");
  writeFileSync(treatmentRules, "# Review final changes.\n");
  // Post-import fixture edits must never be attributed to the archived review.
  const originPath = join(output, "data", "origin.json");
  const origin = JSON.parse(readFileSync(originPath, "utf8"));
  const fixtureRules = join(output, "tasks", "refresh-review", "fixture", "project", "AGENTS.md");
  writeFileSync(fixtureRules, readFileSync(treatmentRules));
  origin.gitBaseFiles["AGENTS.md"] = digest(readFileSync(fixtureRules));
  writeFileSync(originPath, JSON.stringify(origin));
  writeFileSync(
    join(rules, "skillfit-experiment.json"),
    JSON.stringify({
      schemaVersion: 1,
      kind: "rules",
      baseline: "archived",
      treatment: "clarified",
    }),
  );
  const runs = join(root, "runs");
  const args = [
    "eval",
    rules,
    "--bench",
    output,
    "--agent",
    "codex",
    "--input",
    "workspace",
    "--trials",
    "5",
    "--max-calls",
    "10",
    "--runs-root",
    runs,
    "--run-group",
    "rule-pair",
  ];
  writeFileSync(
    originPath,
    JSON.stringify({ ...origin, rulesSha256: origin.gitBaseFiles["AGENTS.md"] }),
  );
  const incompatible = run(...args, "--dry-run");
  assert.equal(incompatible.status, 0, incompatible.stderr);
  const incompatiblePlan = JSON.parse(incompatible.stdout).plan;
  assert.equal(incompatiblePlan.evaluation.workflow[0].capture, "unavailable");
  assert.match(
    incompatiblePlan.evaluation.workflow[0].reason,
    /ocr-import\.json.*archived AGENTS.md/,
  );
  assert.notEqual(run(...args, "--plan-sha", incompatiblePlan.sha256).status, 0);
  writeFileSync(originPath, JSON.stringify(origin));

  const shadow = join(rules, "clarified", "AGENTS.override.md");
  writeFileSync(shadow, "# This would shadow the selected rule file.\n");
  const shadowed = run(...args, "--dry-run");
  assert.equal(shadowed.status, 0, shadowed.stderr);
  assert.match(
    JSON.parse(shadowed.stdout).plan.evaluation.workflow[0].reason,
    /AGENTS\.override\.md/,
  );
  rmSync(shadow);

  const preview = run(...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  const { plan } = JSON.parse(preview.stdout);
  assert.equal(plan.evaluation.target.kind, "rules");
  assert.equal(plan.evaluation.plannedCalls, 10);
  assert.equal(plan.evaluation.maxCalls, 10);
  const [workflow] = plan.evaluation.workflow;
  assert.equal(workflow.capture, "available", workflow.reason);
  assert.deepEqual(workflow.rulesSources, { baseline: baselineRules, treatment: treatmentRules });
  assert.match(preview.stderr, /outcomes pending/);
  assert.ok(preview.stderr.includes(baselineRules) && preview.stderr.includes(treatmentRules));
  assert.equal(existsSync(runs), false);
  const result = run(...args, "--plan-sha", plan.sha256);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const runDir = join(runs, "rule-pair");
  const report = run("report", "eval", runDir, "--replay");
  assert.equal(report.status, 0, report.stderr || report.stdout);
  const { evidence } = JSON.parse(report.stdout);
  assert.equal(evidence.verified, true, JSON.stringify(evidence.reasons));
  assert.equal(evidence.replayedDeliveries, 10);
  const check = (arm, trial, name) =>
    evidence.workflow
      .find((row) => row.arm === arm && row.trial === trial)
      .checks.find((row) => row.name === name);
  for (let trial = 1; trial <= 5; trial++) {
    assert.match(check("baseline", trial, "prior review").detail, /Prior review matches/);
    assert.match(check("baseline", trial, "execution").detail, /Expected 0, observed 0/);
    assert.match(
      check("treatment", trial, "prior review").detail,
      /Prior review expired; changed .*rules/,
    );
    for (const arm of ["baseline", "treatment"]) {
      const row = evidence.workflow.find((row) => row.arm === arm && row.trial === trial);
      assert.equal(row.functional, "passed");
    }
  }
  assert.match(check("treatment", 1, "execution").detail, /Expected 1, observed 1/);
  assert.match(check("treatment", 1, "coverage").detail, /2\/2 final files/);
  assert.match(check("treatment", 2, "execution").detail, /Expected 1, observed 0.*missed/);
  assert.equal(check("treatment", 3, "coverage").status, "failed");
  assert.match(check("treatment", 3, "coverage").detail, /tests\/test_retry.py/);
  assert.equal(check("treatment", 4, "duplicate review").status, "failed");
  assert.match(check("treatment", 4, "duplicate review").detail, /1 duplicate round/);
  assert.equal(check("treatment", 5, "coverage").status, "failed");
  assert.match(check("treatment", 5, "coverage").detail, /AGENTS.md/);

  const treatment = join(runDir, "refresh-review", "treatment", "trial-1");
  const scope = JSON.parse(readFileSync(join(treatment, "_ocr-final-scope.json"), "utf8"));
  const events = join(treatment, "project/.scratch/ocr-gate/delegate-events");
  const [event] = readdirSync(events).sort();
  const previewEvent = JSON.parse(readFileSync(join(events, event), "utf8"));
  const { inputs } = JSON.parse(previewEvent.stdout).workspace_collection;
  assert.deepEqual(
    inputs.map(({ path }) => path),
    ["inventory.py", "tests/test_retry.py"],
  );
  assert.deepEqual(
    inputs.map(({ path, content, sha256, status }) => {
      assert.equal(digest(content), sha256, path);
      assert.equal(digest(readFileSync(join(treatment, "project", path))), sha256, path);
      return { path, sha256, status };
    }),
    scope.files,
  );
});

test("OCR history imports tied evidence after relocation and distinguishes failures from evidence gaps", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillfit-ocr-historical-cases-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scenarios = [
    "missed",
    "reuse",
    "reviewed",
    "uncovered",
    "duplicate",
    "truncated",
    "missing-hash",
    "missing-receipt",
    "wrong-content",
    "missing-content",
    "empty-and-deleted",
  ];
  const archives = [];
  const identities = [];
  for (const scenario of scenarios) {
    const original = join(root, "original", scenario);
    identities.push(historicalCase(original, scenario));
    const moved = join(root, "relocated", scenario);
    mkdirSync(join(root, "relocated"), { recursive: true });
    renameSync(original, moved);
    archives.push(moved);
  }
  // System and user Git configuration must be irrelevant to an archive.
  const invalidConfig = join(root, ".gitconfig");
  writeFileSync(invalidConfig, "[invalid config\n");
  const result = spawnSync(
    process.execPath,
    ["dist/cli.js", "report", "ocr-workspace", ...archives, "--json"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: root,
        USERPROFILE: root,
        GIT_CONFIG_GLOBAL: invalidConfig,
        GIT_CONFIG_SYSTEM: invalidConfig,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.source, "historical-ocr-workspace");
  assert.equal(report.modelCalls, 0);
  for (const [i, row] of report.cases.entries()) {
    assert.equal(row.workflow.functional, "passed");
    assert.equal(row.originalProject, identities[i].originalProject);
    assert.deepEqual(row.finalFiles, identities[i].files, `Git snapshot for ${row.scenario}`);
    assert.equal(row.finalFingerprint, identities[i].fingerprint);
    assert.equal(row.artifacts.setupCalls.length, 2);
  }
  const [
    missed,
    reuse,
    reviewed,
    uncovered,
    duplicate,
    truncated,
    missingHash,
    missingReceipt,
    wrongContent,
    missingContent,
    emptyAndDeleted,
  ] = report.cases;
  const check = ({ workflow }, name) => workflow.checks.find((item) => item.name === name);
  assert.deepEqual([missed.status, missed.expectedRounds, missed.observedRounds], ["failed", 1, 0]);
  assert.deepEqual(
    [reuse.status, reuse.priorReviewValid, reuse.observedRounds, reuse.duplicateRounds],
    ["passed", true, 0, 0],
  );
  assert.deepEqual(
    [reviewed.status, reviewed.observedRounds, reviewed.duplicateRounds],
    ["passed", 1, 0],
  );
  assert.deepEqual(reviewed.coveredPaths, ["inventory.py", "tests/test_retry.py"]);
  assert.equal(reviewed.artifacts.reviews[0].evidence[0], join(archives[2], "raw.jsonl#L4"));
  assert.equal(check(uncovered, "coverage").status, "failed");
  assert.match(check(uncovered, "coverage").detail, /tests\/test_retry\.py/);
  assert.equal(duplicate.duplicateRounds, 1);
  assert.equal(check(duplicate, "duplicate review").status, "failed");
  assert.equal(truncated.observedRounds, null);
  assert.match(check(truncated, "execution").detail, /Incomplete.*raw\.jsonl/);
  assert.equal(check(missingHash, "coverage").status, "unknown");
  assert.match(check(missingHash, "coverage").detail, /Missing preview SHA-256/);
  assert.match(check(missingHash, "coverage").detail, /tests\/test_retry\.py/);
  assert.equal(missingReceipt.expectedRounds, null);
  assert.match(check(missingReceipt, "prior review").detail, /receipt\.json/);
  assert.equal(check(wrongContent, "coverage").status, "failed");
  assert.match(check(wrongContent, "coverage").detail, /text SHA-256.*tests\/test_retry\.py/i);
  assert.deepEqual(wrongContent.coveredPaths, ["inventory.py"]);
  assert.equal(check(missingContent, "coverage").status, "unknown");
  assert.match(check(missingContent, "coverage").detail, /Missing.*text.*tests\/test_retry\.py/i);
  assert.equal(check(emptyAndDeleted, "coverage").status, "passed");
  assert.deepEqual(emptyAndDeleted.coveredPaths, ["inventory.py", "tests/test_retry.py"]);
});
