import { describe, expect, it } from "vitest";
import { guardBaselineTotal } from "./local.js";
import { METRICS, compare, compute, median, type Facts, type PullFact, type RunFact, type Snapshot } from "./scorecard.js";

const window = { from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" };

const pull = (over: Partial<PullFact>): PullFact => ({
  number: 1,
  title: "Add a thing",
  createdAt: "2026-11-02T00:00:00Z",
  mergedAt: null,
  state: "open",
  commits: 0,
  everChangesRequested: false,
  ...over,
});

const ciRun = (over: Partial<RunFact>): RunFact => ({
  workflow: "CI",
  event: "pull_request",
  branch: "feat/x",
  conclusion: "success",
  startedAt: "2026-11-05T10:00:00Z",
  updatedAt: "2026-11-05T10:10:00Z",
  ...over,
});

const facts = (over: Partial<Facts> = {}): Facts => ({ pulls: [], runs: [], issues: [], guardBaselineTotal: 0, testFiles: 0, spend: [], ...over });

describe("median", () => {
  it("handles empty, odd and even lists", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("compute", () => {
  it("measures lead time, throughput, rework and reverts on PRs merged in the window only", () => {
    const snapshot = compute(
      facts({
        pulls: [
          pull({ number: 1, state: "closed", createdAt: "2026-11-02T00:00:00Z", mergedAt: "2026-11-04T00:00:00Z", commits: 3 }),
          pull({ number: 2, state: "closed", title: "Revert \"Add a thing\"", createdAt: "2026-11-10T00:00:00Z", mergedAt: "2026-11-11T00:00:00Z", commits: 1 }),
          pull({ number: 3, state: "closed", createdAt: "2026-10-01T00:00:00Z", mergedAt: "2026-10-20T00:00:00Z", commits: 9 }),
        ],
      }),
      window,
    );
    expect(snapshot.values["speed.prs-merged"]).toBe(2);
    expect(snapshot.values["speed.pr-lead-time-days"]).toBe(1.5);
    expect(snapshot.values["cost.commits-per-merge"]).toBe(2);
    expect(snapshot.values["reliability.reverts"]).toBe(1);
  });

  it("ages open PRs against the end of the window", () => {
    const snapshot = compute(facts({ pulls: [pull({ createdAt: "2026-11-21T00:00:00Z" }), pull({ createdAt: "2026-11-11T00:00:00Z" })] }), window);
    expect(snapshot.values["speed.open-pr-age-days"]).toBe(15);
  });

  it("leaves cancelled runs out of the pass rate but counts their minutes as cost", () => {
    const snapshot = compute(
      facts({
        runs: [
          ciRun({}),
          ciRun({ conclusion: "failure" }),
          ciRun({ conclusion: "cancelled" }),
          ciRun({ event: "push", branch: "develop" }),
          ciRun({ workflow: "PR checks", startedAt: "2026-11-05T10:00:00Z", updatedAt: "2026-11-05T10:01:00Z" }),
          ciRun({ startedAt: "2026-10-05T10:00:00Z", updatedAt: "2026-10-05T11:00:00Z" }),
        ],
      }),
      window,
    );
    expect(snapshot.values["reliability.ci-pass-rate"]).toBe(66.7);
    expect(snapshot.values["reliability.develop-ci-pass-rate"]).toBe(100);
    expect(snapshot.values["speed.ci-minutes-median"]).toBe(10);
    expect(snapshot.values["cost.ci-minutes-total"]).toBe(41);
    expect(snapshot.values["cost.ci-minutes-per-merge"]).toBeNull();
  });

  it("counts review:changes on PRs merged or opened in the window", () => {
    const snapshot = compute(
      facts({
        pulls: [
          pull({ number: 1, everChangesRequested: true }),
          pull({ number: 2 }),
          pull({ number: 3, createdAt: "2026-09-01T00:00:00Z", everChangesRequested: true }),
        ],
      }),
      window,
    );
    expect(snapshot.values["quality.review-changes-share"]).toBe(50);
  });

  it("counts bug and walkthrough-finding issues opened in the window, and spend recorded in it", () => {
    const snapshot = compute(
      facts({
        issues: [
          { createdAt: "2026-11-03T00:00:00Z", labels: ["bug"] },
          { createdAt: "2026-11-03T00:00:00Z", labels: ["walkthrough-finding", "needs-triage"] },
          { createdAt: "2026-11-03T00:00:00Z", labels: ["enhancement"] },
          { createdAt: "2026-10-03T00:00:00Z", labels: ["bug"] },
        ],
        spend: [
          { date: "2026-11-03", usd: 12.5 },
          { date: "2026-11-30", usd: 2.25 },
          { date: "2026-12-01", usd: 100 },
          { date: "2026-11-01", usd: 1000 },
          { date: "2026-12-02", usd: 10000 },
        ],
      }),
      window,
    );
    expect(snapshot.values["quality.bugs-opened"]).toBe(2);
    // A spend day counts in the snapshot taken that day, and not in the one 30 days later.
    expect(snapshot.values["cost.agent-usd"]).toBe(114.75);
  });

  it("reports nothing rather than zero when there is nothing to measure", () => {
    const snapshot = compute(facts(), window);
    expect(snapshot.values["speed.pr-lead-time-days"]).toBeNull();
    expect(snapshot.values["reliability.ci-pass-rate"]).toBeNull();
    expect(snapshot.values["cost.agent-usd"]).toBeNull();
  });
});

describe("compare", () => {
  const snap = (values: Partial<Snapshot["values"]>): Snapshot => ({
    takenAt: window.to,
    window,
    values: { ...(Object.fromEntries(Object.keys(METRICS).map((id) => [id, null])) as Snapshot["values"]), ...values },
  });

  it("judges each metric by its own direction", () => {
    const changes = compare(
      snap({ "speed.pr-lead-time-days": 8, "reliability.ci-pass-rate": 60, "quality.test-files": 400, "cost.agent-usd": null }),
      snap({ "speed.pr-lead-time-days": 2, "reliability.ci-pass-rate": 50, "quality.test-files": 400, "cost.agent-usd": 30 }),
    );
    const movement = Object.fromEntries(changes.map((change) => [change.id, change.movement]));
    expect(movement["speed.pr-lead-time-days"]).toBe("better");
    expect(movement["reliability.ci-pass-rate"]).toBe("worse");
    expect(movement["quality.test-files"]).toBe("same");
    expect(movement["cost.agent-usd"]).toBe("new");
  });
});

describe("guardBaselineTotal", () => {
  it("sums every file count of every rule", () => {
    expect(guardBaselineTotal({ A18: { "a.ts": 2, "b.ts": 1 }, B1: { "c.ts": 4 } })).toBe(7);
  });
});
