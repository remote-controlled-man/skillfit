import assert from "node:assert/strict";
import { test } from "node:test";
import { codexCatalog, compareSkillCatalogs, type CatalogRequest } from "./skill-catalog.js";

const ID = "11111111-1111-4111-8111-111111111111";
const STARTED = Date.parse("2026-12-29T10:00:00.000Z");
const FINISHED = Date.parse("2026-12-29T10:05:00.000Z");
const AT = "2026-12-29T10:01:00.000Z";

function request(overrides: Partial<CatalogRequest> = {}): CatalogRequest {
  return {
    stdout: '{"type":"thread.started"}',
    workdir: "C:\\tmp\\trial",
    alias: "C:\\tmp\\alias",
    startedAtMs: STARTED,
    finishedAtMs: FINISHED,
    skillName: "subject",
    skillPath: "./.agents/skills/subject/SKILL.md",
    ...overrides,
  };
}

function rollout(cwd: string, roots: Record<string, string>, skills: string[]): string[] {
  const text = [
    "<skills_instructions>",
    "## Skills",
    "### Skill roots",
    ...Object.entries(roots).map(([key, dir]) => `- \`${key}\` = \`${dir}\``),
    "### Available skills",
    ...skills,
    "</skills_instructions>",
  ].join("\n");
  return [
    JSON.stringify({ type: "session_meta", timestamp: AT, payload: { id: ID, cwd } }),
    JSON.stringify({
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text }],
      },
    }),
    JSON.stringify({
      type: "response_item",
      payload: { type: "message", role: "user", content: [] },
    }),
  ];
}

test("Windows drive and directory casing differences still match workdir, alias and target Skill", () => {
  const req = request({ workdir: "C:\\tmp\\Trial", alias: "C:\\Users\\Real\\Alias" });
  const cases = [
    { cwd: "c:\\tmp\\trial", root: "c:\\TMP\\TRIAL\\.agents\\skills", rel: "subject/SKILL.md" },
    {
      cwd: "c:\\users\\real\\alias",
      root: "C:\\TMP\\trial\\.Agents\\Skills",
      rel: "Subject/SKILL.md",
    },
  ];
  for (const { cwd, root, rel } of cases) {
    const catalog = codexCatalog(
      rollout(cwd, { r0: root }, [`- subject: Subject (file: r0/${rel})`]),
      ID,
      req,
    );
    assert.ok(catalog, `${cwd} / ${root}`);
    assert.equal(catalog.target, true);
    assert.equal(catalog.sameNameElsewhere, false);
    assert.deepEqual(catalog.otherSkills, {});
  }
});

test("Windows bare drive root matches case-insensitively without accepting unrelated prefixes or drives", () => {
  const rootCatalog = codexCatalog(
    rollout("c:\\", { r0: "c:\\.agents\\skills" }, [
      "- subject: Subject (file: r0/subject/SKILL.md)",
    ]),
    ID,
    request({ workdir: "C:\\", alias: "C:\\" }),
  );
  assert.equal(rootCatalog?.target, true);
  assert.equal(rootCatalog?.sameNameElsewhere, false);

  assert.equal(
    codexCatalog(
      rollout("c:\\tmp\\trial-other", { r0: "c:\\tmp\\trial-other\\.agents\\skills" }, [
        "- subject: Subject (file: r0/subject/SKILL.md)",
      ]),
      ID,
      request(),
    ),
    undefined,
  );
  assert.equal(
    codexCatalog(
      rollout("D:\\tmp\\trial", { r0: "D:\\tmp\\trial\\.agents\\skills" }, [
        "- subject: Subject (file: r0/subject/SKILL.md)",
      ]),
      ID,
      request(),
    ),
    undefined,
  );
  const sibling = codexCatalog(
    rollout("c:\\tmp\\trial", { r0: "c:\\tmp\\trial-other\\.agents\\skills" }, [
      "- subject: Subject (file: r0/subject/SKILL.md)",
    ]),
    ID,
    request(),
  );
  assert.equal(sibling?.target, false);
  assert.equal(sibling?.sameNameElsewhere, true);
});

