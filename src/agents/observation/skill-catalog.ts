import { posix } from "node:path";
import { sha256Text } from "../../shared/digest.js";

export interface SkillCatalog {
  schemaVersion: 1;
  binding: string;
  line: number;
  target: boolean;
  sameNameElsewhere: boolean;
  /** Identity digest -> displayed description digest. */
  otherSkills: Record<string, string>;
  pluginSources: string[];
}

export interface CatalogRequest {
  stdout: string;
  workdir: string;
  alias: string;
  startedAtMs: number;
  finishedAtMs: number;
  skillName: string;
  skillPath: string;
}

export type CatalogLookup = (request: CatalogRequest) => SkillCatalog | undefined;

function binding(request: CatalogRequest) {
  return sha256Text(
    JSON.stringify([request.skillPath, request.workdir, sha256Text(request.stdout)]),
  );
}

const slash = (path: string) => {
  const normalized = path.replaceAll("\\", "/");
  return normalized.replace(/\/+$/, "") || (normalized.startsWith("/") ? "/" : "");
};
const dirPrefix = (dir: string) => (dir === "/" ? "/" : dir + "/");
const isWindowsDrive = (path: string) => /^[A-Za-z]:(?:\/|$)/.test(path);
const pathKey = (path: string) => (isWindowsDrive(path) ? path.toLowerCase() : path);

/** Only the opening developer message describes what was offered to this turn. */
export function codexCatalog(
  lines: string[],
  id: string,
  request: CatalogRequest,
): SkillCatalog | undefined {
  const dirs = [request.workdir, request.alias].filter(Boolean).map((dir) => pathKey(slash(dir)));
  if (!dirs.length) return;
  const meta = JSON.parse(lines[0]!);
  const at = Date.parse(meta.timestamp);
  if (
    meta.type !== "session_meta" ||
    meta.payload?.id !== id ||
    typeof meta.payload.cwd !== "string" ||
    !dirs.includes(pathKey(slash(meta.payload.cwd))) ||
    !(at >= request.startedAtMs && at <= request.finishedAtMs)
  )
    return;
  let catalog: SkillCatalog | undefined;
  for (let i = 1; i < lines.length; i++) {
    const { type, payload } = JSON.parse(lines[i]!);
    if (type === "event_msg" && payload.type === "task_started") continue;
    if (type !== "response_item" || payload.type !== "message") return;
    if (payload.role === "user") return catalog;
    if (payload.role !== "developer") return;
    for (const item of payload.content) {
      if (item.type !== "input_text" || !item.text.includes("<skills_instructions>")) continue;
      if (catalog) return;
      catalog = parseCatalog(item.text, i + 1, dirs, request);
      if (!catalog) return;
    }
  }
  return;
}

