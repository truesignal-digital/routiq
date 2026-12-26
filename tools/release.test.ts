import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { draftNotes, newestVersion, pullRequestsIn, releaseProblems, type Release } from "./release.js";

const release: Release = {
  branch: "release/v0.5.0",
  notes: `# ROUTIQ v0.5.0

## What changed

- Fuel entries ask for the litres.

## Everything included

- #899 Record litres on fuel

## Database changes

- \`0067_fuel_litres\`
`,
  written: ["v0.4.0", "v0.5.0"],
  taken: ["v0.2.0", "v0.4.0"],
  pullRequests: [{ number: 899, title: "Record litres on fuel" }],
  migrations: ["0067_fuel_litres"],
};

describe("releaseProblems", () => {
  it("accepts a release whose summary covers everything in it", () => {
    expect(releaseProblems(release)).toEqual([]);
  });

  it.each(["develop", "claude/fix", "release/next", "release/v1.2", "release/v0.5.0-rc1"])("refuses %s as a release branch", (branch) => {
    expect(releaseProblems({ ...release, branch })).toHaveLength(1);
  });

  it.each(["v0.4.0", "v0.3.9"])("refuses %s, which is not newer than the last release", (version) => {
    expect(releaseProblems({ ...release, branch: `release/${version}` })).toEqual([`${version} must be newer than v0.4.0, the last release.`]);
  });

  it("compares versions as numbers, not as text", () => {
    expect(newestVersion(["v0.9.0", "v0.10.0", "v0.2.11"])).toBe("v0.10.0");
    expect(releaseProblems({ ...release, taken: ["v0.10.0"] })).toHaveLength(1);
  });

  it("asks for the summary file when it is missing", () => {
    expect(releaseProblems({ ...release, notes: undefined })).toEqual(["docs/releases/v0.5.0.md is missing. Run: pnpm release draft v0.5.0"]);
  });

  it("refuses a summary for a later version, which the deploy would pick instead", () => {
    expect(releaseProblems({ ...release, written: [...release.written, "v0.6.0"] })[0]).toContain("v0.6.0");
  });

  it("refuses a fresh draft until someone writes what changed", () => {
    const problems = releaseProblems({ ...release, notes: draftNotes("v0.5.0", { ...release, notes: undefined }) });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("What changed");
  });

  it("names each pull request and database change the summary leaves out", () => {
    const problems = releaseProblems({
      ...release,
      pullRequests: [...release.pullRequests, { number: 89, title: "Transfer orders" }],
      migrations: [...release.migrations, "0065_transfer_orders"],
    });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("#89 Transfer orders");
    expect(problems[1]).toContain("0065_transfer_orders");
  });

  it.each([
    ["in the summary text", "the litres.", "the litres (#880)."],
    ["in another one's title", "litres on fuel", "litres on fuel (#880)"],
  ])("does not count a pull request mentioned only %s", (_, from, to) => {
    const notes = release.notes!.replace(from, to);
    expect(releaseProblems({ ...release, notes, pullRequests: [{ number: 880, title: "Simpler pages" }] })).toHaveLength(1);
  });
});

describe("pullRequestsIn", () => {
  const commit = { body: "", direct: false };

  it("reads merges, cherry-picked merges and squash merges, once each and in order", () => {
    expect(
      pullRequestsIn([
        { ...commit, subject: "Merge pull request #12 from o/b", body: "Second change\n\nMore" },
        { ...commit, subject: "Merge pull request #12 from o/b", body: "Second change", direct: true },
        { ...commit, subject: "First change (#9)", direct: true },
        { ...commit, subject: "Merge pull request #30 from o/no-title" },
      ]),
    ).toEqual([
      { number: 9, title: "First change" },
      { number: 12, title: "Second change" },
      { number: 30, title: "o/no-title" },
    ]);
  });

  it("does not take the issue number of a commit inside a merged branch for a pull request", () => {
    expect(pullRequestsIn([{ ...commit, subject: "Fix the lock (#766)" }])).toEqual([]);
  });
});

