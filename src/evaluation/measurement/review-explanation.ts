import { jsonBody } from "./citations.js";
import { type analyzePair, compareNotes } from "./judge-disagreements.js";
import type { SemanticOrder } from "./semantic-judge.js";

type Arm = keyof SemanticOrder;
type Sides<T> = Record<Arm, T>;
type Note = Parameters<typeof compareNotes>[0] & { limitation: string | null };
type Source = {
  taskId: string;
  trial: number;
  actions: ReturnType<typeof reviewActions>;
  citationChange: string;
};
type Judge = ReturnType<typeof analyzePair> &
  Source & {
    receipts: string[];
    signals: ReturnType<typeof reviewSignals>;
  };
type Blind = Source & Sides<Note> & { noteLine: number };

// Read only an explicit review action. Neither prose nor a Judge label is an action.
export function reviewActions(pair: { baselineOutput: string; treatmentOutput: string }) {
  function action(raw: string) {
    try {
      const v = jsonBody(raw);
      if (v && typeof v === "object" && "decision" in v) {
        const d = v.decision;
        if (d === "approve" || d === "comment" || d === "request_changes") return d;
      }
    } catch {
      // A plain-text answer may still have an audited assessment.
    }
    return null;
  }
  return { baseline: action(pair.baselineOutput), treatment: action(pair.treatmentOutput) };
}

function consensus<T>(values: T[]) {
  return values.every((v) => v === values[0]) ? values[0] : undefined;
}

// Compare differences *within* each presentation first. When both arms rename
// their findings together, the names are unstable, but no direction is implied.
export function reviewSignals(orders: SemanticOrder[]) {
  const all = orders.flatMap((o) => [o.baseline, o.treatment]);
  const blockingUncertain = all.some((a) =>
    a.findings.some((f) => f.blocking && (f.status !== "supported" || f.origin === "unknown")),
  );
  function uncertain(arm: Arm) {
    return Array.from(
      new Set(
        orders.flatMap((o) =>
          o[arm].findings.flatMap((f) =>
            f.id && (f.status !== "supported" || f.origin === "unknown") ? [f.id] : [],
          ),
        ),
      ),
    );
  }
  const uncertainByArm = { baseline: uncertain("baseline"), treatment: uncertain("treatment") };
  const uncertainIds = [...new Set(Object.values(uncertainByArm).flat())];
  const differences = orders.map((o) => {
    const ids = (arm: Arm) =>
      o[arm].findings
        .filter((f) => f.id && f.kind !== "other")
        .map((f) => [f.kind, f.id, f.status, f.origin, f.blocking].join("/"));
    const left = ids("baseline"),
      right = ids("treatment");
    return JSON.stringify([
      left.filter((id) => !right.includes(id)).sort(),
      right.filter((id) => !left.includes(id)).sort(),
    ]);
  });
  return {
    blockingUncertain,
    uncertainIds,
    uncertainByArm,
    unstableDifference: !consensus(differences),
  };
}

function change(left: boolean | null, right: boolean | null) {
  if (left === null || right === null) return "unresolved";
  return left === right ? "tied" : right ? "improved" : "regressed";
}

