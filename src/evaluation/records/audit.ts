import { assertRecordVersion, nativeEvaluationType } from "./formats.js";
import { assertScopeMatches, requestedClaimFor } from "../measurement/scope.js";
import {
  assertModelIdentity,
  modelIdentities,
  type ModelCall,
} from "../../agents/observation/model-identity.js";
import {
  codexSkillReadProtocol,
  diagnoseCodexSkillRead,
} from "../../agents/observation/trigger-observer.js";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { loadBench, selectBenchTasks } from "../../bench/read.js";
import { summarizeCosts, type CostObservation } from "../measurement/costs.js";
import { policyHash, parseAcceptancePolicy } from "../measurement/policy.js";
import { readComponentJson } from "../../shared/read-json.js";
import { record } from "../../shared/json.js";
import { costChanges, type EvidenceAudit } from "./assess.js";
import { sha256File, sha256Text } from "../../shared/hash.js";
import { collectInstalledSkillTarget } from "../targets/skill.js";
import { runVerifier, sealedVerifierErrorReason } from "../../bench/gates/verifier.js";
import { summarizeJudge } from "../measurement/judge-protocol.js";
import {
  WORKFLOW_EVIDENCE_MISSING,
  parseVerifierSummary,
  verdictFromOutput,
  workflowStatus,
  type WorkflowSummary,
} from "../../bench/gates/summary.js";
import type { Bench } from "../../bench/contracts.js";
import { parseEvalReport } from "./manifest.js";
import { pairConditions, parseSkillGoal, type PairOrder } from "../measurement/paired-contract.js";
import { NATIVE_DIFF_PATH, NATIVE_DIFF_SNAPSHOT } from "../targets/native-diff.js";
import {
  assertSpendingCanContinue,
  parseSpendingBudget,
  spendingBudgetState,
} from "../execution/budget.js";
import { verifyInputSnapshot } from "./input-snapshot.js";
import { assertRecordedAgentEnvironment } from "../../agents/preflight-contract.js";
import { judgeCallReceipt } from "./judge-audit.js";
import {
  buildJudgePrompt,
  judgeOrder,
  type JudgeCallReceipt,
  type JudgeResult,
} from "../measurement/judge-protocol.js";
import { summarizeInvocationCosts } from "../measurement/invocation-costs.js";
import type { BudgetCallIdentity } from "../execution/budget.js";
import { isOcrArchive, recordedTrialLocation, trialWorkdir } from "./ocr-workspace/layout.js";
import {
  catalogObservation,
  compareSkillCatalogs,
  type CatalogLookup,
  type CatalogObservation,
} from "../../agents/observation/skill-catalog.js";

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function member(root: string, path: string): string {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).some((p) => p === ".." || p === "."))
    throw new Error("Invalid native evidence path.");
  const file = resolve(root, path);
  if (!inside(root, file) || !inside(realpathSync(root), realpathSync(file)))
    throw new Error("Evidence file escapes its run directory.");
  return file;
}

function isMissingWorkflowEvidenceError(
  row: WorkflowSummary,
  error: string | null,
  verifierLog: string,
): boolean {
  if (error === null || row.functional === "unknown" || workflowStatus(row) !== "unknown")
    return false;
  const reason = sealedVerifierErrorReason(verifierLog);
  if (reason !== undefined) return reason === WORKFLOW_EVIDENCE_MISSING;

  // Receipts from older verifiers recorded this condition only as prose.
  const legacyDetails = row.checks
    .filter(({ status }) => status === "unknown")
    .map(({ detail }) => detail);
  return [
    "Required workflow evidence is incomplete; see the named checks.",
    legacyDetails.join(" ").slice(0, 4096),
  ].some(
    (message) =>
      message && error.startsWith(`verifier failed (VERIFIER_REPORTED_ERROR: ${message}): `),
  );
}

function receipt(value: unknown): CostObservation & Record<string, unknown> {
  const r = record(value, "receipt");
  assert.equal(typeof r.executorInvoked, "boolean");
  assert.equal(typeof r.passed, "boolean");
  assert.ok(r.error === null || typeof r.error === "string");
  assert.ok(
    typeof r.durationSeconds === "number" &&
      Number.isFinite(r.durationSeconds) &&
      r.durationSeconds >= 0,
  );
  assert.ok(["final", "partial", "unknown"].includes(String(r.usageStatus)));
  if (r.tokens != null) {
    const tokens = record(r.tokens, "tokens");
    for (const key of ["input", "cachedInput", "output"])
      if (tokens[key] !== undefined)
        assert.ok(
          typeof tokens[key] === "number" && Number.isFinite(tokens[key]) && tokens[key] >= 0,
        );
    if (typeof tokens.cachedInput === "number" && typeof tokens.input === "number")
      assert.ok(tokens.cachedInput <= tokens.input);
  }
  if (r.checks != null) {
    assert.ok(Array.isArray(r.checks));
    const names = new Set<string>();
    for (const check of r.checks) {
      const c = record(check, "named check");
      assert.ok(typeof c.name === "string");
      assert.equal(typeof c.pass, "boolean");
      assert.ok(!names.has(c.name));
      names.add(c.name);
    }
  }
  return r as unknown as CostObservation & Record<string, unknown>;
}

