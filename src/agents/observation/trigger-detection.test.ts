import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TriggerObserver,
  observesSkillRead,
  triggerDetection,
  parseTriggerDetection,
  parseTriggerEvidence,
  type StreamWireShape,
} from "./trigger-detection.js";

const terminal = { type: "result", subtype: "success", is_error: false };
function observe(
  shape: StreamWireShape | undefined,
  events: Record<string, unknown>[],
  succeeded = true,
  extra = {},
) {
  const observer = new TriggerObserver({
    wireShape: shape,
    toolName: "Skill",
    skillKey: "skill",
    identities: ["review"],
    skillPaths: [".agents/skills/review/SKILL.md"],
    workdir: "/repo",
    ...extra,
  });
  const header =
    shape === "content-blocks"
      ? [{ type: "system", subtype: "init" }]
      : shape === "codex-items"
        ? [{ type: "thread.started" }]
        : [];
  [...header, ...events].forEach((event, i) => observer.event(event, i + 1));
  return observer.finish(succeeded);
}
function claude(input: unknown) {
  return { type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input }] } };
}
function kimi(args: unknown) {
  return { role: "assistant", tool_calls: [{ function: { name: "Skill", arguments: args } }] };
}

test("Skill identity uses the exact designated argument, including JSON-encoded strings", () => {
  for (const shape of ["content-blocks", "flat-tool-call"] as const) {
    for (const input of [{ skill: "review" }, JSON.stringify({ skill: "review" })]) {
      const result = observe(
        shape,
        shape === "content-blocks"
          ? [claude(input), terminal]
          : [kimi(input), { role: "assistant", content: "done" }],
      );
      assert.deepEqual(result, {
        status: "observed",
        complete: true,
        matchedIdentity: "review",
        eventLines: [shape === "content-blocks" ? 2 : 1],
      });
    }
    for (const input of [
      { skill: "review-extra" },
      { skill: "other", args: "review" },
      { skill: "my-review" },
      { skill: "plugin:review" },
    ]) {
      const events =
        shape === "content-blocks"
          ? [claude(input), terminal]
          : [kimi(JSON.stringify(input)), { role: "assistant", content: "done" }];
      assert.equal(observe(shape, events).status, "not-observed");
    }
  }
});

test("Only explicitly registered aliases and namespaced identities can match", () => {
  assert.equal(
    observe("content-blocks", [claude({ skill: "plugin:review" }), terminal], true, {
      identities: ["review", "plugin:review"],
    }).status,
    "observed",
  );
  assert.equal(
    observe("content-blocks", [claude({ skill: "other:review" }), terminal], true, {
      identities: ["review", "plugin:review"],
    }).status,
    "not-observed",
  );
  assert.equal(
    observe("content-blocks", [claude({ id: "review", skill: "other" }), terminal], true, {
      skillKey: "id",
    }).status,
    "observed",
  );
});

test("Malformed Skill identities are unknown rather than negative even after a normal terminal", () => {
  for (const input of [null, [], {}, { args: "review" }, { skill: 3 }, "{broken", '"review"']) {
    assert.equal(observe("content-blocks", [claude(input), terminal]).status, "unknown");
    assert.equal(
      observe("flat-tool-call", [kimi(input), { role: "assistant", content: "done" }]).status,
      "unknown",
    );
  }
});

test("Negative observations require a recognizable format, a normal terminal and successful process", () => {
  for (const shape of ["content-blocks", "codex-items", "flat-tool-call"] as const) {
    assert.equal(observe(shape, [{ anything: true }]).status, "unknown");
  }
  assert.equal(
    observe(undefined, [
      { type: "assistant", message: { content: [{ type: "text", text: "done" }] } },
    ]).status,
    "unknown",
  );
  assert.equal(observe(undefined, [terminal]).status, "unknown");
  assert.equal(
    observe(undefined, [{ type: "system", subtype: "init" }, terminal]).status,
    "not-observed",
  );
  assert.equal(observe(undefined, [{ type: "turn.completed" }]).status, "unknown");
  assert.equal(observe("content-blocks", [terminal], false).status, "unknown");
  assert.equal(observe("content-blocks", [{ type: "result", is_error: true }]).status, "unknown");
  assert.equal(
    observe("flat-tool-call", [kimi({ skill: "other" }), { role: "tool", content: "done" }]).status,
    "unknown",
  );
  assert.equal(
    observe("codex-items", [{ type: "turn.completed" }, { type: "turn.started" }]).status,
    "unknown",
  );
  assert.equal(
    observe("content-blocks", [terminal, { role: "assistant", content: "different format" }])
      .status,
    "unknown",
  );
  assert.equal(observe("content-blocks", [terminal, { type: "stream_event" }]).status, "unknown");
  assert.equal(
    observe("flat-tool-call", [
      { role: "assistant", content: "cut short", finish_reason: "length" },
    ]).status,
    "unknown",
  );
});