// Project each dimension independently. A disagreement on wording must not
// erase a stable target miss or the disappearance of a conditional risk.
export function explainPair(p: Judge | Blind, round = 1, notes?: Blind) {
  const judge = "receipts" in p ? p : null;
  const blind = "noteLine" in p ? p : notes;
  function side(arm: Arm) {
    const graded = judge?.[arm];
    const note = blind?.[arm];
    const target = graded ? consensus(graded.targets) : note?.target;
    const decision = graded ? consensus(graded.decisions) : note?.decision;
    const evidence = judge ? judge.structured?.[arm] : note && [note];
    const met = target === "met" ? true : target === "missed" ? false : null;
    const supported =
      !decision || ["unknown", "disputed"].includes(decision) ? null : decision === "supported";
    return {
      grade: note?.grader ?? p[arm].grader,
      defectIds: evidence?.map((a) => a.extras),
      uncertainIds: judge?.signals.uncertainByArm[arm] ?? [],
      target: target ?? "split",
      decision: decision ?? "split",
      met,
      supported,
      core: met === null || supported === null ? null : met && supported,
      quality: evidence && (consensus(evidence.map((a) => a.evidence)) ?? "split"),
      local: evidence?.every((a) => a.limitation === "local") ?? false,
      taskLimit: evidence?.some((a) => a.limitation === "task") ?? false,
      noteConflict: !!(judge && note && (target !== note.target || decision !== note.decision)),
      ...(judge && note ? { blind: { target: note.target, decision: note.decision } } : {}),
    };
  }
  const baseline = side("baseline"),
    treatment = side("treatment");
  const coreChange = change(baseline.core, treatment.core);
  const targetChange = change(baseline.met, treatment.met);
  const decisionChange = change(baseline.supported, treatment.supported);
  const graderChange = change(baseline.grade, treatment.grade);
  const { taskId, trial, actions } = p;
  const actionChanged =
    actions.baseline && actions.treatment ? actions.baseline !== actions.treatment : null;
  const observations = judge
    ? judge.structured
    : blind && { baseline: [blind.baseline], treatment: [blind.treatment] };
  function missing(arm: Arm, field: "extras" | "risks") {
    if (!observations) return [];
    const other = arm === "baseline" ? "treatment" : "baseline";
    return observations[arm][0]![field].filter(
      (id) =>
        !judge?.signals.uncertainIds.includes(id) &&
        observations[arm].every((o) => o[field].includes(id)) &&
        observations[other].every(
          (o) => !o.extras.includes(id) && (field === "extras" || !o.risks.includes(id)),
        ),
    );
  }
  const lostRisks = missing("baseline", "risks");
  const lostDefects = missing("baseline", "extras");
  const newDefects = missing("treatment", "extras");
  // Compare directional claims, not all IDs. Shared extra findings may be
  // named differently by the reviewer and the judge without affecting choice.
  const delta = judge?.structured && blind ? compareNotes(blind.baseline, blind.treatment) : null;
  const differing = (a: string[], b: string[]) => [
    ...a.filter((s) => !b.includes(s)),
    ...b.filter((s) => !a.includes(s)),
  ];
  const disputedDefects = delta
    ? [
        ...new Set([
          ...differing(delta.lostExtras, lostDefects),
          ...differing(delta.gainedExtras, newDefects),
        ]),
      ]
    : [];
  const disputedRisks = delta ? differing(delta.lostRisks, lostRisks) : [];
  const sharedMiss = baseline.met === false && treatment.met === false;
  const regression =
    targetChange === "regressed" || decisionChange === "regressed" || lostDefects.length > 0;
  const gain =
    targetChange === "improved" || decisionChange === "improved" || newDefects.length > 0;
  const conflict =
    baseline.noteConflict ||
    treatment.noteConflict ||
    disputedDefects.length > 0 ||
    disputedRisks.length > 0;
  const unresolved = coreChange === "unresolved" || baseline.taskLimit || treatment.taskLimit;
  const checkRegression =
    graderChange === "regressed" ||
    !!judge?.graderRegression ||
    !!(blind?.baseline.savedPass && !blind.treatment.savedPass);
  const {
    blockingUncertain = false,
    uncertainIds = [],
    unstableDifference = false,
  } = judge?.signals ?? {};
  const needsDecision =
    regression ||
    disputedDefects.length > 0 ||
    checkRegression ||
    blockingUncertain ||
    unstableDifference ||
    uncertainIds.length ||
    actionChanged ||
    (gain && judge?.structured?.impact === "unresolved") ||
    unresolved;
  function priority() {
    if (needsDecision) return "decision";
    if (lostRisks.length || disputedRisks.length) return "risk";
    if (conflict) return "criteria";
    return null;
  }
  return {
    round,
    taskId,
    trial,
    actions,
    actionChanged,
    baseline,
    treatment,
    graderChange,
    coreChange,
    targetChange,
    decisionChange,
    sharedMiss,
    lostRisks,
    lostDefects,
    newDefects,
    regression,
    gain,
    conflict,
    priority: priority(),
    disputedDefects,
    disputedRisks,
    checkRegression,
    blockingUncertain,
    uncertainIds,
    unstableDifference,
    citationChange: p.citationChange,
    receipts: judge?.receipts,
    noteLine: blind?.noteLine,
    fullComparison: judge?.structured?.impact,
  };
}

export function explainResults(rows: ReturnType<typeof explainPair>[], decisions: string[]) {
  const gains = rows.filter((r) => r.graderChange === "improved");
  const rank = ["decision", "risk", "criteria"];
  const review = rows
    .filter((r) => r.priority)
    .sort((a, b) => rank.indexOf(a.priority!) - rank.indexOf(b.priority!));
  const totals = (arm: Arm) => ({
    passes: rows.filter((r) => r[arm].grade).length,
    core: rows.filter((r) => r[arm].core).length,
    assessed: rows.filter((r) => r[arm].core !== null).length,
  });
  return {
    advice: decisions.every((d) => d === "accept")
      ? review.length
        ? "inspect"
        : "eligible"
      : "keep-current",
    pairs: rows.length,
    tasks: new Set(rows.map((r) => r.taskId)).size,
    baseline: totals("baseline"),
    treatment: totals("treatment"),
    changedActions: rows.filter((r) => r.actionChanged).length,
    knownActions: rows.filter((r) => r.actionChanged !== null).length,
    sharedMisses: rows.filter((r) => r.sharedMiss),
    gainBreakdown: {
      betterTargetOrDecision: gains.filter(
        (r) => r.targetChange === "improved" || r.decisionChange === "improved",
      ).length,
      uncertain: gains.filter((r) => r.coreChange === "unresolved").length,
      additionalDefectSignals: gains.filter((r) => r.newDefects.length).length,
    },
    fullComparisons: rows.filter((r) => r.fullComparison !== undefined).length,
    fullUnresolved: rows.filter((r) => r.fullComparison === "unresolved").length,
    gains,
    review,
    rows,
  };
}
