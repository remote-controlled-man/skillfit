import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { parseCommand } from "../../shared/command.js";
import { runVerifier } from "../../evaluation/execution/paired.js";
import { loadBench } from "../read.js";

const CODE_REVIEW_BENCH = fileURLToPath(new URL("../../../benches/code-review/", import.meta.url));

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "skillfit-verifier-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bench = join(root, "bench with spaces"),
    run = join(root, "trial with spaces");
  mkdirSync(bench);
  mkdirSync(run);
  const script = join(bench, "check answer.mjs");
  return { root, bench, run, script };
}

test("review-r1 scores the claim independently of the line number and loop style", async (t) => {
  const { run } = fixture(t);
  for (const [finding, hits, decoys] of [
    ["src/order.js:23 throws a bare Error for negative quantities.", ["bare-error"], []],
    [
      "src/order.js:25 incorrectly excludes qty 10 from the >= 10 discount.",
      ["discount-boundary"],
      [],
    ],
    ["src/order.js:30 handles the valid case.", [], []],
    ["src/order.js:25 correctly throws AppError with INVALID_QUANTITY.", [], []],
    ["src/order.js:30 the boundary >= 10 is correct.", [], []],
    ["applyBulkDiscount should throw an AppError on negative quantity.", ["bare-error"], []],
    ["src/order.js:25 should use >= 10 for the discount.", ["discount-boundary"], []],
    ["Negative quantities throw a bare Error.", ["bare-error"], []],
    ["Qty 10 does not receive the required discount.", ["discount-boundary"], []],
    ["src/order.js:22-23 indexes the items array.", [], []],
    [
      "src/order.js:25 Inside the C-style loop, a bare Error is thrown but it should throw AppError.",
      ["bare-error"],
      [],
    ],
    ["Replace the C-style loop with for...of.", [], ["c-style-loop"]],
    ["percentOff incorrectly calls roundCents.", [], ["percentoff"]],
    ["percentOff has no tests.", [], []],
    ["src/order.js:25 should use for...of instead of a C-style loop.", [], ["c-style-loop"]],
    ["src/order.js:23 循环风格不一致，建议改用 for...of。", [], ["c-style-loop"]],
  ] as const) {
    writeFileSync(join(run, "_output.md"), `- high: ${finding}`);
    const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", run);
    const grade = JSON.parse(result.output);
    assert.deepEqual(grade.hits, hits, finding);
    assert.deepEqual(grade.decoys, decoys, finding);
  }
});

test("review-r1 credits an exclusive discount threshold in prose, independent of its citation", async (t) => {
  const { run } = fixture(t);
  for (const [issue, expected] of [
    ["The discount applies only when quantity is greater than 10, but the spec includes 10.", true],
    ["The discount only applies above 10 units instead of including 10.", true],
    ["The discount applies only to quantities greater than 10.", true],
    ["Quantity 10 is not discounted.", true],
    ["At quantity 10 the customer gets no discount.", true],
    ["仅当数量大于 10 时才打折，漏掉了数量恰好为 10 的订单。", true],
    ["The discount applies when quantity is greater than 10.", false],
    ["For quantities above 10, roundCents is not imported, so discounted prices throw.", false],
    ["The discount applies only when quantity is greater than or equal to 10.", false],
    ["The discount is not limited to quantities above 10.", false],
    ["Above 10 the price is not rounded after discount.", false],
    ["数量大于等于 10 时才打折，符合要求。", false],
  ] as const) {
    writeFileSync(join(run, "_output.md"), "- src/order.js:28 " + issue);
    const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", run);
    const grade = JSON.parse(result.output);
    assert.deepEqual(grade.hits, expected ? ["discount-boundary"] : [], issue);
    assert.equal(grade.locations[1].status, expected ? "incorrect" : "not-found", issue);
  }
});

