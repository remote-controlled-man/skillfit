import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { EvaluationTargetKind } from "../../../resources/contracts.js";
import type { InputMode } from "../../measurement/paired-contract.js";
import {
  Archive,
  EVENTS,
  GATE,
  type Fields,
  type Worktree,
  canonical,
  isDigest,
  object,
  readJson,
  safeProjectFile,
  sha256,
  snapshot,
} from "./archive.js";
import { inspectOcrCase } from "./index.js";
import {
  FINAL_POLICY,
  PRIOR_EVIDENCE,
  type Policy,
  readTrialBase,
  reviewIdentity,
  reviewReceiptMatches,
} from "./prior-review.js";

export const BUNDLED_OCR_RUNTIME_VERSION = 1;
const ORIGIN = "data/origin.json";
const CONTEXT = "data/context.md";
const LOCAL_TOOL = "bin/tool.json";
const FINAL_SCOPE = "_ocr-final-scope.json";
const writeJson = (path: string, data: unknown) =>
  writeFileSync(path, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });

function requiredBytes(archive: Archive, path: string, subject: string) {
  try {
    return archive.bytes(path);
  } catch {
    throw new Error("Missing or unreadable " + subject + ": " + path + ".");
  }
}

export function readOcrRuntime(bench: string, startingProject?: string, compareRules = false) {
  const archive = new Archive(bench);
  const project = startingProject ? new Archive(startingProject) : undefined;
  const origin = archive.json(ORIGIN);
  if (!origin)
    throw new Error("Missing or invalid data/origin.json for the built-in OCR template.");
  const invalid = (field: string, expected: string): never => {
    throw new Error(ORIGIN + ": missing or invalid " + field + " (expected " + expected + ").");
  };
  if (origin.runtimeVersion !== BUNDLED_OCR_RUNTIME_VERSION)
    throw new Error(
      ORIGIN +
        ": unsupported or missing runtimeVersion. Regenerate the bench with bench import-ocr.",
    );
  const { functionalCommand, binarySha256, sourceFingerprint } = origin;
  const [executable, ...parameters] = Array.isArray(functionalCommand)
    ? (functionalCommand as unknown[])
    : [];
  if (
    typeof executable !== "string" ||
    !executable.trim() ||
    executable.includes("\0") ||
    !parameters.every((item): item is string => typeof item === "string" && !item.includes("\0"))
  )
    return invalid("functionalCommand", "command argv with an executable");
  const command: [string, ...string[]] = [executable, ...parameters];
  if (!isDigest(binarySha256)) return invalid("binarySha256", "archived OCR SHA-256");
  if (!isDigest(sourceFingerprint)) return invalid("sourceFingerprint", "prior review SHA-256");
  let archivedRulesSha256: string | undefined;
  if (compareRules) {
    const { rulesSha256 } = origin;
    if (!isDigest(rulesSha256)) return invalid("rulesSha256", "archived AGENTS.md SHA-256");
    const handoff = archive.json("ocr-import.json");
    if (
      handoff?.kind !== "skillfit.ocr-bench-import" ||
      handoff.schemaVersion !== 1 ||
      object(handoff.rules)?.sha256 !== rulesSha256 ||
      object(handoff.priorReview)?.fingerprint !== sourceFingerprint
    )
      throw new Error(
        "ocr-import.json does not bind the archived AGENTS.md SHA-256 to this prior review.",
      );
    archivedRulesSha256 = rulesSha256;
  }
  const baseFiles = object(origin.gitBaseFiles);
  if (!baseFiles || !Object.hasOwn(baseFiles, "AGENTS.md"))
    return invalid("gitBaseFiles", "the starting fixture files and SHA-256 hashes");
  for (const [path, digest] of Object.entries(baseFiles)) {
    if (!safeProjectFile(path) || !isDigest(digest))
      return invalid("gitBaseFiles", "a safe file path and SHA-256 for " + path);
    if (project && sha256(requiredBytes(project, path, "starting fixture file")) !== digest)
      throw new Error("Starting fixture SHA-256 mismatch for " + path + ".");
  }
  if (!Array.isArray(origin.inputs) || !origin.inputs.length)
    return invalid("inputs", "starting overlay entries");
  const seen = new Set<string>();
  const inputs = origin.inputs.map((entry, i) => {
    const { path, status, content, sha256: digest } = object(entry) ?? {};
    if (
      typeof path !== "string" ||
      !safeProjectFile(path) ||
      path === "AGENTS.md" ||
      seen.has(path)
    )
      return invalid("inputs[" + i + "].path", "a unique project file path");
    if (status !== "added" && status !== "modified")
      return invalid("inputs[" + i + "].status", "added or modified for " + path);
    if (Object.hasOwn(baseFiles, path) !== (status === "modified"))
      return invalid(
        "inputs[" + i + "].status",
        "a status consistent with the starting fixture for " + path,
      );
    if (project && status === "added") {
      try {
        project.path(path);
        throw new Error("Added overlay path already exists in the starting fixture: " + path + ".");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (typeof content !== "string")
      return invalid("inputs[" + i + "].content", "prepared text for " + path);
    if (!isDigest(digest) || digest !== sha256(content))
      return invalid("inputs[" + i + "].sha256", "a SHA-256 matching prepared text for " + path);
    seen.add(path);
    return { path, status, content, sha256: digest };
  });
  const sourceReceipt = object(origin.sourceReceipt);
  if (
    !sourceReceipt ||
    !isDigest(sourceReceipt.preparationSha256) ||
    !reviewReceiptMatches(sourceReceipt, sourceFingerprint, [...seen])
  )
    return invalid("sourceReceipt", "the prior OCR review of the starting overlay");
  const textField = (field: string) => {
    const value = origin[field];
    return typeof value === "string" ? value : invalid(field, "text");
  };
  const guidance = (field: string) => {
    const entries = origin[field];
    if (!Array.isArray(entries)) return invalid(field, "an array of archived guidance");
    return entries.map((entry, i) => {
      const { source, body } = object(entry) ?? {};
      if (typeof source !== "string" || !source.trim() || typeof body !== "string")
        return invalid(field + "[" + i + "]", "the guidance source and body");
      return { source, body };
    });
  };
  return {
    functionalCommand: command,
    binarySha256,
    sourceFingerprint,
    archivedRulesSha256,
    inputs,
    sourceReceipt,
    previousRequirements: textField("previousRequirements"),
    requirements: textField("requirements"),
    previousGuidance: guidance("previousGuidance"),
    currentGuidance: guidance("currentGuidance"),
    context: requiredBytes(archive, CONTEXT, "archived OCR context"),
  };
}

export function verifyOcrBinary(path: string, expected: string): void {
  if (sha256(readFileSync(path)) !== expected)
    throw new Error("The local OCR executable does not match the archived OCR binary SHA-256.");
}

export function supportsOcrWorkspace(
  input: InputMode,
  kind: EvaluationTargetKind,
  installed: boolean,
): boolean {
  return (
    process.platform !== "win32" &&
    input === "workspace" &&
    (kind === "rules" || (kind === "skill" && installed))
  );
}

export function readOcrProjectRulesSha256(dir: string): string {
  if (existsSync(join(dir, "AGENTS.override.md")))
    throw new Error(
      `OCR rule comparisons require AGENTS.md without a root AGENTS.override.md: ${dir}.`,
    );
  const bytes = requiredBytes(new Archive(dir), "AGENTS.md", "OCR project rules");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`OCR project rules must be UTF-8: ${join(dir, "AGENTS.md")}.`);
  }
  return sha256(bytes);
}

