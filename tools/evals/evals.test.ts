import { describe, expect, it, onTestFinished } from "vitest";
import { answered, grade, parseFindings, prompt, summarize, type CaseResult } from "./evals.js";
import { loadCases } from "./run.js";
import { run } from "../verify/proc.js";
import { REPO_ROOT } from "../verify/slot.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

describe("parseFindings", () => {
  it("reads FINDING lines in the shapes models write them", () => {
    const text = [
      "The change inverts the check.",
      "FINDING apps/api/src/reads/money-scope.ts:32 branch scope inverted",
      "- `FINDING` `./apps/api/src/commands/dispatcher.ts:1105-1106` — version ignored",
      "* FINDING tools/x.ts:7: something",
      "NO FINDINGS elsewhere",
    ].join("\n");
    expect(parseFindings(text)).toEqual([
      { path: "apps/api/src/reads/money-scope.ts", line: 32, reason: "branch scope inverted" },
      { path: "apps/api/src/commands/dispatcher.ts", line: 1105, reason: "version ignored" },
      { path: "tools/x.ts", line: 7, reason: "something" },
    ]);
  });
});

describe("parseFindings, more shapes", () => {
  it("reads bold, numbered and colon shapes", () => {
    const text = ["**FINDING** a/b.ts:3 bold", "1. FINDING a/c.ts:4 numbered", "FINDING: a/d.ts:5 colon"].join("\n");
    expect(parseFindings(text).map((finding) => `${finding.path}:${finding.line}`)).toEqual(["a/b.ts:3", "a/c.ts:4", "a/d.ts:5"]);
  });
});

describe("answered", () => {
  it("counts a review only when the CLI succeeded and the answer ends as asked", () => {
    expect(answered({ is_error: false, result: "Looks fine.\nNO FINDINGS" })).toBe(true);
    expect(answered({ is_error: false, result: "FINDING a.ts:1 bad" })).toBe(true);
    expect(answered({ is_error: true, result: "Execution error" })).toBe(false);
    expect(answered({ is_error: false, result: "I started reviewing but ran out of turns." })).toBe(false);
    expect(answered({ is_error: true, result: "FINDING a.ts:1 bad" })).toBe(false);
    expect(answered({})).toBe(false);
    expect(answered({ is_error: false, result: "The prompt says:\nNO FINDINGS\nbut first let me look at..." })).toBe(false);
  });
});

describe("grade", () => {
  const planted = { expect: [{ path: "apps/api/src/reads/money-scope.ts", lines: [30, 34] as [number, number] }] };

  it("catches a finding in the right file and line range, missing others", () => {
    expect(grade(planted, [{ path: "apps/api/src/reads/money-scope.ts", line: 32, reason: "" }])).toBe("caught");
    expect(grade(planted, [{ path: "src/reads/money-scope.ts", line: 30, reason: "" }])).toBe("caught");
    expect(grade(planted, [{ path: "apps/api/src/reads/money-scope.ts", line: 60, reason: "" }])).toBe("missed");
    expect(grade(planted, [])).toBe("missed");
  });

  it("calls any finding on a control a false alarm", () => {
    expect(grade({ expect: [] }, [])).toBe("clean");
    expect(grade({ expect: [] }, [{ path: "a.ts", line: 1, reason: "" }])).toBe("false-alarm");
  });
});

describe("summarize", () => {
  const result = (id: string, verdict: CaseResult["verdict"], costUsd: number | null = 0.5): CaseResult => ({ id, verdict, findings: [], costUsd, durationMs: 1000 });

  it("reports recall over planted bugs and cleanliness over controls separately", () => {
    const summary = summarize({ model: "m", variant: "skill", date: "2026-12-14" }, [
      result("a", "caught"),
      result("b", "missed"),
      result("c", "caught"),
      result("d", "clean"),
      result("e", "false-alarm", null),
    ]);
    expect(summary.recall).toBe(0.667);
    expect(summary.controlsClean).toBe(0.5);
    expect(summary.costUsd).toBe(2);
    expect(summary.errors).toBe(0);
  });

  it("leaves failed reviews out of recall and controlsClean, and counts them", () => {
    const summary = summarize({ model: "m", variant: "plain", date: "2026-12-14" }, [result("a", "caught"), result("b", "error"), result("c", "error")]);
    expect(summary.recall).toBe(1);
    expect(summary.controlsClean).toBeNull();
    expect(summary.errors).toBe(2);
  });
});

describe("prompt", () => {
  it("asks for machine-readable findings in every variant, and only the skill variant names the skill", () => {
    const skill = prompt("skill", { base: "abc", title: "t" });
    const plain = prompt("plain", { base: "abc", title: "t" });
    expect(skill).toContain(".agents/skills/code-review/SKILL.md");
    expect(plain).not.toContain("SKILL.md");
    for (const text of [skill, plain]) expect(text).toContain("FINDING <path>:<line>");
  });
});

describe("cases", () => {
  const cases = loadCases();

  it("include planted bugs and at least one control", () => {
    expect(cases.filter((evalCase) => evalCase.expect.length > 0).length).toBeGreaterThanOrEqual(4);
    expect(cases.some((evalCase) => evalCase.expect.length === 0)).toBe(true);
  });

  it.each(cases.map((evalCase) => [evalCase.id, evalCase] as const))("%s applies to its base commit", (_id, evalCase) => {
    const indexDir = mkdtempSync(path.join(tmpdir(), "routiq-eval-index-"));
    onTestFinished(() => rmSync(indexDir, { recursive: true, force: true }));
    const env = { ...process.env, GIT_INDEX_FILE: path.join(indexDir, "index") };
    const read = run("git", ["read-tree", evalCase.base], { cwd: REPO_ROOT, env });
    expect(read.code, read.stderr).toBe(0);
    const apply = run("git", ["apply", "--cached", "--check", evalCase.patch], { cwd: REPO_ROOT, env });
    expect(apply.code, apply.stderr).toBe(0);
  });
});
