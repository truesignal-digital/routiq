import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The retention policy of ops/backup/routiq-backup. Docker is not needed:
// prune only reads backup directory names. The restore itself is proven by
// ops/backup/restore-test.sh in .github/workflows/backup-restore.yml.
const tool = fileURLToPath(new URL("../ops/backup/routiq-backup", import.meta.url));
const project = "routiq-prod";
let root = "";

function backupsFor(names: string[]): string {
  root = mkdtempSync(join(tmpdir(), "routiq-prune-"));
  for (const name of names) mkdirSync(join(root, project, name), { recursive: true });
  mkdirSync(join(root, project, "objects"), { recursive: true });
  return root;
}

function prune(args: string[] = []): string[] {
  execFileSync(tool, ["prune", "-p", project, "-d", root, ...args], { stdio: "pipe" });
  return readdirSync(join(root, project)).sort();
}

function nightly(day: Date): string {
  return `${day.toISOString().slice(0, 10).replaceAll("-", "")}T010000Z`;
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("routiq-backup prune", () => {
  it("keeps 7 dailies, 4 weeklies, 6 monthlies and 5 pre-deploy backups", () => {
    const days: string[] = [];
    for (let i = 0; i < 200; i += 1) {
      days.push(nightly(new Date(Date.UTC(2026, 11, 14) - i * 86_400_000)));
    }
    const tagged = Array.from({ length: 8 }, (_, i) => `202612${String(i + 1).padStart(2, "0")}T120000Z-pre-deploy`);
    backupsFor([...days, ...tagged]);

    const kept = prune();

    // Dailies: Dec 8-14. Weeklies (ISO weeks, Sunday is the newest of a week):
    // Dec 14 (Mon, its own week), Dec 13, Dec 6, Nov 29. Monthlies: the last
    // night of each month back to July, and December's newest (Dec 14).
    expect(kept).toEqual(
      [
        "20260731T010000Z",
        "20260831T010000Z",
        "20260930T010000Z",
        "20261031T010000Z",
        "20261129T010000Z",
        "20261130T010000Z",
        "20261204T120000Z-pre-deploy",
        "20261205T120000Z-pre-deploy",
        "20261206T010000Z",
        "20261206T120000Z-pre-deploy",
        "20261207T120000Z-pre-deploy",
        "20261208T010000Z",
        "20261208T120000Z-pre-deploy",
        "20261209T010000Z",
        "20261210T010000Z",
        "20261211T010000Z",
        "20261212T010000Z",
        "20261213T010000Z",
        "20261214T010000Z",
        "objects",
      ].sort(),
    );
  });

  it("deletes nothing on a dry run", () => {
    const names = Array.from({ length: 30 }, (_, i) => nightly(new Date(Date.UTC(2026, 10, 1) + i * 86_400_000)));
    backupsFor(names);
    const out = execFileSync(tool, ["prune", "-p", project, "-d", root, "--dry-run"], { encoding: "utf8" });
    expect(out).toContain("would delete");
    expect(readdirSync(join(root, project))).toHaveLength(31);
  });

  it("always keeps the newest backup, even a tagged one beyond the tagged limit", () => {
    backupsFor(["20261214T120000Z-pre-deploy"]);
    expect(prune(["--keep-tagged", "0"])).toEqual(["20261214T120000Z-pre-deploy", "objects"]);
  });

  it("never touches the object mirror or unrelated files", () => {
    backupsFor(["20261201T010000Z", "notes"]);
    expect(prune()).toEqual(["20261201T010000Z", "notes", "objects"]);
  });
});
