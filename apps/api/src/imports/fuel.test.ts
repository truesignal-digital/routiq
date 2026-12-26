import { recordExpenseCommand, recordMeterReadingCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { plateIdentity, type FleetVehicle } from "./company.js";
import type { EvaluatedRowInput } from "./evaluate.js";
import { expenseKind, type RecordedEntry } from "./expenses.js";
import { fuelKind, type FuelRefs } from "./fuel.js";
import expected from "./samples/expected.json" with { type: "json" };
import { runSample, type SampleSetup } from "./samples/run.js";

const WORKBOOK = "08-tout-ensemble.xlsx";
const sample = expected[WORKBOOK].sheets.Carburant;
const vehicle = (plate: string): FleetVehicle => ({ id: `id-${plateIdentity(plate)}`, assetCode: `V-${plateIdentity(plate)}`, plate, gone: false });
const choice = (code: string, labelFr: string, labelEn = labelFr) => ({ code, labelFr, labelEn });
const REFS: FuelRefs = {
  branches: [choice("DLA", "Douala"), choice("YDE", "Yaoundé")],
  onlyBranch: undefined,
  fleet: ["LT 123 AB", "LT 204 CD", "LT 318 EF", "CE 411 GH", "CE 507 JK", "OU 612 LM", "LT 733 NP", "LT 845 QR", "CE 919 ST", "NW 128 UV", "LT 347 YZ", "LT 236 WX"].map(vehicle),
  suppliers: new Map(),
  closedMonths: new Set(),
  entries: [],
  english: false,
  categories: [choice("FUEL", "Carburant", "Fuel"), choice("REPAIRS", "Réparations", "Repairs")],
  incomeCategories: [],
  readings: new Map(),
  tanks: new Map(),
};
const ASSET_ID = "7d1f3a56-3a53-4f0b-a1f6-0ad0f3b3a111";
const ANSWERS = { branchCode: "DLA", paymentMethod: "CASH", "unknown-vehicles": "WITHOUT_VEHICLE" };

function run({ refs = {}, answers = ANSWERS, ...setup }: Omit<SampleSetup, "answers"> & { refs?: Partial<FuelRefs>; answers?: Record<string, string> } = {}) {
  const all = { ...REFS, ...refs };
  const result = runSample(fuelKind, all, WORKBOOK, { sheets: ["Carburant"], answers, ...setup });
  const plan = (line: number) => {
    const row = result.rows.find((one) => one.line === line);
    return fuelKind.plan(row?.values ?? {}, "7d1f3a56-3a53-4f0b-a1f6-0ad0f3b3a111", { refs: all, matched: new Set(), answers, today: "2026-12-25", timezone: "Africa/Douala" });
  };
  return { ...result, plan, total: (field: string) => result.totals.find((one) => one.field === field) };
}

/** The fields of the sample's sheet, in the order of its columns. */
const COLUMNS = ["economicDate", "vehicle", "litres", "amountMinor", "odometer", "supplier"];
const correct = (at: number, corrections: Record<string, string>) => (row: EvaluatedRowInput): Partial<EvaluatedRowInput> => (row.line === at ? { corrections } : {});

describe("the fills of a workbook", () => {
  it("matches every column of the sheet", () => {
    expect(run().sheets.find((sheet) => sheet.name === "Carburant")?.columns.map((column) => column.field)).toEqual(COLUMNS);
  });

  it("comes to the file's litres and francs", () => {
    const { counts, total } = run();
    expect(counts).toMatchObject({ total: sample.rows, ready: sample.rows, toFix: 0 });
    expect(total("litres")).toMatchObject({ ready: 6900, unknown: { rows: 0 } });
    expect(total("amountMinor")).toMatchObject({ ready: 5_865_000 });
  });

  it("asks only what a list of fills does not say", () => {
    expect(run({ answers: {} }).questions.filter((question) => question.answer === undefined).map(({ code }) => code)).toEqual(expect.arrayContaining(["branchCode", "paymentMethod"]));
  });

  it("plans the expense with its litres, then the odometer", () => {
    const [expense, reading, ...rest] = run().plan(2);
    expect(rest).toEqual([]);
    expect(expense).toMatchObject({ name: "record-expense", version: 3, payload: { categoryCode: "FUEL", litres: expect.any(Number) as number } });
    const postings = (expense?.payload.postings as object[]).map((posting) => ({ ...posting, assetId: ASSET_ID }));
    expect(recordExpenseCommand.shape.payload.safeParse({ ...expense?.payload, postings }).error).toBeUndefined();
    expect(reading?.name).toBe("record-meter-reading");
    expect(recordMeterReadingCommand.shape.payload.safeParse({ ...reading?.payload, assetId: ASSET_ID }).error).toBeUndefined();
  });

  it("stops every fill when the company has no fuel category", () => {
    expect(run({ refs: { categories: [] } }).rows.find((row) => row.line === 2)?.issues).toEqual([{ code: "NO_FUEL_CATEGORY" }]);
  });
});

describe("a list of expenses beside the fills", () => {
  it("starts with the fills alone", () => {
    const { sheets } = runSample(fuelKind, REFS, WORKBOOK);
    expect(sheets.filter((sheet) => sheet.included).map(({ name }) => name)).toEqual(["Carburant"]);
  });

  it("asks before it saves rows without litres as fuel", () => {
    const { questions, rows } = runSample(fuelKind, REFS, WORKBOOK, { sheets: ["Dépenses"], answers: { ...ANSWERS, "no-litres": "LEAVE_OUT" } });
    expect(questions.find(({ code }) => code === "no-litres")).toMatchObject({ rows: 60 });
    expect(rows.filter((row) => row.state === "READY")).toEqual([]);
  });

  it("names a fill without litres beside the total only while it is imported", () => {
    const answered = (answer: string) =>
      run({
        change: (row) => (row.line === 2 ? { cells: row.cells.map((cell, index) => (index === COLUMNS.indexOf("litres") ? null : cell)) } : {}),
        answers: { ...ANSWERS, "no-litres": answer },
      }).total("litres");
    expect(answered("INCLUDE")?.unknown).toEqual({ rows: 1, lines: [{ sheet: expect.any(Number), line: 2 }] });
    expect(answered("LEAVE_OUT")?.unknown.rows).toBe(0);
  });

  it("asks nothing about litres it could not read", () => {
    expect(run({ change: correct(2, { litres: "plein" }) }).question("no-litres")).toBeUndefined();
  });
});

describe("litres", () => {
  const litres = (written: string, answers = {}) => run({ change: correct(2, { litres: written }), answers: { ...ANSWERS, ...answers } });

  it("says when a fill is more than the tank holds", () => {
    const { line } = run({ refs: { tanks: new Map([["id-LT123AB", 60]]) }, change: correct(2, { litres: "60,1" }) });
    expect(line(2)).toMatchObject({ state: "READY", notes: [{ code: "ABOVE_TANK", value: 60 }] });
    expect(run({ refs: { tanks: new Map([["id-LT123AB", 60]]) } }).line(2)?.notes).toEqual([]);
  });

  it.each([["45,5", 45.5], ["45.5 L", 45.5], ["120 litres", 120], ["1 250", 1250]])("reads %s", (written, value) => {
    expect(litres(written).line(2)?.values["litres"]).toBe(value);
  });

  it.each([["2 x 300", "UNREADABLE"], ["1.250", "AMBIGUOUS"], ["0", "OUT_OF_RANGE"]])("leaves %s to the person", (written, code) => {
    expect(litres(written).line(2)?.issues).toEqual([{ field: "litres", code }]);
  });

  it("rounds only when the person says so, and says what changed", () => {
    const asked = litres("44,4444");
    expect(asked.question("litres-decimals")).toMatchObject({ rows: 1 });
    expect(asked.line(2)).toMatchObject({ state: "TO_FIX", issues: [{ field: "litres", code: "TOO_PRECISE" }] });
    const rounded = litres("44,4444", { "litres-decimals": "ROUND" });
    expect(rounded.line(2)).toMatchObject({ state: "READY", values: { litres: 44.4 } });
    expect(litres("8,45", { "litres-decimals": "ROUND" }).line(2)?.values["litres"]).toBe(8.5);
    expect(litres("8,4499", { "litres-decimals": "ROUND" }).line(2)?.values["litres"]).toBe(8.4);
    const lines = litres("39,7351").total("litres")?.sheets.flatMap((sheet) => sheet.toReady.flatMap((step) => step.lines));
    expect(lines).toMatchObject([{ line: 2, amount: -39.735 }]);
  });

  it("adds the rows up before it rounds, so the steps lead from one total to the other", () => {
    const written: Record<number, string> = { 2: "10,0004", 3: "10,0003" };
    const { total } = run({ change: (row) => (written[row.line] === undefined ? {} : { corrections: { litres: written[row.line] ?? "" } }) });
    const [sheet] = total("litres")?.sheets ?? [];
    expect(sheet?.toReady).toMatchObject([{ why: "TO_FIX", amount: -20.001, rows: 2 }]);
    expect(((sheet?.file ?? 0) - 20.001).toFixed(3)).toBe(sheet?.ready.toFixed(3));
  });

  it("adds decimals up without a trace of the arithmetic", () => {
    const { total } = run({ change: (row) => ({ corrections: { litres: row.line % 2 === 0 ? "0,1" : "0,2" } }) });
    expect(total("litres")?.ready).toBe(6);
  });
});

describe("fuel that is there twice", () => {
  const fills = (named = true): RecordedEntry[] =>
    run().rows.map(({ id, values }) => ({
      id: `known-${id}`, direction: "EXPENSE", day: String(values["economicDate"]), amount: Number(values["amountMinor"]), vehicles: named ? ["id"] : [], category: "FUEL", reference: null,
    }));
  const months = () => {
    const sums = new Map<string, number>();
    for (const { day, amount } of fills()) sums.set(day.slice(0, 7), (sums.get(day.slice(0, 7)) ?? 0) + amount);
    return [...sums];
  };
  const monthly = (more: Partial<RecordedEntry> = {}): RecordedEntry[] =>
    months().map(([own, amount]) => ({ id: `month-${own}`, direction: "EXPENSE", day: `${own}-28`, amount, vehicles: [], category: "FUEL", reference: null, ...more }));

  it("is found when ROUTIQ holds one amount a month and the file brings the fills", () => {
    const asked = run({ refs: { entries: monthly() } });
    expect(asked.question("fuel-by-month")).toMatchObject({ rows: 40, suggestion: "LEAVE_OUT" });
    const out = run({ refs: { entries: monthly() }, answers: { ...ANSWERS, "fuel-by-month": "LEAVE_OUT" } as typeof ANSWERS });
    expect(out.counts).toMatchObject({ ready: 0, leftOut: 40 });
  });

  it("is found when some of those fills are in ROUTIQ too", () => {
    const entries = [...monthly(), ...fills().slice(0, 3).map((entry, at) => ({ ...entry, id: `some-${at}` }))];
    expect(run({ refs: { entries } }).question("fuel-by-month")).toMatchObject({ rows: 40, suggestion: "LEAVE_OUT" });
  });

  it("is asked without a suggestion when only the words of the entry say it", () => {
    const entries = monthly({ amount: 1, description: "Carburant du mois" });
    const asked = run({ refs: { entries } }).question("fuel-by-month");
    expect(asked).toMatchObject({ rows: 40 });
    expect(asked).not.toHaveProperty("suggestion");
  });

  it("is not suspected of fuel without a vehicle that has another amount", () => {
    expect(run({ refs: { entries: monthly({ amount: 1 }) } }).question("fuel-by-month")).toBeUndefined();
  });

  it("is asked fill by fill when ROUTIQ has the fills themselves", () => {
    const asked = run({ refs: { entries: fills(false) } });
    expect(asked.question("already-recorded")).toMatchObject({ rows: 40, suggestion: "LEAVE_OUT" });
    expect(asked.question("fuel-by-month")).toBeUndefined();
  });

  it("is found in a monthly line without telling words when the file and ROUTIQ hold the same fills", () => {
    const plainWords = (row: EvaluatedRowInput): Partial<EvaluatedRowInput> =>
      row.sheet === 5 && row.cells.some((cell) => cell?.kind === "text" && cell.text.startsWith("Carburant")) ? { corrections: { categoryCode: "FUEL", description: "Gasoil" } } : {};
    const both = { refs: { ...REFS, entries: fills() }, answers: { branchCode: "DLA", paymentMethod: "CASH", categoryCode: "FUEL", "fill-down.5.0": "COPY" } };
    const asked = runSample(expenseKind, both.refs, WORKBOOK, { sheets: ["Dépenses", "Carburant"], answers: both.answers, change: plainWords });
    expect(asked.question("fuel-twice")).toMatchObject({ rows: 10, suggestion: "LEAVE_OUT" });
  });
});

describe("the odometer beside a fill", () => {
  const at = (day: string, value: number) => {
    const row = run().line(2);
    const id = vehicle(String(row?.values["vehicle"])).id;
    return { refs: { readings: new Map([[id, [{ id: "known", day, value }]]]) }, row };
  };

  it("says when ROUTIQ has a higher reading from before, and still takes the fill", () => {
    expect(run({ refs: at("2020-01-01", 9_000_000).refs }).line(2)).toMatchObject({ state: "READY", notes: [{ code: "RECORD_SAYS", field: "odometer", value: 9_000_000, day: "2020-01-01" }] });
  });

  it("records a reading once", () => {
    const { row } = at("2020-01-01", 1);
    const same = run({ refs: at(String(row?.values["economicDate"]), Number(row?.values["odometer"])).refs });
    expect(same.line(2)?.notes).toEqual([]);
    expect(same.plan(2).map(({ name }) => name)).toEqual(["record-expense"]);
  });

  it("is left out with the vehicle nobody knows, whose name stays on the expense", () => {
    const [expense, ...rest] = run({ change: correct(2, { vehicle: "ZZ 999 ZZ" }) }).plan(2);
    expect(rest).toEqual([]);
    expect(expense?.payload).toMatchObject({ description: "Carburant, ZZ 999 ZZ", postings: [{ amountMinor: expect.any(Number) as number }] });
  });
});