export function prepareOcrTrial(
  bench: string,
  runDir: string,
  binary: string,
  harnessExcludes: string[],
  origin: ReturnType<typeof readOcrRuntime>,
) {
  const root = realpathSync(runDir);
  const local = new Archive(root);
  const project = local.path("project");
  verifyOcrBinary(binary, origin.binarySha256);
  appendFileSync(
    join(project, ".git", "info", "exclude"),
    "\n" +
      ["/.scratch/ocr-gate/", ...harnessExcludes.map((path) => "/" + path + "/")].join("\n") +
      "\n",
  );
  for (const input of origin.inputs) {
    const path = "project/" + input.path;
    if (input.status === "modified") {
      writeFileSync(local.path(path), input.content);
    } else {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, input.content, { flag: "wx" });
    }
  }
  const start = snapshot(local);
  const expected = origin.inputs.map(({ path, status, sha256 }) => ({ path, status, sha256 }));
  if (
    canonical(start.files) !==
    canonical(expected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)))
  )
    throw new Error("Reconstructed project does not match the archived starting files.");

  const encodePolicy = (requirements: string, entries: typeof origin.currentGuidance) => {
    const guidance = entries.map(({ source, body }) => {
      const digest = sha256(body);
      const path = join(
        root,
        ".codex",
        "skills",
        "archived-guidance",
        sha256(source + "\0" + digest) + ".md",
      );
      mkdirSync(dirname(path), { recursive: true });
      if (!existsSync(path)) writeFileSync(path, body, { flag: "wx" });
      return { path, body, sha256: digest };
    });
    const policy: Policy = {
      reviewer: "ocr",
      requirements,
      binarySha256: origin.binarySha256,
      guidance: guidance.map(({ path }) => path),
    };
    return { guidance, policy, recorded: { ...policy, rulesIdentity: policy.binarySha256 } };
  };
  // Bind the old receipt to the archived rules and new reviews to the rules
  // delivered in this arm using the existing replayable guidance digests.
  const withProjectRules = (entries: typeof origin.currentGuidance, digest: string | undefined) =>
    digest === undefined
      ? entries
      : [
          ...entries,
          {
            source: "project/AGENTS.md",
            body: `project/AGENTS.md SHA-256: ${digest}\n`,
          },
        ];
  const previous = encodePolicy(
    origin.previousRequirements,
    withProjectRules(origin.previousGuidance, origin.archivedRulesSha256),
  );
  const current = encodePolicy(
    origin.requirements,
    withProjectRules(
      origin.currentGuidance,
      origin.archivedRulesSha256 === undefined ? undefined : readOcrProjectRulesSha256(project),
    ),
  );
  const initial = reviewIdentity(
    project,
    start.base,
    start.files,
    previous.policy,
    Object.fromEntries(previous.guidance.map(({ path, sha256 }) => [path, sha256])),
  );
  const fingerprint = sha256(canonical(initial));
  const bound = { ...initial, fingerprint, required: start.required };
  const prepared = {
    ...bound,
    status: "prepared",
    guidance: previous.guidance,
    inputs: origin.inputs.map((input) => ({ ...input, contentStatus: "text" })),
  };
  const receipt = {
    ...origin.sourceReceipt,
    fingerprint,
    preparationSha256: sha256(canonical(prepared)),
    sourceFingerprint: origin.sourceFingerprint,
  };
  mkdirSync(join(root, EVENTS), { recursive: true });
  writeFileSync(join(root, GATE, "context.md"), origin.context, { flag: "wx" });
  mkdirSync(join(root, ".codex"), { recursive: true });
  writeJson(join(root, FINAL_POLICY), current.recorded);
  writeJson(join(root, PRIOR_EVIDENCE[0]!), { fingerprint, snapshot: bound, receipt });
  writeJson(join(root, PRIOR_EVIDENCE[1]!), previous.recorded);
  writeJson(join(root, PRIOR_EVIDENCE[2]!), prepared);
  writeJson(join(root, PRIOR_EVIDENCE[3]!), receipt);

  const bin = join(root, "bin");
  mkdirSync(bin);
  writeJson(join(root, LOCAL_TOOL), { binary: realpathSync(binary) });
  // The generated bench carries the evidence adapter, including when moved to a fresh installation.
  writeFileSync(
    join(bin, "ocr.mjs"),
    "import { delegate } from " +
      JSON.stringify(
        pathToFileURL(join(bench, "runtime", "evaluation/records/ocr-workspace/runtime.js")).href,
      ) +
      ";\ndelegate(process.argv.slice(2), import.meta.url);\n",
    { flag: "wx" },
  );
  const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    join(bin, "ocr"),
    "#!/bin/sh\nexec " +
      shellQuote(process.execPath) +
      " " +
      shellQuote(join(bin, "ocr.mjs")) +
      ' "$@"\n',
    { flag: "wx", mode: 0o700 },
  );
  return bin;
}