test("Positive observations survive truncation or failure without claiming complete coverage", () => {
  for (const succeeded of [true, false]) {
    const result = observe("content-blocks", [claude({ skill: "review" })], succeeded);
    assert.deepEqual(result, {
      status: "observed",
      complete: false,
      matchedIdentity: "review",
      eventLines: [2],
    });
  }
});

test("Codex read observations accept literal registered paths, quotes and supported shell wrappers", () => {
  const paths = [".agents/skills/review/SKILL.md"];
  for (const command of [
    "cat .agents/skills/review/SKILL.md",
    "sed -n '1,200p' /repo/.agents/skills/review/SKILL.md",
    "bash -lc 'cat ./.agents/skills/review/SKILL.md'",
  ])
    assert.ok(observesSkillRead(command, paths, "/repo"));
  assert.ok(
    observesSkillRead(
      "powershell -Command \"Get-Content -Raw 'C:\\repo\\.agents\\skills\\review\\SKILL.md'\"",
      ["C:/repo/.agents/skills/review/SKILL.md"],
      "/repo",
    ),
  );
  assert.ok(
    observesSkillRead(
      "cat '/repo with spaces/.agents/skills/review/SKILL.md'",
      paths,
      "/repo with spaces",
    ),
  );
  assert.ok(
    observesSkillRead(
      "cat /repo\\ with\\ spaces/.agents/skills/review/SKILL.md",
      paths,
      "/repo with spaces",
    ),
  );
  assert.ok(
    observesSkillRead('powershell -Command "type .agents/skills/review/SKILL.md"', paths, "/repo"),
  );
  assert.equal(
    observesSkillRead("bash -lc 'type .agents/skills/review/SKILL.md'", paths, "/repo"),
    false,
  );
});

test("Codex path mentions, searches, different directories and suffix collisions are not reads of this Skill", () => {
  for (const command of [
    "echo '.agents/skills/review/SKILL.md'",
    "printf '%s' '.agents/skills/review/SKILL.md'",
    "# cat .agents/skills/review/SKILL.md",
    "rg review .agents/skills/review/SKILL.md",
    "cat /other/.agents/skills/review/SKILL.md",
    "cat .agents/skills/review-extra/SKILL.md",
    "cat src/skills/review/SKILL.md",
    "cat README.md",
  ]) {
    assert.equal(
      observesSkillRead(command, [".agents/skills/review/SKILL.md"], "/repo"),
      false,
      command,
    );
  }
});

test("Codex recognizes literal reads in a successful POSIX && chain", () => {
  const skill = ".agents/skills/review/SKILL.md";
  function completed(command: string) {
    return {
      type: "item.completed",
      item: { type: "command_execution", command, exit_code: 0, status: "completed" },
    };
  }
  for (const command of [
    "/bin/zsh -lc 'cat AGENTS.md && cat .agents/skills/review/SKILL.md && git status --short'",
    "/bin/zsh -lc \"pwd&&sed -n '1,200p' .agents/skills/review/SKILL.md\"",
  ]) {
    assert.deepEqual(
      observe("codex-items", [completed(command), { type: "turn.completed" }]),
      { status: "observed", complete: true, matchedIdentity: "review", eventLines: [2] },
      command,
    );
  }
  for (const command of [
    "/bin/zsh -lc 'cat AGENTS.md && git status --short'",
    `/bin/zsh -lc "echo 'pwd && cat ${skill}' && cat README.md"`,
    `/bin/zsh -lc "echo 'pwd && cat ${skill}'"`,
  ]) {
    assert.equal(
      observe("codex-items", [completed(command), { type: "turn.completed" }]).status,
      "not-observed",
      command,
    );
  }
});

test("Codex requires complete successful command evidence for && and leaves ambiguous syntax unknown", () => {
  const skill = ".agents/skills/review/SKILL.md";
  const item = {
    id: "read",
    type: "command_execution",
    command: `sh -c 'cat README.md && cat ${skill}'`,
  };
  const started = { type: "item.started", item };
  const terminal = { type: "turn.completed" };
  const completed = {
    type: "item.completed",
    item: { ...item, status: "completed", exit_code: 0 },
  };
  for (const events of [
    [started, terminal],
    [started, { type: "item.completed", item }, terminal],
    [
      started,
      { type: "item.completed", item: { ...item, status: "failed", exit_code: 1 } },
      terminal,
    ],
    [{ ...started, item: { ...item, command: "cat README.md" } }, completed, terminal],
  ]) {
    assert.deepEqual(observe("codex-items", events), {
      status: "unknown",
      complete: false,
      matchedIdentity: null,
      eventLines: [],
    });
  }
  assert.deepEqual(observe("codex-items", [started, completed]), {
    status: "observed",
    complete: false,
    matchedIdentity: "review",
    eventLines: [3],
  });
  for (const chain of [
    `cd elsewhere && cat ${skill}`,
    `cat README.md | head -1 && cat ${skill}`,
    `echo sample \\&& cat ${skill}`,
    `cat README.md &&& cat ${skill}`,
    `&& cat ${skill}`,
    `cat ${skill} &&`,
    `echo "open && cat ${skill}`,
  ]) {
    const event = { ...completed, item: { ...completed.item, command: `sh -c '${chain}'` } };
    assert.equal(observe("codex-items", [event, terminal]).status, "unknown", chain);
  }
});

