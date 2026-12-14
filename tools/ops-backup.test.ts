import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

// Nightly (untagged) backups get a passed drill unless `drilled` is false:
// only those count toward retention.
function backupsFor(names: string[], drilled = true): string {
  root = mkdtempSync(join(tmpdir(), "routiq-prune-"));
  for (const name of names) {
    mkdirSync(join(root, project, name), { recursive: true });
    if (drilled && /^\d{8}T\d{6}Z$/.test(name)) writeFileSync(join(root, project, name, "DRILL"), `ok 2026-12-14T01:05:00Z ${name}\n`);
  }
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

describe("routiq-backup status", () => {
  const now = new Date();
  const stamp = (d: Date) => `${d.toISOString().slice(0, 19).replaceAll("-", "").replaceAll(":", "")}Z`;
  const status = () => {
    try {
      execFileSync(tool, ["status", "-p", project, "-d", root], { stdio: "pipe" });
      return 0;
    } catch (error) {
      return (error as { status: number }).status;
    }
  };

  it("passes on a recent nightly backup that passed its drill", () => {
    const name = stamp(new Date(now.getTime() - 3_600_000));
    backupsFor([name], false);
    writeFileSync(join(root, project, name, "DRILL"), `ok now ${name}\n`);
    expect(status()).toBe(0);
  });

  it("fails when only a pre-deploy backup is recent", () => {
    const old = stamp(new Date(now.getTime() - 40 * 86_400_000));
    backupsFor([old, `${stamp(now)}-pre-deploy`], false);
    writeFileSync(join(root, project, old, "DRILL"), `ok then ${old}\n`);
    expect(status()).not.toBe(0);
  });

  it("fails when the newest nightly backup failed or skipped its drill", () => {
    const name = stamp(new Date(now.getTime() - 3_600_000));
    backupsFor([name], false);
    expect(status()).not.toBe(0);
    writeFileSync(join(root, project, name, "DRILL"), `FAILED now ${name}\n`);
    expect(status()).not.toBe(0);
  });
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

  it("never lets a backup that failed its drill take a retention slot", () => {
    // Seven bad nights in a row after a good week: the good dailies stay, the
    // failed ones go, except the newest, which is kept as evidence.
    const days = Array.from({ length: 14 }, (_, i) => nightly(new Date(Date.UTC(2026, 11, 14) - i * 86_400_000)));
    backupsFor(days);
    const bad = days.slice(0, 7);
    for (const name of bad) writeFileSync(join(root, project, name, "DRILL"), `FAILED 2026-12-14T01:05:00Z ${name}\n`);
    for (const name of days.slice(7)) writeFileSync(join(root, project, name, "DRILL"), `ok 2026-12-14T01:05:00Z ${name}\n`);

    const kept = prune();

    expect(kept).toEqual([...days.slice(7), days[0], "objects"].sort());
  });

  it("never lets an undrilled nightly backup take a retention slot", () => {
    // A drill that died before writing its verdict leaves no DRILL file: such
    // a backup is not proven and must not push proven ones out.
    const days = Array.from({ length: 14 }, (_, i) => nightly(new Date(Date.UTC(2026, 11, 14) - i * 86_400_000)));
    backupsFor(days);
    for (const name of days.slice(1, 7)) rmSync(join(root, project, name, "DRILL"));

    const kept = prune();

    // The 7 daily slots go to proven nights only: Dec 14, then Dec 7 back to
    // Dec 2. Dec 1 shares its ISO week with Dec 6, so it goes.
    expect(kept).toEqual([days[0], ...days.slice(7, 13), "objects"].sort());
  });

  it("never touches the object mirror or unrelated files", () => {
    backupsFor(["20261201T010000Z", "notes"]);
    expect(prune()).toEqual(["20261201T010000Z", "notes", "objects"]);
  });
});
