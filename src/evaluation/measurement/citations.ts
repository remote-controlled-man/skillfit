export interface Excerpt {
  id: string;
  file: string;
  start: number;
  end: number;
  excerpt: string;
}

export interface Citation {
  finding: number | null;
  reference: number;
  file: string | null;
  line: number | null;
  length: number;
  short: boolean;
  status: "matched" | "mismatch" | "unknown";
  reason?: "invalid" | "not-selected" | "wrong-line" | "quote-not-found";
  alternateLines?: number[];
}

export function jsonBody(content: string): unknown {
  return JSON.parse(content.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1"));
}

// Only selected excerpts can supply text or a display path. Never follow a path from an answer.
export function inspectCitations(answer: string, evidence: Excerpt[]) {
  const checks: Citation[] = [];
  let data: unknown;
  try {
    data = jsonBody(answer);
  } catch {
    return checks;
  }
  function inspect(item: unknown, finding: number | null) {
    if (!item || typeof item !== "object" || !("evidence" in item) || !Array.isArray(item.evidence))
      return;
    for (const [i, c] of item.evidence.entries()) {
      const quote = typeof c?.quote === "string" ? c.quote.trim() : "";
      const line = Number.isSafeInteger(c?.line) && c.line > 0 ? (c.line as number) : null;
      const length = Array.from(quote).length;
      const ref: Citation = {
        finding,
        reference: i + 1,
        file: null,
        line,
        length,
        short: length > 0 && length < 8,
        status: "unknown",
      };
      checks.push(ref);
      if (!line || !quote || typeof c?.path !== "string" || !c.path) {
        ref.reason = "invalid";
        continue;
      }
      const selected = evidence.filter(
        (e) => e.file === c.path || e.file === "snapshot/" + c.path + ".txt",
      );
      const range = selected.find((e) => e.start <= line && line <= e.end);
      if (!range) {
        ref.reason = "not-selected";
        continue;
      }
      ref.file = range.file;
      if (range.excerpt.split("\n")[line - range.start]?.includes(quote)) {
        ref.status = "matched";
        continue;
      }
      ref.status = "mismatch";
      const alternatives = new Set<number>();
      for (const e of selected) {
        if (e.file !== range.file) continue;
        for (const [offset, text] of e.excerpt.split("\n").entries()) {
          if (text.includes(quote)) alternatives.add(e.start + offset);
          if (alternatives.size >= 3) break;
        }
        if (alternatives.size >= 3) break;
      }
      ref.reason = alternatives.size ? "wrong-line" : "quote-not-found";
      if (alternatives.size) ref.alternateLines = [...alternatives];
    }
  }
  inspect(data, null);
  if (data && typeof data === "object" && "findings" in data && Array.isArray(data.findings))
    data.findings.forEach((finding, i) => inspect(finding, i + 1));
  return checks;
}

export function summarizeCitations(
  rows: { citationAudit: { baseline: Citation[]; treatment: Citation[] } }[],
) {
  const all = rows.flatMap(({ citationAudit: a }) => [...a.baseline, ...a.treatment]);
  const findings = all.filter((c) => c.finding !== null).length;
  const matched = all.filter((c) => c.status === "matched");
  return {
    total: all.length,
    summary: all.length - findings,
    findings,
    matched: matched.length,
    matchedAtLeastEight: matched.filter((c) => !c.short).length,
    shortMatches: matched.filter((c) => c.short).length,
    mismatch: all.filter((c) => c.status === "mismatch").length,
    unknown: all.filter((c) => c.status === "unknown").length,
  };
}

// This compares location/length flags, never the truth of the claim or the grade.
export function citationChange(audit: { baseline: Citation[]; treatment: Citation[] }) {
  const clear = (checks: Citation[]) =>
    checks.length === 0 || checks.some((c) => c.status === "unknown")
      ? null
      : checks.every((c) => c.status === "matched" && !c.short);
  const b = clear(audit.baseline),
    t = clear(audit.treatment);
  if (b === null || t === null) return "unresolved";
  if (b === t) return "tied";
  return t ? "improved" : "regressed";
}
