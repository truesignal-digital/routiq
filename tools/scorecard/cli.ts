import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { issueFacts, pullFacts, repoSlug, runFacts } from "./github.js";
import { SCORECARD_DIR, countTestFiles, readGuardBaselineTotal, readSpend } from "./local.js";
import { METRICS, compare, compute, render, renderChanges, type Snapshot } from "./scorecard.js";

const HELP = `pnpm scorecard [take | compare [before.json after.json]] [--days 30] [--write]

  take      measure the last --days days (default 30) from GitHub and the repo (default)
            --write saves docs/scorecard/<date>.json
  compare   what moved between two snapshots (default: the two newest in docs/scorecard/)

Metrics:
${Object.entries(METRICS).map(([id, spec]) => `  ${id}  ${spec.text}`).join("\n")}`;

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const positional = args.filter((arg, at) => !arg.startsWith("--") && !(at > 0 && args[at - 1] === "--days"));
const command = positional[0] ?? "take";

const snapshots = () =>
  readdirSync(SCORECARD_DIR)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
    .map((name) => path.join(SCORECARD_DIR, name));
// pnpm runs the script from tools/; paths on the command line are relative to where it was typed.
const fromCaller = (file: string) => path.resolve(process.env["INIT_CWD"] ?? process.cwd(), file);
const load = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Snapshot;

try {
  if (command === "help" || args.includes("--help")) {
    process.stdout.write(`${HELP}\n`);
  } else if (command === "take") {
    const days = Number(flag("days") ?? "30");
    if (!Number.isInteger(days) || days < 1) throw new Error("--days must be a whole number of days");
    const to = new Date();
    const window = { from: new Date(to.getTime() - days * 86_400_000).toISOString(), to: to.toISOString() };
    const repo = repoSlug();
    const snapshot = compute(
      {
        pulls: pullFacts(repo, window),
        runs: runFacts(repo, window),
        issues: issueFacts(repo, window),
        guardBaselineTotal: readGuardBaselineTotal(),
        testFiles: countTestFiles(),
        spend: readSpend(),
      },
      window,
    );
    process.stdout.write(`${render(snapshot)}\n`);
    if (args.includes("--write")) {
      mkdirSync(SCORECARD_DIR, { recursive: true });
      const file = path.join(SCORECARD_DIR, `${window.to.slice(0, 10)}.json`);
      writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
      process.stdout.write(`\nSaved ${path.relative(path.dirname(path.dirname(SCORECARD_DIR)), file)}\n`);
    }
  } else if (command === "compare") {
    const files = positional.length >= 3 ? [fromCaller(positional[1] as string), fromCaller(positional[2] as string)] : snapshots().slice(-2);
    if (files.length < 2) throw new Error("need two snapshots: pass two files, or save another with pnpm scorecard take --write");
    const [before, after] = files.map((file) => load(file)) as [Snapshot, Snapshot];
    process.stdout.write(`${path.basename(files[0] as string)} -> ${path.basename(files[1] as string)}\n${renderChanges(compare(before, after))}\n`);
  } else {
    throw new Error(`unknown command "${command}"\n${HELP}`);
  }
} catch (error) {
  process.stderr.write(`scorecard: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
