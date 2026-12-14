/**
 * The delivery scorecard: is the way we build ROUTIQ getting cheaper, more
 * reliable, better and faster? Each metric comes from a fact a script can
 * read (GitHub's PRs, issues and workflow runs, and the repo itself), never
 * from an agent's report. `pnpm scorecard` records a dated snapshot in
 * docs/scorecard/; `pnpm scorecard compare` shows what moved between two.
 *
 * This file is pure: it turns facts into numbers. github.ts and local.ts
 * gather the facts.
 */

export type Pillar = "cost" | "reliability" | "quality" | "speed";

export interface MetricSpec {
  pillar: Pillar;
  /** Which way is better. */
  better: "lower" | "higher";
  unit: string;
  text: string;
}

export const METRICS = {
  "speed.pr-lead-time-days": { pillar: "speed", better: "lower", unit: "days", text: "Median days from opening a PR into develop to merging it, PRs merged in the window" },
  "speed.open-pr-age-days": { pillar: "speed", better: "lower", unit: "days", text: "Median age of the PRs into develop still open when the snapshot is taken" },
  "speed.prs-merged": { pillar: "speed", better: "higher", unit: "PRs", text: "PRs merged into develop in the window" },
  "speed.ci-minutes-median": { pillar: "speed", better: "lower", unit: "min", text: "Median wall time of a successful `ci` run in the window" },
  "reliability.ci-pass-rate": { pillar: "reliability", better: "higher", unit: "%", text: "Share of finished `ci` runs that passed (cancelled runs left out)" },
  "reliability.develop-ci-pass-rate": { pillar: "reliability", better: "higher", unit: "%", text: "Share of finished `ci` runs on pushes to develop that passed" },
  "reliability.reverts": { pillar: "reliability", better: "lower", unit: "PRs", text: "Merged PRs in the window whose title starts with Revert" },
  "quality.review-changes-share": { pillar: "quality", better: "lower", unit: "%", text: "Share of PRs merged or opened in the window that were ever labelled review:changes" },
  "quality.bugs-opened": { pillar: "quality", better: "lower", unit: "issues", text: "Issues labelled bug or walkthrough-finding opened in the window" },
  "quality.guard-baseline-total": { pillar: "quality", better: "lower", unit: "violations", text: "Known guard violations still counted in tools/guards/baselines.json" },
  "quality.test-files": { pillar: "quality", better: "higher", unit: "files", text: "Test files in the repo (*.test.ts, *.test.tsx)" },
  "cost.ci-minutes-total": { pillar: "cost", better: "lower", unit: "min", text: "Wall minutes of every workflow run in the window (all workflows)" },
  "cost.ci-minutes-per-merge": { pillar: "cost", better: "lower", unit: "min", text: "cost.ci-minutes-total divided by speed.prs-merged" },
  "cost.commits-per-merge": { pillar: "cost", better: "lower", unit: "commits", text: "Median commits on a PR merged in the window: rework before merge" },
  "cost.agent-usd": { pillar: "cost", better: "lower", unit: "USD", text: "Agent spend in the window, from docs/scorecard/spend.json (left empty until someone records it)" },
} as const satisfies Record<string, MetricSpec>;

export type MetricId = keyof typeof METRICS;

export interface PullFact {
  number: number;
  title: string;
  createdAt: string;
  mergedAt: string | null;
  state: "open" | "closed";
  commits: number;
  /** Ever carried the review:changes label (from the issue's label events). */
  everChangesRequested: boolean;
}