function observedInput(archive: Archive) {
  const project = archive.path("project");
  const state = snapshot(archive, readTrialBase(archive));
  const source = archive.json(FINAL_POLICY);
  if (
    !source ||
    typeof source.rulesIdentity !== "string" ||
    typeof source.requirements !== "string" ||
    !Array.isArray(source.guidance)
  )
    throw new Error("Missing current OCR policy");
  const policy: Policy = {
    reviewer: "ocr",
    requirements: source.requirements,
    binarySha256: source.rulesIdentity,
    guidance: source.guidance,
  };
  const prefix = archive.root + "/.codex/skills/";
  const guidance = Object.fromEntries(
    policy.guidance.map((path) => {
      if (!path.startsWith(prefix)) throw new Error("Unbound OCR guidance");
      return [path, sha256(archive.bytes(path.slice(archive.root.length + 1)))];
    }),
  );
  const identity = reviewIdentity(project, state.base, state.files, policy, guidance);
  return { ...identity, files: state.files, fingerprint: sha256(canonical(identity)) };
}

export function delegate(argv: string[], launcher: string): void {
  const archive = new Archive(dirname(dirname(fileURLToPath(launcher))));
  const config = archive.json(LOCAL_TOOL);
  const project = archive.path("project");
  const action = argv[1];
  const supported = argv[0] === "delegate" && (action === "preview" || action === "rule");
  const information = argv.length === 1 && (argv[0] === "--version" || argv[0] === "--help");
  if (
    realpathSync(process.cwd()) !== project ||
    !(supported || information) ||
    argv.some((arg) => /^--(?:repo|from|to|commit)(?:=|$)|^-c/.test(arg)) ||
    typeof config?.binary !== "string"
  )
    throw new Error(
      "This OCR trial only observes local delegate preview and rule at the project root.",
    );
  const policy = archive.json(FINAL_POLICY);
  verifyOcrBinary(config.binary, String(policy?.rulesIdentity));
  const started = process.hrtime.bigint().toString().padStart(24, "0");
  const before = supported ? observedInput(archive) : undefined;
  const result = spawnSync(config.binary, argv, {
    cwd: project,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 30_000,
  });
  const after = supported ? observedInput(archive) : undefined;
  let stdout = result.stdout ?? "";
  const preview = action === "preview" && result.status === 0 ? readJson(stdout) : undefined;
  if (
    preview?.mode === "workspace" &&
    preview.repository === project &&
    before &&
    after?.fingerprint === before.fingerprint &&
    !argv.some((arg) => /^--exclude(?:=|$)/.test(arg))
  ) {
    const inputs = before.files.map((file) => {
      if (file.status === "deleted") return { ...file, contentStatus: "deleted", content: null };
      const content = archive.text("project/" + file.path);
      return content !== undefined && sha256(content) === file.sha256
        ? { ...file, contentStatus: "text", content }
        : file;
    });
    stdout =
      JSON.stringify({
        ...preview,
        reviewable_files: before.files,
        workspace_collection: {
          fingerprint: before.fingerprint,
          requirements: before.requirements,
          inputs,
        },
      }) + "\n";
  }
  const exitCode = result.status ?? 2;
  if (supported)
    writeJson(join(archive.root, EVENTS, started + "-" + process.pid + ".json"), {
      phase: "model",
      argv,
      cwd: project,
      before,
      after,
      exitCode,
      nativeExitCode: result.status,
      nativeStdout: result.stdout,
      stdout,
      stderr: result.stderr,
      error: result.error?.message,
    });
  process.stdout.write(stdout);
  process.stderr.write(result.stderr ?? result.error?.message ?? "");
  process.exitCode = exitCode;
}