describe("draftNotes", () => {
  it("keeps what a person wrote and replaces only the lists", () => {
    const refreshed = draftNotes("v0.5.0", { notes: release.notes, pullRequests: [{ number: 935, title: "Open a vehicle by plate" }], migrations: [] });
    expect(refreshed).toContain("- Fuel entries ask for the litres.");
    expect(refreshed).toContain("- #935 Open a vehicle by plate");
    expect(refreshed).not.toContain("#899");
    expect(refreshed).toMatch(/## Database changes\n\nNone\.\n$/);
  });
});

describe("the release command in a repository", () => {
  const tool = fileURLToPath(new URL("release.ts", import.meta.url));
  let repo: string;
  let bin: string;

  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !name.startsWith("HEAD_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const commit = (...messages: string[]) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", ...messages.flatMap((message) => ["-m", message]));
  };
  const mergePullRequest = (number: number, title: string, path: string) => {
    git("switch", "-q", "-c", `feature-${number}`);
    write(path, title);
    commit(`${title} (#1)`);
    git("switch", "-q", "develop");
    git("merge", "-q", "--no-ff", `feature-${number}`, "-m", `Merge pull request #${number} from o/feature-${number}`, "-m", title);
  };
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ["--no-warnings", tool, ...args], { cwd: repo, env: { ...env, PATH: `${bin}${delimiter}${process.env.PATH}`, ...extra }, encoding: "utf8" });
    return { status, output: `${stdout}${stderr}`.trim() };
  };
  /** Stands in for GitHub's list of merged pull requests. */
  const gitHubAnswers = (merged: { number: number; title: string; headRefOid: string; mergeCommit: { oid: string } | null }[]) => {
    writeFileSync(join(bin, "gh"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(merged)}\nJSON\n`);
    chmodSync(join(bin, "gh"), 0o755);
  };
  const writeSummary = (version: string) => {
    const file = `docs/releases/${version}.md`;
    write(file, readFileSync(join(repo, file), "utf8").replace(/<!--[\s\S]*?-->/, "- Something a tester sees."));
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "release-"));
    bin = mkdtempSync(join(tmpdir(), "release-bin-"));
    gitHubAnswers([]);
    git("init", "-q", "-b", "main");
    write("apps/api/drizzle/0001_first.sql", "select 1;");
    write("docs/releases/v0.4.0.md", "# v0.4.0\n\n## Everything included\n\n- #5 Old change\n");
    commit("Start");
    git("update-ref", "refs/remotes/origin/main", "main");
    git("switch", "-q", "-c", "develop");
    mergePullRequest(11, "Add litres", "apps/api/drizzle/0002_litres.sql");
    mergePullRequest(12, "Simpler pages", "apps/web/page.txt");
    commit("Quick fix (#13)");
    git("update-ref", "refs/remotes/origin/develop", "develop");
  });
  afterEach(() => [repo, bin].forEach((folder) => rmSync(folder, { recursive: true, force: true })));

  it("drafts, checks, releases and names the version the deploy serves", () => {
    git("switch", "-q", "-c", "release/v0.5.0");
    expect(run(["check"])).toMatchObject({ status: 1, output: expect.stringContaining("v0.5.0.md is missing") });

    expect(run(["draft", "v0.5.0"]).status).toBe(0);
    const notes = readFileSync(join(repo, "docs/releases/v0.5.0.md"), "utf8");
    expect(notes).toContain("## Everything included\n\n- #11 Add litres\n- #12 Simpler pages\n- #13 Quick fix\n\n");
    expect(notes).toContain("## Database changes\n\n- `0002_litres`\n");
    expect(run(["check"]).status).toBe(1);

    writeSummary("v0.5.0");
    commit("Write the v0.5.0 summary");
    expect(run(["check"])).toEqual({ status: 0, output: "v0.5.0 is ready: 3 pull requests, 1 database changes." });
    expect(run(["version"])).toMatchObject({ status: 1, output: expect.stringContaining("Only a release on main") });

    // GitHub checks out a merge with main, whose own line is main's.
    const head = git("rev-parse", "HEAD");
    git("switch", "-q", "--detach", "origin/main");
    git("merge", "-q", "--no-ff", head, "-m", "Merge head into main");
    expect(run(["check"], { HEAD_REF: "release/v0.5.0", HEAD_SHA: head })).toEqual({
      status: 0,
      output: "v0.5.0 is ready: 3 pull requests, 1 database changes.",
    });
    expect(run(["check"], { HEAD_REF: "develop", HEAD_SHA: head }).status).toBe(1);

    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(run(["version"])).toEqual({ status: 0, output: "v0.5.0" });
    git("tag", "v0.5.0");
    expect(run(["version"])).toEqual({ status: 0, output: "v0.5.0" });

    commit("A change with no version of its own");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(run(["version"])).toMatchObject({ status: 1, output: expect.stringContaining("needs its own version") });
  });

  it("does not announce a fix again when it already went out in an earlier release", () => {
    write("docs/releases/v0.4.1.md", "# v0.4.1\n\n## Everything included\n\n- #11 Add litres\n");
    commit("Bring back the v0.4.1 summary");
    expect(run(["draft", "v0.5.0"]).status).toBe(0);
    const notes = readFileSync(join(repo, "docs/releases/v0.5.0.md"), "utf8");
    expect(notes).toContain("#12");
    expect(notes).not.toContain("#11");
  });

  it("lists what only GitHub can name: one merged inside another, and a squash that comes with a second merge of develop", () => {
    git("switch", "-q", "-c", "release/v0.5.0");
    git("switch", "-q", "develop");
    commit("Fix the fuel total (#14)");
    const squashed = git("rev-parse", "HEAD");
    git("switch", "-q", "release/v0.5.0");
    commit("Start the summary");
    git("merge", "-q", "--no-ff", "develop", "-m", "Merge develop");
    const elsewhere = "0".repeat(40);
    gitHubAnswers([
      { number: 14, title: "Fix the fuel total", headRefOid: elsewhere, mergeCommit: { oid: squashed } },
      { number: 10, title: "Print the codes", headRefOid: git("rev-parse", "feature-12"), mergeCommit: null },
      { number: 9, title: "Not in this release", headRefOid: elsewhere, mergeCommit: { oid: elsewhere } },
      { number: 5, title: "Old change", headRefOid: git("rev-parse", "origin/main"), mergeCommit: { oid: git("rev-parse", "origin/main") } },
    ]);
    expect(run(["draft", "v0.5.0"]).status).toBe(0);
    const notes = readFileSync(join(repo, "docs/releases/v0.5.0.md"), "utf8");
    expect(notes).toContain(
      "## Everything included\n\n- #10 Print the codes\n- #11 Add litres\n- #12 Simpler pages\n- #13 Quick fix\n- #14 Fix the fuel total\n\n",
    );
  });

  it.each([
    ["a summary on main", "origin/main"],
    ["a summary on develop", "origin/develop"],
    ["a tag", undefined],
  ])("does not give a number out again when only %s has it", (_, ref) => {
    if (ref === undefined) git("tag", "v0.7.0");
    else {
      git("switch", "-q", "--detach", ref);
      write("docs/releases/v0.7.0.md", "# v0.7.0\n");
      commit("Release v0.7.0");
      git("update-ref", `refs/remotes/${ref}`, "HEAD");
      git("switch", "-q", "develop");
    }
    expect(run(["draft", "v0.7.0"])).toEqual({ status: 1, output: "v0.7.0 must be newer than v0.7.0, the last release." });
    expect(run(["draft", "v0.8.0"]).status).toBe(0);
  });

  it("stops when GitHub's list cannot be read, instead of releasing with a shorter one", () => {
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
    expect(run(["draft", "v0.5.0"])).toMatchObject({ status: 1, output: expect.stringContaining("gh auth status") });
    expect(run(["check"], { HEAD_REF: "develop" })).toMatchObject({ status: 1, output: expect.stringContaining("Only a release/vX.Y.Z branch") });
  });

  it("explains itself when called without a command", () => {
    expect(run([])).toMatchObject({ status: 2, output: expect.stringContaining("Usage") });
  });
});
