import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

/**
 * The gate an agent's PR must pass before the agent merges it into develop
 * without the owner (owner decision 2026-12-14: "strict gates, risky paths
 * wait"). It encodes the merge rule in AGENTS.md as a check instead of prose,
 * and every doubt refuses:
 *
 * - the PR is an agent's own work (a `claude/` branch) into develop, open, not
 *   a draft, and GitHub can merge it cleanly;
 * - the newest run of every check on the head finished green, `ci`, `ratchet`
 *   and `review-binding` among them with `success`, and no commit status failed
 *   or is pending;
 * - `review:approve` is on, `review:changes` is not, and the linked report is a
 *   comment on this PR whose header names this exact head and a reviewer of
 *   another model family than the author, whose first verdict is exactly
 *   APPROVE, and whose acceptance table has every verdict cell exactly PASS;
 * - no changed file is on a path that waits for the owner, and no commit cites
 *   a Trust-Exception.
 *
 * `decide` is pure; `gather` reads GitHub with `gh api` (REST). Node built-ins
 * only, so the git-guardrails hook can run it straight from .ts.
 *
 *   node tools/merge-gate.ts <pr> [--sha <7-40 hex>] [--repo <owner/name>] [--owner-requested]
 *   exit 0 = may merge, 1 = refused, 2 = bad arguments
 */

export const MERGE_BASE = "develop";
export const DEFAULT_REPO = "truesignal-digital/routiq";
export const AGENT_BRANCH = /^claude\//;
export const REQUIRED_CHECKS = ["ci", "ratchet", "review-binding"] as const;
/** A required check whose workflow is not on the base branch yet cannot have run; it is required once it lands. */
export const CHECK_WORKFLOWS: Partial<Record<(typeof REQUIRED_CHECKS)[number], string>> = { "review-binding": ".github/workflows/review-binding.yml" };
/** The PR commits API lists at most 250; past that a Trust-Exception trailer could hide. */
const MAX_COMMITS = 250;

