import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bindingProblems, field } from "./review-binding.js";

const HEAD = "52681c4e9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";

const body = (over: Partial<Record<"author" | "reviewer" | "sha" | "report", string>> = {}) => `## Independent review

<!-- template comment: Reviewed head SHA: deadbeef -->

- Author model: ${over.author ?? "Claude Opus 5.5"}
- Reviewer model: ${over.reviewer ?? "Claude Fable 5.2"}
- Reviewed head SHA: ${over.sha ?? "52681c4e"}
- Report URL: ${over.report ?? "https://github.com/truesignal-digital/routiq/pull/773#issuecomment-1"}
- Verdict: \`review:approve\`
`;

describe("field", () => {
  it("reads a bullet value, ignoring comments, bold and backticks", () => {
    expect(field("- **Reviewed head SHA:** `abc1234`", "Reviewed head SHA")).toBe("abc1234");
    expect(field("<!-- Reviewed head SHA: abc -->\n- Reviewed head SHA:", "Reviewed head SHA")).toBeUndefined();
  });
});

describe("bindingProblems", () => {
  it("passes when nothing is approved", () => {
    expect(bindingProblems({ body: "", labels: [], headSha: HEAD })).toEqual([]);
    expect(bindingProblems({ body: "", labels: ["review:changes"], headSha: HEAD })).toEqual([]);
  });

  it("passes an approval bound to the current head by a different model", () => {
    expect(bindingProblems({ body: body(), labels: ["review:approve"], headSha: HEAD })).toEqual([]);
    expect(bindingProblems({ body: body({ sha: HEAD }), labels: ["review:approve"], headSha: HEAD })).toEqual([]);
  });

  it("fails an approval left on after new commits", () => {
    const [problem] = bindingProblems({ body: body({ sha: "1111111" }), labels: ["review:approve"], headSha: HEAD });
    expect(problem).toMatch(/given to 1111111, but the head is now 52681c4e9a0b/);
  });

  it("fails an approval with no SHA, a non-SHA, or the template left blank", () => {
    expect(bindingProblems({ body: body({ sha: "" }), labels: ["review:approve"], headSha: HEAD })[0]).toMatch(/names no/);
    expect(bindingProblems({ body: body({ sha: "latest" }), labels: ["review:approve"], headSha: HEAD })[0]).toMatch(/not a commit SHA/);
  });

  it("fails when the reviewer is the author's model", () => {
    const problems = bindingProblems({ body: body({ reviewer: "opus 5.5" }), labels: ["review:approve"], headSha: HEAD });
    expect(problems).toEqual([expect.stringMatching(/must differ/)]);
  });

  it("fails without a linked report", () => {
    expect(bindingProblems({ body: body({ report: "in the thread" }), labels: ["review:approve"], headSha: HEAD })).toEqual([expect.stringMatching(/Report URL/)]);
  });

  it("reads the shapes PR bodies use today: models on one line, a Report line with extra links", () => {
    const today = `## Independent review

- Author model: Claude Opus 5.5 · Reviewer model: Claude Fable 5.2
- Reviewed head SHA: ${HEAD}
- Report: https://github.com/o/r/pull/1#issuecomment-2 (round 1: https://github.com/o/r/pull/1#issuecomment-1)
- Verdict: approve
`;
    expect(bindingProblems({ body: today, labels: ["review:approve"], headSha: HEAD })).toEqual([]);
  });

  it("fails when both review labels are on", () => {
    expect(bindingProblems({ body: body(), labels: ["review:approve", "review:changes"], headSha: HEAD })).toEqual([expect.stringMatching(/Both/)]);
  });
});

describe("review-binding workflow", () => {
  const workflow = readFileSync(join(import.meta.dirname, "../.github/workflows/review-binding.yml"), "utf8");

  it("reruns when a label changes, and on every push and body edit", () => {
    expect(workflow).toMatch(/types: \[opened, edited, synchronize, reopened, labeled, unlabeled\]/);
  });

  it("runs the checker from the base branch's copy", () => {
    expect(workflow).toContain('git show "origin/$BASE_REF:tools/review-binding.ts"');
  });
});
