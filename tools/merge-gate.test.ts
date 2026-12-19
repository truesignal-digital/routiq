import { describe, expect, it } from "vitest";
import { OWNER_PATHS, decide, modelId, parseArgs, parseReport, reportUrl, sameModel, type GateFacts } from "./merge-gate.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "f".repeat(40);
const report = (rows = "| does the thing | PASS | a.ts:1 |", verdict = "Verdict: APPROVE") =>
  [
    "## Independent review: PR #900",
    "Author model: Claude Opus 5.5 · Reviewer model: Claude Fable 5.2",
    `Base: ${OTHER} · Head: ${SHA}`,
    "Spec: #1",
    verdict,
    "",
    "## Acceptance",
    "",
    "| Line | Verdict | Evidence |",
    "|---|---|---|",
    rows,
    "",
    "## Commands run",
    "",
    "| Command | Result |",
    "|---|---|",
    "| pnpm test | 12 failed before the fix, all pass now |",
  ].join("\n");

const green = [
  { id: 10, name: "ci", status: "completed", conclusion: "success" },
  { id: 11, name: "ratchet", status: "completed", conclusion: "success" },
  { id: 12, name: "review-binding", status: "completed", conclusion: "success" },
  { id: 13, name: "pr-evidence", status: "completed", conclusion: "success" },
];

