import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { REPO_ROOT, type SourceFile, type Violation } from "./scan.js";

/**
 * Biome's linter, its GritQL plugins (tools/guards/biome-plugins) and its
 * formatter, run as guards so their findings ratchet like every other rule:
 * each file's count is in baselines.json and may only go down.
 *
 * Biome runs over a copy of the files it is given, in a temporary folder with
 * the repo's biome.json and plugins, so the rule judges exactly the files the
 * guard test passes in (the working tree, or a test's made-up files). One run
 * serves both rules.
 */
export interface BiomeDiagnostic {
  path: string;
  line: number;
  category: string;
  severity: "error" | "warning" | "info";
  message: string;
}

/** The files biome.json includes. Keep in step with its `files.includes`. */
export function inBiomeScope(path: string): boolean {
  return (
    /^(apps|packages|tools)\/.+\.tsx?$/.test(path) &&
    !path.endsWith(".d.ts") &&
    !/(^|\/)(node_modules|dist)\//.test(path)
  );
}

const CONFIG_FILES = [
  "biome.json",
  "tools/guards/biome-plugins/no-date-utc.grit",
  "tools/guards/biome-plugins/no-iso-slice-date.grit",
];

interface Report {
  diagnostics: {
    severity: BiomeDiagnostic["severity"];
    message: string;
    category: string;
    location: { path?: string; start?: { line: number } };
  }[];
}

const runs = new WeakMap<readonly SourceFile[], BiomeDiagnostic[]>();

export function biomeDiagnostics(files: readonly SourceFile[]): BiomeDiagnostic[] {
  const cached = runs.get(files);
  if (cached !== undefined) return cached;
  const scoped = files.filter((file) => inBiomeScope(file.path));
  const result = scoped.length === 0 ? [] : runBiome(scoped);
  runs.set(files, result);
  return result;
}

function runBiome(files: readonly SourceFile[]): BiomeDiagnostic[] {
  const root = mkdtempSync(join(tmpdir(), "routiq-biome-"));
  try {
    for (const path of CONFIG_FILES) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      copyFileSync(join(REPO_ROOT, path), join(root, path));
    }
    for (const file of files) {
      mkdirSync(dirname(join(root, file.path)), { recursive: true });
      writeFileSync(join(root, file.path), file.content);
    }
    const output = biome(root);
    const report = JSON.parse(output) as Report;
    return report.diagnostics.flatMap((d) => {
      const path = d.location.path;
      if (path === undefined || !inBiomeScope(path)) return [];
      return [
        {
          path,
          line: Math.max(d.location.start?.line ?? 1, 1),
          category: d.category,
          severity: d.severity,
          message: d.message,
        },
      ];
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function biome(root: string): string {
  const args = ["check", "--reporter=json", "--max-diagnostics=none", "--vcs-enabled=false", "."];
  try {
    return execFileSync(join(REPO_ROOT, "node_modules/.bin/biome"), args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    // Biome exits 1 when it finds anything; the JSON report is still on stdout.
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout.trimStart().startsWith("{")) return stdout;
    throw error;
  }
}

/** Lint and plugin findings at warning or error. Info-level hints are advice, not guards. */
export function biomeLintViolations(files: readonly SourceFile[]): Violation[] {
  return biomeDiagnostics(files)
    .filter((d) => (d.category.startsWith("lint/") || d.category === "plugin") && d.severity !== "info")
    .map((d) => ({ path: d.path, line: d.line, text: `${d.category}: ${d.message}` }));
}

/** One violation per file the formatter would change. */
export function biomeFormatViolations(files: readonly SourceFile[]): Violation[] {
  return biomeDiagnostics(files)
    .filter((d) => d.category === "format")
    .map((d) => ({
      path: d.path,
      line: 1,
      text: "not formatted: run `pnpm format` (biome format --write) on this file",
    }));
}

/** The files that name the comment to guard against it. */
const NAMES_SUPPRESSIONS = new Set(["tools/guards/biome.ts", "tools/guards/rules.ts", "tools/guards/rules.test.ts"]);

/** Every Biome suppression comment: each one switches a guard off for its file, line or range. */
export function biomeSuppressions(files: readonly SourceFile[]): Violation[] {
  return files
    .filter((file) => inBiomeScope(file.path) && !NAMES_SUPPRESSIONS.has(file.path))
    .flatMap((file) =>
      file.content
        .split("\n")
        .flatMap((text, index) =>
          /\bbiome-ignore(-all|-start|-end)?\b/.test(text)
            ? [{ path: file.path, line: index + 1, text: text.trim() }]
            : [],
        ),
    );
}
