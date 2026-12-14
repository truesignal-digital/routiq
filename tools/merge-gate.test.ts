import { describe, expect, it } from "vitest";
import { decide, reportUrl, sameModel, type GateFacts } from "./merge-gate.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const report = (over = "") =>
  [
    "## Independent review: PR #900",
    "Author model: Claude Opus 5.5 · Reviewer model: Claude Fable 5.2",
    `Base: ${"f".repeat(40)} · Head: ${SHA}`,
    "Verdict: APPROVE",
    "| Line | Verdict | Evidence |",
    "|---|---|---|",
    "| does the thing | PASS | a.ts:1 |",
    over,
  ].join("\n");

const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  number: 900,
  state: "open",
  draft: false,
  baseRef: "develop",
  headRef: "claude/some-work",
  headSha: SHA,
  mergeableState: "clean",
  labels: ["review:approve"],
  body: "- Report URL: https://github.com/o/r/pull/900#issuecomment-1",
  files: ["apps/web/src/home/Home.tsx", "docs/notes.md"],
  commitMessages: ["Add the thing"],
  checks: [
    { name: "ci", status: "completed", conclusion: "success" },
    { name: "ratchet", status: "completed", conclusion: "success" },
    { name: "review-binding", status: "completed", conclusion: "success" },
    { name: "pr-evidence", status: "completed", conclusion: "success" },
  ],
  requiredChecks: ["ci", "ratchet", "review-binding"],
  report: { body: report(), onThisPr: true },
  ...over,
});

describe("merge gate", () => {
  it("lets an agent's reviewed, green PR into develop merge without the owner", () => {
    expect(decide(facts())).toEqual([]);
    expect(decide(facts(), SHA.slice(0, 8))).toEqual([]);
  });

  it.each<[string, Partial<GateFacts>, RegExp]>([
    ["a closed PR", { state: "closed" }, /closed/],
    ["a draft", { draft: true }, /draft/],
    ["a PR into main", { baseRef: "main" }, /only into develop/],
    ["someone else's branch", { headRef: "feat/x" }, /agent's own/],
    ["a conflict or blocked branch", { mergeableState: "dirty" }, /mergeable_state/],
    ["a missing required check", { checks: [{ name: "ci", status: "completed", conclusion: "success" }] }, /"ratchet" has not run/],
    ["a running check", { checks: [...facts().checks, { name: "e2e", status: "in_progress", conclusion: null }] }, /"e2e" is in_progress/],
    ["a failed check", { checks: [...facts().checks, { name: "e2e", status: "completed", conclusion: "failure" }] }, /concluded failure/],
    ["no approval label", { labels: [] }, /No review:approve/],
    ["changes requested", { labels: ["review:approve", "review:changes"] }, /review:changes is on/],
    ["no linked report", { report: undefined }, /links no review report/],
    ["a report on another PR", { report: { body: report(), onThisPr: false } }, /not a comment on this PR/],
    ["a stale report", { headSha: "f".repeat(40) }, /not the current head SHA/],
    ["a non-approving verdict", { report: { body: report().replace("Verdict: APPROVE", "Verdict: CHANGES"), onThisPr: true } }, /not APPROVE/],
    ["a same-model review", { report: { body: report().replace("Claude Fable 5.2", "claude-opus-5-5"), onThisPr: true } }, /author's model/],
    ["a failed acceptance line", { report: { body: report("| other line | FAIL | b.ts:2 |"), onThisPr: true } }, /1 acceptance line/],
    ["an unverified acceptance line", { report: { body: report("| other line | **UNVERIFIED** | none |"), onThisPr: true } }, /1 acceptance line/],
    ["a migration", { files: ["apps/api/drizzle/0040_x.sql"] }, /database migration/],
    ["an auth change", { files: ["apps/api/src/auth/local.ts"] }, /authentication/],
    ["a guard change", { files: ["tools/guards/rules.ts"] }, /guard machinery/],
    ["a rule change", { files: ["AGENTS.md"] }, /agent rules/],
    ["a workflow change", { files: [".github/workflows/ci.yml"] }, /CI and branch protection/],
    ["a trust exception", { commitMessages: ["Raise it\n\nTrust-Exception: ADR-0015"] }, /Trust-Exception/],
  ])("refuses %s", (_name, over, reason) => {
    expect(decide(facts(over)).join("\n")).toMatch(reason);
  });

  it("does not require a check whose workflow is not on the base branch yet", () => {
    const checks = facts().checks.filter((check) => check.name !== "review-binding");
    expect(decide(facts({ checks, requiredChecks: ["ci", "ratchet"] }))).toEqual([]);
    expect(decide(facts({ checks })).join("\n")).toMatch(/"review-binding" has not run/);
  });

  it("refuses when the head moved from the SHA the caller expected", () => {
    expect(decide(facts(), "abcdef12").join("\n")).toMatch(/not the expected abcdef12/);
  });

  it("drops only the owner-only reasons when the owner asked for the merge", () => {
    const risky = facts({ headRef: "train/x", files: ["apps/api/drizzle/0040_x.sql"], labels: [] });
    expect(decide(risky, undefined, true)).toEqual(["No review:approve label."]);
    expect(decide(risky).length).toBe(3);
  });

  it("reads the report shapes in use: heading verdicts, bold lower-case approve, backticked Head without a colon", () => {
    const body = ["## Independent review of #900, round 2", "- Author model: Claude Opus 5.5 · Reviewer model: Claude Fable 5.2", `- Base \`${"f".repeat(40)}\` · Head \`${SHA}\``, "### Verdict: **approve**"].join("\n");
    expect(decide(facts({ report: { body, onThisPr: true } }))).toEqual([]);
  });

  it("does not count a PASS row that merely mentions failure", () => {
    expect(decide(facts({ report: { body: report("| fails closed on bad input | PASS | c.ts:3 |"), onThisPr: true } }))).toEqual([]);
  });
});

describe("helpers", () => {
  it("reads the report URL from either field name", () => {
    expect(reportUrl("- Report URL: https://x/pull/1#issuecomment-2")).toBe("https://x/pull/1#issuecomment-2");
    expect(reportUrl("- Report: see https://x/pull/1#issuecomment-3 (round 2)")).toBe("https://x/pull/1#issuecomment-3");
    expect(reportUrl("- Report URL:")).toBeUndefined();
  });

  it("treats spellings of one model as the same model", () => {
    expect(sameModel("Claude Opus 5.5", "claude-opus-5-5")).toBe(true);
    expect(sameModel("Opus 5.5 (fresh context)", "Claude Opus 5.5")).toBe(true);
    expect(sameModel("Claude Opus 5.5", "Claude Fable 5.2")).toBe(false);
    expect(sameModel("", "")).toBe(false);
  });
});