function pairedSkillEvidence(
  report: ReturnType<typeof parseEvalReport>,
  plan: Record<string, unknown>,
  executor: unknown,
  receipts: Map<string, ReturnType<typeof receipt>>,
  ledger: Record<string, unknown>[],
  artifacts: { has: (path: string) => boolean; read: (path: string) => string },
  pairs: NonNullable<EvidenceAudit["pairs"]>,
  lookup?: CatalogLookup,
): Pick<EvidenceAudit, "skillReads" | "skillCatalogs"> {
  if (!report.skillDelivery) return {};
  const skillPath = `${report.skillDelivery.installDir}/${report.target.name}/SKILL.md`;
  type Read = NonNullable<EvidenceAudit["skillReads"]>[number];
  type Unavailable = Extract<Read["diagnostic"], { source: "unavailable" }>["reason"];
  let detection: ReturnType<typeof codexSkillReadProtocol> = null;
  let protocolProblem: Unavailable = "unsupported-protocol";
  try {
    const metadata = record(plan.details, "native plan details").executor;
    const declared =
      metadata === undefined ? undefined : record(metadata, "plan executor").triggerDetection;
    const saved = record(executor, "manifest executor").triggerDetection;
    if (declared === undefined && saved === undefined) protocolProblem = "missing-protocol";
    detection = codexSkillReadProtocol(declared, saved, report.target.name, skillPath);
  } catch {
    // An unusable observation declaration does not change the paired verdict.
  }
  const calls = new Map<string, Record<string, unknown> | null>();
  const terminals = new Map<unknown, Record<string, unknown>>();
  for (const event of ledger) {
    if (event.event === "finished" || event.event === "failed") terminals.set(event.call, event);
    if (event.event === "started" && event.role === "agent" && typeof event.workdir === "string") {
      const { trialDir: trial } = recordedTrialLocation(event.workdir);
      calls.set(trial, calls.has(trial) ? null : event);
    }
  }
  const workspaces: unknown[] = Array.isArray(plan.workspaceAliases) ? plan.workspaceAliases : [];
  const aliases = new Map<unknown, unknown>();
  for (const workspace of workspaces) {
    if (
      workspace &&
      typeof workspace === "object" &&
      "logical" in workspace &&
      "physical" in workspace
    )
      aliases.set(workspace.logical, aliases.has(workspace.logical) ? null : workspace.physical);
  }
  const catalogs = new Map<string, CatalogObservation>();
  const checkCatalog = plan.agent === "codex" && !!detection;
  const skillReads = Array.from(receipts, ([prefix, r]): Read => {
    const [taskId, arm] = prefix.split("/") as [string, Read["arm"]];
    const path = `${prefix}/_transcript.jsonl`;
    const row = {
      taskId,
      arm,
      trial: Number(r.trial),
      status:
        r.skillTriggered === true
          ? "observed"
          : r.skillTriggered === false
            ? "not-observed"
            : "unknown",
      transcript: artifacts.has(path) ? path : null,
    } satisfies Omit<Read, "diagnostic">;
    const unavailable = (reason: Unavailable): Read => ({
      ...row,
      diagnostic: { source: "unavailable", reason },
    });
    const call = calls.get(prefix);
    const terminal = terminals.get(call?.call);
    if (!r.executorInvoked || !call || !terminal) return unavailable("missing-invocation");
    if (!row.transcript) return unavailable("missing-transcript");
    if (!detection) return unavailable(protocolProblem);
    const workdir = call.workdir;
    const absolute = (p: unknown): p is string =>
      typeof p === "string" && (posix.isAbsolute(p) || win32.isAbsolute(p));
    const alias = aliases.get(workdir);
    if (!absolute(workdir) || !absolute(alias)) return unavailable("missing-workspace");
    let sealed: string;
    let installedSkillBody: string | undefined;
    try {
      sealed = artifacts.read(path);
      const installed = posix.join(recordedTrialLocation(workdir).workdir, skillPath);
      if ((arm === "treatment" || report.baselineTarget) && artifacts.has(installed))
        installedSkillBody = artifacts.read(installed);
    } catch {
      return unavailable("unreadable-transcript");
    }
    if (checkCatalog) {
      const catalog = catalogObservation(
        r.skillCatalog,
        {
          stdout: sealed,
          workdir,
          alias,
          skillName: report.target.name,
          skillPath,
          startedAtMs: Date.parse(String(call.at)),
          finishedAtMs: Date.parse(String(terminal.at)),
        },
        lookup,
      );
      if (catalog) catalogs.set(prefix, catalog);
    }
    return {
      ...row,
      diagnostic: {
        source: "offline",
        ...diagnoseCodexSkillRead(
          sealed,
          detection,
          workdir,
          [alias],
          terminal.event === "finished",
          installedSkillBody,
        ),
      },
    };
  });
  if (!checkCatalog) return { skillReads };
  const skillCatalogs = pairs.map(({ taskId, trial }) => ({
    taskId,
    trial,
    ...compareSkillCatalogs(
      catalogs.get(`${taskId}/baseline/trial-${trial}`),
      catalogs.get(`${taskId}/treatment/trial-${trial}`),
      !!report.baselineTarget,
    ),
  }));
  return { skillReads, skillCatalogs };
}

