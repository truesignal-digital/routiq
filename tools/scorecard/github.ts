import { run } from "../verify/proc.js";
import type { IssueFact, PullFact, RunFact, Window } from "./scorecard.js";

/**
 * Facts from GitHub through the `gh` CLI, so the same command works on a
 * laptop (gh auth login) and in Actions (GH_TOKEN). REST only.
 */

function api<T>(path: string): T {
  const result = run("gh", ["api", "-H", "Accept: application/vnd.github+json", path]);
  if (result.code !== 0) throw new Error(`gh api ${path} failed: ${result.stderr.trim()}`);
  return JSON.parse(result.stdout) as T;
}

/** Pages until a short page. `--paginate` can stop after one page in some environments, so page by hand. */
function pages<T>(path: string, pick: (body: unknown) => readonly T[] = (body) => body as T[], limit = 30): T[] {
  const out: T[] = [];
  const join = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= limit; page += 1) {
    const items = pick(api<unknown>(`${path}${join}per_page=100&page=${page}`));
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

interface ApiPull {
  number: number;
  title: string;
  state: "open" | "closed";
  created_at: string;
  merged_at: string | null;
  updated_at: string;
}

interface ApiRun {
  name: string;
  event: string;
  head_branch: string;
  conclusion: string | null;
  run_started_at: string;
  updated_at: string;
}

interface ApiIssue {
  created_at: string;
  labels: { name: string }[];
  pull_request?: unknown;
}

export function repoSlug(): string {
  return process.env["SCORECARD_REPO"] ?? "truesignal-digital/routiq";
}

export function pullFacts(repo: string, window: Window): PullFact[] {
  const pulls: ApiPull[] = [];
  // Newest-updated first; stop once a page is entirely older than the window.
  for (let page = 1; page <= 30; page += 1) {
    const batch = api<ApiPull[]>(`repos/${repo}/pulls?state=all&base=develop&sort=updated&direction=desc&per_page=100&page=${page}`);
    pulls.push(...batch);
    if (batch.length < 100 || batch.every((pull) => pull.updated_at < window.from)) break;
  }
  const relevant = pulls.filter(
    (pull) =>
      pull.state === "open" ||
      (pull.merged_at !== null && pull.merged_at >= window.from && pull.merged_at < window.to) ||
      (pull.created_at >= window.from && pull.created_at < window.to),
  );
  return relevant.map((pull) => {
    const touched = pull.state === "closed" || pull.created_at >= window.from;
    const commits = pull.merged_at === null ? 0 : api<{ commits: number }>(`repos/${repo}/pulls/${pull.number}`).commits;
    const events = touched || pull.state === "open" ? pages<{ event: string; label?: { name: string } }>(`repos/${repo}/issues/${pull.number}/events`, undefined, 5) : [];
    return {
      number: pull.number,
      title: pull.title,
      createdAt: pull.created_at,
      mergedAt: pull.merged_at,
      state: pull.state,
      commits,
      everChangesRequested: events.some((event) => event.event === "labeled" && event.label?.name === "review:changes"),
    };
  });
}

export function runFacts(repo: string, window: Window): RunFact[] {
  const created = `${window.from.slice(0, 10)}..${window.to.slice(0, 10)}`;
  return pages<ApiRun>(`repos/${repo}/actions/runs?created=${created}`, (body) => (body as { workflow_runs: ApiRun[] }).workflow_runs).map((item) => ({
    workflow: item.name,
    event: item.event,
    branch: item.head_branch,
    conclusion: item.conclusion,
    startedAt: item.run_started_at,
    updatedAt: item.updated_at,
  }));
}

export function issueFacts(repo: string, window: Window): IssueFact[] {
  return pages<ApiIssue>(`repos/${repo}/issues?state=all&since=${window.from}`)
    .filter((issue) => issue.pull_request === undefined)
    .map((issue) => ({ createdAt: issue.created_at, labels: issue.labels.map((label) => label.name) }));
}