const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  number: 900,
  state: "open",
  draft: false,
  baseRef: "develop",
  headRef: "claude/some-work",
  headSha: SHA,
  mergeableState: "clean",
  labels: ["review:approve"],
  body: "- Author model: Claude Opus 5.5\n- Report URL: https://github.com/o/r/pull/900#issuecomment-1",
  files: ["apps/web/src/home/Home.tsx", "docs/notes.md"],
  commitMessages: ["Add the thing"],
  checks: green,
  commitStatus: "none",
  requiredChecks: ["ci", "ratchet", "review-binding"],
  report: { body: report(), onThisPr: true },
  ...over,
});
const withReport = (body: string) => facts({ report: { body, onThisPr: true } });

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
    ["a missing required check", { checks: green.filter((c) => c.name !== "ratchet") }, /"ratchet" has not run/],
    ["a running check", { checks: [...green, { id: 20, name: "e2e", status: "in_progress", conclusion: null }] }, /"e2e" is in_progress/],
    ["a failed check", { checks: [...green, { id: 20, name: "e2e", status: "completed", conclusion: "failure" }] }, /concluded failure/],
    ["a required check that was skipped", { checks: green.map((c) => (c.name === "ci" ? { ...c, conclusion: "skipped" } : c)) }, /"ci" concluded skipped; it must succeed/],
    ["a required check that was neutral", { checks: green.map((c) => (c.name === "ratchet" ? { ...c, conclusion: "neutral" } : c)) }, /"ratchet" concluded neutral/],
    ["a newer failing run after an older success", { checks: [...green, { id: 30, name: "review-binding", status: "completed", conclusion: "failure" }] }, /"review-binding" concluded failure/],
    ["a failing commit status", { commitStatus: "failure" }, /Commit status is failure/],
    ["a pending commit status", { commitStatus: "pending" }, /Commit status is pending/],
    ["no approval label", { labels: [] }, /No review:approve/],
    ["changes requested", { labels: ["review:approve", "review:changes"] }, /review:changes is on/],
    ["no linked report", { report: undefined }, /links no review report/],
    ["a report on another PR", { report: { body: report(), onThisPr: false } }, /not a comment on this PR/],
    ["a stale report", { headSha: OTHER }, /Head is not the current head/],
    ["a report whose author disagrees with the body", { body: "- Author model: Claude Fable 5.2\n- Report URL: https://github.com/o/r/pull/900#issuecomment-1" }, /disagrees with the PR body/],
    ["a migration", { files: ["apps/api/drizzle/0040_x.sql"] }, /database migration/],
    ["an auth change", { files: ["apps/api/src/auth/local.ts"] }, /authentication/],
    ["a guard change", { files: ["tools/guards/rules.ts"] }, /guard machinery/],
    ["a lint config change", { files: ["biome.json"] }, /lint and format config/],
    ["a root rule change", { files: ["AGENTS.md"] }, /agent rules/],
    ["a nested rule change", { files: ["apps/web/AGENTS.md"] }, /agent rules/],
    ["a nested CLAUDE.md", { files: ["apps/web/CLAUDE.md"] }, /agent rules/],
    ["a web server config", { files: ["apps/web/nginx.conf"] }, /deployment/],
    ["a workflow change", { files: [".github/workflows/ci.yml"] }, /CI and branch protection/],
    ["a dependency change", { files: ["pnpm-lock.yaml"] }, /dependencies/],
    ["a review procedure change", { files: [".agents/skills/code-review/SKILL.md"] }, /review procedure/],
    ["a trust exception", { commitMessages: ["Raise it\n\nTrust-Exception: ADR-0015"] }, /Trust-Exception/],
    ["too many commits to read", { commitMessages: Array.from({ length: 250 }, () => "c") }, /250 or more commits/],
  ])("refuses %s", (_name, over, reason) => {
    expect(decide(facts(over)).join("\n")).toMatch(reason);
  });

  it("judges the newest run of each check, in any order", () => {
    const rerun = [{ id: 5, name: "ci", status: "completed", conclusion: "cancelled" }, ...green];
    expect(decide(facts({ checks: rerun }))).toEqual([]);
  });

  it("does not require a check whose workflow is not on the base branch yet", () => {
    const checks = green.filter((check) => check.name !== "review-binding");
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

  describe("report parsing refuses what does not approve", () => {
    it.each([
      ["FAIL with a note", "| x | FAIL — see B1 | b |"],
      ["Fail in other case", "| x | Fail | b |"],
      ["an emoji FAIL", "| x | ❌ FAIL | b |"],
      ["FAIL (partial)", "| x | FAIL (partial) | b |"],
      ["backticked FAIL", "| x | `FAIL` | b |"],
      ["UNVERIFIED with a note", "| x | UNVERIFIED (tests not run) | b |"],
      ["NOT VERIFIED", "| x | NOT VERIFIED | b |"],
      ["PARTIAL", "| x | PARTIAL | b |"],
      ["an empty cell", "| x |  | b |"],
      ["PASS followed by more words", "| x | PASS but flaky | b |"],
      ["PASS with an UNVERIFIED note", "| x | PASS (UNVERIFIED offline) | b |"],
      ["PASS with a FAIL note", "| x | PASS (but FAIL on mobile) | b |"],
    ])("a row with %s", (_name, row) => {
      expect(decide(withReport(report(`| ok | PASS | a |\n${row}`))).join("\n")).toMatch(/not PASS/);
    });

    it("a report without an acceptance table", () => {
      const body = report().split("\n").filter((line) => !line.startsWith("| does") && !line.startsWith("| Line") && !line.startsWith("|---|---|---|")).join("\n");
      expect(decide(withReport(body)).join("\n")).toMatch(/no acceptance table/);
    });

    it.each([
      ["CHANGES then a later approve line", report(undefined, "Verdict: CHANGES") + "\nVerdict: approve"],
      ["the unfilled template", report(undefined, "Verdict: APPROVE | CHANGES")],
      ["a conditional approve", report(undefined, "Verdict: APPROVE with conditions")],
      ["approve-pending", report(undefined, "Verdict: approve-pending")],
      ["an approve only inside a fence", report(undefined, "```\nVerdict: APPROVE\n```")],
      ["an overall CHANGES verdict, approve further down", report(undefined, "Overall verdict: CHANGES") + "\n\nVerdict: APPROVE"],
      ["a dash verdict, approve further down", report(undefined, "Verdict — CHANGES") + "\n\nVerdict: APPROVE"],
      ["an approve only below the header", report(undefined, "") + "\n\nVerdict: APPROVE"],
    ])("%s", (_name, body) => {
      expect(decide(withReport(body)).join("\n")).toMatch(/first verdict/);
    });

    it("a Head only in a blockquote or below the header", () => {
      const quoted = report().replace(`Head: ${SHA}`, `Head: ${OTHER}`).replace("Spec: #1", `> Head: ${SHA}`);
      expect(decide(withReport(quoted)).join("\n")).toMatch(/Head is not the current head/);
      const later = report().replace(`Head: ${SHA}`, `Head: ${OTHER}`) + `\n\nRound 1 reviewed head ${SHA} (superseded)`;
      expect(decide(withReport(later)).join("\n")).toMatch(/Head is not the current head/);
    });

    it.each(["Opus 5.5, fresh context", "Claude Opus 5.5 high effort", "claude-opus-5-5-20261101", "Opus 5.5 [1m]", "Claude Code (Opus 5.5)", "Claude Opus 5.0"])(
      "a reviewer %s against an Opus author",
      (reviewer) => {
        expect(decide(withReport(report().replace("Claude Fable 5.2", reviewer))).join("\n")).toMatch(/another family/);
      },
    );

    it("an unreadable model name", () => {
      expect(decide(withReport(report().replace("Claude Fable 5.2", "someone else"))).join("\n")).toMatch(/another family/);
    });
  });

  it("reads the report shapes in use: heading verdicts, bold lower-case approve, backticked Head without a colon", () => {
    const body = [
      "## Independent review of #900, round 2",
      "- Author model: Claude Opus 5.5 · Reviewer model: Claude Fable 5.2",
      `- Base \`${OTHER}\` · Head \`${SHA}\``,
      "### Verdict: **approve**",
      "| # | Acceptance line | Verdict | Evidence |",
      "|---|---|---|---|",
      "| 1 | fails closed on bad input | **PASS** | c.ts:3 |",
      "| 2 | the lock warning | PASS (owner decision 2026-12-14) | d.ts:4 |",
    ].join("\n");
    expect(decide(withReport(body))).toEqual([]);
  });

  it.each(["- Verdict: APPROVE", "* Verdict: APPROVE", "- **Verdict:** APPROVE"])("reads a verdict written as a list item: %s (#797)", (line) => {
    expect(parseReport(report(undefined, line)).verdict).toBe("APPROVE");
    expect(decide(withReport(report(undefined, line)))).toEqual([]);
  });

  it("still refuses a list-item CHANGES verdict", () => {
    expect(decide(withReport(report(undefined, "- Verdict: CHANGES"))).join("\n")).toMatch(/first verdict/);
  });

  it("reads verdict cells only from tables with a Verdict or Result header", () => {
    expect(parseReport(report()).cells).toEqual(["PASS"]);
  });
});