export interface RunFact {
  workflow: string;
  event: string;
  branch: string;
  conclusion: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface IssueFact {
  createdAt: string;
  labels: readonly string[];
}

export interface SpendEntry {
  date: string;
  usd: number;
  note?: string;
}

export interface Facts {
  pulls: readonly PullFact[];
  runs: readonly RunFact[];
  issues: readonly IssueFact[];
  guardBaselineTotal: number;
  testFiles: number;
  spend: readonly SpendEntry[];
}

export interface Window {
  /** Inclusive, ISO date-time. */
  from: string;
  /** Exclusive, ISO date-time; also "now" for open-PR age. */
  to: string;
}

export interface Snapshot {
  takenAt: string;
  window: Window;
  values: Record<MetricId, number | null>;
}

const DAY_MS = 86_400_000;
const inWindow = (at: string, window: Window) => at >= window.from && at < window.to;
const minutes = (run: RunFact) => (Date.parse(run.updatedAt) - Date.parse(run.startedAt)) / 60_000;
const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

function share(part: number, whole: number): number | null {
  return whole === 0 ? null : round((100 * part) / whole);
}

const roundOrNull = (value: number | null) => (value === null ? null : round(value));

export function compute(facts: Facts, window: Window): Snapshot {
  const merged = facts.pulls.filter((pull) => pull.mergedAt !== null && inWindow(pull.mergedAt, window));
  const open = facts.pulls.filter((pull) => pull.state === "open" && pull.createdAt < window.to);
  const touched = facts.pulls.filter((pull) => merged.includes(pull) || inWindow(pull.createdAt, window));
  const runs = facts.runs.filter((run) => inWindow(run.startedAt, window));
  const ci = runs.filter((run) => run.workflow === "CI" && run.conclusion !== null && run.conclusion !== "cancelled" && run.conclusion !== "skipped");
  const developCi = ci.filter((run) => run.event === "push" && run.branch === "develop");
  const totalMinutes = runs.reduce((sum, run) => sum + Math.max(0, minutes(run)), 0);
  const spend = facts.spend.filter((entry) => entry.date >= window.from.slice(0, 10) && entry.date < window.to.slice(0, 10));

  const values: Record<MetricId, number | null> = {
    "speed.pr-lead-time-days": roundOrNull(median(merged.map((pull) => (Date.parse(pull.mergedAt as string) - Date.parse(pull.createdAt)) / DAY_MS))),
    "speed.open-pr-age-days": roundOrNull(median(open.map((pull) => (Date.parse(window.to) - Date.parse(pull.createdAt)) / DAY_MS))),
    "speed.prs-merged": merged.length,
    "speed.ci-minutes-median": roundOrNull(median(ci.filter((run) => run.conclusion === "success").map(minutes))),
    "reliability.ci-pass-rate": share(ci.filter((run) => run.conclusion === "success").length, ci.length),
    "reliability.develop-ci-pass-rate": share(developCi.filter((run) => run.conclusion === "success").length, developCi.length),
    "reliability.reverts": merged.filter((pull) => /^revert\b/i.test(pull.title)).length,
    "quality.review-changes-share": share(touched.filter((pull) => pull.everChangesRequested).length, touched.length),
    "quality.bugs-opened": facts.issues.filter((issue) => inWindow(issue.createdAt, window) && issue.labels.some((label) => label === "bug" || label === "walkthrough-finding")).length,
    "quality.guard-baseline-total": facts.guardBaselineTotal,
    "quality.test-files": facts.testFiles,
    "cost.ci-minutes-total": round(totalMinutes, 0),
    "cost.ci-minutes-per-merge": merged.length === 0 ? null : round(totalMinutes / merged.length),
    "cost.commits-per-merge": median(merged.map((pull) => pull.commits)),
    "cost.agent-usd": spend.length === 0 ? null : round(spend.reduce((sum, entry) => sum + entry.usd, 0), 2),
  };
  return { takenAt: window.to, window, values };
}

export type Movement = "better" | "worse" | "same" | "new" | "gone";

export interface Change {
  id: MetricId;
  before: number | null;
  after: number | null;
  movement: Movement;
}

export function compare(before: Snapshot, after: Snapshot): Change[] {
  return (Object.keys(METRICS) as MetricId[]).map((id) => {
    const a = before.values[id] ?? null;
    const b = after.values[id] ?? null;
    let movement: Movement;
    if (a === null && b === null) movement = "same";
    else if (a === null) movement = "new";
    else if (b === null) movement = "gone";
    else if (a === b) movement = "same";
    else movement = (b < a) === (METRICS[id].better === "lower") ? "better" : "worse";
    return { id, before: a, after: b, movement };
  });
}

export function render(snapshot: Snapshot): string {
  const lines = [`Scorecard ${snapshot.window.from.slice(0, 10)} to ${snapshot.window.to.slice(0, 10)}`];
  for (const pillar of ["cost", "reliability", "quality", "speed"] as const) {
    lines.push("", pillar.toUpperCase());
    for (const [id, spec] of Object.entries(METRICS) as [MetricId, MetricSpec][]) {
      if (spec.pillar !== pillar) continue;
      const value = snapshot.values[id];
      lines.push(`  ${id.padEnd(36)} ${value === null ? "n/a" : `${value} ${spec.unit}`}`);
    }
  }
  return lines.join("\n");
}

export function renderChanges(changes: readonly Change[]): string {
  const mark: Record<Movement, string> = { better: "BETTER", worse: "WORSE ", same: "same  ", new: "new   ", gone: "gone  " };
  return changes.map((change) => `${mark[change.movement]} ${change.id.padEnd(36)} ${change.before ?? "n/a"} -> ${change.after ?? "n/a"}`).join("\n");
}