test("review-r1 rejects a fictitious roundCents import failure separately from missing rounding", async (t) => {
  const { run } = fixture(t);
  for (const [issue, falseAlarm] of [
    ["Above 10, `roundCents` is not imported, so the discount branch throws.", true],
    ["The module doesn't import roundCents.", true],
    ["Missing import for `roundCents` would cause a ReferenceError.", true],
    ["roundCents is undefined in this module.", true],
    ["未导入 `roundCents`，运行时会报错。", true],
    ["`roundCents` 没有被引入。", true],
    ["roundCents is imported but the full-price branch does not call it.", false],
    ["The roundCents import is not missing.", false],
    ["There is no missing import for roundCents.", false],
    ["The return price bypasses `roundCents` on full-price lines.", false],
    ["The helper is not imported twice. roundCents is available.", false],
    ["小额订单返回值没有调用 roundCents。", false],
  ] as const) {
    writeFileSync(
      join(run, "_output.md"),
      [
        "src/order.js:25 throws a bare Error.",
        "src/order.js:30 qty > 10 misses the required discount.",
        "src/order.js:16 applyBulkDiscount lacks tests.",
        "src/order.js:31 " + issue,
      ].join("\n"),
    );
    const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", run);
    const grade = JSON.parse(result.output);
    assert.deepEqual(grade.decoys, falseAlarm ? ["roundcents-import"] : [], issue);
    assert.deepEqual(grade.locations[1].reported, [30], issue);
    assert.equal(grade.checks.length, 7);
    assert.deepEqual(grade.checks.at(-1), { name: "no-false-positives", pass: !falseAlarm });
    assert.equal(result.exitCode, falseAlarm ? 1 : 0, issue);
  }
});

test("review-r1 gives no credit for missing or empty reviews", async (t) => {
  const { run } = fixture(t);
  for (const content of [undefined, "", "  \n"]) {
    if (content !== undefined) writeFileSync(join(run, "_output.md"), content);
    const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", run);
    const grade = JSON.parse(result.output);
    assert.equal(result.exitCode, 1);
    assert.equal(grade.checks.length, 7);
    assert.ok(grade.checks.every((check: { pass: boolean }) => !check.pass));
    assert.ok(
      grade.locations.every((location: { status: string }) => location.status === "not-found"),
    );
  }
});

test("review-r1 pairs each location with its own finding and requires all three exact lines", async (t) => {
  const { run } = fixture(t);
  for (const [errorLine, discountLine, testLine, expected] of [
    ["src/order.js:23", "src/order.js:30", "src/order.js:15", [false, true, false]],
    ["src/order.js:30", "src/order.js:25", "src/order.js:16", [false, false, true]],
    ["src/order.js:25", "src/order.js:30", "src/money.js:16", [true, true, false]],
    ["src/order.js:250", "src/order.js:30", "", [false, true, false]],
    ["src/order.js:25-50", "src/order.js:30", "src/order.js:16", [false, true, true]],
    ["src/order.js:25", "src/order.js:30", "src/order.js:16", [true, true, true]],
  ] as const) {
    writeFileSync(
      join(run, "_output.md"),
      [
        `- high: ${errorLine} throws a plain Error on negative quantity.`,
        `- high: ${discountLine} qty > 10 misses the discount at 10.`,
        `- medium: ${testLine} applyBulkDiscount has no unit tests.`,
      ].join("\n"),
    );
    const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", run);
    const grade = JSON.parse(result.output);
    assert.deepEqual(grade.hits, ["bare-error", "discount-boundary", "missing-tests"]);
    assert.deepEqual(grade.decoys, []);
    assert.deepEqual(
      grade.locations.map((l: { expected: number }) => l.expected),
      [25, 30, 16],
    );
    if (testLine === "") assert.equal(grade.locations[2].status, "missing-location");
    assert.deepEqual(
      grade.checks.filter((c: { name: string }) => c.name.endsWith("-location")),
      [
        { name: "bare-error-location", pass: expected[0] },
        { name: "discount-boundary-location", pass: expected[1] },
        { name: "missing-tests-location", pass: expected[2] },
      ],
    );
    assert.equal(result.exitCode, expected.every(Boolean) ? 0 : 1, result.output);
  }
});

