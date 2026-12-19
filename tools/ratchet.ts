import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Quality may only go up. A PR must not raise a guard baseline, drop a rule,
 * rewrite the guard machinery or add files to the legacy .scratch/ tracker,
 * unless a commit carries `Trust-Exception: ADR-NNNN` and that ADR exists.
 * Size and speed ceilings (tools/metrics, tools/perf) may go up, but only with
 * the raise record their CLIs write; `pnpm metrics raise` and `pnpm perf raise`
 * are routine and pass.
 * Self-contained so CI runs the base branch's copy: a PR cannot relax the
 * check that judges it.
 */
export type Baselines = Record<string, Record<string, number>>;
export type Ceilings = Record<string, { ceiling: number; raises?: { from: number; to: number; reason: string }[] }>;

/** Files whose lines may be added to freely but not removed or rewritten without an exception. */
export const PROTECTED = [
  ".claude/hooks/git-guardrails.ts",
  ".githooks/pre-push",
  ".github/workflows/pr-checks.yml",
  "tools/guards/baseline.ts",
  "tools/guards/guards.test.ts",
  "tools/guards/report.ts",
  "tools/guards/rules.test.ts",
  "tools/guards/rules.ts",
  "tools/guards/scan.ts",
  "tools/guards/tighten.ts",
  "tools/merge-gate.ts",
  "tools/pr-evidence.ts",
  "tools/ratchet.ts",
  ".github/workflows/review-binding.yml",
  "tools/review-binding.ts",
  "biome.json",
  "tools/guards/biome.ts",
  "tools/guards/biome-plugins/no-date-utc.grit",
  "tools/guards/biome-plugins/no-iso-slice-date.grit",
];

export const CEILING_FILES = ["tools/metrics/ceilings.json", "tools/perf/ceilings.json"];

/** The linter's config. Removed lines are caught as protected machinery; this also catches an added line that weakens it. */
export const LINT_CONFIG = "biome.json";

const STRENGTH: Record<string, number> = { off: 0, none: 0, info: 1, warn: 2, recommended: 2, error: 3, on: 3, all: 3 };

/**
 * path → value for every leaf; an array leaf's path ends in `[]=<value>`, so
 * membership is the key. An empty array or object is a leaf of its own
 * (`path[]`, `path{}`): Biome reads `"includes": []` as "no files".
 */
function leaves(value: unknown, path = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (Array.isArray(value) && value.length === 0) {
    out.set(`${path}[]`, value);
  } else if (value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) {
    out.set(`${path}{}`, value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === "object") for (const [k, v] of leaves(item, `${path}[]`)) out.set(k, v);
      else out.set(`${path}[]=${String(item)}`, item);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) for (const [k, v] of leaves(child, path === "" ? key : `${path}.${key}`)) out.set(k, v);
  } else {
    out.set(path, value);
  }
  return out;
}

/** New settings known to only add checks: a plugin, a file brought into scope, a rule, group or domain turned on. */
const STRENGTHENING: readonly ((path: string, value: unknown) => boolean)[] = [
  (path) => /^plugins\[\]=/.test(path),
  (path) => /^files\.includes\[\]=[^!]/.test(path),
  (path, value) => /^linter\.rules\.\w+(\.\w+(\.level)?)?$/.test(path) && typeof value === "string" && ["warn", "error", "on"].includes(value),
  (path, value) => /^linter\.domains\.\w+$/.test(path) && (value === "recommended" || value === "all"),
];

/**
 * What a change to the linter's config may give up. An existing setting must
 * stay, or move to a stronger severity; a new setting passes only when it is a
 * known strengthening (STRENGTHENING). Anything else (scope keys, size limits,
 * `extends`, overrides, rule options) is read as weakening: an allow-list,
 * because Biome has more ways to narrow a run than a deny-list can name.
 */
export function weakenedLintConfig(base: unknown, head: unknown): string[] {
  if (base === undefined) return [];
  if (head === undefined) return [`${LINT_CONFIG} removed`];
  const before = leaves(base);
  const after = leaves(head);
  const found: string[] = [];
  for (const [path, value] of before) {
    if (!after.has(path)) {
      found.push(`${LINT_CONFIG}: ${path} removed`);
      continue;
    }
    const now = after.get(path);
    if (now === value) continue;
    const stronger = typeof value === "string" && typeof now === "string" && (STRENGTH[now] ?? -1) > (STRENGTH[value] ?? 99);
    if (!stronger) found.push(`${LINT_CONFIG}: ${path} ${JSON.stringify(value)} → ${JSON.stringify(now)}`);
  }
  for (const [path, value] of after) {
    if (before.has(path) || STRENGTHENING.some((known) => known(path, value))) continue;
    const shown = path.includes("[]=") || path.endsWith("[]") || path.endsWith("{}") ? "" : ` = ${JSON.stringify(value)}`;
    found.push(`${LINT_CONFIG}: added ${path}${shown}`);
  }
  return found;
}

export interface RatchetInput {
  base: Baselines | undefined;
  head: Baselines;
  baseRuleIds: readonly string[];
  headRuleIds: readonly string[];
  /** Protected files with removed or rewritten lines. */
  rewritten: readonly string[];
  scratchAdded: readonly string[];
  /** Ceiling files by path, as on the base branch and at the PR head. */
  ceilings: readonly { path: string; base: Ceilings | undefined; head: Ceilings }[];
  /** A cited ADR that exists, e.g. "ADR-0007". */
  exception: string | undefined;
  /** The linter's config, parsed, as on the base branch and at the PR head. */
  lintConfig?: { base: unknown; head: unknown };
}

