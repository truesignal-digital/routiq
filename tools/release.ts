import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * A release is a `release/vX.Y.Z` branch merged into `main` with its summary in
 * docs/releases/vX.Y.Z.md (docs/howto/releasing.md). Node built-ins, git and gh
 * only: CI and the deploy run this before anything is installed.
 *
 *   node tools/release.ts draft v0.5.0   write the summary file, or refresh its lists
 *   node tools/release.ts check          refuse a release whose summary misses something
 *   node tools/release.ts version        print the version of the commit checked out
 */
const RELEASED = "origin/main";
const NOTES_DIR = "docs/releases";
const MIGRATIONS_DIR = "apps/api/drizzle";
const LIST_HEADING = "## Everything included";

export interface PullRequest {
  number: number;
  title: string;
}

export interface Commit {
  subject: string;
  body: string;
  /** On the branch's own line and not a merge: the shape a squash merge leaves. */
  direct: boolean;
}

export interface Release {
  branch: string;
  /** This version's summary file, when it exists. */
  notes: string | undefined;
  /** Every version with a summary file on the release branch. */
  written: readonly string[];
  /** Every version already on `main` or tagged. */
  taken: readonly string[];
  pullRequests: readonly PullRequest[];
  migrations: readonly string[];
}

function parts(version: string): [number, number, number] | undefined {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function newestVersion(versions: readonly string[]): string | undefined {
  return versions
    .flatMap((name) => {
      const parsed = parts(name);
      return parsed ? [{ name, parsed }] : [];
    })
    .sort((a, b) => a.parsed[0] - b.parsed[0] || a.parsed[1] - b.parsed[1] || a.parsed[2] - b.parsed[2])
    .at(-1)?.name;
}

/** The text under a `## Title` heading, up to the next `##`, without HTML comments. */
function section(notes: string, title: string): string {
  const after = notes.replace(/<!--[\s\S]*?-->/g, "").split(new RegExp(`^## ${title}\\s*$`, "m"))[1] ?? "";
  return after.split(/^## /m)[0]!.trim();
}

function listedNumbers(notes: string): Set<number> {
  return new Set([...section(notes, "Everything included").matchAll(/^[-*] #(\d+)\b/gm)].map((match) => Number(match[1])));
}

/** Pull requests the commits brought, oldest first. A cherry-picked merge keeps its "Merge pull request" subject. */
export function pullRequestsIn(commits: readonly Commit[]): PullRequest[] {
  const found = new Map<number, string>();
  for (const { subject, body, direct } of commits) {
    const merge = /^Merge pull request #(\d+) from (\S+)/.exec(subject);
    const squash = direct ? /^(.*) \(#(\d+)\)$/.exec(subject) : null;
    if (merge) found.set(Number(merge[1]), body.trim().split("\n")[0] || merge[2]!);
    else if (squash) found.set(Number(squash[2]), squash[1]!);
  }
  return [...found].map(([number, title]) => ({ number, title })).sort((a, b) => a.number - b.number);
}

function versionProblem(version: string, taken: readonly string[]): string | undefined {
  if (!parts(version)) return `"${version}" is not a version like v0.5.0.`;
  const last = newestVersion(taken);
  if (last !== undefined && newestVersion([version, last]) === last) return `${version} must be newer than ${last}, the last release.`;
  return undefined;
}

export function releaseProblems(release: Release): string[] {
  const version = /^release\/(v.+)$/.exec(release.branch)?.[1];
  if (version === undefined) {
    return [`Only a release/vX.Y.Z branch goes into main, not "${release.branch}". Steps: docs/howto/releasing.md`];
  }
  const wrongVersion = versionProblem(version, release.taken);
  if (wrongVersion) return [wrongVersion];
  const file = `${NOTES_DIR}/${version}.md`;
  if (release.notes === undefined) return [`${file} is missing. Run: pnpm release draft ${version}`];

  const problems: string[] = [];
  if (newestVersion(release.written) !== version) {
    problems.push(`${NOTES_DIR} holds a summary for ${newestVersion(release.written)}, which is newer than this release. Remove it.`);
  }
  if (!/^[-*] \S/m.test(section(release.notes, "What changed"))) {
    problems.push(`${file} needs at least one "- " line under "## What changed", in the testers' words.`);
  }
  const listed = listedNumbers(release.notes);
  const refresh = `Run: pnpm release draft ${version}`;
  for (const { number, title } of release.pullRequests) {
    if (!listed.has(number)) problems.push(`${file} does not list #${number} ${title}. ${refresh}`);
  }
  const database = section(release.notes, "Database changes");
  for (const migration of release.migrations) {
    if (!database.includes(migration)) problems.push(`${file} does not name the database change ${migration}. ${refresh}`);
  }
  return problems;
}

/** The summary file. Refreshing keeps everything written above the generated lists. */
export function draftNotes(version: string, release: Pick<Release, "notes" | "pullRequests" | "migrations">): string {
  const written =
    release.notes?.split(LIST_HEADING)[0] ??
    `# ROUTIQ ${version}

## What changed

<!-- What a tester will notice, one "- " line each, in plain words: who it is for, what they can do now, where to find it. -->

`;
  const pullRequests = release.pullRequests.map(({ number, title }) => `- #${number} ${title}`);
  const migrations = release.migrations.map((name) => `- \`${name}\``);
  return `${written}${LIST_HEADING}

${pullRequests.join("\n") || "None."}

## Database changes

${migrations.join("\n") || "None."}
`;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).trimEnd();
}

function gitSucceeds(...args: string[]): boolean {
  try {
    execFileSync("git", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function lines(output: string): string[] {
  return output.split("\n").filter((line) => line !== "");
}

function versionsIn(files: readonly string[]): string[] {
  return files.flatMap((file) => /(v\d+\.\d+\.\d+)\.md$/.exec(file)?.[1] ?? []);
}

function writtenVersions(): string[] {
  return existsSync(NOTES_DIR) ? versionsIn(readdirSync(NOTES_DIR)) : [];
}

function readNotes(version: string): string | undefined {
  const file = join(NOTES_DIR, `${version}.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

function commitsSince(base: string, head: string): Commit[] {
  const direct = new Set(lines(git("log", "--first-parent", "--no-merges", "--format=%H", `${base}..${head}`)));
  return git("log", "--format=%x1e%H%x1f%s%x1f%b", `${base}..${head}`)
    .split("\x1e")
    .slice(1)
    .map((entry) => {
      const [sha = "", subject = "", body = ""] = entry.split("\x1f");
      return { subject, body, direct: direct.has(sha) };
    });
}

/**
 * GitHub is asked too, because git cannot name every pull request: one merged
 * inside another leaves no merge commit, and a squash or rebase leaves an
 * ordinary commit.
 */
function mergedOnGitHub(base: string, head: string): PullRequest[] {
  const inside = new Set(lines(git("rev-list", `${base}..${head}`)));
  let merged: (PullRequest & { headRefOid: string; mergeCommit: { oid: string } | null })[];
  try {
    const args = ["pr", "list", "--state", "merged", "--limit", "1000", "--json", "number,title,headRefOid,mergeCommit"];
    merged = JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })) as typeof merged;
  } catch {
    fail(["GitHub did not give its list of merged pull requests. Check `gh auth status`, then run this again."]);
  }
  return merged
    .filter(({ headRefOid, mergeCommit }) => inside.has(headRefOid) || (mergeCommit !== null && inside.has(mergeCommit.oid)))
    .map(({ number, title }) => ({ number, title }));
}

function mergedSince(base: string, head: string): PullRequest[] {
  const all = [...pullRequestsIn(commitsSince(base, head)), ...mergedOnGitHub(base, head)];
  return [...new Map(all.map((pullRequest) => [pullRequest.number, pullRequest])).values()].sort((a, b) => a.number - b.number);
}

/**
 * Versions already used. A summary is written on its release branch, so one that
 * `develop` holds belongs to an earlier release, even where `main` has no copy.
 */
function takenVersions(): string[] {
  const summaries = [RELEASED, "origin/develop"].flatMap((ref) => versionsIn(lines(git("ls-tree", "--name-only", ref, `${NOTES_DIR}/`))));
  return [...summaries, ...lines(git("tag", "--list", "v*"))];
}

/** What this checkout would release as `version`. */
function gather(version: string | undefined, branch: string, head: string): Release {
  const written = writtenVersions();
  // A fix cherry-picked into an earlier release comes back with develop; it is not new twice.
  const released = new Set(written.filter((other) => other !== version).flatMap((other) => [...listedNumbers(readNotes(other)!)]));
  return {
    branch,
    notes: version === undefined ? undefined : readNotes(version),
    written,
    taken: takenVersions(),
    pullRequests: version === undefined ? [] : mergedSince(RELEASED, head).filter(({ number }) => !released.has(number)),
    migrations: lines(git("diff", "--name-only", "--diff-filter=A", RELEASED, head, "--", `${MIGRATIONS_DIR}/*.sql`)).map((path) =>
      path.slice(MIGRATIONS_DIR.length + 1, -".sql".length),
    ),
  };
}

function fail(problems: readonly string[]): never {
  console.error(problems.join("\n"));
  process.exit(1);
}

function draft(version: string): void {
  const release = gather(version, "", "HEAD");
  const problem = versionProblem(version, release.taken);
  if (problem) fail([problem]);
  mkdirSync(NOTES_DIR, { recursive: true });
  const file = join(NOTES_DIR, `${version}.md`);
  writeFileSync(file, draftNotes(version, release));
  console.log(`${file}: ${release.pullRequests.length} pull requests, ${release.migrations.length} database changes. Now write "## What changed".`);
}

function check(): void {
  const branch = process.env.HEAD_REF || git("branch", "--show-current");
  const version = /^release\/(v.+)$/.exec(branch)?.[1];
  // CI checks out a merge with main, so the branch's own line starts at the PR's head.
  const release = gather(version, branch, process.env.HEAD_SHA || "HEAD");
  const problems = releaseProblems(release);
  if (problems.length > 0) fail(problems);
  console.log(`${version} is ready: ${release.pullRequests.length} pull requests, ${release.migrations.length} database changes.`);
}

function version(): void {
  const newest = newestVersion(writtenVersions());
  if (newest === undefined) fail([`${NOTES_DIR} has no version. Steps: docs/howto/releasing.md`]);
  if (!gitSucceeds("merge-base", "--is-ancestor", "HEAD", RELEASED)) fail(["Only a release on main can be deployed. Steps: docs/howto/releasing.md"]);
  if (gitSucceeds("rev-parse", "--verify", "--quiet", `refs/tags/${newest}`)) {
    const tagged = git("rev-parse", `refs/tags/${newest}^{commit}`);
    if (tagged !== git("rev-parse", "HEAD")) fail([`${newest} is already ${tagged.slice(0, 12)}. This commit needs its own version.`]);
  }
  console.log(newest);
}

/** True when node runs this file directly (resolving symlinks such as macOS /tmp), not when a test imports it. */
function isMain(): boolean {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  process.chdir(git("rev-parse", "--show-toplevel"));
  const [command, argument] = process.argv.slice(2);
  if (command === "draft" && argument !== undefined) draft(argument);
  else if (command === "check") check();
  else if (command === "version") version();
  else {
    console.error("Usage: pnpm release draft vX.Y.Z | check | version");
    process.exit(2);
  }
}
