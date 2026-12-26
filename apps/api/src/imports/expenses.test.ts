import { recordExpenseCommand, recordRevenueCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { plateIdentity, type FleetVehicle } from "./company.js";
import type { EvaluatedRowInput } from "./evaluate.js";
import { expenseKind, type ExpenseRefs, type RecordedEntry } from "./expenses.js";
import expected from "./samples/expected.json" with { type: "json" };
import { runSample, type SampleSetup } from "./samples/run.js";

const YEAR = "06-depenses-2025.xlsx";
const SOFTWARE = "07-depenses-logiciel-anglais.csv";
const WORKBOOK = "08-tout-ensemble.xlsx";
const EXPENSES = 5;
const FUEL = 6;

const vehicle = (plate: string): FleetVehicle => ({ id: `id-${plateIdentity(plate)}`, assetCode: `V-${plateIdentity(plate)}`, plate, gone: false });
const FLEET = ["LT 123 AB", "LT 204 CD", "LT 318 EF", "CE 411 GH", "CE 507 JK", "OU 612 LM", "LT 733 NP", "LT 845 QR", "CE 919 ST", "NW 128 UV"].map(vehicle);
const WHOLE_FLEET = [...FLEET, vehicle("LT 347 YZ"), vehicle("LT 236 WX")];
const choice = (code: string, labelFr: string, labelEn = labelFr, names: string[] = []) => ({ code, labelFr, labelEn, names });
const REFS: ExpenseRefs = {
  branches: [choice("DLA", "Douala"), choice("YDE", "Yaoundé")],
  onlyBranch: undefined,
  fleet: WHOLE_FLEET,
  suppliers: new Map([["garage du port", "id-garage"]]),
  closedMonths: new Set(),
  entries: [],
  english: false,
  categories: [
    choice("FUEL", "Carburant", "Fuel", ["Gasoil"]),
    choice("REPAIRS", "Réparations", "Repairs", ["Réparation", "Vidange"]),
    choice("PARTS", "Pièces", "Parts", ["Pneu"]),
    choice("INSURANCE", "Assurance", "Insurance"),
    choice("DRIVER_ALLOWANCE", "Indemnité chauffeur", "Driver allowance", ["Ration chauffeur"]),
    choice("TOLLS", "Péages", "Tolls", ["Péage"]),
    choice("PARKING", "Stationnement", "Parking"),
  ],
  incomeCategories: [choice("REFUNDS", "Remboursements", "Refunds")],
};

/** What a person does with the words no category has: each offered match is taken. */
const CATEGORIES: readonly (readonly [string, string])[] = [
  ["Pneu", "PARTS"], ["Vidange", "REPAIRS"], ["Réparation", "REPAIRS"], ["Assurance", "INSURANCE"], ["Carburant", "FUEL"],
];
const matchCategories = (row: EvaluatedRowInput): Partial<EvaluatedRowInput> => {
  const words = row.cells.flatMap((cell) => (cell?.kind === "text" ? [cell.text] : []));
  const found = CATEGORIES.find(([start]) => words.some((text) => text.startsWith(start)));
  return found === undefined ? {} : { corrections: { categoryCode: found[1] } };
};
const ANSWERS = { branchCode: "DLA", paymentMethod: "CASH", categoryCode: "FUEL", refunds: "REFUNDS", "fill-down.1.0": "COPY", "fill-down.6.0": "COPY", "unknown-vehicles": "WITHOUT_VEHICLE" };

function run(name: string, { refs = {}, ...setup }: SampleSetup & { refs?: Partial<ExpenseRefs> } = {}) {
  return runSample(expenseKind, { ...REFS, ...refs }, name, setup);
}

const readyTotal = (result: ReturnType<typeof run>, field = "amountMinor") => result.totals.find((total) => total.field === field)?.ready;

describe("a year of expenses, one sheet a month", () => {
  const sample = expected[YEAR];

  it("finds every expense and leaves the yearly summary alone", () => {
    const { counts, sheets, totals } = run(YEAR);
    expect(counts.total).toBe(sample.data_rows);
    expect(sheets.find((sheet) => sheet.name === "Récap")?.included).toBe(false);
    expect(totals[0]?.sheets.map(({ file }) => file)).toEqual(Object.values(sample.by_month).map(([, total]) => total));
  });

  it("reads the payment column, which only looks like pay", () => {
    const { sheets, question } = run(YEAR);
    expect(sheets[0]?.columns.at(-1)).toMatchObject({ heading: "Payé par", field: "paymentMethod" });
    expect(question("paymentMethod")).toBeUndefined();
  });

  it("comes to the file's own net total with one date left to fix", () => {
    const answered = run(YEAR, { answers: ANSWERS, change: matchCategories });
    expect(answered.counts).toMatchObject({ ready: sample.data_rows - 1, toFix: 1 });
    expect(answered.rows.find((row) => row.state === "TO_FIX")?.issues).toEqual([{ field: "economicDate", code: "IN_THE_FUTURE" }]);

    const fixed = run(YEAR, {
      answers: ANSWERS,
      change: (row) => {
        const change = matchCategories(row);
        const isTheDate = row.sheet === 3 && row.cells.some((cell) => cell?.kind === "date" && cell.date.startsWith("2052"));
        return isTheDate ? { corrections: { ...change.corrections, economicDate: "2025-04-11" } } : change;
      },
    });
    expect(fixed.counts).toMatchObject({ ready: sample.data_rows, toFix: 0 });
    expect(readyTotal(fixed)).toBe(sample.net_total);
  });

  it("says that June's typed total is 50 000 more than its rows", () => {
    const june = run(YEAR).totals[0]?.sheets[5];
    expect(june).toMatchObject({ printed: sample.total_typed_in_june, file: 975_000, toFile: [{ why: "FILE_GAP", amount: -50_000 }] });
  });

  it("explains the other months by the amounts typed as text", () => {
    const january = run(YEAR).totals[0]?.sheets[0];
    expect(january).toMatchObject({ printed: 3_195_000, file: 3_247_000, toFile: [{ why: "AS_TEXT", amount: 52_000 }] });
  });
});

describe("money that came back", () => {
  it("is never an expense below zero: the person says where it goes", () => {
    const { question, rows, context } = run(YEAR, { answers: ANSWERS, change: matchCategories });
    expect(question("refunds")).toMatchObject({ rows: 1, options: [{ code: "REFUNDS" }, { code: "LEAVE_OUT" }] });
    const refund = rows.find((row) => row.original["categoryCode"] === "Remboursement pneu");
    const [command] = expenseKind.plan(refund?.values ?? {}, "f47ac10b-58cc-4372-a567-0e02b2c3d479", context);
    expect(command).toMatchObject({ name: "record-revenue", version: 1, payload: { categoryCode: "REFUNDS", amountMinor: 45_000, description: "Remboursement pneu" } });
  });

  it("can only stay out in a company that has no kind of income", () => {
    const { question, counts } = run(YEAR, { refs: { incomeCategories: [] }, answers: { ...ANSWERS, refunds: "LEAVE_OUT" }, change: matchCategories });
    expect(question("refunds")?.options).toEqual([{ code: "LEAVE_OUT" }]);
    expect(counts).toMatchObject({ leftOut: 1, toFix: 1 });
  });

  it("has a total of its own when the file has a column for it", () => {
    const sample = expected[SOFTWARE];
    const result = run(SOFTWARE, { answers: { ...ANSWERS, repeats: "LEAVE_OUT" }, change: matchCategories });
    expect(result.counts).toMatchObject({ total: sample.data_rows, ready: sample.distinct_transactions, leftOut: 2, toFix: 0 });
    expect(readyTotal(result)).toBe(sample.debit_total);
    expect(readyTotal(result, "refund")).toBe(sample.credit_total);
    expect(result.totals.map(({ unknown }) => unknown.rows)).toEqual([0, 0]);
  });
});

describe("two equal lines", () => {
  it("are offered to leave out when they carry the same number", () => {
    const { question, counts } = run(SOFTWARE, { answers: ANSWERS, change: matchCategories });
    expect(question("repeats")).toMatchObject({ rows: 2, suggestion: "LEAVE_OUT" });
    expect(counts.leftOut).toBe(0);
  });

  it("are only asked about when nothing but their words is the same", () => {
    const blank = (row: EvaluatedRowInput) => ({ corrections: { ...matchCategories(row).corrections, sourceReference: null } });
    expect(run(SOFTWARE, { answers: ANSWERS, change: blank }).question("repeats")).not.toHaveProperty("suggestion");
  });

  it("can be left out while one of them is brought back", () => {
    const change = (row: EvaluatedRowInput) => ({ ...matchCategories(row), ...(row.line === 23 ? { decision: "IMPORT" as const } : {}) });
    const { asked, line: asFirst } = run(SOFTWARE, { answers: { ...ANSWERS, repeats: "LEAVE_OUT" }, change });
    expect(asFirst(23)?.state).toBe("LEFT_OUT");

    const rows = asked.get("repeats")?.get(asFirst(23)?.id ?? "") ?? [];
    const { line, counts } = run(SOFTWARE, { answers: { ...ANSWERS, repeats: { answer: "LEAVE_OUT", rows } }, change });
    expect(line(23)?.state).toBe("READY");
    expect(line(45)).toMatchObject({ state: "LEFT_OUT", reason: "REPEAT" });
    expect(counts.leftOut).toBe(1);
  });
});

describe("fuel that is in the file twice", () => {
  const sample = expected[WORKBOOK];
  const both = { sheets: ["Dépenses", "Carburant"], change: matchCategories };

  it("is found by the total of each month, and counted once", () => {
    const asked = run(WORKBOOK, { ...both, answers: ANSWERS });
    expect(asked.question("fuel-twice")).toMatchObject({ rows: 10, suggestion: "LEAVE_OUT" });
    expect(asked.totals[0]?.sheets.reduce((sum, sheet) => sum + sheet.file, 0)).toBe(sample.wrong_total_if_fuel_counted_twice);

    const answered = run(WORKBOOK, { ...both, answers: { ...ANSWERS, "fuel-twice": "LEAVE_OUT" } });
    expect(readyTotal(answered)).toBe(sample.correct_expense_total);
    expect(answered.counts).toMatchObject({ total: 100, ready: 90, leftOut: 10, toFix: 0 });
  });

  it("is a question without an answer when the fills are nowhere to compare with", () => {
    const { question } = run(WORKBOOK, { ...both, sheets: ["Dépenses"], answers: ANSWERS });
    expect(question("fuel-twice")).toMatchObject({ rows: 10 });
    expect(question("fuel-twice")).not.toHaveProperty("suggestion");
  });

  it("is found too when the fills are already in ROUTIQ", () => {
    const fills = run(WORKBOOK, { ...both, sheets: ["Carburant"], answers: ANSWERS }).rows.map(
      ({ id, values }): RecordedEntry => ({ id, direction: "EXPENSE", day: String(values["economicDate"]), amount: Number(values["amountMinor"]), vehicles: ["id"], category: "FUEL", reference: null }),
    );
    expect(run(WORKBOOK, { ...both, sheets: ["Dépenses"], refs: { entries: fills }, answers: ANSWERS }).question("fuel-twice")).toMatchObject({ rows: 10, suggestion: "LEAVE_OUT" });
  });

  it("takes the category from the name of the sheet whose rows have none", () => {
    expect(run(WORKBOOK, { ...both, answers: {} }).question("categoryCode")).toMatchObject({ rows: 40, suggestion: "FUEL" });
    expect(run(WORKBOOK, { sheets: ["Carburant"] }).question("categoryCode")).toMatchObject({ rows: 40, suggestion: "FUEL" });
  });
});

describe("what ROUTIQ already has", () => {
  const entry = (more: Partial<RecordedEntry> = {}): RecordedEntry => ({
    id: "known", direction: "EXPENSE", day: "2026-04-13", amount: 10_000, vehicles: [vehicle("CE 919 ST").id], category: "DRIVER_ALLOWANCE", reference: null, ...more,
  });
  const found = (entries: RecordedEntry[], answers = {}) => run(SOFTWARE, { refs: { entries }, answers: { ...ANSWERS, ...answers }, change: matchCategories });

  it("matches one entry with one line, so the second equal line is still asked about", () => {
    const first = found([entry()]);
    expect(first.question("already-recorded")).toMatchObject({ rows: 1, suggestion: "LEAVE_OUT" });
    const second = found([entry()], { "already-recorded": "LEAVE_OUT" });
    expect(second.line(22)).toMatchObject({ state: "EXISTING", existingId: "known" });
    expect(second.line(23)?.state).toBe("READY");
    expect(found([entry(), entry({ id: "other" })]).question("already-recorded")?.rows).toBe(2);
  });

  it("keeps an answer for the rows it was given for, and asks again about any other", () => {
    const two = [entry(), entry({ id: "other" })];
    const given = (...rows: string[]) => ({ "already-recorded": { answer: "INCLUDE", rows } });
    const all = found(two, given("0.22", "0.22=known", "0.22=other", "0.23", "0.23=known", "0.23=other")).question("already-recorded");
    expect(all).toMatchObject({ rows: 2, answer: "INCLUDE" });
    expect(all).not.toHaveProperty("changed");
    const one = found(two, given("0.22", "0.22=known", "0.22=other")).question("already-recorded");
    expect(one).toMatchObject({ rows: 2, changed: 1 });
    expect(one).not.toHaveProperty("answer");
    expect(one?.about?.[0]).toMatchObject({ line: 23 });
    // Fewer rows than the person agreed to needs no new answer.
    expect(found([entry()], given("0.22", "0.22=known", "0.22=other", "0.23")).question("already-recorded")).toMatchObject({ rows: 1, answer: "INCLUDE" });
    // One more entry like a row it was given for.
    expect(found(two, given("0.22", "0.22=known", "0.23", "0.23=known")).question("already-recorded")).toMatchObject({ rows: 2, changed: 2 });
  });

  it.each([
    ["another number on the receipt", { reference: "T9999" }],
    ["another vehicle", { vehicles: [vehicle("LT 123 AB").id] }],
    ["money that came in", { direction: "REVENUE" as const }],
    ["another day", { day: "2026-04-14" }],
  ])("does not take an entry with %s for the same", (_what, more) => {
    expect(found([entry(more)]).question("already-recorded")).toBeUndefined();
  });
});

describe("one line", () => {
  it("cannot go into a month that is closed", () => {
    const { counts, rows } = run(YEAR, { refs: { closedMonths: new Set(["2025-03"]) }, answers: ANSWERS, change: matchCategories });
    expect(counts.toFix).toBe(19 + 1);
    expect(rows.find((row) => row.sheet === 2 && row.state === "TO_FIX")?.issues).toEqual([{ code: "MONTH_CLOSED" }]);
  });

  it("keeps the name of a vehicle ROUTIQ does not have, once the person says to go without", () => {
    const setup = { refs: { fleet: FLEET }, sheets: ["Dépenses"], change: matchCategories };
    const { question, line } = run(WORKBOOK, { ...setup, answers: { ...ANSWERS, "unknown-vehicles": "FIX" } });
    expect(question("unknown-vehicles")).toMatchObject({ rows: 2 });
    expect(line(18, EXPENSES)?.issues).toEqual([{ field: "vehicle", code: "UNKNOWN_VEHICLE" }]);
    const without = run(WORKBOOK, { ...setup, answers: ANSWERS }).line(18, EXPENSES);
    expect(without).toMatchObject({ state: "READY", values: { description: "Vidange + filtres, LT 999 ZZ" } });
    expect(without?.values).not.toHaveProperty("vehicle");
    expect(without?.notes).toEqual([{ code: "WITHOUT_VEHICLE" }]);
  });

  it("is flagged before the import when the vehicle's name makes its words too long", () => {
    const long = "x".repeat(495);
    const setup = { refs: { fleet: FLEET }, sheets: ["Dépenses"], answers: ANSWERS };
    const { line } = run(WORKBOOK, { ...setup, change: (row) => (row.line === 18 ? { corrections: { categoryCode: "REPAIRS", description: long } } : matchCategories(row)) });
    expect(line(18, EXPENSES)).toMatchObject({ state: "TO_FIX", issues: [{ field: "description", code: "TOO_LONG" }] });
  });

  it("says what was paid for beside the name of that vehicle when the file has no words for it", () => {
    const fills = { refs: { fleet: [] }, sheets: ["Carburant"], answers: ANSWERS };
    expect(run(WORKBOOK, fills).line(5, FUEL)?.values).toMatchObject({ description: "Carburant, ce 411gh" });
    expect(run(WORKBOOK, { ...fills, refs: { fleet: [], english: true } }).line(5, FUEL)?.values).toMatchObject({ description: "Fuel, ce 411gh" });
  });

  it("names the rows without a date before the one above is used", () => {
    const { question } = run(YEAR);
    const asked = question("fill-down.1.0");
    expect(asked?.about?.length).toBe(Math.min(asked?.rows ?? 0, 5));
    expect(asked?.about?.[0]?.cells[0]).toMatchObject({ field: "amountMinor" });
  });

  it("becomes what the normal commands take", () => {
    const id = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    const { rows, context } = run(SOFTWARE, { refs: { fleet: WHOLE_FLEET.map((one) => ({ ...one, id })) }, answers: ANSWERS, change: matchCategories });
    for (const row of rows) {
      const [command] = expenseKind.plan(row.values, "f47ac10b-58cc-4372-a567-0e02b2c3d479", context);
      const contract = command?.name === "record-expense" ? recordExpenseCommand : recordRevenueCommand;
      expect(contract.shape.payload.safeParse(command?.payload).error).toBeUndefined();
    }
  });

  it("goes to the supplier ROUTIQ knows, and else keeps the name as written", () => {
    const { context } = run(SOFTWARE);
    const plan = (supplier: string) => expenseKind.plan({ amountMinor: 1000, supplier }, "id", context)[0]?.payload;
    expect(plan("GARAGE DU PORT")).toMatchObject({ supplierId: "id-garage" });
    expect(plan("Chez Paul")).toMatchObject({ counterpartyName: "Chez Paul" });
  });

  it("is a fill of the fuel sheet as well", () => {
    expect(run(WORKBOOK, { sheets: ["Carburant"], answers: ANSWERS }).line(5, FUEL)).toMatchObject({ state: "READY", values: { categoryCode: "FUEL", vehicle: "CE 411 GH" } });
  });
});
