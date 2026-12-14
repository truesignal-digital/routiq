import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { run } from "../verify/proc.js";
import { REPO_ROOT } from "../verify/slot.js";
import type { SpendEntry } from "./scorecard.js";

/** Facts read from the checkout itself. */

export const SCORECARD_DIR = path.join(REPO_ROOT, "docs/scorecard");

export function guardBaselineTotal(baselines: Record<string, Record<string, number>>): number {
  return Object.values(baselines).reduce((sum, files) => sum + Object.values(files).reduce((a, b) => a + b, 0), 0);
}

export function readGuardBaselineTotal(): number {
  const file = path.join(REPO_ROOT, "tools/guards/baselines.json");
  return guardBaselineTotal(JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, number>>);
}

export function countTestFiles(): number {
  const result = run("git", ["ls-files", "*.test.ts", "*.test.tsx"], { cwd: REPO_ROOT });
  if (result.code !== 0) throw new Error(`git ls-files failed: ${result.stderr.trim()}`);
  return result.stdout.split("\n").filter((line) => line.trim() !== "").length;
}

export function readSpend(): SpendEntry[] {
  const file = path.join(SCORECARD_DIR, "spend.json");
  if (!existsSync(file)) return [];
  const entries = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(entries)) throw new Error("docs/scorecard/spend.json must be an array of { date, usd, note? }");
  return entries.map((entry: unknown, at) => {
    const { date, usd, note } = (entry ?? {}) as Record<string, unknown>;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof usd !== "number" || !Number.isFinite(usd)) {
      throw new Error(`docs/scorecard/spend.json entry ${at} needs date (YYYY-MM-DD) and usd (number)`);
    }
    return typeof note === "string" ? { date, usd, note } : { date, usd };
  });
}