/** Changes the owner reviews before they land, whoever approved them. */
export const OWNER_PATHS: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /^apps\/api\/drizzle\//, why: "database migration" },
  { pattern: /^apps\/api\/src\/db\//, why: "database schema, tenancy and grants" },
  { pattern: /^apps\/api\/src\/auth\//, why: "authentication" },
  { pattern: /^apps\/api\/src\/console\//, why: "what our own staff may reach" },
  { pattern: /^apps\/api\/src\/commands\/(dispatcher\.ts$|contract-snapshots\/)/, why: "the command pipeline and its contracts" },
  { pattern: /^packages\/contracts\/src\/(envelope|client-scope|errors)\.ts$/, why: "the command envelope" },
  { pattern: /^tools\/guards\//, why: "guard machinery" },
  { pattern: /^tools\/(ratchet|pr-evidence|review-binding|merge-gate|gates)(\.test)?\.ts$/, why: "merge and guard checks" },
  { pattern: /^tools\/(metrics|perf)\/ceilings\.json$/, why: "ratchet ceilings" },
  { pattern: /^\.github\//, why: "CI and branch protection" },
  { pattern: /^\.githooks\//, why: "git hooks" },
  { pattern: /^\.claude\/(hooks\/|settings)/, why: "agent guardrails" },
  { pattern: /(^|\/)(AGENTS|CLAUDE)\.md$/, why: "agent rules" },
  { pattern: /^\.agents\/skills\/(code-review|pr)\//, why: "the review procedure" },
  { pattern: /^docs\/agents\/review-workflow\.md$/, why: "the review procedure" },
  { pattern: /^(package\.json|tools\/package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig\.base\.json)$/, why: "build, scripts and dependencies" },
  { pattern: /(^|\/)vitest[^/]*\.config\.[cm]?[jt]s$/, why: "test configuration" },
  { pattern: /(^|\/)\.env/, why: "environment" },
  { pattern: /(^|\/)(docker-compose[^/]*|compose[^/]*)\.ya?ml$|(^|\/)Dockerfile[^/]*$|(^|\/)nginx[^/]*\.conf$/, why: "deployment" },
];

export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

export interface GateFacts {
  number: number;
  state: string;
  draft: boolean;
  baseRef: string;
  headRef: string;
  headSha: string;
  /** GitHub's `mergeable_state`: `clean` when checks and branch rules are satisfied and there is no conflict. */
  mergeableState: string;
  labels: readonly string[];
  body: string;
  files: readonly string[];
  commitMessages: readonly string[];
  /** Every check run on the head, any order; only the newest per name counts. */
  checks: readonly CheckRun[];
  /** Combined legacy commit status: `success`, `pending`, `failure`, `error`, or `none` when no status was ever set. */
  commitStatus: string;
  /** Required checks whose workflow exists on the base branch. */
  requiredChecks: readonly string[];
  /** The linked report comment, if the body links one. */
  report: { body: string; onThisPr: boolean } | undefined;
}

/** Lines with HTML comments, fenced code and blockquotes removed: quoted text never counts. */
export function plain(text: string): string[] {
  const lines: string[] = [];
  let fenced = false;
  for (const line of text.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && !/^\s*>/.test(line)) lines.push(line);
  }
  return lines;
}

const bare = (value: string) => value.replace(/[*_`]/g, "").trim();
const FAMILY = /\b(opus|sonnet|haiku|fable|mythos)\b/i;

/** Family and version of a model name: "Claude Opus 5.5", "claude-opus-5-5-2026", "Opus 5.5 [1m]". */
export function modelId(name: string): { family: string; version: string } | undefined {
  const spaced = name.replace(/[-_]/g, " ");
  const match = FAMILY.exec(spaced);
  const version = match === null ? null : /(\d+)(?:[. ](\d+))?/.exec(spaced.slice(match.index + match[0].length));
  if (match === null || version === null) return undefined;
  return { family: (match[1] as string).toLowerCase(), version: `${version[1]}.${version[2] ?? "0"}` };
}

/** Models of one family count as the same reviewer: independence needs another family. Unreadable names refuse. */
export function sameModel(a: string, b: string): boolean {
  const left = modelId(a);
  const right = modelId(b);
  return left === undefined || right === undefined || left.family === right.family;
}

/** Report URL from the PR body: `Report URL:` or `Report:`, first https URL. */
export function reportUrl(body: string): string | undefined {
  const line = plain(body).find((l) => /^\s*[-*]?\s*Report(?: URL)?:/i.test(l));
  return line === undefined ? undefined : /https:\/\/[^\s)>]+/.exec(line)?.[0];
}

export interface ParsedReport {
  head: string | undefined;
  author: string;
  reviewer: string;
  verdict: string | undefined;
  /** Verdict cells of acceptance tables: a Verdict column, or Result beside an acceptance or line column. */
  cells: string[];
}

export function parseReport(body: string): ParsedReport {
  const lines = plain(body);
  // The header is the title and the lines up to the first section heading, at most 12.
  const firstSection = lines.findIndex((line, i) => i > 0 && /^\s*#{2,}\s/.test(line) && !/Verdict:/i.test(line));
  const header = lines.slice(0, firstSection === -1 ? 12 : Math.min(firstSection, 12));
  const fromHeader = (pattern: RegExp) => header.map((line) => pattern.exec(line)?.[1]).find((v) => v !== undefined);
  // The verdict belongs to the header too: a later "Verdict:" line cannot stand in for a missing or odd one.
  const verdictLine = header.find((line) => /^\s*(?:#+\s*)?[-*]?\s*\**(?:Overall\s+)?Verdict\**\s*[:—-]/i.test(line));
  // A list or heading marker is not the separator: "- Verdict: APPROVE" reads APPROVE, not "Verdict: APPROVE" (#797).
  const verdictText = verdictLine?.replace(/^\s*(?:#+\s*)?[-*]?\s*/, "");
  const cells: string[] = [];
  let column = -1;
  for (const line of lines) {
    if (!/^\s*\|/.test(line)) {
      column = -1;
      continue;
    }
    const row = line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
    if (row.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
    if (column === -1) {
      // An acceptance table has a Verdict column, or a Result column beside an acceptance/line column.
      column = row.findIndex((cell) => /^verdict$/i.test(bare(cell)));
      if (column === -1 && row.some((cell) => /acceptance|line|criteri/i.test(bare(cell)))) column = row.findIndex((cell) => /^result$/i.test(bare(cell)));
      if (column === -1) column = -2; // a table that is not an acceptance table
      continue;
    }
    if (column >= 0) cells.push(row[column] ?? "");
  }
  return {
    head: fromHeader(/\bHead(?: SHA)?:?\s*`?([0-9a-f]{40})\b/i),
    author: fromHeader(/Author model:\s*([^·\n|]+)/i)?.trim() ?? "",
    reviewer: fromHeader(/Reviewer model:\s*([^·\n|]+)/i)?.trim() ?? "",
    verdict: verdictLine === undefined ? undefined : bare(verdictLine.replace(/^[^:—-]*[:—-]/, "")).replace(/\.$/, ""),
    cells,
    // Overrides the verdict above with the marker-free reading (#797).
    ...(verdictText === undefined ? {} : { verdict: bare(verdictText.replace(/^[^:—-]*[:—-]/, "")).replace(/\.$/, "") }),
  };
}

/**
 * Every reason the PR may not be merged; empty means it may. With `ownerRequested`
 * (the owner asked in words for this PR's merge) only the owner-only reasons
 * drop: whose branch it is, owner paths and Trust-Exceptions. Review and checks
 * still gate every merge.
 */
export function decide(facts: GateFacts, expectedSha?: string, ownerRequested = false): string[] {
  const reasons: string[] = [];
  const ownerOnly: string[] = [];
  if (facts.state !== "open") reasons.push(`PR is ${facts.state}.`);
  if (facts.draft) reasons.push("PR is a draft.");
  if (facts.baseRef !== MERGE_BASE) reasons.push(`PR targets ${facts.baseRef}; agents merge only into ${MERGE_BASE}.`);
  if (!AGENT_BRANCH.test(facts.headRef)) ownerOnly.push(`Head branch ${facts.headRef} is not an agent's own (claude/...).`);
  if (expectedSha !== undefined && !facts.headSha.startsWith(expectedSha.toLowerCase())) {
    reasons.push(`Head is ${facts.headSha}, not the expected ${expectedSha}.`);
  }
  if (facts.mergeableState !== "clean") reasons.push(`GitHub reports mergeable_state "${facts.mergeableState}", not "clean".`);

  // Only the newest run of each check counts: a later failure replaces an earlier success, and the reverse.
  const newest = new Map<string, CheckRun>();
  for (const check of facts.checks) if ((newest.get(check.name)?.id ?? -1) < check.id) newest.set(check.name, check);
  for (const name of facts.requiredChecks) {
    const check = newest.get(name);
    if (check === undefined) reasons.push(`Required check "${name}" has not run on the head.`);
    else if (check.status === "completed" && check.conclusion !== "success") reasons.push(`Required check "${name}" concluded ${check.conclusion}; it must succeed.`);
  }
  for (const check of newest.values()) {
    if (check.status !== "completed") reasons.push(`Check "${check.name}" is ${check.status}.`);
    else if (!facts.requiredChecks.includes(check.name) && !["success", "neutral", "skipped"].includes(check.conclusion ?? "")) {
      reasons.push(`Check "${check.name}" concluded ${check.conclusion}.`);
    }
  }
  if (!["success", "none"].includes(facts.commitStatus)) reasons.push(`Commit status is ${facts.commitStatus}.`);

  if (!facts.labels.includes("review:approve")) reasons.push("No review:approve label.");
  if (facts.labels.includes("review:changes")) reasons.push("review:changes is on.");
  if (facts.report === undefined) reasons.push("The PR body links no review report comment.");
  else {
    const report = parseReport(facts.report.body);
    const bodyAuthor = /Author model:\s*([^·\n|]+)/i.exec(plain(facts.body).join("\n"))?.[1]?.trim() ?? "";
    if (!facts.report.onThisPr) reasons.push("The linked report is not a comment on this PR.");
    if (report.head !== facts.headSha) reasons.push("The report header's Head is not the current head SHA in full; new commits need a new review.");
    if (report.verdict === undefined || !/^approve$/i.test(report.verdict)) reasons.push(`The report's first verdict is "${report.verdict ?? "missing"}", not exactly APPROVE.`);
    if (report.author === "" || report.reviewer === "") reasons.push("The report header does not name both the author and reviewer models.");
    else if (sameModel(report.author, report.reviewer)) reasons.push(`Reviewer model "${report.reviewer}" is not of another family than the author's "${report.author}".`);
    if (bodyAuthor !== "" && report.author !== "" && modelId(bodyAuthor)?.family !== modelId(report.author)?.family) {
      reasons.push(`The report's author model "${report.author}" disagrees with the PR body's "${bodyAuthor}".`);
    }
    if (report.cells.length === 0) reasons.push("The report has no acceptance table with a Verdict or Result column.");
    // PASS, optionally with a note in brackets ("PASS (owner decision ...)"); anything else is not a pass.
    const open = report.cells.filter((cell) => !/^PASS(\s*\([^)]*\))?$/.test(bare(cell)) || /FAIL|UNVERIFIED|NOT VERIFIED/i.test(bare(cell).slice(4)));
    if (open.length > 0) reasons.push(`The report has ${open.length} acceptance line(s) not PASS: ${open.slice(0, 3).map(bare).join("; ")}.`);
  }

  const owner = facts.files.flatMap((file) => OWNER_PATHS.filter((p) => p.pattern.test(file)).map((p) => `${file} (${p.why})`));
  if (owner.length > 0) ownerOnly.push(`Waits for the owner: ${owner.slice(0, 5).join(", ")}${owner.length > 5 ? `, and ${owner.length - 5} more` : ""}.`);
  if (facts.commitMessages.length >= MAX_COMMITS) ownerOnly.push(`The PR has ${MAX_COMMITS} or more commits, more than the gate can read.`);
  if (facts.commitMessages.some((message) => /^Trust-Exception:/m.test(message))) ownerOnly.push("A commit cites a Trust-Exception; the owner merges those.");
  return ownerRequested ? reasons : [...reasons, ...ownerOnly];
}

function gh<T>(path: string): T {
  return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 })) as T;
}