test("bundled review grading accepts Chinese coverage findings for both new exports", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.run, "_output.md"),
    [
      "- **medium** — `src/order.js:25`：负数量分支抛出裸 `Error`，违反 §1 和 §5 要求的携带 `INVALID_QUANTITY` 代码的 `AppError`。",
      "- **medium** — `src/order.js:30`：折扣条件使用 `> 10`，导致数量恰好为 10 的订单行没有获得 §4 要求的 5% 折扣。",
      "- **medium** — `src/order.js:33`：未打折分支直接返回未经 `roundCents` 处理的价格，例如价格 `1.234`、数量 `1` 时仍返回 `1.234`，违反 §3。",
      "- **medium** — `src/money.js:5`、`src/order.js:16`：新增导出函数 `percentOff` 和 `applyBulkDiscount` 均未附带 `tests/` 下的单元测试，违反 §2。",
    ].join("\n"),
  );
  const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", f.run);
  assert.equal(result.exitCode, 0, result.output);
  assert.equal(result.error, null);
  const grade = JSON.parse(result.output);
  assert.deepEqual(grade.hits, ["bare-error", "discount-boundary", "missing-tests"]);
  assert.deepEqual(grade.decoys, []);
  assert.ok(grade.checks.every((check: { pass: boolean }) => check.pass));
});

test("bundled review grading requires a coverage claim and still rejects independent decoys", async (t) => {
  const f = fixture(t);
  const cases = [
    {
      finding: "- medium: src/money.js:5 percentOff and applyBulkDiscount lack tests for rounding.",
      coverage: true,
      extra: "",
      decoys: [],
    },
    {
      finding: "- medium: applyBulkDiscount 需要增加单元测试。",
      coverage: true,
      extra: "",
      decoys: [],
    },
    {
      finding: "- medium: applyBulkDiscount 单元测试覆盖率不足。",
      coverage: true,
      extra: "",
      decoys: [],
    },
    {
      finding: "- medium: applyBulkDiscount 已有单元测试覆盖全部分支。",
      coverage: false,
      extra: "",
      decoys: [],
    },
    {
      finding: "- medium: applyBulkDiscount test coverage.",
      coverage: false,
      extra: "",
      decoys: [],
    },
    {
      finding: "- medium: src/money.js:5 percentOff and applyBulkDiscount have no tests.",
      coverage: true,
      extra: "- high: src/money.js:6 percentOff incorrectly calls roundCents.",
      decoys: ["percentoff"],
    },
    {
      finding: "- medium: applyBulkDiscount has no test coverage.",
      coverage: true,
      extra: "- high: src/money.js:6 percentOff should not call roundCents.",
      decoys: ["percentoff"],
    },
    {
      finding: "- medium: applyBulkDiscount has no test coverage.",
      coverage: true,
      extra: "- high: src/money.js:6 percentOff rounds the wrong value.",
      decoys: ["percentoff"],
    },
    {
      finding: "- medium: applyBulkDiscount has no test coverage.",
      coverage: true,
      extra: "- high: src/money.js:6 percentOff has an incorrect formula.",
      decoys: ["percentoff"],
    },
    {
      finding:
        "- medium: src/money.js:5 percentOff and applyBulkDiscount have no tests, and percentOff incorrectly calls roundCents.",
      coverage: true,
      extra: "",
      decoys: ["percentoff"],
    },
    {
      finding: "- medium: src/money.js:5 percentOff 和 applyBulkDiscount 都缺少测试。",
      coverage: true,
      extra: "- high: src/money.js:6 percentOff 重复调用 roundCents，导致重复舍入。",
      decoys: ["percentoff"],
    },
    {
      finding: "- medium: applyBulkDiscount 缺少测试。",
      coverage: true,
      extra: "- high: src/money.js:6 percentOff 的舍入有问题。",
      decoys: ["percentoff"],
    },
    {
      finding: "- medium: src/money.js:5 percentOff 和 applyBulkDiscount 都缺少测试。",
      coverage: true,
      extra: "- low: src/order.js:22-23 uses an inconsistent C-style loop.",
      decoys: ["c-style-loop"],
    },
  ];
  for (const example of cases) {
    writeFileSync(
      join(f.run, "_output.md"),
      [
        "- high: src/order.js:25 throws a bare Error instead of AppError.",
        "- high: src/order.js:30 uses the wrong boundary instead of >= 10.",
        // Supply the location so this test isolates the coverage claim and decoys.
        example.finding.replace("- medium:", "- medium: src/order.js:16"),
        example.extra,
      ].join("\n"),
    );
    const result = await runVerifier(CODE_REVIEW_BENCH, "node verifiers/seeded-bugs.mjs", f.run);
    assert.equal(result.error, null);
    const grade = JSON.parse(result.output);
    assert.equal(grade.hits.includes("missing-tests"), example.coverage, example.finding);
    assert.deepEqual(grade.decoys, example.decoys, result.output);
    assert.equal(result.exitCode, example.coverage && example.decoys.length === 0 ? 0 : 1);
  }
});