test("Windows catalog comparison folds drive/path casing for other Skills, plugins and duplicates", () => {
  const before = codexCatalog(
    rollout(
      "c:\\tmp\\trial",
      {
        r0: "c:\\tmp\\trial\\.agents\\skills",
        r1: "c:\\private\\plugins\\cache\\Market\\Widgets\\2.0\\skills",
      },
      [
        "- subject: Subject (file: r0/subject/SKILL.md)",
        "- widgets:one: Desc (file: r1/one/SKILL.md)",
      ],
    ),
    ID,
    request(),
  );
  const after = codexCatalog(
    rollout(
      "C:\\TMP\\TRIAL",
      {
        r0: "C:\\TMP\\TRIAL\\.agents\\skills",
        r1: "C:\\Private\\plugins\\cache\\market\\widgets\\2.0\\skills",
      },
      [
        "- subject: Subject (file: r0/subject/SKILL.md)",
        "- widgets:one: Desc (file: r1/one/SKILL.md)",
      ],
    ),
    ID,
    request(),
  );
  assert.ok(before && after);
  const comparison = compareSkillCatalogs(
    { ...before, source: "local-session" },
    { ...after, source: "local-session" },
    true,
  );
  assert.equal(comparison.status, "matched");
  assert.deepEqual(comparison.otherSkills, { added: 0, removed: 0 });
  assert.deepEqual(comparison.pluginSources, { added: 0, removed: 0 });

  assert.equal(
    codexCatalog(
      rollout(
        "c:\\tmp\\trial",
        { r0: "C:\\tmp\\trial\\.agents\\skills", r1: "c:\\TMP\\TRIAL\\.agents\\skills" },
        [
          "- subject: First (file: r0/subject/SKILL.md)",
          "- subject: Duplicate (file: r1/subject/SKILL.md)",
        ],
      ),
      ID,
      request(),
    ),
    undefined,
  );
  assert.equal(
    codexCatalog(
      rollout("c:\\tmp\\trial", { r0: "C:\\shared", r1: "c:\\Shared" }, [
        "- other: First (file: r0/a/SKILL.md)",
        "- other: Duplicate (file: r1/a/SKILL.md)",
      ]),
      ID,
      request(),
    ),
    undefined,
  );

  const wrongSkillNameCase = codexCatalog(
    rollout("c:\\tmp\\trial", { r0: "c:\\tmp\\trial\\.agents\\skills" }, [
      "- Subject: Wrong name case (file: r0/subject/SKILL.md)",
    ]),
    ID,
    request(),
  );
  assert.equal(wrongSkillNameCase?.target, false);
  assert.equal(wrongSkillNameCase?.sameNameElsewhere, false);
});

test("POSIX paths stay strictly case-sensitive across cwd, Skill roots, target path and identity", () => {
  const req = request({ workdir: "/tmp/Trial", alias: "/tmp/Alias" });
  assert.equal(
    codexCatalog(
      rollout("/tmp/trial", { r0: "/tmp/trial/.agents/skills" }, [
        "- subject: Subject (file: r0/subject/SKILL.md)",
      ]),
      ID,
      req,
    ),
    undefined,
  );
  const differentRoot = codexCatalog(
    rollout("/tmp/Trial", { r0: "/tmp/trial/.agents/skills" }, [
      "- subject: Subject (file: r0/subject/SKILL.md)",
    ]),
    ID,
    req,
  );
  assert.equal(differentRoot?.target, false);
  assert.equal(differentRoot?.sameNameElsewhere, true);

  const differentRel = codexCatalog(
    rollout("/tmp/Trial", { r0: "/tmp/Trial/.agents/skills" }, [
      "- subject: Subject (file: r0/Subject/SKILL.md)",
    ]),
    ID,
    req,
  );
  assert.equal(differentRel?.target, false);
  assert.equal(differentRel?.sameNameElsewhere, true);

  const both = codexCatalog(
    rollout(
      "/tmp/Trial",
      { r0: "/tmp/Trial/.agents/skills", r1: "/private/Skills", r2: "/private/skills" },
      [
        "- subject: Subject (file: r0/subject/SKILL.md)",
        "- other: Upper (file: r1/a/SKILL.md)",
        "- other: Lower (file: r2/a/SKILL.md)",
      ],
    ),
    ID,
    req,
  );
  assert.ok(both);
  assert.equal(both.target, true);
  assert.equal(Object.keys(both.otherSkills).length, 2);
});

