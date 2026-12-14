import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

/**
 * The gate an agent's PR must pass before the agent merges it into develop
 * without the owner (owner decision 2026-12-14: "strict gates, risky paths
 * wait"). It encodes the merge rule in AGENTS.md as a check instead of prose:
 *
 * - the PR is an agent's own work (a `claude/` branch) into develop, open, not
 *   a draft, and GitHub can merge it cleanly;
 * - every check on the head finished green, and `ci`, `ratchet` and
 *   `review-binding` are among them;
 * - `review:approve` is on, `review:changes` is not, and the linked report is
 *   a comment on this PR that names this exact head, a reviewer model other
 *   than the author's, `Verdict: APPROVE`, and no FAIL or UNVERIFIED line;
 * - no changed file is on a path that waits for the owner, and no commit cites
 *   a Trust-Exception.
 *
 * `decide` is pure; the CLI reads GitHub with `gh api` (REST). Node built-ins
 * only, so the git-guardrails hook can run it straight from .ts.
 *
 *   node tools/merge-gate.ts <pr> [--sha <expected head>] [--owner-requested]   exit 0 = may merge
 */

export const MERGE_BASE = "develop";
export const AGENT_BRANCH = /^claude\//;
export const REQUIRED_CHECKS = ["ci", "ratchet", "review-binding"] as const;
/** A required check whose workflow is not on the base branch yet cannot have run; it is required once it lands. */
export const CHECK_WORKFLOWS: Partial<Record<(typeof REQUIRED_CHECKS)[number], string>> = { "review-binding": ".github/workflows/review-binding.yml" };

/** Changes the owner reviews before they land, whoever approved them. */
export const OWNER_PATHS: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /^apps\/api\/drizzle\//, why: "database migration" },
  { pattern: /^apps\/api\/src\/db\/schema\.ts$/, why: "database schema" },
  { pattern: /^apps\/api\/src\/auth\//, why: "authentication" },
  { pattern: /^tools\/guards\//, why: "guard machinery" },
  { pattern: /^tools\/(ratchet|pr-evidence|review-binding|merge-gate)\.ts$/, why: "merge and guard checks" },
  { pattern: /^tools\/(metrics|perf)\/ceilings\.json$/, why: "ratchet ceilings" },
  { pattern: /^\.github\//, why: "CI and branch protection" },
  { pattern: /^\.githooks\//, why: "git hooks" },
  { pattern: /^\.claude\/(hooks\/|settings)/, why: "agent guardrails" },
  { pattern: /^(AGENTS|CLAUDE)\.md$/, why: "agent rules" },
  { pattern: /^docker-compose[^/]*\.ya?ml$|(^|\/)Dockerfile$/, why: "deployment" },
];

export interface CheckRun {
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
  checks: readonly CheckRun[];
  /** Required checks whose workflow exists on the base branch. */
  requiredChecks: readonly string[];
  /** The linked report comment, if the body links one on this PR. */
  report: { body: string; onThisPr: boolean } | undefined;
}

const field = (text: string, name: string) =>
  new RegExp(`^\\s*[-*]?\\s*${name}:\\s*(.*)$`, "im").exec(text.replace(/<!--[\s\S]*?-->/g, ""))?.[1]?.trim() ?? "";

/** "Claude Opus 5.5", "claude-opus-5-5" and "Opus 5.5 (fresh)" are the same model. */
export const sameModel = (a: string, b: string) => {
  const norm = (m: string) => m.replace(/\(.*?\)/g, "").toLowerCase().replace(/^claude/, "").replace(/[^a-z0-9]/g, "");
  return norm(a) !== "" && norm(a) === norm(b);
};

/** Report URL from the PR body: `Report URL:` or `Report:`, first https URL. */
export function reportUrl(body: string): string | undefined {
  const value = field(body, "Report URL") || field(body, "Report");
  return /https:\/\/\S+/.exec(value)?.[0];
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

  for (const name of facts.requiredChecks) {
    if (!facts.checks.some((check) => check.name === name)) reasons.push(`Required check "${name}" has not run on the head.`);
  }
  for (const check of facts.checks) {
    if (check.status !== "completed") reasons.push(`Check "${check.name}" is ${check.status}.`);
    else if (!["success", "neutral", "skipped"].includes(check.conclusion ?? "")) reasons.push(`Check "${check.name}" concluded ${check.conclusion}.`);
  }

  if (!facts.labels.includes("review:approve")) reasons.push("No review:approve label.");
  if (facts.labels.includes("review:changes")) reasons.push("review:changes is on.");
  if (facts.report === undefined) reasons.push("The PR body links no review report comment.");
  else {
    const report = facts.report.body;
    const model = (text: string, name: string) => new RegExp(`${name} model:\\s*([^·\\n]+)`, "i").exec(text)?.[1]?.trim() ?? "";
    const author = model(report, "Author") || model(facts.body, "Author");
    const reviewer = model(report, "Reviewer");
    if (!facts.report.onThisPr) reasons.push("The linked report is not a comment on this PR.");
    // The SHA must be the report's Head, not merely appear in it (a base SHA could match).
    const reviewedHead = /\bHead(?: SHA)?:?\s*`?([0-9a-f]{40})\b/i.exec(report)?.[1];
    if (reviewedHead !== facts.headSha) reasons.push("The report's Head is not the current head SHA in full; new commits need a new review.");
    if (!/^\s*(?:#+\s*)?[-*]?\s*Verdict:\s*\**\s*approve\b/im.test(report)) reasons.push("The report's verdict is not APPROVE.");
    if (reviewer === "" || author === "") reasons.push("The report does not name both the author and reviewer models.");
    else if (sameModel(author, reviewer)) reasons.push(`Reviewer model ${reviewer} is the author's model.`);
    const open = report.split("\n").filter((line) => line.trim().startsWith("|") && /\|\s*\**(FAIL|UNVERIFIED)\**\s*\|/.test(line));
    if (open.length > 0) reasons.push(`The report has ${open.length} acceptance line(s) not PASS.`);
  }

  const owner = facts.files.flatMap((file) => OWNER_PATHS.filter((p) => p.pattern.test(file)).map((p) => `${file} (${p.why})`));
  if (owner.length > 0) ownerOnly.push(`Waits for the owner: ${owner.slice(0, 5).join(", ")}${owner.length > 5 ? `, and ${owner.length - 5} more` : ""}.`);
  if (facts.commitMessages.some((message) => /^Trust-Exception:/m.test(message))) ownerOnly.push("A commit cites a Trust-Exception; the owner merges those.");
  return ownerRequested ? reasons : [...reasons, ...ownerOnly];
}

function gh<T>(path: string): T {
  return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 })) as T;
}

