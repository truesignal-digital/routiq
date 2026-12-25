import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "./slot.js";
import { checkXlsx, type XlsxExpect } from "./xlsx.js";

type Cell = { value?: unknown; type?: unknown } | null;
type Sheet = { sheet: string; data: Cell[][] };
type Build = (words: unknown, head: Record<string, string>, entries: unknown[], totals: { expenseMinor: bigint; revenueMinor: bigint }) => Sheet[];
type Write = (sheets: Sheet[]) => { toBuffer: () => Promise<Buffer> };
type Recalculate = (file: Uint8Array) => Uint8Array;
type Words = { sheets: { entries: string; books: string; check: string } };

const builderDir = path.join(REPO_ROOT, "apps/api/src/reads/entries-export");
const dir = mkdtempSync(path.join(tmpdir(), "xlsx-check-"));
let build: Build;
let write: Write;
let recalculateOnOpen: Recalculate;
let words: (lang: "en" | "fr", presets: string[]) => Words;

const entry = (n: number, direction: "EXPENSE" | "REVENUE", status: "POSTED" | "SUBMITTED", amountMinor: bigint) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  entryNumber: `DLA-2026-0000${n}`,
  direction,
  status,
  amountMinor,
  currency: "XAF",
  economicDate: "2026-12-0" + n,
  postingPeriodCode: status === "POSTED" ? "2026-12" : null,
  categoryLabel: "Fuel",
  description: null,
  vehicles: [{ assetCode: "TR001", registrationNumber: "LT 482 KA" }],
  trip: null,
  reversesEntryId: null,
  reversalReasonCode: null,
  reversalReasonText: null,
  recordedBy: "Nadège",
  approvedBy: null,
  cancelledBy: null,
  cancels: null,
});
const ENTRIES = [entry(1, "EXPENSE", "POSTED", 30_000n), entry(2, "REVENUE", "POSTED", 100_000n), entry(3, "EXPENSE", "SUBMITTED", 150_000n)];
const head = { company: "Transports Ngwa", list: "Entries", period: "December 2026", branch: "Douala", filters: "", exportedOn: "2026-12-14", currency: "XAF" };
const totals = { expenseMinor: 30_000n, revenueMinor: 100_000n };

const PRESETS = ["TRUCKING"];

/** Writes the builder's workbook for ENTRIES, after `breakIt` changes it, and checks the file. */
const AS_BUILT: XlsxExpect = { lang: "en", presets: PRESETS, entriesRows: 3, booksRows: 3, expense: 30_000, revenue: 100_000 };

async function checked(name: string, breakIt: (sheets: Sheet[]) => void = () => {}, want: XlsxExpect = AS_BUILT) {
  const sheets = build(words("en", PRESETS), head, ENTRIES, totals);
  breakIt(sheets);
  const file = path.join(dir, `${name}.xlsx`);
  writeFileSync(file, recalculateOnOpen(await write(sheets).toBuffer()));
  return (await checkXlsx(file, want)).report.failures;
}

const sheet = (sheets: Sheet[], index: number): Sheet => {
  const found = sheets[index];
  if (found === undefined) throw new Error(`no sheet ${index}`);
  return found;
};

beforeAll(async () => {
  ({ buildWorkbook: build } = (await import(pathToFileURL(path.join(builderDir, "workbook.ts")).href)) as { buildWorkbook: Build });
  ({ exportWords: words } = (await import(pathToFileURL(path.join(builderDir, "words.ts")).href)) as { exportWords: typeof words });
  ({ recalculateOnOpen } = (await import(pathToFileURL(path.join(builderDir, "route.ts")).href)) as { recalculateOnOpen: Recalculate });
  const fromApi = createRequire(path.join(REPO_ROOT, "apps/api/package.json"));
  ({ default: write } = (await import(pathToFileURL(fromApi.resolve("write-excel-file/node").replace(/index\.cjs$/, "index.js")).href)) as { default: Write });
});

describe("xlsx-check.py on a workbook the export's builder wrote", () => {
  it("passes the file as the export writes it", async () => {
    expect(await checked("as-built")).toEqual([]);
  });

  it("fails a blank amount", async () => {
    const failures = await checked("blank-amount", (sheets) => {
      const row = sheet(sheets, 0).data[1];
      if (row !== undefined) row[8] = null;
    });
    expect(failures).toContain("Entries!I2 (amount) is blank");
  });

  it("fails a Check formula that is not the one the builder writes", async () => {
    const failures = await checked("c11-is-b11", (sheets) => {
      const row = sheet(sheets, 2).data[10];
      if (row !== undefined) row[2] = { value: "B11", type: "Formula" };
    });
    expect(failures.some((f) => f.startsWith("Check C11 formula is 'B11', expected 'SUMIFS("))).toBe(true);
  });

  it("fails a builder whose Entries sums read the amount column instead of the in-totals one", async () => {
    const failures = await checked("sums-amount", (sheets) => {
      for (const n of [10, 11]) {
        const cell = sheet(sheets, 2).data[n]?.[2];
        if (cell !== undefined && cell !== null && typeof cell.value === "string") cell.value = cell.value.replaceAll("$K:$K", "$I:$I");
      }
    });
    const c11 = failures.find((f) => f.startsWith("Check C11 formula is"));
    expect(c11).toMatch(/^Check C11 formula is 'SUMIFS\(\\'Entries\\'!\$I:\$I,.*', expected 'SUMIFS\(\\'Entries\\'!\$K:\$K,/);
    expect(failures.some((f) => f.startsWith("Check C12 formula is"))).toBe(true);
  });

  it("fails a file with no data rows unless the caller expects an empty list", async () => {
    const empty = (sheets: Sheet[]) => {
      for (const i of [0, 1]) sheet(sheets, i).data.splice(1);
    };
    const failures = await checked("no-rows", empty, { lang: "en", presets: PRESETS, expense: 30_000, revenue: 100_000 });
    expect(failures).toContain("Entries has no data rows and the caller did not expect an empty list");
    expect(failures).toContain("Books has no data rows and the caller did not expect an empty list");
    const expected = await checked("no-rows-expected", (sheets) => {
      empty(sheets);
      for (const row of [10, 11, 12]) {
        const cells = sheet(sheets, 2).data[row];
        if (cells !== undefined) cells[1] = { ...cells[1], value: 0 };
      }
    }, { lang: "en", presets: PRESETS, entriesRows: 0, booksRows: 0, expense: 0, revenue: 0 });
    expect(expected).toEqual([]);
  });

  it("fails an amount one franc off its Books row", async () => {
    const failures = await checked("amount-plus-one", (sheets) => {
      const row = sheet(sheets, 0).data[1];
      if (row !== undefined) row[8] = { ...row[8], value: 30_001 };
    });
    expect(failures).toContain("Entries!I2 is 30001, the Books row for DLA-2026-00001 says 30000");
  });

  it("fails French sheet names over English header rows", async () => {
    const failures = await checked("wrong-language", (sheets) => {
      const fr = words("fr", PRESETS).sheets;
      [fr.entries, fr.books, fr.check].forEach((name, i) => (sheet(sheets, i).sheet = name));
    }, { ...AS_BUILT, lang: "fr" });
    expect(failures.some((f) => f.startsWith("sheets are"))).toBe(false);
    expect(failures.some((f) => f.startsWith("Écritures row 1 header is ['Date', 'No.', 'Truck'"))).toBe(true);
    expect(failures.some((f) => f.startsWith("Grand livre row 1 header is"))).toBe(true);
  });
});