describe("helpers", () => {
  it("reads the report URL from either field name, outside quotes", () => {
    expect(reportUrl("- Report URL: https://x/pull/1#issuecomment-2")).toBe("https://x/pull/1#issuecomment-2");
    expect(reportUrl("- Report: see https://x/pull/1#issuecomment-3 (round 2)")).toBe("https://x/pull/1#issuecomment-3");
    expect(reportUrl("- Report URL:")).toBeUndefined();
    expect(reportUrl("> - Report URL: https://x/pull/1#issuecomment-4")).toBeUndefined();
  });

  it("names a model by family and version", () => {
    expect(modelId("Claude Opus 5.5")).toEqual({ family: "opus", version: "5.5" });
    expect(modelId("claude-opus-5-5")).toEqual({ family: "opus", version: "5.5" });
    expect(modelId("Claude Fable 5.2")).toEqual({ family: "fable", version: "5.2" });
    expect(sameModel("Claude Opus 5.5", "Claude Fable 5.2")).toBe(false);
    expect(sameModel("", "")).toBe(true);
  });

  it("parses arguments strictly", () => {
    expect(parseArgs(["791"])).toEqual({ pr: 791, sha: undefined, repo: "truesignal-digital/routiq", ownerRequested: false });
    expect(parseArgs(["791", "--sha=deadbeef", "--repo", "o/r", "--owner-requested"])).toEqual({ pr: 791, sha: "deadbeef", repo: "o/r", ownerRequested: true });
    expect(parseArgs(["791", "--sha"])).toMatch(/--sha needs/);
    expect(parseArgs(["791", "--sha", "abc"])).toMatch(/--sha needs/);
    expect(parseArgs(["791", "--force"])).toMatch(/unknown argument/);
    expect(parseArgs(["791", "792"])).toMatch(/unknown argument/);
    expect(parseArgs([])).toMatch(/PR number/);
  });

  it("covers the owner paths the decision names, and leaves ordinary work free", () => {
    const owned = (file: string) => OWNER_PATHS.some((p) => p.pattern.test(file));
    for (const file of ["apps/api/src/db/schema.ts", "apps/api/src/db/grants.test.ts", "apps/api/src/commands/dispatcher.ts", "packages/contracts/src/envelope.ts", "docker-compose.demo.yml", "apps/web/Dockerfile", ".env.example", "package.json"]) {
      expect(owned(file), file).toBe(true);
    }
    for (const file of ["apps/web/src/home/Home.tsx", "apps/api/src/reads/assets.ts", "docs/adr/0016-x.md", "packages/contracts/src/commands/add-note.ts"]) {
      expect(owned(file), file).toBe(false);
    }
  });
});