function paged<T>(path: string): T[] {
  const all: T[] = [];
  for (let page = 1; page <= 30; page++) {
    const batch = gh<T[]>(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  throw new Error(`${path}: more than 3000 entries`);
}

export function gather(repo: string, pr: number): GateFacts {
  interface Pull {
    number: number; state: string; draft: boolean; body: string | null; mergeable_state: string;
    base: { ref: string }; head: { ref: string; sha: string }; labels: { name: string }[]; html_url: string;
  }
  const pull = gh<Pull>(`repos/${repo}/pulls/${pr}`);
  const files = paged<{ filename: string; previous_filename?: string }>(`repos/${repo}/pulls/${pr}/files`);
  const commits = paged<{ commit: { message: string } }>(`repos/${repo}/pulls/${pr}/commits`);
  const checks = gh<{ check_runs: CheckRun[] }>(`repos/${repo}/commits/${pull.head.sha}/check-runs?per_page=100`).check_runs;
  // Only the newest run of each check counts: a re-run that passed replaces the failure.
  const latest = [...new Map(checks.map((check) => [check.name, check])).values()];
  const onBase = (file: string) => {
    try {
      gh(`repos/${repo}/contents/${file}?ref=${encodeURIComponent(pull.base.ref)}`);
      return true;
    } catch {
      return false;
    }
  };
  const requiredChecks = REQUIRED_CHECKS.filter((name) => {
    const workflow = CHECK_WORKFLOWS[name];
    return workflow === undefined || onBase(workflow);
  });
  const url = reportUrl(pull.body ?? "");
  const id = url === undefined ? undefined : /#issuecomment-(\d+)$/.exec(url)?.[1];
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
    checks: latest,
    requiredChecks,
    report,
  };
}

function isMain(): boolean {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--sha");
  const sha = at === -1 ? undefined : args[at + 1];
  const pr = Number(args.find((arg, i) => /^\d+$/.test(arg) && args[i - 1] !== "--sha"));
  const repo = process.env["MERGE_GATE_REPO"] ?? "truesignal-digital/routiq";
  if (!Number.isInteger(pr) || pr < 1) {
    process.stderr.write("usage: pnpm merge-gate <pr> [--sha <expected head>]\n");
    process.exit(2);
  }
  try {
    const reasons = decide(gather(repo, pr), sha, args.includes("--owner-requested"));
    if (reasons.length === 0) {
      process.stdout.write(`merge-gate: #${pr} may merge into ${MERGE_BASE} without the owner.\n`);
    } else {
      process.stdout.write(`merge-gate: #${pr} needs the owner or more work:\n${reasons.map((r) => `  - ${r}`).join("\n")}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`merge-gate: could not read #${pr}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