test("empty workdir or alias never acts as POSIX root, while explicit root and C:\\\\ still work", () => {
  const emptyAliasReq = request({ workdir: "/tmp/trial", alias: "" });
  assert.equal(
    codexCatalog(
      rollout("/", { r0: "/.agents/skills" }, ["- subject: Subject (file: r0/subject/SKILL.md)"]),
      ID,
      emptyAliasReq,
    ),
    undefined,
  );
  assert.equal(
    codexCatalog(
      rollout("", { r0: "/.agents/skills" }, ["- subject: Subject (file: r0/subject/SKILL.md)"]),
      ID,
      emptyAliasReq,
    ),
    undefined,
  );
  assert.equal(
    codexCatalog(
      rollout("/", { r0: "/.agents/skills" }, ["- subject: Subject (file: r0/subject/SKILL.md)"]),
      ID,
      request({ workdir: "", alias: "" }),
    ),
    undefined,
  );

  const outsideRoot = codexCatalog(
    rollout("/tmp/trial", { r0: "/", r1: "/private/skills" }, [
      "- subject: Root (file: r0/.agents/skills/subject/SKILL.md)",
      "- other: Global (file: r1/a/SKILL.md)",
    ]),
    ID,
    emptyAliasReq,
  );
  const normalAlias = codexCatalog(
    rollout("/tmp/trial", { r0: "/", r1: "/private/skills" }, [
      "- subject: Root (file: r0/.agents/skills/subject/SKILL.md)",
      "- other: Global (file: r1/a/SKILL.md)",
    ]),
    ID,
    request({ workdir: "/tmp/trial", alias: "/tmp/trial" }),
  );
  assert.ok(outsideRoot && normalAlias);
  assert.equal(outsideRoot.target, false);
  assert.equal(outsideRoot.sameNameElsewhere, true);
  assert.deepEqual(outsideRoot.otherSkills, normalAlias.otherSkills);

  const posixRoot = codexCatalog(
    rollout("/", { r0: "/" }, ["- subject: Subject (file: r0/.agents/skills/subject/SKILL.md)"]),
    ID,
    request({ workdir: "/", alias: "" }),
  );
  assert.equal(posixRoot?.target, true);
  assert.equal(posixRoot?.sameNameElsewhere, false);
  const posixRootSubdir = codexCatalog(
    rollout("/", { r0: "/.agents/skills" }, ["- subject: Subject (file: r0/subject/SKILL.md)"]),
    ID,
    request({ workdir: "/", alias: "" }),
  );
  assert.equal(posixRootSubdir?.target, true);
  assert.equal(posixRootSubdir?.sameNameElsewhere, false);
  assert.equal(
    codexCatalog(
      rollout("", { r0: "/" }, ["- subject: Subject (file: r0/.agents/skills/subject/SKILL.md)"]),
      ID,
      request({ workdir: "/", alias: "" }),
    ),
    undefined,
  );

  const doubleSlashDrive = codexCatalog(
    rollout("c:\\\\", { r0: "c:\\\\" }, [
      "- subject: Subject (file: r0/.agents/skills/subject/SKILL.md)",
    ]),
    ID,
    request({ workdir: "C:\\\\", alias: "" }),
  );
  assert.equal(doubleSlashDrive?.target, true);
  assert.equal(doubleSlashDrive?.sameNameElsewhere, false);
});