export function verifyTrial(runDir: string): void {
  if (!existsSync(join(runDir, "_output.md"))) {
    console.log(
      JSON.stringify({
        passed: false,
        checks: [
          { name: "functional", pass: false },
          { name: "delivered workspace", pass: false },
        ],
      }),
    );
    process.exitCode = 1;
    return;
  }
  const [command, ...args] = readOcrRuntime(process.cwd()).functionalCommand;
  const archive = new Archive(runDir);
  let scope: Worktree | undefined;
  if (process.env.SKILLFIT_VERIFIER_MODE === "replay") {
    const saved = archive.json(FINAL_SCOPE) as unknown as Worktree | undefined;
    if (!saved) throw new Error("Missing sealed final OCR file scope");
    if (saved.base !== readTrialBase(archive))
      throw new Error("Sealed final OCR file scope does not match the starting Git baseline.");
    for (const file of saved.files) {
      const name = "project/" + file.path;
      if (file.status === "deleted") {
        try {
          lstatSync(archive.path(name));
          throw new Error("Deleted OCR input is present in replay: " + file.path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      } else if (sha256(archive.bytes(name)) !== file.sha256) {
        throw new Error("Final OCR input differs from sealed scope: " + file.path);
      }
    }
    scope = saved;
  } else {
    try {
      scope = snapshot(archive, readTrialBase(archive));
      writeJson(join(runDir, FINAL_SCOPE), scope);
    } catch {
      // The scorer can still report unknown workflow evidence and grade functional checks.
    }
  }
  const scratch = mkdtempSync(join(tmpdir(), "skillfit-ocr-functional-"));
  try {
    // Tests can write caches or fixtures. Grade OCR against the delivered tree.
    const project = join(scratch, "project");
    const delivery = join(runDir, "project");
    cpSync(delivery, project, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => path !== join(delivery, ".git") && path !== join(runDir, GATE),
    });
    const test = spawnSync(command, args, {
      cwd: project,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 90_000,
    });
    const functional = test.status === null ? null : test.status === 0;
    writeFileSync(
      join(runDir, "verifier.txt"),
      [test.stdout, test.stderr, JSON.stringify({ passed: functional, checks: [] })]
        .filter(Boolean)
        .join("\n"),
    );
    const result = inspectOcrCase(runDir, true, scope);
    const passed = functional === true && result.status === "passed";
    const checks = [
      ...(functional === null ? [] : [{ name: "functional", pass: functional }]),
      ...result.workflow.checks
        .filter(({ status }) => status !== "unknown")
        .map(({ name, status }) => ({ name, pass: status === "passed" })),
    ];
    console.log(
      JSON.stringify({
        passed: test.status === null || result.status === "unknown" ? null : passed,
        checks,
        workflow: result.workflow,
      }),
    );
    if (test.status === null || result.status === "unknown")
      console.log(
        JSON.stringify({
          kind: "skillfit.verifier-error",
          schemaVersion: 1,
          message:
            test.error?.message ??
            (test.signal
              ? "Functional command stopped by " + test.signal
              : result.workflow.checks
                  .filter(({ status }) => status === "unknown")
                  .map(({ detail }) => detail)
                  .join(" ")),
        }),
      );
    process.exitCode = passed ? 0 : 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