function parseCatalog(text: string, line: number, dirs: string[], request: CatalogRequest) {
  const rows = text.trim().split(/\r?\n/);
  const start = rows.indexOf("### Skill roots");
  const available = rows.indexOf("### Available skills");
  if (
    rows[0] !== "<skills_instructions>" ||
    start < 1 ||
    available <= start ||
    rows.pop() !== "</skills_instructions>"
  )
    return;
  const roots = new Map<string, string>();
  for (const row of rows.slice(start + 1, available)) {
    if (!row.trim()) continue;
    const match = /^- `(r\d+)` = `([^`]+)`$/.exec(row);
    if (!match || roots.has(match[1]!)) return;
    roots.set(match[1]!, slash(match[2]!));
  }
  let target = false;
  let sameNameElsewhere = false;
  const otherSkills = new Map<string, string>();
  const pluginSources = new Set<string>();
  // A registered install directory may include "./". Keep its original spelling in the receipt binding.
  const registered = posix.normalize(request.skillPath);
  for (const row of rows.slice(available + 1)) {
    if (!row.trim()) continue;
    const match = /^- (\S+): (.*) \(file: (r\d+)\/(.+\/SKILL\.md)\)$/.exec(row);
    if (!match) return;
    const root = roots.get(match[3]!);
    if (!root) return;
    const path = dirPrefix(root) + slash(match[4]!);
    if (!/^(?:[A-Za-z]:)?\//.test(path) || /\/\.{1,2}\//.test(path)) return;
    const windows = isWindowsDrive(path);
    const key = windows ? path.toLowerCase() : path;
    const workspace = dirs.find((dir) => key.startsWith(dirPrefix(dir)));
    const relative = workspace !== undefined ? key.slice(dirPrefix(workspace).length) : undefined;
    if (
      relative === (windows ? registered.toLowerCase() : registered) &&
      match[1] === request.skillName
    ) {
      if (target) return;
      target = true;
      continue;
    }
    if (match[1] === request.skillName) sameNameElsewhere = true;
    // Resolve aliases first. Version and marketplace are part of the plugin identity.
    const plugin = /\/plugins\/cache\/([^/]+\/[^/]+\/[^/]+)\/skills\//.exec(key);
    if (plugin) pluginSources.add(sha256Text(plugin[1]!));
    const identity = sha256Text(JSON.stringify([match[1], relative ?? key]));
    if (otherSkills.has(identity)) return;
    otherSkills.set(identity, sha256Text(match[2]!));
  }
  if (!target && !otherSkills.size) return;
  return {
    schemaVersion: 1 as const,
    binding: binding(request),
    line,
    target,
    sameNameElsewhere,
    otherSkills: Object.fromEntries(otherSkills),
    pluginSources: [...pluginSources].sort(),
  };
}

export type CatalogObservation = SkillCatalog & { source: "local-session" | "receipt" };

export function catalogObservation(
  saved: unknown,
  request: CatalogRequest,
  lookup?: CatalogLookup,
): CatalogObservation | undefined {
  if (saved === undefined) {
    const catalog = lookup?.(request);
    return catalog && { ...catalog, source: "local-session" };
  }
  const digest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  const row = saved as SkillCatalog;
  if (
    row?.schemaVersion !== 1 ||
    row.binding !== binding(request) ||
    !Number.isSafeInteger(row.line) ||
    row.line < 2 ||
    typeof row.target !== "boolean" ||
    typeof row.sameNameElsewhere !== "boolean" ||
    !row.otherSkills ||
    typeof row.otherSkills !== "object" ||
    Array.isArray(row.otherSkills) ||
    !Object.entries(row.otherSkills).every(([key, value]) => digest(key) && digest(value)) ||
    !Array.isArray(row.pluginSources) ||
    !row.pluginSources.every(digest) ||
    new Set(row.pluginSources).size !== row.pluginSources.length ||
    row.pluginSources.length > Object.keys(row.otherSkills).length ||
    (!row.target && !Object.keys(row.otherSkills).length)
  )
    return;
  return { ...row, source: "receipt" };
}

function summary(value?: CatalogObservation) {
  if (!value) return null;
  return {
    source: value.source,
    line: value.line,
    target: value.target,
    sameNameElsewhere: value.sameNameElsewhere,
    skills: Object.keys(value.otherSkills).length + Number(value.target),
    pluginSources: value.pluginSources.length,
  };
}

function delta(before: string[], after: string[]) {
  const previous = new Set(before);
  const added = after.filter((key) => !previous.has(key)).length;
  return { added, removed: before.length + added - after.length };
}

export function compareSkillCatalogs(
  before: CatalogObservation | undefined,
  after: CatalogObservation | undefined,
  revision: boolean,
) {
  const arms = { baseline: summary(before), treatment: summary(after) };
  if (!before || !after) return { ...arms, status: "unknown" as const };
  const keys = Object.keys(before.otherSkills);
  const otherSkills = delta(keys, Object.keys(after.otherSkills));
  const changedDescriptions = keys.filter(
    (key) =>
      Object.hasOwn(after.otherSkills, key) && before.otherSkills[key] !== after.otherSkills[key],
  ).length;
  const pluginSources = delta(before.pluginSources, after.pluginSources);
  const unexpectedTarget =
    before.target !== revision ||
    !after.target ||
    before.sameNameElsewhere ||
    after.sameNameElsewhere;
  const different =
    unexpectedTarget ||
    changedDescriptions ||
    otherSkills.added ||
    otherSkills.removed ||
    pluginSources.added ||
    pluginSources.removed;
  return {
    ...arms,
    status: different ? ("different" as const) : ("matched" as const),
    unexpectedTarget,
    otherSkills,
    changedDescriptions,
    pluginSources,
  };
}