test("Codex confirms escaped printf separators only with a successful registered read and its full returned body", () => {
  const path = ".agents/skills/review/SKILL.md";
  const body = "---\nname: review\n---\nCheck the public contract.\n";
  const command = String.raw`/bin/zsh -lc "cat ${path} && printf '\\n--- notes ---\\n' && cat NOTES.md"`;
  const item = {
    type: "command_execution",
    command,
    status: "completed",
    exit_code: 0,
    aggregated_output: body + "\n--- notes ---\nOther instructions.",
  };
  const detect = (changes = {}, installedSkillBody: string | undefined = body) =>
    observe(
      "codex-items",
      [{ type: "item.completed", item: { ...item, ...changes } }, { type: "turn.completed" }],
      true,
      { installedSkillBody },
    );
  assert.deepEqual(detect(), {
    status: "observed",
    complete: true,
    matchedIdentity: "review",
    eventLines: [2],
  });
  for (const changes of [
    { exit_code: 1 },
    { status: "failed" },
    { exit_code: undefined },
    { aggregated_output: undefined },
    { aggregated_output: body.slice(0, -4) },
    { aggregated_output: body.replace("public", "private") },
    { command: command.replace(path, "other/" + path) },
    { command: command.replace("cat ", "echo ") },
    { command: command.replace("cat ", "cd elsewhere && cat ") },
    { command: command.replace("cat NOTES.md", "cat NOTES.md | head") },
  ])
    assert.equal(detect(changes).status, "unknown", JSON.stringify(changes));
  assert.equal(detect({}, "").status, "unknown");
});

test("Codex confirms a semicolon list only with the full registered Skill in its successful return", () => {
  const path = ".agents/skills/review/SKILL.md";
  const body = "---\nname: review\n---\nCheck the public contract.\n";
  const command = `/bin/zsh -lc 'cat GUIDE.md; cat ${path}; cat changes.diff'`;
  const item = {
    type: "command_execution",
    command,
    status: "completed",
    exit_code: 0,
    aggregated_output: "Other instructions.\n" + body + "diff --git a/file b/file\n",
  };
  const detect = (changes = {}, extra = { installedSkillBody: body }) =>
    observe(
      "codex-items",
      [{ type: "item.completed", item: { ...item, ...changes } }, { type: "turn.completed" }],
      true,
      extra,
    );
  assert.deepEqual(detect(), {
    status: "observed",
    complete: true,
    matchedIdentity: "review",
    eventLines: [2],
  });
  // A successful last command cannot attest to the preceding reads.
  for (const changes of [
    { exit_code: 1 },
    { status: "failed" },
    { exit_code: undefined },
    { aggregated_output: undefined },
    { aggregated_output: "cat: " + path + ": No such file or directory\nother text" },
    { aggregated_output: body + "cat: " + path + ": Permission denied\n" },
    { aggregated_output: "no newline" + "cat: " + path + ": Permission denied\n" + body },
    { command: command.replace("cat " + path, "cat -n " + path) },
    { command: command.replace("cat " + path, "cat ../" + path) },
    { command: command.replace("cat " + path, "cat $HOME/" + path) },
    { command: command.replace("cat GUIDE.md", 'cat "ignored; cat example"') },
    { aggregated_output: body.slice(0, -4) },
    { aggregated_output: body.replace("public", "private") },
    { command: command.replace(path, "other/" + path) },
    { command: command.replace("cat GUIDE.md", "cd elsewhere") },
    { command: command.replace("cat GUIDE.md", "echo sample") },
    { command: command.replace("cat changes.diff", "cat changes.diff | head") },
    { command: command.replace(";", ";;") },
    { command: `sh -c 'echo "cat GUIDE.md; cat ${path}; cat changes.diff"'` },
    { command: command.replace("/bin/zsh -lc", "pwsh -Command") },
  ])
    assert.equal(detect(changes).status, "unknown", JSON.stringify(changes));
  assert.equal(detect({}, { installedSkillBody: "" }).status, "unknown");
  assert.equal(observesSkillRead(command, [path], "/repo"), null);
});

