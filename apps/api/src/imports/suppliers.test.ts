import { registerSupplierCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { rowsBehind } from "./check.js";
import type { EvaluatedRowInput } from "./evaluate.js";
import { runSample, type SampleSetup } from "./samples/run.js";
import { supplierKind, tidyPhone, type SupplierRefs } from "./suppliers.js";

const run = (name: string, { existing = [], ...setup }: SampleSetup & { existing?: SupplierRefs["existing"] } = {}) =>
  runSample(supplierKind, { existing }, name, setup);

const FILE = "04-fournisseurs-texte-unicode.csv";
const split = { "phone-in-name": "SPLIT" };
/** What the person chooses for the activities ROUTIQ has no word for. */
const kinds: Record<number, string> = { 4: "PARTS_SELLER", 8: "OTHER", 11: "GARAGE", 13: "OTHER" };
const chosen = (row: EvaluatedRowInput) => (kinds[row.line] === undefined ? {} : { corrections: { supplierKind: kinds[row.line] ?? null } });

describe("a supplier list", () => {
  it("counts 15 rows as 12 suppliers and 3 repeats, one of them with another phone", () => {
    const { counts, rows, line } = run(FILE, { answers: split, change: chosen });
    expect(counts).toEqual({ total: 15, ready: 12, toFix: 1, existing: 0, leftOut: 2, saved: 0 });
    expect(rows.filter((row) => row.reason === "REPEAT").map((row) => [row.line, row.repeats?.line])).toEqual([[14, 3], [15, 2]]);
    expect(line(16)?.issues).toEqual([{ code: "REPEAT_DIFFERS", other: { sheet: 0, line: 2 } }]);
  });

  it("asks before it takes the phone out of the name", () => {
    const open = run(FILE).questions.find((question) => question.code === "phone-in-name");
    expect(open).toMatchObject({ rows: 14, options: [{ code: "SPLIT" }, { code: "KEEP" }] });
    expect(open).not.toHaveProperty("answer");

    const taken = run(FILE, { answers: split });
    expect(taken.line(3)?.values).toMatchObject({ displayName: "Station Étoile Filante", phone: "600 00 01 02" });
    expect(taken.line(5)?.values).toMatchObject({ displayName: "Pièces Hérisson, SARL", phone: "600 00 01 04 / 600 00 01 05" });
    expect(taken.line(6)?.values).not.toHaveProperty("phone");

    const kept = run(FILE, { answers: { "phone-in-name": "KEEP" } });
    expect(kept.line(4)?.values).toEqual({ displayName: "Pneus Tortue & Fils - 600000103" });
    expect(kept.questions.find((question) => question.code === "phone-in-name")).toMatchObject({ rows: 14, answer: "KEEP" });
  });

  it("asks about an activity it does not know, and about an empty one", () => {
    const { line } = run(FILE, { answers: split });
    expect(line(8)?.issues).toEqual([{ field: "supplierKind", code: "UNKNOWN_CHOICE" }]);
    expect(line(13)?.issues).toEqual([{ field: "supplierKind", code: "REQUIRED" }]);
  });

  it("knows a supplier that is already in ROUTIQ by its name, and a name someone else has", () => {
    const { line } = run(FILE, {
      answers: split,
      existing: [{ id: "a", name: "Atelier libellule", supplierKind: "GARAGE", phone: null }, { id: "b", name: "Garage du Perroquet", supplierKind: null, phone: null }],
    });
    expect(line(6)).toMatchObject({ state: "EXISTING", existingId: "a" });
    expect(line(2)?.issues).toEqual([{ field: "displayName", code: "TAKEN" }]);
  });

  it("says what the supplier already in ROUTIQ has instead", () => {
    const known = (phone: string | null) => run(FILE, { answers: split, existing: [{ id: "a", name: "Station Étoile Filante", supplierKind: "OTHER", phone }] }).line(3);
    expect(known("+237 600 00 01 02")?.notes).toEqual([{ code: "RECORD_SAYS", field: "supplierKind", value: "OTHER" }]);
    expect(known(null)?.notes).toContainEqual({ code: "RECORD_SAYS", field: "phone" });
    expect(known("600 00 99 99")?.notes).toContainEqual({ code: "RECORD_SAYS", field: "phone", value: "600 00 99 99" });
  });

  it("names the town that sets a repeat apart, since towns are not brought over", () => {
    const result = run(FILE, { answers: split, change: chosen });
    expect(result.line(14)).toMatchObject({ reason: "REPEAT", notes: [{ code: "COLUMN_DIFFERS", heading: "Ville", value: "Douala" }] });
    expect(result.line(15)?.notes).toEqual([]);
    expect(rowsBehind(result)).toMatchObject([{ why: "TO_FIX", rows: 1 }, { why: "REPEAT_OTHER", lines: [{ line: 14 }] }, { why: "REPEAT", lines: [{ line: 15 }] }]);
  });

  it("keeps two rows that disagree to fix after the first of them was saved", () => {
    const { line } = run(FILE, {
      answers: split,
      change: (row) => ({ ...chosen(row), ...(row.line === 2 ? { saved: true, recordId: "a" } : {}) }),
      existing: [{ id: "a", name: "Garage du Perroquet", supplierKind: "GARAGE", phone: "600 00 01 01" }],
    });
    expect(line(2)).toMatchObject({ state: "SAVED", notes: [] });
    expect(line(16)).toMatchObject({ state: "TO_FIX", issues: [{ code: "REPEAT_DIFFERS", other: { line: 2 } }] });
  });

  it("reads the phone from its own column when there is one", () => {
    const { questions, rows, sheets } = run("08-tout-ensemble.xlsx");
    const own = sheets.find((sheet) => sheet.name === "Fournisseurs");
    expect(own?.columns.map((column) => column.field)).toEqual(["displayName", "supplierKind", "phone"]);
    expect(rows.filter((row) => row.sheet === own?.position && row.reason === undefined)).toHaveLength(8);
    expect(questions.map((question) => question.code)).not.toContain("phone-in-name");
  });

  it("never takes the drivers of the same workbook for suppliers", () => {
    const { counts, sheets } = run("08-tout-ensemble.xlsx");
    expect(sheets.filter((sheet) => sheet.included).map((sheet) => sheet.name)).toEqual(["Fournisseurs"]);
    expect(counts.total).toBe(8);
  });

  it("plans what register-supplier takes", () => {
    const { rows, context } = run(FILE, { answers: split, change: chosen });
    const ready = rows.filter((row) => row.state === "READY");
    for (const row of ready) {
      const [command, ...others] = supplierKind.plan(row.values, "f47ac10b-58cc-4372-a567-0e02b2c3d479", context);
      expect(others).toEqual([]);
      expect(registerSupplierCommand.shape.payload.safeParse(command?.payload).success).toBe(true);
    }
  });
});

describe("tidyPhone", () => {
  it.each([
    ["+237 600 00 01 02", "600 00 01 02"],
    ["00237600000102", "600 00 01 02"],
    ["600-00-01-07", "600 00 01 07"],
    ["600.00.01.09", "600 00 01 09"],
    ["233 00 01 02 / 600000102", "233 00 01 02 / 600 00 01 02"],
    ["+33 1 23 45 67 89", "+33 1 23 45 67 89"],
    ["poste 12", "poste 12"],
  ])("%s", (typed, expected) => {
    expect(tidyPhone(typed)).toBe(expected);
  });
});
