import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "../verify/proc.js";
import { REPO_ROOT } from "../verify/slot.js";
import { VARIANTS, answered, grade, parseFindings, prompt, summarize, type CaseResult, type EvalCase, type Variant } from "./evals.js";

const CASES_DIR = path.join(REPO_ROOT, "tools/evals/cases");
const RESULTS_DIR = path.join(REPO_ROOT, "docs/evals/results");

export function loadCases(filter?: string): (EvalCase & { patch: string })[] {
  return readdirSync(CASES_DIR)
    .filter((id) => filter === undefined || id.includes(filter))
    .sort()
    .map((id) => {
      const dir = path.join(CASES_DIR, id);
      const meta = JSON.parse(readFileSync(path.join(dir, "case.json"), "utf8")) as Omit<EvalCase, "id">;
      return { id, ...meta, patch: path.join(dir, "change.patch") };
    });
}

function git(args: string[], cwd = REPO_ROOT): string {
  const result = run("git", args, { cwd });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Skill files the plain arm must not be able to load, or it is not a control. */
const SKILL_PATHS = [".claude/skills", ".agents/skills"];

/**
 * Applies a case's patch on its base in a throwaway worktree and commits it, as
 * an author would have. For the plain variant the skills are then deleted from
 * the working tree (uncommitted, so the reviewed commit is the same).
 */
function stage(evalCase: EvalCase & { patch: string }, variant: Variant): string {
  const dir = mkdtempSync(path.join(tmpdir(), `routiq-eval-${evalCase.id}-`));
  git(["worktree", "add", "--detach", dir, evalCase.base]);
  git(["apply", evalCase.patch], dir);
  git(["-c", "user.name=eval", "-c", "user.email=eval@example.invalid", "commit", "-qam", evalCase.title], dir);
  if (variant === "plain") hideSkills(dir);
  return dir;
}

/**
 * Deletes the skills from the plain arm's working tree, marked skip-worktree
 * first so `git diff` and `git status` stay as empty as in the skill arm: the
 * control must neither load the skill nor see its text as a removed hunk.
 */
function hideSkills(dir: string): void {
  const tracked = git(["ls-files", "-z", "--", ...SKILL_PATHS], dir).split("\0").filter((file) => file !== "");
  if (tracked.length > 0) {
    const result = run("git", ["update-index", "--skip-worktree", "-z", "--stdin"], { cwd: dir, input: `${tracked.join("\0")}\0` });
    if (result.code !== 0) throw new Error(`git update-index --skip-worktree: ${result.stderr.trim()}`);
  }
  for (const skills of SKILL_PATHS) removeTree(path.join(dir, skills));
}

function removeTree(target: string): void {
  rmSync(target, { recursive: true, force: true });
}

function unstage(dir: string): void {
  run("git", ["worktree", "remove", "--force", dir], { cwd: REPO_ROOT });
  rmSync(dir, { recursive: true, force: true });
}

interface ClaudeJson {
  result?: string;
  total_cost_usd?: number;
  duration_ms?: number;
  is_error?: boolean;
}

const AGENT_TOOLS = "Skill,Agent,Task";
const READ_TOOLS = "Read,Grep,Glob,Bash(git diff:*),Bash(git log:*),Bash(git show:*)";

function review(dir: string, model: string, variant: Variant, text: string): ClaudeJson {
  const result = run(
    "claude",
    [
      "-p", text,
      "--model", model,
      "--output-format", "json",
      // The skill runs its two axes in sub-agents (the tool is Agent, Task in older CLIs);
      // the plain arm gets neither skills nor sub-agents.
      "--allowedTools", variant === "skill" ? `${READ_TOOLS},${AGENT_TOOLS}` : READ_TOOLS,
      ...(variant === "plain" ? ["--disallowedTools", AGENT_TOOLS] : []),
    ],
    { cwd: dir },
  );
  if (result.code !== 0) return { is_error: true, result: `claude -p exited ${result.code}: ${(result.stderr.trim() || result.stdout.trim()).slice(0, 400)}` };
  try {
    return JSON.parse(result.stdout) as ClaudeJson;
  } catch {
    return { is_error: true, result: `unreadable claude -p output: ${result.stdout.slice(0, 400)}` };
  }
}

const HELP = `pnpm evals [check | run --model <id> [--variant skill|plain] [--case <filter>]]

  check   every case's patch applies to its base (cheap; runs in pnpm test too)
  run     review each case with \`claude -p\` and grade it; saves docs/evals/results/<date>-<time>-<model>-<variant>.json
          needs the claude CLI signed in; spends model tokens (about one review per case)

Variants: ${Object.keys(VARIANTS).join(", ")}`;

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  };
  const command = args[0] ?? "check";
  try {
    if (command === "help" || args.includes("--help")) {
      process.stdout.write(`${HELP}\n`);
    } else if (command === "check") {
      for (const evalCase of loadCases(flag("case"))) {
        const indexDir = mkdtempSync(path.join(tmpdir(), "routiq-eval-index-"));
        const env = { ...process.env, GIT_INDEX_FILE: path.join(indexDir, "index") };
        const read = run("git", ["read-tree", evalCase.base], { cwd: REPO_ROOT, env });
        const apply = read.code === 0 ? run("git", ["apply", "--cached", "--check", evalCase.patch], { cwd: REPO_ROOT, env }) : read;
        removeTree(indexDir);
        process.stdout.write(`${apply.code === 0 ? "OK  " : "FAIL"} ${evalCase.id}${apply.code === 0 ? "" : `: ${apply.stderr.trim()}`}\n`);
        if (apply.code !== 0) process.exitCode = 1;
      }
    } else if (command === "run") {
      const model = flag("model");
      if (model === undefined) throw new Error("--model is required, e.g. --model claude-fable-5-2");
      const variant = (flag("variant") ?? "skill") as Variant;
      if (!Object.hasOwn(VARIANTS, variant)) throw new Error(`unknown variant "${variant}"`);
      const results: CaseResult[] = [];
      for (const evalCase of loadCases(flag("case"))) {
        const dir = stage(evalCase, variant);
        try {
          const out = review(dir, model, variant, prompt(variant, evalCase));
          const ok = answered(out);
          const findings = ok ? parseFindings(out.result ?? "") : [];
          const verdict = ok ? grade(evalCase, findings) : "error";
          results.push({ id: evalCase.id, verdict, findings, costUsd: out.total_cost_usd ?? null, durationMs: out.duration_ms ?? null });
          const why = ok ? "" : `: ${(out.result ?? "no result").split("\n")[0]?.slice(0, 200)}`;
          process.stdout.write(`${verdict.padEnd(11)} ${evalCase.id}${why}\n`);
        } finally {
          unstage(dir);
        }
      }
      const date = new Date().toISOString().slice(0, 10);
      const summary = summarize({ model, variant, date }, results);
      mkdirSync(RESULTS_DIR, { recursive: true });
      const stamp = new Date().toISOString().slice(11, 19).replaceAll(":", "");
      const partial = flag("case") === undefined ? "" : "-partial";
      const file = path.join(RESULTS_DIR, `${date}-${stamp}-${model}-${variant}${partial}.json`);
      writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
      process.stdout.write(`\nrecall ${summary.recall ?? "n/a"}, controls clean ${summary.controlsClean ?? "n/a"}, errors ${summary.errors}, cost $${summary.costUsd ?? "n/a"}\nSaved ${path.relative(REPO_ROOT, file)}\n`);
      // A run with failed reviews measured less than it claims: fail loudly, keep the file for the record.
      if (summary.errors > 0) process.exitCode = 1;
    } else {
      throw new Error(`unknown command "${command}"\n${HELP}`);
    }
  } catch (error) {
    process.stderr.write(`evals: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