test("Codex does not infer a Skill read from an explicitly failed standalone command", () => {
  const command = "cat .agents/skills/review/SKILL.md";
  const completed = (outcome: { status?: string; exit_code?: number }) => ({
    type: "item.completed",
    item: { id: "read", type: "command_execution", command, ...outcome },
  });
  const terminal = { type: "turn.completed" };
  for (const outcome of [{ exit_code: 1 }, { status: "failed" }]) {
    assert.deepEqual(observe("codex-items", [completed(outcome), terminal]), {
      status: "unknown",
      complete: false,
      matchedIdentity: null,
      eventLines: [],
    });
  }
  for (const outcome of [{ status: "completed", exit_code: 0 }, {}]) {
    assert.equal(observe("codex-items", [completed(outcome), terminal]).status, "observed");
  }
  assert.equal(
    observe("codex-items", [completed({ exit_code: 1 }), completed({ exit_code: 0 }), terminal])
      .status,
    "observed",
  );
});

test("Shell expressions and unsupported reads stay unknown instead of being evaluated", () => {
  for (const command of [
    'cat "$SKILL/SKILL.md"',
    "echo x; cat .agents/skills/review/SKILL.md",
    "cat .agents/skills/*/SKILL.md",
    "python -c \"open('.agents/skills/review/SKILL.md').read()\"",
    "cat < .agents/skills/review/SKILL.md",
    'cat "unterminated',
    "cat README.md # .agents/skills/review/SKILL.md",
    "cat ~/../.agents/skills/review/SKILL.md",
    "cat %OTHER%/../.agents/skills/review/SKILL.md",
    "cat link/../.agents/skills/review/SKILL.md",
  ])
    assert.equal(
      observesSkillRead(command, [".agents/skills/review/SKILL.md"], "/repo"),
      null,
      command,
    );
  if (process.platform !== "win32")
    assert.equal(
      observesSkillRead(
        "cat .agents\\skills\\review\\SKILL.md",
        [".agents/skills/review/SKILL.md"],
        "/repo",
      ),
      null,
    );
});

test("Windows absolute short-name paths are literal reads, while home expansion remains unknown", () => {
  const root = "C:/Users/RUNNER~1/AppData/Local/Temp/work";
  const path = `${root}/.agents/skills/review/SKILL.md`;
  const command = `powershell -Command "Get-Content -LiteralPath '${path}'"`;
  assert.equal(observesSkillRead(command, [".agents/skills/review/SKILL.md"], root), path);
  assert.equal(
    observesSkillRead(command, [".agents/skills/review/SKILL.md"], `${root}-other`),
    false,
  );
  assert.equal(
    observesSkillRead(
      "powershell -Command \"Get-Content '~/.agents/skills/review/SKILL.md'\"",
      [".agents/skills/review/SKILL.md"],
      root,
    ),
    null,
  );
});

test("Registered reads resolve the disposable workdir alias without accepting a different directory", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillfit-trigger-path-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actual = join(root, "actual"),
    alias = join(root, "alias");
  mkdirSync(actual);
  symlinkSync(actual, alias, "junction");
  const path = `${realpathSync(actual).replaceAll("\\", "/")}/.agents/skills/review/SKILL.md`;
  assert.ok(observesSkillRead(`cat '${path}'`, [".agents/skills/review/SKILL.md"], alias));
  assert.equal(
    observesSkillRead(`cat '${path}'`, [".agents/skills/review/SKILL.md"], join(root, "different")),
    false,
  );
});

test("Versioned observation metadata and evidence reject contradictory or unsupported declarations", () => {
  const detection = triggerDetection("content-blocks", ["review"]);
  assert.deepEqual(parseTriggerDetection(detection), detection);
  assert.equal(parseTriggerDetection(undefined), null);
  assert.throws(() => parseTriggerDetection({ ...detection, schemaVersion: 3 }), /Unsupported/);
  assert.throws(
    () => parseTriggerDetection({ ...detection, method: "skill-file-read-command" }),
    /method/,
  );
  assert.throws(
    () =>
      parseTriggerEvidence(
        { status: "not-observed", complete: false, matchedIdentity: null, eventLines: [] },
        detection,
      ),
    /contradicts/,
  );
  assert.throws(
    () =>
      parseTriggerEvidence(
        { status: "observed", complete: true, matchedIdentity: "review-extra", eventLines: [1] },
        detection,
      ),
    /contradicts/,
  );
  assert.throws(
    () =>
      parseTriggerEvidence(
        { status: "observed", complete: true, matchedIdentity: "review", eventLines: [2, 1] },
        detection,
      ),
    /Invalid/,
  );
});