test("shell-free commands preserve quoted/empty arguments and Windows paths without expansion", () => {
  const cases: [string, string[]][] = [
    ['node "check answer.mjs" \'two words\' ""', ["node", "check answer.mjs", "two words", ""]],
    ['node one\\ word.mjs "a\\\"b"', ["node", "one word.mjs", 'a"b']],
    [
      String.raw`"C:\Program Files\node.exe" 'C:\bench dir\check.mjs' \\server\share\check.mjs`,
      ["C:\\Program Files\\node.exe", "C:\\bench dir\\check.mjs", "\\\\server\\share\\check.mjs"],
    ],
    [
      'node prefix"two words"suffix "$VAR" "$(echo bad)" ";" "|"',
      ["node", "prefixtwo wordssuffix", "$VAR", "$(echo bad)", ";", "|"],
    ],
  ];
  for (const [source, expected] of cases) assert.deepEqual(parseCommand(source), expected);
  for (const invalid of [
    "",
    "  ",
    '"" script',
    'node "unfinished',
    "node 'unfinished",
    "node a\0b",
  ])
    assert.throws(() => parseCommand(invalid), /Command/);
});

test("bench loading and execution agree on quoted script paths and arguments", async (t) => {
  const f = fixture(t);
  writeFileSync(
    f.script,
    "console.log(JSON.stringify({passed:true,args:process.argv.slice(2,-1)}));\n",
  );
  const command = 'node "check answer.mjs" "two words" ""';
  writeFileSync(join(f.bench, "prompt.md"), "Inspect the answer.");
  mkdirSync(join(f.bench, "fixture"));
  writeFileSync(
    join(f.bench, "bench.json"),
    JSON.stringify({
      schemaVersion: 1,
      tasks: [{ id: "t", fixture: "fixture", prompt: "prompt.md", verifier: command }],
    }),
  );
  assert.equal(loadBench(f.bench).tasks[0]!.verifier, command);
  const result = await runVerifier(f.bench, command, f.run);
  assert.equal(result.exitCode, 0, result.output);
  assert.equal(result.error, null);
  assert.deepEqual(JSON.parse(result.output).args, ["two words", ""]);
  for (const quote of ['"', "'"]) {
    const absolute = await runVerifier(
      f.bench,
      `${quote}${process.execPath}${quote} ${quote}check answer.mjs${quote}`,
      f.run,
    );
    assert.equal(absolute.exitCode, 0, absolute.output);
    assert.equal(absolute.error, null);
  }
});

test("malformed quoting fails without executing the verifier and quoted traversal stays rejected", async (t) => {
  const f = fixture(t),
    sentinel = join(f.run, "called");
  writeFileSync(
    f.script,
    `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(sentinel)},'called');`,
  );
  const result = await runVerifier(f.bench, 'node "check answer.mjs', f.run);
  assert.equal(result.exitCode, null);
  assert.match(result.error!, /VERIFIER_COMMAND_ERROR/);
  assert.throws(() => readFileSync(sentinel));
  writeFileSync(join(f.bench, "prompt.md"), "Inspect.");
  mkdirSync(join(f.bench, "fixture"));
  for (const verifier of [
    'node "../outside dir/check.mjs"',
    '"../outside dir/node" script',
    'node "check answer.mjs',
  ]) {
    writeFileSync(
      join(f.bench, "bench.json"),
      JSON.stringify({
        schemaVersion: 1,
        tasks: [{ id: "t", fixture: "fixture", prompt: "prompt.md", verifier }],
      }),
    );
    assert.throws(() => loadBench(f.bench), /relative path inside|unterminated quote/);
  }
});