/** Ceilings that went up without a new raise record ending at the new value. */
export function handRaisedCeilings(path: string, base: Ceilings | undefined, head: Ceilings): string[] {
  if (base === undefined) return [];
  return Object.entries(head).flatMap(([id, now]) => {
    const before = base[id];
    if (before === undefined || now.ceiling <= before.ceiling) return [];
    const added = (now.raises ?? []).slice((before.raises ?? []).length);
    const recorded = added.length > 0 && added.at(-1)?.to === now.ceiling && added.every((r) => r.reason.trim() !== "");
    return recorded ? [] : [`ceiling raised without a raise record: ${path} ${id} ${before.ceiling} → ${now.ceiling}`];
  });
}

export function ratchet(input: RatchetInput): { blocking: string[]; excused: string[] } {
  const weakened: string[] = [];
  if (input.base !== undefined) {
    for (const [id, files] of Object.entries(input.head)) {
      // A rule new in this PR starts from its grandfathered counts (`pnpm lint:tighten`).
      if (input.base[id] === undefined && !input.baseRuleIds.includes(id)) continue;
      for (const [path, count] of Object.entries(files)) {
        const before = input.base[id]?.[path] ?? 0;
        if (count > before) weakened.push(`baseline raised: [${id}] ${path} ${before} → ${count}`);
      }
    }
  }
  for (const id of input.baseRuleIds) {
    if (!input.headRuleIds.includes(id)) weakened.push(`rule removed: ${id}`);
  }
  for (const path of input.rewritten) weakened.push(`guard machinery rewritten: ${path}`);
  for (const file of input.ceilings) weakened.push(...handRaisedCeilings(file.path, file.base, file.head));
  if (input.lintConfig !== undefined) weakened.push(...weakenedLintConfig(input.lintConfig.base, input.lintConfig.head));
  const scratch = input.scratchAdded.map((path) => `new file in the legacy tracker (use a GitHub issue): ${path}`);
  return input.exception === undefined
    ? { blocking: [...weakened, ...scratch], excused: [] }
    : { blocking: scratch, excused: weakened };
}

function git(args: string[]): string | undefined {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

function json<T>(text: string | undefined): T | undefined {
  return text === undefined ? undefined : (JSON.parse(text) as T);
}

function headFile(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export function ruleIds(source: string | undefined): string[] {
  return source === undefined ? [] : [...source.matchAll(/\bid:\s*"([^"]+)"/g)].flatMap((m) => (m[1] ? [m[1]] : []));
}

export function citedException(log: string, adrFiles: readonly string[]): string | undefined {
  const number = /^Trust-Exception:\s*ADR-(\d{4})\b/m.exec(log)?.[1];
  if (number === undefined) return undefined;
  return adrFiles.some((name) => name.startsWith(`${number}-`)) ? `ADR-${number}` : undefined;
}

/** True when node runs this file directly (resolving symlinks such as macOS /tmp), not when a test imports it. */
function isMain(): boolean {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const base = `origin/${process.env.BASE_REF ?? "develop"}`;
  const rewritten = PROTECTED.filter((path) => {
    const stat = git(["diff", "--numstat", `${base}...HEAD`, "--", path]) ?? "";
    return stat.split("\n").some((line) => Number(line.split("\t")[1] ?? "0") > 0);
  });
  const result = ratchet({
    base: json<Baselines>(git(["show", `${base}:tools/guards/baselines.json`])),
    head: json<Baselines>(headFile("tools/guards/baselines.json")) ?? {},
    baseRuleIds: ruleIds(git(["show", `${base}:tools/guards/rules.ts`])),
    headRuleIds: ruleIds(headFile("tools/guards/rules.ts")),
    rewritten,
    scratchAdded: (git(["diff", "--name-only", "--diff-filter=A", `${base}...HEAD`, "--", ".scratch"]) ?? "")
      .split("\n")
      .filter((path) => path !== ""),
    ceilings: CEILING_FILES.map((path) => ({
      path,
      base: json<Ceilings>(git(["show", `${base}:${path}`])),
      head: json<Ceilings>(headFile(path)) ?? {},
    })),
    exception: citedException(git(["log", "--format=%B", `${base}..HEAD`]) ?? "", existsSync("docs/adr") ? readdirSync("docs/adr") : []),
    lintConfig: { base: json<unknown>(git(["show", `${base}:${LINT_CONFIG}`])), head: json<unknown>(headFile(LINT_CONFIG)) },
  });
  for (const line of result.excused) console.log(`Allowed by Trust-Exception: ${line}`);
  if (result.blocking.length > 0) {
    console.error(
      `This PR weakens the guards:\n- ${result.blocking.join("\n- ")}\n` +
        "Fix the code instead. A size or speed ceiling goes up only through `pnpm metrics raise` or `pnpm perf raise` " +
        "with a reason. If a guard rule itself is wrong, record why in an ADR under docs/adr/ and add a " +
        "`Trust-Exception: ADR-NNNN` trailer to a commit.",
    );
    process.exit(1);
  }
  console.log("Ratchet holds: no baseline raised, no rule removed, guard machinery intact, every ceiling raise recorded.");
}
