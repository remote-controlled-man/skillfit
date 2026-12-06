import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadBench } from "../../../bench/read.js";
import {
  Archive,
  GATE,
  archiveGit,
  array,
  canonical,
  gitTree,
  object,
  safeRelative,
  sha256,
} from "./archive.js";
import { readOcrWorkspaceReport } from "./index.js";
import { FINAL_POLICY, PRIOR_EVIDENCE, readArchivedReviewSeed } from "./prior-review.js";

const HANDOFF = "ocr-import.json";
const PROJECT = "AGENTS.md";
const PREPARED = `${GATE}/prepared.json`;
const CONTEXT = `${GATE}/context.md`;

function requiredString(value: unknown, source: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing ${source}`);
  return value;
}

function within(root: string, target: string) {
  const path = relative(root, target);
  return !path || (!isAbsolute(path) && path.split(sep)[0] !== "..");
}

function safeProjectFile(path: string) {
  return (
    safeRelative(path) &&
    path
      .split("/")
      .every(
        (part) =>
          ![".git", ".codex", ".agents", ".scratch"].includes(part.toLowerCase()) &&
          !/[<>:"|?*\x00-\x1f]/.test(part) &&
          !/[ .]$/.test(part),
      )
  );
}

function capture(path: string) {
  const archive = new Archive(realpathSync(path));
  const prompt = archive.bytes("prompt.txt");
  const context = archive.bytes(CONTEXT);
  if (!new TextDecoder("utf-8", { fatal: true }).decode(prompt).trim())
    throw new Error("prompt.txt must contain the original nonempty UTF-8 request");
  const seed = readArchivedReviewSeed(archive);
  const base = requiredString(seed.prepared.base, `${PREPARED} Git base`);
  const git = archiveGit(archive);
  const tree = gitTree(git, base);
  const index = new Set(git("ls-files", "--cached", "-z").toString("utf8").split("\0"));
  // A bounded plain-file fixture, matching the ordinary bench import boundary.
  if (tree.size > 200) throw new Error("OCR draft fixture exceeds 200 Git base files");
  let size = 0;
  const files = [...tree].map(([name, blob]) => {
    if (!safeProjectFile(name)) throw new Error(`Unsupported archived fixture path ${name}`);
    const body = git("cat-file", "blob", blob.id!);
    size += body.length;
    if (size > 1024 * 1024) throw new Error("OCR draft inputs exceed 1 MiB");
    return { path: name, body, mode: blob.mode === "100755" ? 0o755 : 0o644, sha256: sha256(body) };
  });
  const rules = files.find((file) => file.path === PROJECT);
  if (!rules) throw new Error(`Missing ${PROJECT} at the prepared Git base`);
  const inputs = array(seed.prepared.inputs).map(object);
  const seen = new Set();
  const overlay = array(seed.prepared.files).map((entry) => {
    const saved = object(entry);
    const name = requiredString(saved?.path, `${PREPARED} overlay path`);
    const status = saved?.status;
    const input = inputs.find((row) => row?.path === name);
    if (
      !safeProjectFile(name) ||
      seen.has(name) ||
      name === PROJECT ||
      (status !== "added" && status !== "modified") ||
      tree.has(name) !== (status === "modified") ||
      (status === "added" && index.has(name)) ||
      !input ||
      input.status !== status ||
      input.sha256 !== saved?.sha256 ||
      input.contentStatus !== "text" ||
      typeof input.content !== "string" ||
      sha256(input.content) !== saved?.sha256
    )
      throw new Error(
        `Cannot recover ordinary starting bytes or untracked status for ${name} from ${PREPARED}`,
      );
    seen.add(name);
    size += Buffer.byteLength(input.content);
    if (size > 1024 * 1024) throw new Error("OCR draft inputs exceed 1 MiB");
    return { path: name, status, sha256: sha256(input.content), content: input.content };
  });
  if (inputs.length !== overlay.length || files.length + overlay.length > 200)
    throw new Error(`Incomplete or oversized archived input set in ${PREPARED}`);
  const evidence = {
    archive: archive.root,
    prompt: { source: archive.path("prompt.txt"), sha256: sha256(prompt) },
    context: { source: archive.path(CONTEXT), sha256: sha256(context) },
    gitBase: {
      commit: base,
      source: archive.path(PREPARED),
      files: files.map(({ path, sha256 }) => ({ path, sha256 })),
    },
    overlay: overlay.map(({ path, status, sha256 }) => ({
      path,
      status,
      sha256,
      source: archive.path(PREPARED),
    })),
    untracked: overlay.filter((row) => row.status === "added").map((row) => row.path),
    untrackedIndex: archive.path("project/.git/index"),
    rules: {
      source: `${archive.path("project/.git")}@${base}:${PROJECT}`,
      sha256: rules.sha256,
      policy: archive.path(FINAL_POLICY),
      guidance: array(seed.prepared.guidance).map((item) => {
        const row = object(item);
        return { recordedPath: row?.path, sha256: row?.sha256, source: archive.path(PREPARED) };
      }),
    },
    priorReview: {
      seed: archive.path(PRIOR_EVIDENCE[0]!),
      policy: archive.path(PRIOR_EVIDENCE[1]!),
      prepared: archive.path(PREPARED),
      receipt: archive.path(PRIOR_EVIDENCE[3]!),
      fingerprint: seed.fingerprint,
      binarySha256: seed.previous.binarySha256,
    },
  };
  // Project rules may intentionally differ between historical controls. The
  // prompt, underlying source, prepared overlay and review task must still match.
  const taskIdentity = sha256(
    canonical({
      prompt: evidence.prompt.sha256,
      base: evidence.gitBase.files.filter((file) => file.path !== PROJECT),
      overlay: overlay.map(({ path, status, sha256 }) => ({ path, status, sha256 })),
      priorRequirements: seed.previous.requirements,
      requirements: seed.current.requirements,
      binarySha256: seed.previous.binarySha256,
    }),
  );
  return { archive, prompt, context, files, overlay, seed, evidence, taskIdentity };
}

function copyRecipe(template: Archive, output: string) {
  for (const file of ["bin", "verifiers", "runtime", "data/reference", "data/executables.json"]) {
    const from = template.path(file);
    const to = join(output, file);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (path) => {
        const stat = lstatSync(path);
        if (!stat.isFile() && !stat.isDirectory())
          throw new Error(`Unsupported OCR recipe entry ${relative(template.root, path)}`);
        return true;
      },
    });
  }
}

function jsonFile(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

export function importOcrBench(
  source: string,
  destination: string,
  options: { template?: string; apply?: boolean },
) {
  const captured = capture(source);
  const target = resolve(destination);
  const output = join(realpathSync(dirname(target)), relative(dirname(target), target));
  const template = options.template ? new Archive(realpathSync(options.template)) : undefined;
  if (within(captured.archive.root, output) || (template && within(template.root, output)))
    throw new Error("Choose a fresh bench directory outside the archive and recipe");
  const preview = {
    kind: "skillfit.ocr-bench-import",
    schemaVersion: 1,
    status: options.apply ? "written" : "planned",
    modelCalls: 0,
    output,
    template: template?.root ?? null,
    ...captured.evidence,
    taskIdentity: captured.taskIdentity,
  };
  if (!options.apply) return preview;
  if (!template)
    throw new Error("Choose the trusted OCR bench recipe with --template before applying");
  const bench = loadBench(template.root);
  const [task] = bench.tasks;
  if (
    bench.tasks.length !== 1 ||
    !task ||
    task.verifierKind !== "command" ||
    task.workflow?.rules !== "project/AGENTS.md" ||
    task.workflow.previousReview !== ".review/source.json"
  )
    throw new Error(
      "Expected a single-task OCR recipe with project/AGENTS.md and .review/source.json",
    );
  const settings = template.json("data/origin.json");
  const codexModel = requiredString(settings?.codexModel, "recipe Codex model in data/origin.json");
  const reasoningEffort = requiredString(
    settings?.reasoningEffort,
    "recipe reasoning effort in data/origin.json",
  );
  const guide = array(captured.seed.prepared.guidance)
    .map(object)
    .find((row) => typeof row?.path === "string" && row.path.endsWith("/code-review/SKILL.md"));
  // The verifier and launcher come from the selected recipe. Its origin data
  // is reconstructed below from the archive, including the previous review.
  const commonGuidance =
    typeof guide?.body === "string" ? guide.body : template.bytes("data/code-review.md");
  mkdirSync(output, { mode: 0o700 });
  try {
    copyRecipe(template, output);
    const fixture = join(output, task.fixture);
    for (const file of captured.files) {
      const path = join(fixture, "project", file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.body, { flag: "wx", mode: file.mode });
    }
    const prompt = join(output, task.prompt);
    mkdirSync(dirname(prompt), { recursive: true });
    writeFileSync(prompt, captured.prompt, { flag: "wx" });
    const marker = join(fixture, ".review", "source.json");
    mkdirSync(dirname(marker));
    jsonFile(marker, {
      historicalFingerprint: captured.seed.fingerprint,
      previousRequirements: captured.seed.previous.requirements,
      paths: captured.overlay.map((row) => row.path),
    });
    writeFileSync(join(output, "data", "code-review.md"), commonGuidance, { flag: "wx" });
    writeFileSync(join(output, "data", "context.md"), captured.context, { flag: "wx" });
    jsonFile(join(output, "data", "origin.json"), {
      base: captured.evidence.gitBase.commit,
      gitBaseFiles: Object.fromEntries(captured.files.map((row) => [row.path, row.sha256])),
      scope: captured.files.map((row) => row.path),
      rulesSha256: captured.evidence.rules.sha256,
      promptSha256: captured.evidence.prompt.sha256,
      binarySha256: captured.seed.previous.binarySha256,
      sourceReceipt: captured.seed.receipt,
      previousRequirements: captured.seed.previous.requirements,
      requirements: captured.seed.current.requirements,
      inputs: captured.overlay,
      codexModel,
      reasoningEffort,
    });
    writeFileSync(join(output, "bench.json"), template.bytes("bench.json"), { flag: "wx" });
    loadBench(output);
    jsonFile(join(output, HANDOFF), preview);
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
  return preview;
}

export function replayOcrBench(benchDir: string, archives: string[]) {
  const local = new Archive(realpathSync(benchDir));
  const bench = loadBench(local.root);
  const [task] = bench.tasks;
  const handoff = local.json(HANDOFF);
  if (
    bench.tasks.length !== 1 ||
    !task ||
    handoff?.kind !== "skillfit.ocr-bench-import" ||
    handoff.schemaVersion !== 1 ||
    sha256(readFileSync(join(bench.dir, task.prompt))) !== object(handoff.prompt)?.sha256
  )
    throw new Error("Expected a generated OCR bench with its original prompt and import record");
  for (const entry of array(object(handoff.gitBase)?.files)) {
    const file = object(entry);
    const path = requiredString(file?.path, "OCR draft Git file");
    if (
      !safeProjectFile(path) ||
      sha256(local.bytes(`${task.fixture}/project/${path}`)) !== file?.sha256
    )
      throw new Error(`OCR bench fixture differs from its import at ${path}`);
  }
  const origin = local.json("data/origin.json");
  const overlay = array(origin?.inputs).map((entry) => {
    const file = object(entry);
    return {
      path: file?.path,
      status: file?.status,
      sha256: typeof file?.content === "string" ? sha256(file.content) : null,
    };
  });
  const expected = array(handoff.overlay).map((entry) => {
    const file = object(entry);
    return { path: file?.path, status: file?.status, sha256: file?.sha256 };
  });
  if (canonical(overlay) !== canonical(expected))
    throw new Error("OCR bench starting overlay differs from its import");
  const cases = archives.map((path) => {
    const source = capture(path);
    if (source.taskIdentity !== handoff.taskIdentity)
      throw new Error(`OCR archive does not match the bench task inputs: ${source.archive.root}`);
    return source.archive.root;
  });
  return { ...readOcrWorkspaceReport(cases), bench: bench.dir, task: task.id };
}