/** Audit native hashes and recompute all-invocation accounting; replay clones deliveries. */
export async function auditEvaluation(
  value: unknown,
  runDir: string,
  options: { replay?: boolean; benchDir?: string } = {},
  lookup?: CatalogLookup,
): Promise<EvidenceAudit> {
  const audit: EvidenceAudit = {
    verified: false,
    reasons: [],
    indexedFiles: 0,
    receipts: 0,
    replayedDeliveries: 0,
    replayRequested: options.replay ?? false,
    policyBound: false,
    pairs: [],
  };
  try {
    const report = parseEvalReport(value),
      raw = record(value, "manifest"),
      root = resolve(runDir);
    if (!report.experiment) throw new Error("Native session metadata is missing.");
    const index = record(readComponentJson(join(root, "_artifacts.json")).value, "artifact index");
    assertRecordVersion(index, "artifacts");
    const files = record(index.files, "indexed files");
    const links = record(index.links, "indexed links");
    const actualFiles: string[] = [],
      actualLinks: string[] = [];
    const walk = (dir: string, prefix = "") => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) actualLinks.push(path);
        else if (entry.isDirectory()) walk(join(dir, entry.name), path);
        else if (entry.isFile() && path !== "_artifacts.json") actualFiles.push(path);
        else if (!entry.isFile()) throw new Error("Unsupported native artifact entry.");
      }
    };
    walk(root);
    assert.deepEqual(
      actualFiles.sort(),
      Object.keys(files).sort(),
      "Native artifact file inventory changed.",
    );
    assert.deepEqual(
      actualLinks.sort(),
      Object.keys(links).sort(),
      "Native artifact link inventory changed.",
    );
    for (const [path, sha] of Object.entries(files)) {
      assert.equal(sha256File(member(root, path)), sha, `Native evidence hash mismatch: ${path}`);
      audit.indexedFiles++;
    }
    for (const [path, target] of Object.entries(links)) {
      const link = resolve(root, path);
      assert.ok(inside(root, link) && !path.split(/[\\/]/).includes("..") && !isAbsolute(path));
      assert.ok(lstatSync(link).isSymbolicLink());
      assert.equal(readlinkSync(link), target);
    }
    assert.ok(
      typeof files["manifest.json"] === "string" &&
        typeof files["_plan.json"] === "string" &&
        typeof files["_session.json"] === "string" &&
        typeof files["_calls.jsonl"] === "string",
    );
    assert.deepEqual(
      readComponentJson(join(root, "manifest.json")).value,
      value,
      "Selected manifest differs from native saved manifest.",
    );
    assert.equal(sha256File(join(root, "_plan.json")), report.experiment.planSha256);
    assert.equal(index.planSha256, report.experiment.planSha256);
    assert.deepEqual(readComponentJson(join(root, "_session.json")).value, report.experiment);
    const plan = record(readComponentJson(join(root, "_plan.json")).value, "native plan");
    assertRecordVersion(plan, "plan");
    assert.ok(nativeEvaluationType(plan) === "paired", "Not a paired native plan.");
    if (plan.modelIdentityProtocol !== undefined)
      assert.equal(plan.modelIdentityProtocol, 1, "Unsupported model identity protocol.");
    const inputSnapshot = verifyInputSnapshot(root, plan);
    const details = record(plan.details, "native plan details");
    let selectedBench: Bench | undefined;
    if (raw.measurementScope !== undefined || details.measurementScope !== undefined) {
      const frozen = inputSnapshot?.roots.get("bench");
      assert.ok(frozen, "measurementScope requires sealed bench inputs.");
      const selected = selectBenchTasks(
        loadBench(frozen),
        report.tasks.map((t) => t.id),
      );
      selectedBench = selected;
      const policy =
        raw.component === undefined
          ? undefined
          : (record(record(raw.component, "component").policy, "policy") as {
              schemaVersion: number;
            });
      assertScopeMatches(
        details.measurementScope,
        selected,
        requestedClaimFor(String(details.mode), policy, details.stopOnExecutionError === true),
      );
      assert.deepEqual(
        raw.measurementScope,
        details.measurementScope,
        "measurementScope differs between manifest and native plan.",
      );
    }
    if (details.agentPreflight !== undefined)
      assertRecordedAgentEnvironment(details.agentPreflight);
    let skillRequest: string | undefined;
    if (details.reviewedPlan !== undefined) {
      const reviewed = record(details.reviewedPlan, "reviewed plan"),
        { sha256, ...data } = reviewed;
      assert.equal(data.schemaVersion, 1);
      assert.equal(data.kind, "skillfit.eval-plan");
      assert.equal(sha256Text(JSON.stringify(data)), sha256, "Reviewed plan hash changed.");
      const e = record(data.evaluation, "reviewed evaluation");
      if (e.skillComparison !== undefined) {
        assert.equal(e.mode, "installed");
        const comparison = record(e.skillComparison, "reviewed Skill comparison");
        audit.skillGoal = parseSkillGoal(comparison.goal);
        if (audit.skillGoal === "explicit") {
          assert.ok(
            typeof comparison.request === "string" &&
              comparison.request.includes(report.target.name),
          );
          skillRequest = comparison.request;
        } else assert.equal(comparison.request, undefined);
      }
      assert.deepEqual(
        e.measurementScope,
        details.measurementScope,
        "Reviewed measurementScope differs from native plan.",
      );
      assert.equal(e.mode, details.mode);
      assert.equal(record(e.target, "reviewed target").kind, report.target.kind);
      const implementation = (plan.inputs as Record<string, unknown>[]).find(
        (input) => input.label === "implementation",
      );
      assert.equal(
        implementation?.sha256,
        data.implementationSha256,
        "Reviewed implementation differs from native inputs.",
      );
      assert.equal(record(e.target, "reviewed target").sha256, report.target.sha256);
      assert.equal(record(e.bench, "reviewed bench").sha256, report.bench.sha256);
      assert.deepEqual(
        record(e.bench, "reviewed bench").taskIds,
        report.tasks.map((task) => task.id),
      );
      assert.equal(
        e.baseline === null ? null : record(e.baseline, "reviewed baseline").sha256,
        report.baselineTarget?.sha256 ?? null,
      );
      assert.deepEqual(e.executor, raw.executor);
      assert.deepEqual(e.judge, raw.judge);
      assert.equal(e.trials, report.trials);
      assert.equal(e.plannedCalls, report.experiment.plannedCalls);
      assert.equal(e.maxCalls, report.experiment.maxCalls);
      assert.equal(e.inputMode, raw.inputMode);
      assert.equal(e.installDir, report.skillDelivery?.installDir ?? null);
      assert.equal(e.pairOrder, details.pairOrder);
      assert.equal(e.executorTimeoutSeconds, details.executorTimeoutSeconds);
      assert.deepEqual(
        e.spendingBudget,
        details.spendingBudget,
        "Reviewed spending limits differ from the native plan.",
      );
      assert.deepEqual(
        e.agentPreflight,
        details.agentPreflight,
        "Reviewed Agent preflight differs from the native plan.",
      );
    }
    let pairOrder: PairOrder | null = null;
    if (raw.pairOrder !== undefined || details.pairOrder !== undefined) {
      assert.ok(
        raw.pairOrder === "baseline-first" || raw.pairOrder === "balanced",
        "Invalid recorded pair order.",
      );
      assert.equal(
        raw.pairOrder,
        details.pairOrder,
        "Pair order differs from the predeclared native plan.",
      );
      pairOrder = raw.pairOrder;
    }
    if (raw.component !== undefined) {
      assert.deepEqual(
        details.component,
        raw.component,
        "Policy metadata differs from the predeclared native plan.",
      );
      const c = record(raw.component, "component");
      assert.equal(c.schemaVersion, 1);
      assert.equal(c.policySha256, policyHash(parseAcceptancePolicy(c.policy)));
      assert.ok(typeof c.requestSha256 === "string" && /^[0-9a-f]{64}$/.test(c.requestSha256));
      assert.ok(typeof c.previewSha256 === "string" && /^[0-9a-f]{64}$/.test(c.previewSha256));
      assert.ok(Array.isArray(plan.inputs));
      const implementation = plan.inputs.find(
        (input) => record(input, "input").label === "implementation",
      );
      assert.ok(implementation);
      assert.equal(
        record(implementation, "implementation").sha256,
        c.implementationSha256,
        "Implementation differs from its approved preview.",
      );
      assert.equal(typeof c.synthetic, "boolean");
      if (c.synthetic === false)
        assert.equal(
          plan.injectedExecutor,
          false,
          "Injected executor cannot claim real component evidence.",
        );
      assert.ok(
        Array.isArray(plan.guardFiles) &&
          plan.guardFiles.some((file) => {
            const guard = record(file, "request guard");
            return guard.label === "component request" && guard.sha256 === c.requestSha256;
          }),
        "Component request was not frozen by the native session.",
      );
      audit.policyBound = true;
    }
    if (details.nativeDiffTool !== undefined) {
      const tool = record(details.nativeDiffTool, "native diff tool");
      assert.equal(tool.id, "native-untracked-diff");
      assert.equal(tool.version, 1);
      assert.equal(tool.path, NATIVE_DIFF_PATH);
      assert.deepEqual(raw.nativeDiffTool, tool, "Native diff tool differs from frozen plan.");
      assert.equal(
        sha256File(member(root, NATIVE_DIFF_SNAPSHOT)),
        tool.sha256,
        "Frozen native diff source changed.",
      );
    } else assert.equal(raw.nativeDiffTool, undefined, "Unrecorded native diff environment.");
    const all = { baseline: [] as CostObservation[], treatment: [] as CostObservation[] },
      paired = { baseline: [] as CostObservation[], treatment: [] as CostObservation[] };
    if (details.taskIds !== undefined)
      assert.deepEqual(
        details.taskIds,
        report.tasks.map((task) => task.id),
        "Selected task IDs differ from the frozen plan.",
      );
    const bench = options.replay
      ? loadBench(
          options.benchDir ??
            inputSnapshot?.roots.get("bench") ??
            String(record(raw.bench, "bench").dir),
        )
      : null;
    if (bench)
      assert.equal(
        bench.contentSha256,
        report.bench.sha256,
        "Replay bench differs from the frozen task set.",
      );
    let invoked = 0;
    const expectedAgentOrder: string[] = [];
    const budgetReceipts = new Map<string, ReturnType<typeof receipt>>();
    const expectedDispatches: {
      role: "agent" | "judge";
      identity: BudgetCallIdentity;
      receipt: CostObservation;
      promptSha256?: string;
    }[] = [];
    const judgeCalls: JudgeCallReceipt[] = [];
    const primaryModels: ModelCall[] = [],
      judgeModels: ModelCall[] = [];
    const rawTasks = raw.tasks as Record<string, unknown>[];
    for (const [taskIndex, task] of report.tasks.entries()) {
      assert.ok(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(task.id), "Unsafe task id.");
      const workflow = selectedBench?.tasks.find((entry) => entry.id === task.id)?.workflow;
      const taskAll = { baseline: [] as CostObservation[], treatment: [] as CostObservation[] },
        taskPaired = { baseline: [] as CostObservation[], treatment: [] as CostObservation[] };
      for (let trial = 1; trial <= report.trials; trial++) {
        const pair: Record<string, CostObservation> = {};
        for (const arm of ["baseline", "treatment"] as const) {
          const prefix = `${task.id}/${arm}/trial-${trial}`;
          const project = trialWorkdir(prefix, workflow);
          const rel = `${prefix}/_result.json`;
          assert.ok(typeof files[rel] === "string", `Receipt not sealed: ${rel}`);
          const r = receipt(readComponentJson(member(root, rel)).value);
          budgetReceipts.set(`${task.id}/${arm}/trial-${trial}`, r);
          assert.equal(r.condition, arm);
          assert.equal(r.taskId, task.id);
          assert.equal(r.trial, trial);
          audit.receipts++;
          if (r.executorInvoked) invoked++;
          if (plan.modelIdentityProtocol === 1 && r.executorInvoked)
            assert.ok(r.modelIdentity !== undefined, "New model identity receipt is missing.");
          const transcriptPath = `${prefix}/_transcript.jsonl`;
          const transcript = files[transcriptPath]
            ? readFileSync(member(root, transcriptPath), "utf8")
            : undefined;
          const verifier = `${prefix}/_verifier.txt`;
          const verifierLog =
            workflow && files[verifier] ? readFileSync(member(root, verifier), "utf8") : "";
          const workflowSummary = verifierLog
            ? parseVerifierSummary(verifierLog)?.workflow
            : undefined;
          if (workflow) {
            const prior = workflow.previousReview ? `${prefix}/${workflow.previousReview}` : null;
            (audit.workflow ??= []).push({
              taskId: task.id,
              arm,
              trial,
              skillRead: typeof r.skillTriggered === "boolean" ? r.skillTriggered : null,
              ...(workflowSummary &&
              isMissingWorkflowEvidenceError(workflowSummary, r.error, verifierLog)
                ? { missingEvidenceError: true }
                : {}),
              ...(workflowSummary ?? {
                functional: "unknown" as const,
                checks: [
                  {
                    name: "verifier evidence",
                    status: "unknown" as const,
                    detail: "No sealed workflow verdict was recorded.",
                  },
                ],
              }),
              transcript: files[transcriptPath] ? transcriptPath : null,
              verifier: files[verifier] ? verifier : null,
              priorReview: prior && files[prior] ? prior : null,
            });
          }
          assertModelIdentity(
            r.modelIdentity,
            transcript,
            raw.executor,
            typeof record(plan.configuredSettings ?? {}, "settings").model === "string"
              ? String(record(plan.configuredSettings, "settings").model)
              : null,
          );
          if (r.executorInvoked)
            primaryModels.push({
              receipt: `${task.id}/${arm}/trial-${trial}/_result.json`,
              identity:
                (r.modelIdentity as import("../../agents/observation/model-identity.js").ModelIdentity) ??
                null,
            });
          if (details.nativeDiffTool !== undefined && r.executorInvoked) {
            assert.equal(
              sha256File(member(root, `${project}/${NATIVE_DIFF_PATH}`)),
              record(details.nativeDiffTool, "native diff tool").sha256,
              "Delivered native diff tool changed.",
            );
          }
          if (
            details.executorTimeoutSeconds !== undefined &&
            r.executorInvoked &&
            plan.injectedExecutor === false &&
            report.executor.kind === "cli"
          ) {
            assert.ok(
              details.executorTimeoutSeconds === null ||
                (typeof details.executorTimeoutSeconds === "number" &&
                  Number.isSafeInteger(details.executorTimeoutSeconds) &&
                  details.executorTimeoutSeconds >= 1 &&
                  details.executorTimeoutSeconds <= 3600),
            );
            const actualTiming = record(
              record(r.timing, "CLI timing").execution,
              "CLI execution timing",
            );
            assert.equal(
              actualTiming.timeoutMs,
              details.executorTimeoutSeconds === null
                ? null
                : details.executorTimeoutSeconds * 1000,
              "CLI deadline differs from the native plan.",
            );
          }
          if (
            raw.component !== undefined &&
            record(raw.component, "component").synthetic === false &&
            r.error === null
          ) {
            const timing = record(r.timing, "CLI timing");
            assert.equal(timing.clock, "performance.now");
            const execution = record(timing.execution, "CLI execution timing");
            assert.equal(execution.anomaly, null);
            assert.equal(execution.timeoutFiredAfterMs, null);
            assert.ok(
              typeof execution.elapsedMs === "number" &&
                Number.isFinite(execution.elapsedMs) &&
                execution.elapsedMs >= 0,
            );
            assert.ok(
              r.durationSeconds >= execution.elapsedMs / 1000 - 0.002,
              "CLI elapsed interval exceeds trial duration.",
            );
          }
          all[arm].push(r);
          taskAll[arm].push(r);
          pair[arm] = r;
          if (report.skillDelivery && (arm === "treatment" || report.baselineTarget)) {
            const expected =
              arm === "baseline" ? report.baselineTarget!.sha256 : report.target.sha256;
            assert.equal(
              collectInstalledSkillTarget(
                join(root, project, report.skillDelivery.installDir, report.target.name),
              ).sha256,
              expected,
            );
          }
          if (bench && r.error === null) {
            const definition = bench.tasks.find((t) => t.id === task.id);
            assert.ok(definition);
            const scratch = mkdtempSync(join(tmpdir(), "skillfit-eval-replay-"));
            try {
              const replayDir = join(scratch, arm, `trial-${trial}`);
              cpSync(join(root, task.id, arm, `trial-${trial}`), replayDir, {
                recursive: true,
                filter: (path) => basename(path) !== ".git",
              });
              const grade = await runVerifier(
                  bench.dir,
                  definition.verifier,
                  replayDir,
                  definition.verifierTimeoutSeconds,
                  isOcrArchive(workflow) ? "replay" : "paired",
                ),
                summary = verdictFromOutput(grade.output);
              assert.equal(grade.error, null, `Replay verifier failed: ${grade.error}`);
              assert.notEqual(grade.exitCode, null);
              assert.equal(grade.exitCode, r.verifierExitCode);
              assert.equal(grade.exitCode === 0, r.passed);
              assert.equal(summary?.score ?? null, r.score);
              assert.deepEqual(
                summary?.checks?.map((c) => ({ name: c.name, pass: c.pass })) ?? null,
                Array.isArray(r.checks)
                  ? r.checks.map((c) => ({ name: c.name, pass: c.pass }))
                  : null,
              );
              if (workflow) {
                assert.deepEqual(
                  parseVerifierSummary(grade.output)?.workflow,
                  workflowSummary,
                  "Replay workflow checks differ from the sealed verifier output.",
                );
              }
              audit.replayedDeliveries++;
            } finally {
              rmSync(scratch, { recursive: true, force: true });
            }
          }
        }
        if (pair.baseline!.error === null && pair.treatment!.error === null)
          for (const arm of ["baseline", "treatment"] as const) {
            paired[arm].push(pair[arm]!);
            taskPaired[arm].push(pair[arm]!);
          }
        const b = pair.baseline! as CostObservation & Record<string, unknown>,
          t = pair.treatment! as CostObservation & Record<string, unknown>;
        if (pairOrder)
          for (const arm of pairConditions(pairOrder, taskIndex, trial)) {
            if (pair[arm]!.executorInvoked) {
              const trialDir = `${task.id}/${arm}/trial-${trial}`;
              expectedAgentOrder.push(trialWorkdir(trialDir, workflow));
              let promptSha256: string | undefined;
              if (skillRequest) {
                const path = `${trialDir}/_prompt.txt`;
                assert.equal(typeof files[path], "string", "Missing requested-use prompt.");
                const prompt = readFileSync(member(root, path), "utf8");
                assert.ok(
                  prompt.endsWith("\n" + skillRequest + "\n"),
                  "Skill request missing from prompt.",
                );
                promptSha256 = sha256Text(prompt);
              }
              expectedDispatches.push({
                role: "agent",
                promptSha256,
                identity: { taskId: task.id, condition: arm, trial },
                receipt: pair[arm]!,
              });
            }
          }
        const graded = b.error === null && t.error === null;
        const changes: { name: string; change: "improved" | "regressed" }[] = [];
        if (graded && Array.isArray(b.checks) && Array.isArray(t.checks)) {
          assert.deepEqual(
            b.checks.map((c) => c.name).sort(),
            t.checks.map((c) => c.name).sort(),
            "Paired named-check identities differ.",
          );
          for (const c of b.checks) {
            const other = t.checks.find((x) => x.name === c.name)!;
            if (c.pass !== other.pass)
              changes.push({ name: c.name, change: other.pass ? "improved" : "regressed" });
          }
        }
        const view = (r: CostObservation & Record<string, unknown>) => ({
          executorInvoked: r.executorInvoked,
          passed: r.passed,
          error: r.error,
          durationSeconds: r.durationSeconds,
          tokens: r.tokens,
          usageStatus: r.usageStatus,
          score: typeof r.score === "number" ? r.score : null,
        });
        audit.pairs!.push({
          taskId: task.id,
          trial,
          graded,
          baseline: view(b),
          treatment: view(t),
          scoreDelta:
            graded && typeof b.score === "number" && typeof t.score === "number"
              ? t.score - b.score
              : null,
          changedChecks: changes,
          costs: costChanges(
            summarizeCosts(
              { baseline: [b], treatment: [t] },
              { baseline: graded ? [b] : [], treatment: graded ? [t] : [] },
            ),
          ),
        });
      }
      const source = rawTasks.find((t) => t.id === task.id)!;
      assert.deepEqual(
        summarizeCosts(taskAll, taskPaired),
        source.costs,
        `Task ${task.id} cost accounting differs from its receipts.`,
      );
      const outcomes = record(source.outcomes, "paired outcomes");
      for (const arm of ["baseline", "treatment"] as const)
        assert.deepEqual(
          taskPaired[arm].map((r) => r.passed),
          outcomes[arm],
        );
      if (raw.judge != null) {
        assert.ok(
          raw.invocationCosts != null,
          "Judge usage unrecorded; cannot verify full invocation accounting.",
        );
        const judged: JudgeResult[] = [];
        for (let trial = 1; trial <= report.trials; trial++) {
          const baseline = budgetReceipts.get(`${task.id}/baseline/trial-${trial}`)!;
          const treatment = budgetReceipts.get(`${task.id}/treatment/trial-${trial}`)!;
          if (baseline.error !== null || treatment.error !== null) continue;
          const seed = `${raw.runGroup}:${task.id}:${trial}`,
            order = judgeOrder(seed),
            calls: JudgeCallReceipt[] = [];
          for (const callIndex of [1, 2] as const) {
            const path = `${task.id}/judge-trial-${trial}/call-${callIndex}.json`;
            assert.equal(typeof files[path], "string", "Judge invocation receipt was not sealed.");
            const call = judgeCallReceipt(readComponentJson(member(root, path)).value);
            assert.equal(call.taskId, task.id);
            assert.equal(call.trial, trial);
            assert.equal(call.callIndex, callIndex);
            assert.equal(call.seed, seed);
            assert.equal(call.firstCondition, order[callIndex - 1]);
            assert.equal(call.error, null);
            assert.deepEqual(
              call.executor,
              raw.judge,
              "Judge receipt executor differs from frozen metadata.",
            );
            if (
              details.executorTimeoutSeconds !== undefined &&
              plan.injectedExecutor === false &&
              record(raw.judge, "judge").kind === "cli"
            ) {
              assert.equal(
                record(call.timing.execution, "judge execution timing").timeoutMs,
                details.executorTimeoutSeconds === null
                  ? null
                  : Number(details.executorTimeoutSeconds) * 1000,
                "Judge deadline differs from the native plan.",
              );
            }
            const nonce = call.prompt.match(/<<<BEGIN ANSWER A ([0-9a-f]{16})>>>/)?.[1];
            assert.ok(nonce, "Judge prompt anonymity nonce is missing.");
            const benchSource = inputSnapshot?.roots.get("bench");
            assert.ok(benchSource, "Judge prompt auditing requires the sealed bench input.");
            const frozenBench = loadBench(benchSource),
              definition = frozenBench.tasks.find((t) => t.id === task.id);
            assert.ok(definition);
            const baseOutput = readFileSync(
              member(root, `${task.id}/baseline/trial-${trial}/_output.md`),
              "utf8",
            );
            const treatmentOutput = readFileSync(
              member(root, `${task.id}/treatment/trial-${trial}/_output.md`),
              "utf8",
            );
            assert.deepEqual(
              call.prompt,
              buildJudgePrompt(
                readFileSync(join(benchSource, definition.prompt), "utf8"),
                definition.rubric
                  ? readFileSync(join(benchSource, definition.rubric), "utf8")
                  : null,
                call.firstCondition === "baseline" ? baseOutput : treatmentOutput,
                call.firstCondition === "baseline" ? treatmentOutput : baseOutput,
                nonce,
              ),
              "Judge prompt differs from the sealed task and anonymized answers.",
            );
            if (plan.modelIdentityProtocol === 1 && call.executorInvoked)
              assert.ok(call.modelIdentity !== undefined, "New judge model identity is missing.");
            assertModelIdentity(call.modelIdentity, call.rawOutput ?? undefined, call.executor);
            judgeModels.push({ receipt: path, identity: call.modelIdentity ?? null });
            calls.push(call);
            judgeCalls.push(call);
            audit.receipts++;
            expectedDispatches.push({
              role: "judge",
              identity: { role: "judge", taskId: task.id, trial, callIndex },
              receipt: call,
              promptSha256: call.promptSha256,
            });
          }
          const forward = calls[0]!.scores!,
            reverse = calls[1]!.scores!;
          const result: JudgeResult = {
            baselineScore: (forward.baseline + reverse.baseline) / 2,
            treatmentScore: (forward.treatment + reverse.treatment) / 2,
            consistent:
              Math.sign(forward.baseline - forward.treatment) ===
              Math.sign(reverse.baseline - reverse.treatment),
            firstCondition: order[0],
            raw: `${calls[0]!.output}\n--- reverse order ---\n${calls[1]!.output}`,
            calls,
          };
          const path = `${task.id}/judge-trial-${trial}.json`;
          assert.equal(typeof files[path], "string");
          assert.deepEqual(
            readComponentJson(member(root, path)).value,
            { trial, seed, ...result },
            "Judge pair summary differs from independent invocation receipts.",
          );
          judged.push(result);
        }
        assert.deepEqual(
          source.judge,
          summarizeJudge(judged),
          "Judge task summary differs from invocation receipts.",
        );
      }
    }
    assert.deepEqual(
      summarizeCosts(all, paired),
      report.overall.costs,
      "Overall cost accounting differs from receipts.",
    );
    const ledger = readFileSync(join(root, "_calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => record(JSON.parse(line), "ledger"));
    const startedEvents = ledger.filter((e) => e.event === "started"),
      terminalEvents = ledger.filter((e) => e.event === "finished" || e.event === "failed");
    assert.equal(
      terminalEvents.length,
      report.experiment.callsFinished,
      "Terminal call ledger differs from session accounting.",
    );
    for (const [ordinal, event] of startedEvents.entries()) {
      assert.equal(event.call, ordinal + 1, "Call ledger dispatch numbers must be consecutive.");
      assert.ok(event.role === "agent" || event.role === "judge");
      assert.ok(
        typeof event.promptSha256 === "string" && /^[a-f0-9]{64}$/.test(event.promptSha256),
      );
      assert.equal(
        terminalEvents.filter((terminal) => terminal.call === event.call).length,
        1,
        "Each dispatched call needs one terminal ledger receipt.",
      );
    }
    assert.equal(ledger.filter((e) => e.event === "started" && e.role === "agent").length, invoked);
    assert.equal(
      ledger.filter((e) => e.event === "started").length,
      report.experiment.callsStarted,
    );
    if (pairOrder)
      assert.deepEqual(
        ledger
          .filter((e) => e.event === "started" && e.role === "agent")
          .map((e) => recordedTrialLocation(e.workdir).workdir),
        expectedAgentOrder,
        "Recorded execution order differs from the frozen pair order.",
      );
    if (raw.invocationCosts !== undefined) {
      assert.deepEqual(
        raw.invocationCosts,
        summarizeInvocationCosts(
          [...all.baseline, ...all.treatment],
          judgeCalls,
          raw.judge != null,
        ),
        "Full invocation accounting differs from agent/judge receipts.",
      );
      const started = ledger.filter((e) => e.event === "started");
      assert.equal(
        started.length,
        expectedDispatches.length,
        "Agent/judge receipt coverage differs from the dispatch ledger.",
      );
      for (const [index, event] of started.entries()) {
        const expected = expectedDispatches[index]!;
        assert.equal(
          event.role,
          expected.role,
          "Agent/judge dispatch order differs from frozen execution.",
        );
        if (expected.promptSha256)
          assert.equal(
            event.promptSha256,
            expected.promptSha256,
            `${expected.role === "judge" ? "Judge" : "Agent"} invocation prompt hash differs from the call ledger.`,
          );
      }
    }
    if (details.spendingBudget !== undefined) {
      const limits = parseSpendingBudget(details.spendingBudget);
      assert.ok(pairOrder, "Budget replay requires the recorded pair order.");
      assert.ok(typeof files["_budget.jsonl"] === "string", "Budget events are not sealed.");
      const events = readFileSync(join(root, "_budget.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown);
      assert.equal(
        events.length,
        expectedDispatches.length * 2,
        "Budget event coverage differs from calls.",
      );
      const observations: CostObservation[] = [];
      for (const [ordinal, dispatch] of expectedDispatches.entries()) {
        const before = spendingBudgetState(limits, observations);
        assertSpendingCanContinue(before);
        assert.deepEqual(
          events[ordinal * 2],
          { phase: "before-call", ...dispatch.identity, state: before },
          "Budget before-call state differs from receipts.",
        );
        observations.push(dispatch.receipt);
        const after = spendingBudgetState(limits, observations);
        assert.equal(after.incomplete.length, 0, "Budget run has missing final usage.");
        assert.notEqual(after.reason, "EXECUTION_FAILED");
        assert.deepEqual(
          events[ordinal * 2 + 1],
          { phase: "after-call", ...dispatch.identity, state: after },
          "Budget after-call state differs from receipts.",
        );
      }
    } else
      assert.equal(
        files["_budget.jsonl"],
        undefined,
        "Budget events were not declared in the native plan.",
      );
    if (raw.modelIdentities !== undefined) {
      const sort = (calls: ModelCall[]) => calls.sort((a, b) => a.receipt.localeCompare(b.receipt));
      const expected = modelIdentities(sort(primaryModels), sort(judgeModels));
      const recorded = JSON.parse(JSON.stringify(raw.modelIdentities)) as typeof expected;
      for (const role of ["primary", "judge"] as const)
        if (recorded[role]) sort(recorded[role]!.calls);
      assert.deepEqual(
        recorded,
        expected,
        "Model identity summary differs from invocation receipts.",
      );
    } else
      assert.ok(
        plan.modelIdentityProtocol !== 1 ||
          invoked + judgeCalls.filter((call) => call.executorInvoked).length === 0,
        "New model identity summary is missing.",
      );
    Object.assign(
      audit,
      pairedSkillEvidence(
        report,
        plan,
        raw.executor,
        budgetReceipts,
        ledger,
        {
          has: (path) => typeof files[path] === "string",
          read: (path) => readFileSync(member(root, path), "utf8"),
        },
        audit.pairs!,
        lookup,
      ),
    );
    audit.verified = true;
  } catch (error) {
    audit.reasons.push(error instanceof Error ? error.message : String(error));
    audit.policyBound = false;
    delete audit.workflow;
    delete audit.skillReads;
    delete audit.skillGoal;
    delete audit.skillCatalogs;
  }
  return audit;
}

/** Stopped runs may have no manifest; missing invocation receipts retain unknown spending. */
export function stoppedAccounting(runDir: string) {
  const root = resolve(runDir),
    all = { baseline: [] as CostObservation[], treatment: [] as CostObservation[] };
  const paired = { baseline: [] as CostObservation[], treatment: [] as CostObservation[] };
  const ledger = existsSync(join(root, "_calls.jsonl"))
    ? readFileSync(join(root, "_calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => record(JSON.parse(line), "ledger"))
    : [];
  let missingReceipts = 0;
  const invalidReceipts: { path: string; reason: string }[] = [];
  for (const event of ledger.filter((e) => e.event === "started" && e.role === "agent")) {
    const { trialDir } = recordedTrialLocation(event.workdir);
    assert.ok(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/(baseline|treatment)\/trial-[0-9]+$/.test(trialDir));
    const arm = trialDir.split("/")[1] as "baseline" | "treatment",
      file = join(root, trialDir, "_result.json");
    if (existsSync(file)) {
      try {
        all[arm].push(receipt(readComponentJson(file).value));
      } catch (error) {
        // Keep the malformed file untouched. It is not safe to turn invalid counters
        // into a complete cost record, nor to hide every other retained invocation.
        invalidReceipts.push({ path: `${trialDir}/_result.json`, reason: String(error) });
        all[arm].push({
          executorInvoked: true,
          passed: false,
          error: "Invocation receipt invalid; raw file retained",
          durationSeconds: NaN,
          tokens: null,
          usageStatus: "unknown",
        });
      }
    } else {
      missingReceipts++;
      all[arm].push({
        executorInvoked: true,
        passed: false,
        error: "Invocation receipt missing",
        durationSeconds: NaN,
        tokens: null,
        usageStatus: "unknown",
      });
    }
  }
  const populations = summarizeCosts(all, paired);
  const judgeEvents = ledger.filter((e) => e.event === "started" && e.role === "judge");
  const retainedJudgeCalls = new Map<string, { path: string; value: unknown }>();
  const walkJudge = (dir: string, prefix = ""): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === ".git" || entry.name === "_inputs") continue;
      const path = join(dir, entry.name),
        rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/judge-trial-[0-9]+$/.test(rel)) {
        for (const name of ["call-1.json", "call-2.json"])
          if (existsSync(join(path, name))) {
            try {
              const value = readComponentJson(join(path, name)).value,
                r = record(value, "judge receipt");
              if (typeof r.promptSha256 === "string")
                retainedJudgeCalls.set(r.promptSha256, { path: `${rel}/${name}`, value });
            } catch {
              /* Unparseable files remain on disk; unmatched dispatch is unknown below. */
            }
          }
      } else if (!prefix) walkJudge(path, rel);
    }
  };
  walkJudge(root);
  let missingJudgeReceipts = 0;
  const judgeObservations = judgeEvents.map((event) => {
    const retained = retainedJudgeCalls.get(String(event.promptSha256));
    if (retained) {
      try {
        const receipt = judgeCallReceipt(retained.value);
        assert.equal(receipt.executorInvoked, true);
        return receipt;
      } catch (error) {
        invalidReceipts.push({ path: retained.path, reason: String(error) });
      }
    }
    missingJudgeReceipts++;
    return {
      executorInvoked: true,
      passed: false,
      error: "Judge invocation receipt missing or invalid",
      durationSeconds: NaN,
      tokens: null,
      usageStatus: "unknown" as const,
    };
  });
  const nativePlan = existsSync(join(root, "_plan.json"))
    ? record(readComponentJson(join(root, "_plan.json")).value, "native plan")
    : null;
  const judgeRequested =
    judgeEvents.length > 0 ||
    Boolean(nativePlan?.details && record(nativePlan.details, "native plan details").judge != null);
  const invocationCosts = summarizeInvocationCosts(
    [...all.baseline, ...all.treatment],
    judgeObservations,
    judgeRequested,
  );
  if (missingJudgeReceipts) invocationCosts.judgeUsage = "unknown";
  return {
    populations,
    startedAgentDispatches: all.baseline.length + all.treatment.length,
    invocationCosts,
    startedJudgeDispatches: judgeEvents.length,
    judgeInvocationsWithUnknownReceipts: missingJudgeReceipts,
    recordedExecutorInvocations:
      populations.attempts.baseline.runs +
      populations.attempts.treatment.runs -
      missingReceipts -
      invalidReceipts.filter((r) => !r.path.includes("/judge-trial-")).length,
    invocationsWithUnknownReceipts:
      missingReceipts + invalidReceipts.filter((r) => !r.path.includes("/judge-trial-")).length,
    ...(invalidReceipts.length ? { invalidReceipts } : {}),
    scope:
      "Known primary Agent spending and separate all-role invocation totals from stopped-run receipts; missing fields remain unknown. No paired efficacy comparison or exact bill.",
  };
}
