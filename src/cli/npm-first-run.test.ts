import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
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
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";

const pkg = fileURLToPath(new URL("../..", import.meta.url)),
  cli = join(pkg, "dist/cli.js");
function setup(t: TestContext) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "skillfit-first-run-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const skill = join(cwd, "my-skill");
  mkdirSync(skill);
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: npm-first-run-offline\ndescription: Offline first-run regression.\n---\nInspect files.\n",
  );
  const invoke = (args: string[], expected = 0, pure = false) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      // Without an explicit home, os.homedir() can still find a real saved login.
      env: pure
        ? { PATH: "", HOME: cwd, USERPROFILE: cwd }
        : { ...process.env, SKILLFIT_JUDGE: "0" },
    });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    return result;
  };
  return { cwd, skill, invoke };
}

function revisions(t: TestContext) {
  const fixture = setup(t);
  const old = join(fixture.cwd, "previous skill");
  mkdirSync(old);
  writeFileSync(
    join(old, "SKILL.md"),
    readFileSync(join(fixture.skill, "SKILL.md"), "utf8").replace("Inspect files.", "Read files."),
  );
  return { ...fixture, old, args: ["compare", old, fixture.skill] };
}

test("compare with one Skill plans a capped installed vs no-install pair and no judge", (t) => {
  const { cwd, skill, invoke } = setup(t);
  const args = ["compare", skill, "--task", "review-r1"];
  const result = JSON.parse(invoke([...args, "--json"], 0, true).stdout);
  const plan = result.plan.evaluation;
  assert.equal(plan.mode, "installed");
  assert.equal(plan.inputMode, "workspace");
  assert.equal(plan.baseline, null);
  assert.equal(plan.target.sourceDir, skill);
  assert.deepEqual(plan.bench.taskIds, ["review-r1"]);
  assert.equal(plan.trials, 1);
  assert.equal(plan.plannedCalls, 2);
  assert.equal(plan.maxCalls, 2);
  assert.equal(plan.judge, null);
  assert.equal(plan.agentPreflight.status, "blocked");
  assert.deepEqual(plan.agentPreflight.cost, { modelCalls: 0, cliInvocations: 0 });
  assert.match(invoke([...args, "--yes"], 1).stderr, /unsupported/);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("compare explains automatic discovery and flags sibling references without following them", (t) => {
  const { cwd, skill, old, args, invoke } = revisions(t);
  for (const path of [skill, old]) {
    const file = join(path, "SKILL.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8") +
        "See ../helper/SKILL.md and ../helper/SKILL.md. Skip ../<name>/SKILL.md.\n",
    );
  }
  const sibling = join(cwd, "helper");
  mkdirSync(sibling);
  writeFileSync(join(sibling, "SKILL.md"), "PRIVATE CONTENT");
  const request = [...args, "--task", "review-r1"];
  const text = invoke(request, 0, true).stdout;
  assert.match(text, /Automatic activation.*original task/i);
  assert.match(text, /--goal explicit.*use/i);
  assert.match(text, /--goal workflow.*rules/i);
  assert.match(text, /possible dependency.*helper.*missing from.*fixture/i);
  assert.doesNotMatch(text, /PRIVATE CONTENT/);
  const result = JSON.parse(invoke([...request, "--goal", "auto", "--json"], 0, true).stdout);
  const comparison = result.plan.evaluation.skillComparison;
  assert.equal(comparison.goal, "auto");
  assert.equal(comparison.request, undefined);
  assert.deepEqual(comparison.tasks[0].missing, ["helper"]);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("compare previews exactly one installed pair, even without an agent", (t) => {
  const { cwd, args, invoke, old, skill } = revisions(t);
  mkdirSync(join(cwd, "code-review"));
  const result = JSON.parse(
    invoke(
      [...args, "--bench", "code-review", "--task", "review-r1", "--dry-run", "--json"],
      0,
      true,
    ).stdout,
  );
  assert.equal(result.status, "planned");
  assert.equal(result.acceptance.eligibleForUpgrade, false);
  const plan = result.plan.evaluation;
  assert.equal(plan.mode, "installed");
  assert.equal(plan.baseline.sourceDir, old);
  assert.match(plan.executor.detail, /--disable plugins --disable remote_plugin -$/);
  assert.equal(plan.target.sourceDir, skill);
  assert.deepEqual(plan.bench.taskIds, ["review-r1"]);
  assert.equal(plan.trials, 1);
  assert.equal(plan.plannedCalls, 2);
  assert.equal(plan.maxCalls, 2);
  assert.equal(plan.judge, null);
  assert.equal(plan.agentPreflight.status, "blocked");
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("compare lists tasks without guessing and explains the selected checks and blockers", (t) => {
  const { cwd, args, invoke } = revisions(t);
  const menu = invoke(args, 1, true).stderr;
  for (const name of ["code-review", "debugging"]) {
    const bench = JSON.parse(readFileSync(join(pkg, "benches", name, "bench.json"), "utf8"));
    for (const task of bench.tasks) assert.ok(menu.includes(task.id), task.id);
  }
  assert.match(menu, /--task review-r1/);
  assert.match(menu, /--bench/);
  assert.match(menu, /--from-commit/);
  const review = invoke([...args, "--task", "review-r1"], 0, true).stdout;
  assert.match(review, /review-r1.*pricing/i);
  assert.match(review, /Pass.*3 seeded defects.*false positives/i);
  assert.match(review, /Pass.*roundCents import/);
  assert.match(review, /exact post-PR file:line/);
  assert.match(review, /Answer.*seeded-bugs.mjs/);
  assert.match(review, /Old 1.*new 1.*ceiling 2/i);
  assert.match(review, /0 model calls/);
  assert.match(review, /blocked/i);
  assert.match(review, /missing.*PATH.*codex/);
  assert.match(review, /Install the selected agent/);
  assert.match(review, /login.*unknown/i);
  assert.doesNotMatch(review, /--yes|--plan-sha/);
  const fix = invoke([...args, "--task", "ttl-cache", "--agent", "claude-code"], 0, true).stdout;
  assert.match(fix, /no verified plugin isolation/i);
  assert.doesNotMatch(fix, /--disable plugins|ask the CLI to disable plugins/i);
  assert.match(fix, /debugging.*ttl-cache/);
  assert.match(fix, /Pass.*expiry/i);
  assert.match(fix, /Files.*ttl-cache.mjs/);
  assert.match(fix, /PATH.*claude/);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

async function chooseInTerminal(cwd: string, args: string[], answer: string) {
  const program = `process.stdin.isTTY = process.stdout.isTTY = true; import(${JSON.stringify(pathToFileURL(cli).href)});`;
  const child = spawn(process.execPath, ["-e", program, cli, ...args], {
    cwd,
    env: { PATH: "", HOME: cwd, USERPROFILE: cwd },
    timeout: 5000,
  });
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  child.stdin.write(answer);
  const [code] = await once(child, "close");
  assert.equal(code, 0, output);
  return output;
}

test("one Skill can pick a review in the terminal and see the checks before spending", async (t) => {
  const { cwd, skill } = setup(t);
  const output = await chooseInTerminal(cwd, ["compare", skill], "1\n");
  assert.match(output, /without and with.*Skill.*0 model calls/i);
  assert.match(output, /Task +code-review \/ review-r1/);
  assert.match(output, /Pass +.*error handling.*discount boundary.*missing tests/i);
  assert.match(output, /false positives.*loop.*calculation/i);
  assert.match(output, /Without 1 \+ with 1 = 2 agent calls, ceiling 2, judge off/);
  assert.match(output, /tokens.*cost.*uncapped/i);
  assert.match(output, /BLOCKED.*login unknown/);
  assert.doesNotMatch(output, /--baseline-skill|upgrade|--yes/);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("terminal goal selection and the eval handoff preserve requested use without spending", async (t) => {
  const { cwd, skill, invoke } = setup(t);
  const args = ["compare", skill];
  const output = await chooseInTerminal(cwd, args, "explicit 1\n");
  assert.match(output, /Goal +Requested use/);
  assert.match(output, /Both prompts .*npm-first-run-offline.*SKILL.md/);
  assert.match(output, /--goal workflow/);
  assert.doesNotMatch(output, /\bundefined\b/);
  assert.match(
    invoke([...args, "--goal", "guess", "--task", "review-r1"], 1).stderr,
    /--goal auto/,
  );
  assert.match(
    invoke(["eval", skill, "--goal", "explicit", "--dry-run"], 1).stderr,
    /requires --mode installed/,
  );
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("a global copy blocks the no-install control and a separate profile can preview the same task", (t) => {
  const { cwd, skill } = setup(t);
  const global = join(cwd, ".agents", "skills", "another-folder");
  const manifest = join(global, "SKILL.md");
  const original = readFileSync(join(skill, "SKILL.md"), "utf8");
  mkdirSync(global, { recursive: true });
  writeFileSync(manifest, original);
  const clean = join(cwd, "empty");
  mkdirSync(clean);
  const windows = process.platform === "win32";
  writeFileSync(
    join(cwd, windows ? "codex.CMD" : "codex"),
    windows ? "@echo ran > ran" : "#!/bin/sh\necho ran > ran\n",
    { mode: 0o755 },
  );
  const preview = (home: string, args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: cwd, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, ".codex") },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const args = ["compare", "./my-skill", "--task", "review-r1"];
  const blocked = preview(cwd, args);
  assert.match(blocked, /BLOCKED/);
  assert.match(blocked, /both groups/i);
  assert.ok(blocked.includes(global));
  assert.match(blocked, /CODEX_HOME/);
  assert.match(blocked, /skillfit auth login once/);
  if (!windows) {
    const prefix = 'HOME="$skillfit_home" CODEX_HOME="$skillfit_home"';
    assert.ok(blocked.includes(`mktemp -d) && ${prefix} skillfit compare`));
    assert.ok(blocked.includes(`Prefix the next eval command with ${prefix}`));
  }
  assert.match(blocked, /compare .*--task review-r1 .*--dry-run/);
  assert.doesNotMatch(blocked, /skillfit eval|--yes|uninstall/);
  const ready = preview(clean, args);
  const explicit = [...args, "--goal", "explicit"];
  assert.match(preview(cwd, explicit), /compare .*--goal explicit .*--dry-run/);
  assert.match(preview(clean, explicit), /eval .*--goal explicit .*--dry-run/);
  assert.match(ready, /Offline checks passed.*login unknown/);
  assert.match(ready, /both runs.*plugins.*remote plugin catalog/i);
  assert.match(ready, /plugin-dependent Skills/i);
  assert.match(ready, /catalogs.*unknown.*offline/i);
  const handoff = ready.split("\n").find((line) => line.startsWith("skillfit eval "));
  assert.ok(handoff, ready);
  assert.doesNotMatch(handoff, /--baseline-skill|--yes/);
  assert.match(
    handoff,
    /--mode installed .*--task review-r1 .*--trials 1 --max-calls 2 .*--dry-run$/,
  );
  const plan = JSON.parse(preview(clean, [...handoff.split(" ").slice(1), "--json"])).plan
    .evaluation;
  assert.equal(plan.baseline, null);
  assert.equal(plan.target.sourceDir, skill);
  assert.equal(plan.plannedCalls, 2);
  assert.equal(plan.judge, null);
  assert.match(plan.executor.detail, /--disable plugins --disable remote_plugin -$/);
  assert.equal(
    plan.agentPreflight.checks.find((c: { code: string }) => c.code === "SKILL_ISOLATION").status,
    "UNKNOWN",
  );
  assert.deepEqual(plan.agentPreflight.cost, { modelCalls: 0, cliInvocations: 0 });
  // A Skill directory named like a bundled bench is common. The retry is still
  // a compare command and must retain its bundled task guide.
  mkdirSync(join(cwd, "code-review"));
  assert.match(preview(cwd, args), /compare .*--bench code-review --task review-r1/);
  assert.equal(readFileSync(manifest, "utf8"), original);
  assert.equal(existsSync(join(cwd, "runs")), false);
  assert.equal(existsSync(join(cwd, "ran")), false);
});

test("compare accepts a corrected menu choice and exits while terminal input stays open", async (t) => {
  const { cwd, args } = revisions(t);
  const output = await chooseInTerminal(cwd, args, "invalid\n1\n");
  assert.match(output, /Choose one of the listed/);
  assert.match(output, /Task +code-review \/ review-r1/);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("compare rejects wrong inputs or attempts to change its budget or execute", (t) => {
  const { cwd, args, invoke, skill } = revisions(t);
  for (const flags of [
    ["--yes"],
    ["--max-calls", "4"],
    ["--trials", "2"],
    ["--judge-agent", "codex"],
    ["--task", "ttl-cache"],
  ])
    assert.match(
      invoke([...args, "--task", "review-r1", ...flags], 1).stderr,
      /unsupported|exactly one/,
    );
  assert.match(invoke(["compare", skill, skill], 1).stderr, /identical/);
  assert.match(invoke(["compare", "./missing", skill], 1).stderr, /Old Skill.*SKILL.md.*missing/);
  assert.match(
    invoke(["compare", skill, "./missing", "--task", "review-r1"], 1).stderr,
    /New Skill.*SKILL.md.*missing/,
  );
  const error = JSON.parse(invoke([...args, "--json"], 2).stdout);
  assert.match(error.error.message, /requires one --task/);
  assert.match(invoke([...args, "--task", "no-such-task"], 1).stderr, /no-such-task/);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("compare hands off a capped eval preview without starting the agent or a configured judge", (t) => {
  const { cwd, args, invoke } = revisions(t);
  const help = invoke(["compare", "--help"]).stdout;
  assert.match(help, /compare <skill>.*without and with/i);
  assert.match(help, /compare <old-skill> <new-skill>/);
  assert.match(help, /prompt.*Acceptance criteria/);
  assert.match(help, /--task review-r1/);
  assert.match(help, /0 model calls/);
  const windows = process.platform === "win32";
  writeFileSync(
    join(cwd, windows ? "codex.CMD" : "codex"),
    windows ? "@echo ran > ran" : "#!/bin/sh\necho ran > ran\n",
    { mode: 0o755 },
  );
  const result = spawnSync(process.execPath, [cli, ...args, "--task", "summarize-s1"], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: cwd, HOME: cwd, USERPROFILE: cwd, SKILLFIT_JUDGE: "1" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /at least 2 user-visible changes without review feedback/);
  assert.match(result.stdout, /Offline checks passed.*login unknown/);
  assert.match(result.stdout, /SKILLFIT_JUDGE/);
  assert.match(
    result.stdout,
    /skillfit eval .*--baseline-skill .*--task summarize-s1 .*--trials 1 --max-calls 2 .*--dry-run/,
  );
  assert.equal(existsSync(join(cwd, "ran")), false);
  assert.equal(existsSync(join(cwd, "runs")), false);
  const source = spawnSync(process.execPath, ["dist/cli.js", ...args, "--task", "review-r1"], {
    cwd: pkg,
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: cwd, HOME: cwd, USERPROFILE: cwd },
  });
  assert.equal(source.status, 0, source.stderr);
  assert.match(source.stdout, /^node dist\/cli.js eval .*--dry-run$/m);
});

test("compare keeps local IDs distinct from menu numbers and bundled tasks", async (t) => {
  const { cwd, args, invoke } = revisions(t);
  const bench = join(cwd, "code-review");
  mkdirSync(join(bench, "files"), { recursive: true });
  writeFileSync(join(bench, "files", "input.txt"), "fixture");
  writeFileSync(join(bench, "question.md"), "Write a release note.");
  writeFileSync(join(bench, "grading.md"), "One paragraph.");
  writeFileSync(join(bench, "grade.mjs"), "throw new Error('verifier ran');");
  writeFileSync(
    join(bench, "bench.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "local",
      tasks: ["2", "review-r1"].map((id) => ({
        id,
        fixture: "files",
        prompt: "question.md",
        rubric: "grading.md",
        verifier: "node grade.mjs",
      })),
    }),
  );
  const out = invoke([...args, "--bench", "./code-review", "--task", "review-r1"], 0, true).stdout;
  assert.match(out, /local \/ review-r1/);
  assert.match(out, /Request +Write a release note\./);
  assert.match(out, /Pass +.*final answer.*exit 0/);
  assert.match(out, /Check +Answer via node grade\.mjs/);
  assert.match(out, /Rubric +.*grading\.md.*judge off/);
  assert.doesNotMatch(out, /One paragraph|seeded defects|pricing/);
  const selected = await chooseInTerminal(cwd, [...args, "--bench", "./code-review"], "2\n");
  assert.match(selected, /review-r1 +Write a release note\./);
  assert.match(selected, /Task +local \/ review-r1/);
  const numeric = invoke([...args, "--bench", "./code-review", "--task", "2"], 0, true).stdout;
  assert.match(numeric, /Task +local \/ 2 /);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("compare keeps explicit criteria visible below a long local prompt without running the verifier", (t) => {
  const { cwd, args, invoke } = revisions(t);
  const bench = join(cwd, "local");
  mkdirSync(join(bench, "files"), { recursive: true });
  const request = "# Fix inventory\r\n\u001b[31mCancel once.\u001b[0m\n" + "Details. ".repeat(120);
  writeFileSync(
    join(bench, "question.md"),
    request + "\n## 验收标准\n- 只释放一次库存\n- 允许重用编号\n\n## Notes\nUnrelated notes.",
  );
  writeFileSync(
    join(bench, "verify.mjs"),
    "import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'yes');",
  );
  writeFileSync(
    join(bench, "bench.json"),
    JSON.stringify({
      schemaVersion: 1,
      tasks: [
        {
          id: "cancel",
          fixture: "files",
          prompt: "question.md",
          verifierKind: "command",
          verifier: "node verify.mjs",
        },
      ],
    }),
  );
  const local = [...args, "--bench", "./local"];
  const menu = invoke(local, 1).stderr;
  assert.match(menu, /cancel +Fix inventory.*Cancel once.*…/);
  const preview = [...local, "--task", "cancel"];
  const out = invoke(preview).stdout;
  assert.match(out, /Request +Fix inventory.*Cancel once.*…/);
  assert.match(out, /Criteria +.*只释放一次库存.*允许重用编号/);
  assert.match(out, /Pass +.*final workspace.*exit 0/);
  assert.doesNotMatch(menu + out, /\u001b|Unrelated notes/);
  assert.doesNotMatch(invoke([...preview, "--json"]).stdout, /Fix inventory|只释放一次库存/);
  writeFileSync(join(bench, "question.md"), "Cancel.\n## Acceptance criteria\nRelease once.");
  assert.match(invoke(preview).stdout, /Criteria +Release once\. \(from prompt\)/);
  // A prompt can pass the manifest's path checks through a linked parent directory.
  mkdirSync(join(cwd, "external"));
  writeFileSync(join(cwd, "external", "question.md"), "Private external content");
  symlinkSync(join(cwd, "external"), join(bench, "linked"), "junction");
  const manifest = join(bench, "bench.json");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace("question.md", "linked/question.md"),
  );
  assert.doesNotMatch(invoke(local, 1).stderr + invoke(preview).stdout, /Private external content/);
  assert.equal(existsSync(join(bench, "ran")), false);
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("demo help explains local output and unsupported options cannot start a run", (t) => {
  const { cwd, invoke } = setup(t);
  const help = invoke(["demo", "--help"]).stdout;
  assert.match(help, /0 model calls/);
  assert.match(help, /report\.md/);
  assert.doesNotMatch(help, /skillfit doctor/);
  for (const args of [["--agent", "codex"], ["--bench", "custom"], ["other"]]) {
    assert.match(invoke(["demo", ...args], 1).stderr, /Usage: skillfit demo/);
  }
  assert.equal(existsSync(join(cwd, "runs")), false);
});

test("demo explains the bundled regression offline even with a local code-review directory", (t) => {
  const { cwd, invoke } = setup(t);
  mkdirSync(join(cwd, "code-review"));
  const { stdout, stderr } = invoke(["demo"]);
  assert.equal(stderr, "");
  assert.match(stdout, /synthetic/i);
  assert.match(stdout, /0 model calls/);
  assert.match(stdout, /2\/5 \(40%\).*4\/5 \(80%\)/);
  assert.match(stdout, /3 improved.*1 regressed.*1 unchanged/);
  assert.match(stdout, /keep the baseline/i);
  assert.match(stdout, /summarize-s1.*not-a-review/);
  assert.match(stdout, /code review.*changelog/i);
  assert.match(stdout, /5 tasks/);
  assert.match(stdout, /skillfit compare \.\/my-skill\b/);
  assert.match(stdout, /skillfit compare \.\/skill-old \.\/skill-new/);
  assert.match(stdout, /inconclusive/);
  assert.doesNotMatch(stdout, /\[UNKNOWN\]|Experiment plan|# skillfit evaluation/);
});

test("repeating demo keeps the first report and its verified evidence readable", (t) => {
  const { cwd, invoke } = setup(t);
  const demo = () => {
    const { stdout } = invoke(["demo"]);
    const path = /^Full report\s+(.+report\.md)$/m.exec(stdout)?.[1];
    assert.ok(path, stdout);
    return resolve(cwd, path);
  };
  const first = demo();
  const original = readFileSync(first, "utf8");
  assert.match(original, /Synthetic harness run/);
  assert.match(original, /Acceptance: reject/);
  assert.match(original, /## Statistical readout/);
  const links = [...original.matchAll(/\[(?:receipt|output|verifier)\]\(([^)]+)\)/g)];
  assert.equal(links.length, 30);
  for (const [, link] of links) assert.ok(existsSync(join(dirname(first), link!)), link);
  const second = demo();
  assert.notEqual(dirname(first), dirname(second));
  assert.match(readFileSync(second, "utf8"), /summarize-s1.*not-a-review/);
  assert.equal(readFileSync(first, "utf8"), original);
  const run = join(dirname(first), "existing-mock-arms");
  const report = JSON.parse(invoke(["report", "eval", run, "--json"]).stdout);
  assert.equal(report.evidence.verified, true);
  assert.equal(report.acceptance.eligibleForUpgrade, false);
});

test("installed-CLI onboarding works from an empty project without a source checkout or agent", (t) => {
  const f = setup(t);
  f.invoke(["bench", "init", "my-bench", "--kind", "command", "--dry-run"]);
  assert.equal(existsSync(join(f.cwd, "my-bench")), false);
  f.invoke(["bench", "init", "my-bench", "--kind", "command", "--yes"]);
  const checked = JSON.parse(f.invoke(["bench", "check", "./my-bench", "--json"]).stdout);
  assert.equal(checked.status, "passed");
  assert.equal(checked.summary.failures, 0);
  const result = JSON.parse(
    f.invoke(
      [
        "eval",
        f.skill,
        "--bench",
        "./my-bench",
        "--mode",
        "installed",
        "--agent",
        "codex",
        "--trials",
        "1",
        "--max-calls",
        "2",
        "--runs-root",
        "./runs",
        "--run-group",
        "first-eval",
        "--json",
        "--dry-run",
      ],
      0,
      true,
    ).stdout,
  );
  assert.equal(result.status, "planned");
  assert.equal(result.plan.evaluation.plannedCalls, 2);
  assert.equal(result.plan.evaluation.agentPreflight.status, "blocked");
  assert.equal(result.acceptance.eligibleForUpgrade, false);
  assert.equal(existsSync(join(f.cwd, "runs")), false);
});

test("bundled names work in read-only commands and calibration preview without mutating the package", (t) => {
  const f = setup(t),
    manifest = join(pkg, "benches/code-review/bench.json"),
    original = readFileSync(manifest, "utf8");
  const checked = JSON.parse(f.invoke(["bench", "check", "code-review", "--json"]).stdout);
  assert.equal(checked.status, "passed");
  assert.equal(checked.bench.taskCount, 5);
  const listed = JSON.parse(f.invoke(["bench", "list", "code-review", "--json"], 0, true).stdout);
  const shown = JSON.parse(
    f.invoke(["bench", "show", "code-review", "review-r1", "--json"], 0, true).stdout,
  );
  assert.equal(listed.tasks.length, 5);
  assert.equal(shown.tasks[0].id, "review-r1");
  const preview = JSON.parse(
    f.invoke(
      [
        "eval",
        f.skill,
        "--bench",
        "code-review",
        "--agent",
        "codex",
        "--trials",
        "1",
        "--json",
        "--dry-run",
      ],
      0,
      true,
    ).stdout,
  );
  assert.equal(preview.plan.evaluation.bench.sha256, checked.bench.sha256);
  const calibration = JSON.parse(
    f.invoke(
      [
        "bench",
        "check",
        "code-review",
        "--calibrate",
        "--agent",
        "codex",
        "--trials",
        "1",
        "--runs-root",
        "./runs",
        "--run-group",
        "calibration",
        "--json",
        "--dry-run",
      ],
      0,
      true,
    ).stdout,
  );
  assert.equal(calibration.plan.bench.sha256, checked.bench.sha256);
  assert.equal(calibration.plan.plannedCalls, 5);
  const edit = f.invoke(
    [
      "bench",
      "edit",
      "code-review",
      "review-r1",
      "--set",
      "shouldTrigger=false",
      "--yes",
      "--json",
    ],
    2,
    true,
  );
  assert.equal(JSON.parse(edit.stdout).kind, "skillfit.bench-error");
  assert.equal(readFileSync(manifest, "utf8"), original);
  assert.equal(existsSync(join(f.cwd, "runs")), false);
});

test("local names take precedence and broken local inputs cannot fall back to bundled cases", (t) => {
  const f = setup(t);
  f.invoke(["bench", "init", "code-review", "--kind", "command", "--yes"]);
  const local = JSON.parse(f.invoke(["bench", "check", "code-review", "--json"]).stdout);
  assert.equal(local.status, "passed");
  assert.equal(local.bench.taskCount, 1);
  assert.equal(local.dir, join(f.cwd, "code-review"));
  writeFileSync(join(f.cwd, "code-review/bench.json"), "{invalid local data");
  const failed = JSON.parse(f.invoke(["bench", "check", "code-review", "--json"], 1).stdout);
  assert.equal(failed.status, "failed");
  assert.equal(failed.dir, join(f.cwd, "code-review"));
  assert.match(failed.checks[0].message, /Invalid bench.json/);
  mkdirSync(join(f.cwd, "debugging"));
  const missing = JSON.parse(f.invoke(["bench", "check", "debugging", "--json"], 1).stdout);
  assert.match(missing.checks[0].message, /missing bench.json/);
});