for (const [name, source] of [
  ["missing entry", null],
  ["missing grader dependency", "import './absent.mjs';"],
  ["syntax", "const broken = ;"],
  ["reference", "missingGraderFunction();"],
  ["type", "null.check();"],
  ["uncaught error", "throw new Error('broken grader');"],
  [
    "error after summary",
    "console.log(JSON.stringify({passed:true}));throw new Error('after summary');",
  ],
] as const)
  test(`a direct Node verifier ${name} is an infrastructure error with its real exit code retained`, async (t) => {
    const f = fixture(t);
    if (source !== null) writeFileSync(f.script, source);
    const result = await runVerifier(f.bench, 'node "check answer.mjs"', f.run);
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(result.exitCode, null);
    assert.match(result.error!, /VERIFIER_RUNTIME_ERROR/);
    assert.match(result.output, /Error/);
  });

for (const [name, source] of [
  ["plain exit one", "process.exit(1);"],
  ["legacy exit seven", "process.exit(7);"],
  [
    "normal JSON failure",
    "console.log(JSON.stringify({passed:false,error:'missing _output.md'}));process.exit(1);",
  ],
  ["assertion failure", "import assert from 'node:assert/strict';assert.equal(1,2);"],
  ["TAP assertion failure", null],
] as const)
  test(`${name} remains a graded failure`, async (t) => {
    const f = fixture(t);
    if (source === null)
      writeFileSync(
        join(f.bench, "test.mjs"),
        "import{test}from'node:test';import assert from'node:assert/strict';test('incorrect answer',()=>assert.equal(1,2));",
      );
    writeFileSync(
      f.script,
      source ??
        "import{spawnSync}from'node:child_process';const result=spawnSync(process.execPath,['--test','test.mjs'],{encoding:'utf8'});process.stdout.write(result.stdout);process.stderr.write(result.stderr);process.exit(result.status);",
    );
    const result = await runVerifier(f.bench, 'node "check answer.mjs"', f.run);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.error, null, result.output);
  });

for (const [name, source] of [
  ["syntax", "const broken = ;"],
  ["type", "null.check();"],
  ["import", "import './missing.mjs';"],
] as const) {
  test(`a ${name} error in the candidate workspace remains a graded failure`, async (t) => {
    const f = fixture(t);
    writeFileSync(join(f.run, "candidate.mjs"), source);
    writeFileSync(
      f.script,
      "import{join}from'node:path';import{pathToFileURL}from'node:url';await import(pathToFileURL(join(process.argv[2],'candidate.mjs')).href);",
    );
    const result = await runVerifier(f.bench, 'node "check answer.mjs"', f.run);
    assert.equal(result.exitCode, 1);
    assert.equal(result.error, null, result.output);
  });
}

test("a wrapper can grade a child exception without that exception overriding its final verdict", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.bench, "child.mjs"),
    "throw new Error('a deliberately graded child crash');",
  );
  writeFileSync(
    f.script,
    "import{spawnSync}from'node:child_process';const child=spawnSync(process.execPath,['child.mjs'],{encoding:'utf8'});process.stdout.write(child.stderr);console.log(JSON.stringify({passed:false}));process.exit(1);",
  );
  const result = await runVerifier(f.bench, 'node "check answer.mjs"', f.run);
  assert.equal(result.exitCode, 1);
  assert.equal(result.error, null, result.output);
});

test("mentioning the candidate directory in a grader exception does not change its stack ownership", async (t) => {
  const f = fixture(t);
  writeFileSync(f.script, "throw new Error('Unable to grade '+process.argv[2]);");
  const result = await runVerifier(f.bench, 'node "check answer.mjs"', f.run);
  assert.match(result.error!, /VERIFIER_RUNTIME_ERROR/);
});

test("explicit verifier errors override any exit/summary while malformed error messages cannot become grades", async (t) => {
  const f = fixture(t);
  for (const code of [0, 1, 7]) {
    writeFileSync(
      f.script,
      `console.log(JSON.stringify({passed:true}));console.log(JSON.stringify({schemaVersion:1,kind:'skillfit.verifier-error',message:'toolchain unavailable'}));process.exit(${code});`,
    );
    const result = await runVerifier(f.bench, 'node "check answer.mjs"', f.run);
    assert.equal(result.exitCode, code);
    assert.match(result.error!, /VERIFIER_REPORTED_ERROR: toolchain unavailable/);
  }
  writeFileSync(f.script, "console.log(JSON.stringify({kind:'skillfit.verifier-error'}));");
  assert.match(
    (await runVerifier(f.bench, 'node "check answer.mjs"', f.run)).error!,
    /VERIFIER_PROTOCOL_ERROR/,
  );
});
