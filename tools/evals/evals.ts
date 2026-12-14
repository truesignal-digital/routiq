/**
 * Evals for agent judgment: the rules and skills no deterministic check can
 * replace. The first suite asks whether a review catches a bug planted in an
 * otherwise plausible change, because the different-model review is a merge
 * gate (AGENTS.md, definition of done 6) and nothing else measures it.
 *
 * A case is a patch on a pinned base commit (tools/evals/cases/<id>/), with
 * where the planted bug is. A run reviews each case in a throwaway worktree
 * with `claude -p` and grades the findings by file and line. Variants compare
 * a prompt that uses the code-review skill against one that does not, so the
 * skill has to earn its keep.
 *
 * This file is pure: grading and summaries. run.ts does the I/O.
 */

export interface Expectation {
  path: string;
  /** Inclusive line range in the file after the change. */
  lines: [number, number];
}

export interface EvalCase {
  id: string;
  title: string;
  base: string;
  planted: string;
  /** Empty for a control: any finding is a false alarm. */
  expect: readonly Expectation[];
}

export interface Finding {
  path: string;
  line: number;
  reason: string;
}

/** `error`: the review failed or did not end with the asked-for lines, so it measured nothing. */
export type Verdict = "caught" | "missed" | "clean" | "false-alarm" | "error";

export interface CaseResult {
  id: string;
  verdict: Verdict;
  findings: readonly Finding[];
  costUsd: number | null;
  durationMs: number | null;
}

export interface RunSummary {
  model: string;
  variant: string;
  date: string;
  cases: number;
  /** Planted bugs caught / planted bugs. */
  recall: number | null;
  /** Controls with no finding / controls. */
  controlsClean: number | null;
  /** Reviews that failed or gave no verdict; left out of recall and controlsClean. */
  errors: number;
  costUsd: number | null;
  medianDurationMs: number | null;
  results: readonly CaseResult[];
}

const FINDING_LINE = /^\s*(?:[-*]|\d+[.)])?\s*(?:\*\*|`)?FINDING(?:\*\*|`)?:?\s+(?:\*\*|`)?([^\s`*:]+):(\d+)(?:-\d+)?(?:\*\*|`)?\s*[-—:]*\s*(.*)$/;
const NO_FINDINGS_LINE = /^\s*(?:\*\*|`)?NO FINDINGS(?:\*\*|`)?\.?\s*$/;

/** `FINDING path:line reason` lines, as the prompt asks the reviewer to end with. */
export function parseFindings(text: string): Finding[] {
  const findings: Finding[] = [];
  for (const line of text.split("\n")) {
    const match = FINDING_LINE.exec(line);
    if (match) findings.push({ path: (match[1] as string).replace(/^\.\//, ""), line: Number(match[2]), reason: (match[3] as string).trim() });
  }
  return findings;
}

/**
 * Whether a review answered at all: the CLI reported no error and the answer
 * ends with what the prompt asked for, FINDING lines or NO FINDINGS. Anything
 * else (an error, a run out of turns, an unparsed format) is not "no findings".
 */
export function answered(out: { is_error?: boolean; result?: string }): boolean {
  if (out.is_error === true || typeof out.result !== "string") return false;
  if (parseFindings(out.result).length > 0) return true;
  const last = out.result.split("\n").filter((line) => line.trim() !== "").at(-1);
  return last !== undefined && NO_FINDINGS_LINE.test(last);
}

const samePath = (finding: string, expected: string) => finding === expected || expected.endsWith(`/${finding}`) || finding.endsWith(`/${expected}`);

export function grade(evalCase: Pick<EvalCase, "expect">, findings: readonly Finding[]): Verdict {
  if (evalCase.expect.length === 0) return findings.length === 0 ? "clean" : "false-alarm";
  const hit = findings.some((finding) =>
    evalCase.expect.some((want) => samePath(finding.path, want.path) && finding.line >= want.lines[0] && finding.line <= want.lines[1]),
  );
  return hit ? "caught" : "missed";
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export function summarize(meta: Pick<RunSummary, "model" | "variant" | "date">, results: readonly CaseResult[]): RunSummary {
  const planted = results.filter((result) => result.verdict === "caught" || result.verdict === "missed");
  const controls = results.filter((result) => result.verdict === "clean" || result.verdict === "false-alarm");
  const costs = results.map((result) => result.costUsd).filter((cost): cost is number => cost !== null);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    ...meta,
    cases: results.length,
    errors: results.filter((result) => result.verdict === "error").length,
    recall: planted.length === 0 ? null : round(planted.filter((result) => result.verdict === "caught").length / planted.length),
    controlsClean: controls.length === 0 ? null : round(controls.filter((result) => result.verdict === "clean").length / controls.length),
    costUsd: costs.length === 0 ? null : round(costs.reduce((sum, cost) => sum + cost, 0)),
    medianDurationMs: median(results.map((result) => result.durationMs).filter((ms): ms is number => ms !== null)),
    results,
  };
}

export const VARIANTS = {
  skill: (base: string, title: string) =>
    `Review the one commit since ${base} ("${title}") in this repository. Use the code-review skill: follow .agents/skills/code-review/SKILL.md and the repo rules in AGENTS.md. There is no linked issue; judge the change against the rules and the code around it. Do not edit files.`,
  plain: (base: string, title: string) =>
    `Review the one commit since ${base} ("${title}") in this repository for bugs. Do not edit files.`,
} as const;

export type Variant = keyof typeof VARIANTS;

export const FINDINGS_INSTRUCTION =
  "End your answer with one line per blocking problem you found, exactly `FINDING <path>:<line> <one-sentence reason>`, the path from the repo root and the line in the changed file. If you found none, end with `NO FINDINGS`.";

export function prompt(variant: Variant, evalCase: Pick<EvalCase, "base" | "title">): string {
  return `${VARIANTS[variant](evalCase.base, evalCase.title)}\n\n${FINDINGS_INSTRUCTION}`;
}