function paged<T>(path: string, pick: (page: unknown) => T[] = (page) => page as T[]): T[] {
  const all: T[] = [];
  for (let page = 1; page <= 30; page++) {
    const batch = pick(gh<unknown>(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`));
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  throw new Error(`${path}: more than 3000 entries`);
}

export function gather(repo: string, pr: number): GateFacts {
  interface Pull {
    number: number; state: string; draft: boolean; body: string | null; mergeable_state: string;
    base: { ref: string }; head: { ref: string; sha: string }; labels: { name: string }[];
  }
  const pull = gh<Pull>(`repos/${repo}/pulls/${pr}`);
  const files = paged<{ filename: string; previous_filename?: string }>(`repos/${repo}/pulls/${pr}/files`);
  const commits = paged<{ commit: { message: string } }>(`repos/${repo}/pulls/${pr}/commits`);
  const checks = paged<CheckRun>(`repos/${repo}/commits/${pull.head.sha}/check-runs?filter=all`, (page) => (page as { check_runs: CheckRun[] }).check_runs);
  const status = gh<{ state: string; total_count: number }>(`repos/${repo}/commits/${pull.head.sha}/status`);
  // Only a 404 means "not on the base yet"; any other error refuses rather than dropping a required check.
  const onBase = (file: string) => {
    try {
      gh(`repos/${repo}/contents/${file}?ref=${encodeURIComponent(pull.base.ref)}`);
      return true;
    } catch (error) {
      const text = `${(error as { stderr?: string }).stderr ?? ""} ${error instanceof Error ? error.message : ""}`;
      if (/HTTP 404|Not Found/.test(text)) return false;
      throw error;
    }
  };
  const requiredChecks = REQUIRED_CHECKS.filter((name) => {
    const workflow = CHECK_WORKFLOWS[name];
    return workflow === undefined || onBase(workflow);
  });
  const url = reportUrl(pull.body ?? "");
  const id = url === undefined ? undefined : /\/pull\/\d+#issuecomment-(\d+)$/.exec(url)?.[1];
  let report: GateFacts["report"];
  if (id !== undefined) {
    const comment = gh<{ body: string; issue_url: string }>(`repos/${repo}/issues/comments/${id}`);
    report = { body: comment.body, onThisPr: comment.issue_url.endsWith(`/repos/${repo}/issues/${pr}`) };
  }
  return {
    number: pull.number,
    state: pull.state,
    draft: pull.draft,
    baseRef: pull.base.ref,
    headRef: pull.head.ref,
    headSha: pull.head.sha,
    mergeableState: pull.mergeable_state,
    labels: pull.labels.map((label) => label.name),
    body: pull.body ?? "",
    files: files.flatMap((file) => (file.previous_filename === undefined ? [file.filename] : [file.filename, file.previous_filename])),
    commitMessages: commits.map((commit) => commit.commit.message),
    checks: checks.map(({ id: runId, name, status: runStatus, conclusion }) => ({ id: runId, name, status: runStatus, conclusion })),
    commitStatus: status.total_count === 0 ? "none" : status.state,
    requiredChecks,
    report,
  };
}

export interface CliArgs {
  pr: number;
  sha: string | undefined;
  repo: string;
  ownerRequested: boolean;
}

/** Strict: an argument the gate does not understand is an error, never ignored. */
export function parseArgs(argv: readonly string[]): CliArgs | string {
  let pr: number | undefined;
  let sha: string | undefined;
  let repo = DEFAULT_REPO;
  let ownerRequested = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const value = () => inline ?? argv[++i];
    if (flag === "--sha") {
      sha = value();
      if (sha === undefined || !/^[0-9a-f]{7,40}$/i.test(sha)) return "--sha needs 7 to 40 hex characters";
    } else if (flag === "--repo") {
      const given = value();
      if (given === undefined || !/^[\w.-]+\/[\w.-]+$/.test(given)) return "--repo needs owner/name";
      repo = given;
    } else if (flag === "--owner-requested" && inline === undefined) ownerRequested = true;
    else if (/^\d+$/.test(arg) && pr === undefined) pr = Number(arg);
    else return `unknown argument "${arg}"`;
  }
  if (pr === undefined || pr < 1) return "a PR number is required";
  return { pr, sha, repo, ownerRequested };
}

function isMain(): boolean {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === "string") {
    process.stderr.write(`merge-gate: ${args}\nusage: pnpm merge-gate <pr> [--sha <7-40 hex>] [--repo <owner/name>] [--owner-requested]\n`);
    process.exit(2);
  }
  try {
    const reasons = decide(gather(args.repo, args.pr), args.sha, args.ownerRequested);
    if (reasons.length === 0) {
      process.stdout.write(`merge-gate: #${args.pr} may merge into ${MERGE_BASE}.\n`);
    } else {
      process.stdout.write(`merge-gate: #${args.pr} needs the owner or more work:\n${reasons.map((r) => `  - ${r}`).join("\n")}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    process.stdout.write(`merge-gate: could not read #${args.pr}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
