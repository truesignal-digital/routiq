import { createInventoryItemCommand, recordOpeningStockCommand } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { rowsToCompare } from "./check.js";
import type { PlannedCommand } from "./kind.js";
import { runSample, type SampleSetup } from "./samples/run.js";
import { stockKind, type StockRefs } from "./stock.js";

const FILE = "03-stock-magasins.xlsx";
const DOUALA = 0;
const YAOUNDE = 1;
const ANSWERS = { "hidden-rows": "INCLUDE", "branch.0": "DLA", "branch.1": "YDE", "stock-date": "2026-11-30" };
const refs: StockRefs = {
  branches: [
    { code: "DLA", labelFr: "Douala", labelEn: "Douala" },
    { code: "YDE", labelFr: "Yaoundé", labelEn: "Yaoundé" },
  ],
  onlyBranch: undefined,
  categories: [],
  items: [],
  held: new Map(),
};

const run = (name: string, { known = {}, ...setup }: SampleSetup & { known?: Partial<StockRefs> } = {}) =>
  runSample(stockKind, { ...refs, ...known }, name, setup);

/** What the frame asks the kind for, row after row (`load.ts`). */
function plans({ rows, context }: ReturnType<typeof run>): (PlannedCommand & { row: string })[] {
  const first = new Map<string, string>();
  return rows
    .filter((row) => row.state === "READY")
    .flatMap((row) => {
      const id = `f47ac10b-58cc-4372-a567-0e02b2c3d${row.sheet}${String(row.line).padStart(2, "0")}`;
      const key = stockKind.shared?.(row.values)?.key ?? "";
      const planned = stockKind.plan(row.values, id, context, first.get(key));
      if (!first.has(key)) first.set(key, id);
      return planned.map((command) => ({ ...command, row: row.id }));
    });
}

describe("a stock list of two stores", () => {
  it("has 15 of its 19 lines ready, for 164 pieces worth 4 872 900", () => {
    const { counts, rows, totals, sheets } = run(FILE, { answers: ANSWERS });
    expect(sheets.map((sheet) => sheet.headerLine)).toEqual([4, 2]);
    expect(counts).toEqual({ total: 19, ready: 15, toFix: 4, existing: 0, leftOut: 0, saved: 0 });
    const ready = rows.filter((row) => row.state === "READY");
    expect(ready.reduce((sum, row) => sum + Number(row.values["quantity"]), 0)).toBe(164);
    expect(totals).toMatchObject([{ field: "value", ready: 4_872_900 }]);
  });

  it("walks each store's own total to what goes in, and names the line behind every step", () => {
    const [value] = run(FILE, { answers: ANSWERS }).totals;
    expect(value?.sheets).toEqual([
      {
        sheet: DOUALA,
        printed: 3_523_300,
        toFile: [{ why: "NOT_COUNTED", amount: 25_500, rows: 1, lines: [{ sheet: DOUALA, line: 5, amount: 25_500 }] }],
        file: 3_548_800,
        toReady: [
          { why: "TO_FIX", amount: 10_400, rows: 2, lines: [{ sheet: DOUALA, line: 11, amount: 23_000 }, { sheet: DOUALA, line: 14, amount: -12_600 }] },
        ],
        ready: 3_559_200,
      },
      {
        sheet: YAOUNDE,
        printed: 1_203_300,
        toFile: [{ why: "NOT_COUNTED", amount: 110_400, rows: 1, lines: [{ sheet: YAOUNDE, line: 4, amount: 110_400 }] }],
        file: 1_313_700,
        toReady: [],
        ready: 1_313_700,
      },
    ]);
  });

  it("says when the file's own value is not the quantity times the price", () => {
    const { line, totals } = run(FILE, {
      answers: ANSWERS,
      change: ({ sheet, line, cells }) =>
        sheet === DOUALA && line === 6 ? { cells: cells.map((cell, index) => (index === cells.length - 1 && cell?.kind === "number" ? { ...cell, number: cell.number + 1000 } : cell)) } : {},
    });
    const value = Number(line(6, DOUALA)?.values["value"]);
    expect(line(6, DOUALA)).toMatchObject({ state: "READY", notes: [{ code: "FILE_SAYS", field: "value", value: value + 1000 }] });
    expect(totals[0]?.sheets[0]?.toFile).toMatchObject([{ why: "NOT_COUNTED" }, { why: "CHANGED", amount: -1000, lines: [{ line: 6 }] }, { why: "FILE_GAP", amount: 1000 }]);
    expect(totals[0]?.ready).toBe(4_872_900);
  });

  it("chooses rows of both stores to compare, the corrected one first", () => {
    const result = run(FILE, { answers: ANSWERS, change: ({ sheet, line }) => (sheet === YAOUNDE && line === 12 ? { corrections: { quantity: "6" } } : {}) });
    const compared = rowsToCompare(result);
    expect(compared[0]).toMatchObject({ sheet: YAOUNDE, line: 12 });
    expect(new Set(compared.map((row) => row.sheet))).toEqual(new Set([DOUALA, YAOUNDE]));
    expect(compared).toHaveLength(3);
  });

  it("names what is wrong with the four others", () => {
    const { line } = run(FILE, { answers: ANSWERS });
    expect(line(11, DOUALA)?.issues.map(({ field, code }) => [field, code])).toEqual([["quantity", "NEGATIVE"]]);
    expect(line(14, DOUALA)?.issues.map(({ field, code }) => [field, code])).toEqual([["quantity", "NOT_WHOLE"]]);
    expect(line(7, YAOUNDE)?.issues.map(({ field, code }) => [field, code])).toEqual([["unitPrice", "REQUIRED"]]);
    expect(line(12, YAOUNDE)?.issues.map(({ field }) => field)).toEqual(["quantity"]);
  });

  it("reads the unit after a number when its own column is empty", () => {
    expect(run(FILE, { answers: ANSWERS }).line(5, DOUALA)?.values).toMatchObject({ quantity: 3, unit: "PIECE", unitPrice: 8500, value: 25_500 });
  });

  it("asks for the store of each sheet and the day of the count, and answers neither itself", () => {
    const { question, line } = run(FILE);
    expect(question("branch.0")).toMatchObject({ heading: "Magasin Douala", suggestion: "DLA" });
    expect(question("branch.1")).toMatchObject({ heading: "Magasin Yaoundé", suggestion: "YDE" });
    expect(question("stock-date")).toMatchObject({ type: "date", suggestion: "2026-11-30" });
    expect(question("hidden-rows")).toMatchObject({ rows: 1 });
    expect(question("branch.0")).not.toHaveProperty("answer");
    expect(line(5, DOUALA)?.values).not.toHaveProperty("branch");
  });

  it("opens each of the 11 items once, then puts every line in its store", () => {
    const planned = plans(
      run(FILE, {
        answers: ANSWERS,
        change: ({ sheet, line }) => {
          if (sheet === DOUALA && line === 11) return { corrections: { quantity: "2" } };
          if (sheet === DOUALA && line === 14) return { corrections: { quantity: "4" } };
          if (sheet === YAOUNDE && line === 7) return { corrections: { unitPrice: "62500" } };
          return sheet === YAOUNDE && line === 12 ? { corrections: { quantity: "6" } } : {};
        },
      }),
    );
    const [items, movements] = ["create-inventory-item", "record-opening-stock"].map((name) => planned.filter((command) => command.name === name));
    expect(items).toHaveLength(11);
    expect(movements).toHaveLength(19);
    const opened = new Set(items?.map((command) => command.payload["id"]));
    expect(movements?.every((command) => opened.has(command.payload["itemId"]))).toBe(true);
    for (const { payload } of items ?? []) expect(createInventoryItemCommand.shape.payload.safeParse(payload).error).toBeUndefined();
    for (const { payload } of movements ?? []) expect(recordOpeningStockCommand.shape.payload.safeParse(payload).error).toBeUndefined();
  });
});

describe("stock that is already in ROUTIQ", () => {
  const items = [{ id: "a", name: "Filtre à huile", unit: "PIECE", category: null, minimumQuantity: null }, { id: "b", name: "Graisse", unit: "LITRE", category: null, minimumQuantity: null }];

  it("leaves out a line whose store already holds the item, and keeps the other store's", () => {
    const { line } = run(FILE, { answers: ANSWERS, known: { items, held: new Map([["a|DLA", 40]]) } });
    expect(line(5, DOUALA)).toMatchObject({ state: "EXISTING", existingId: "a", notes: [{ code: "RECORD_SAYS", field: "quantity", value: 40 }] });
    expect(line(3, YAOUNDE)?.state).toBe("READY");
  });

  it("does not open a known item again, and stops when its unit is another one", () => {
    const result = run(FILE, { answers: ANSWERS, known: { items } });
    expect(plans(result).filter((command) => command.row === "1-3")).toMatchObject([{ name: "record-opening-stock", payload: { itemId: "a" } }]);
    expect(result.line(10, YAOUNDE)?.issues).toEqual([{ field: "unit", code: "DIFFERS_FROM_RECORD" }]);
  });
});

describe("what the item in ROUTIQ keeps", () => {
  const categories = [{ code: "FILTERS", labelFr: "Filtres", labelEn: "Filters" }];
  const item = { id: "a", name: "Filtre à huile", unit: "PIECE", category: "OTHER", minimumQuantity: null };

  it("says it beside a line that adds to a new store, and beside one already there", () => {
    const change: SampleSetup["change"] = ({ line }) => (line === 3 || line === 5 ? { corrections: { category: "FILTERS" } } : {});
    const { line } = run(FILE, { answers: ANSWERS, change, known: { categories, items: [item], held: new Map([["a|DLA", null]]) } });
    const kept = [{ code: "RECORD_SAYS", field: "category", value: "OTHER" }];
    expect(line(5, DOUALA)).toMatchObject({ state: "EXISTING", notes: kept });
    expect(line(3, YAOUNDE)).toMatchObject({ state: "READY", notes: kept });
  });
});

describe("the cells of a stock list", () => {
  it("does not guess whether 2,500 is thousands or decimals", () => {
    const { line } = run(FILE, { answers: ANSWERS, change: ({ sheet, line }) => (sheet === YAOUNDE && line === 3 ? { corrections: { quantity: "2,500" } } : {}) });
    expect(line(3, YAOUNDE)?.issues).toEqual([{ field: "quantity", code: "AMBIGUOUS" }]);
  });

  it("opens an item without stock when its quantity is 0", () => {
    const result = run(FILE, { answers: ANSWERS, change: ({ sheet, line }) => (sheet === DOUALA && line === 5 ? { corrections: { quantity: "0" } } : {}) });
    expect(result.line(5, DOUALA)).toMatchObject({ values: { quantity: 0, value: 0 } });
    expect(plans(result).filter((command) => command.row === "0-5").map((command) => command.name)).toEqual(["create-inventory-item"]);
  });

  it("has nothing to add for a quantity of 0 when an earlier line opens the item", () => {
    const result = run(FILE, { answers: ANSWERS, change: ({ sheet, line }) => (sheet === YAOUNDE && line === 3 ? { corrections: { quantity: "0" } } : {}) });
    expect(result.line(3, YAOUNDE)).toMatchObject({ state: "LEFT_OUT", reason: "REPEAT" });
    expect(plans(result).filter((command) => command.row === "1-3")).toEqual([]);
  });

  it("says when two lines give the same item different units", () => {
    const { line } = run(FILE, { answers: ANSWERS, change: ({ sheet, line }) => (sheet === YAOUNDE && line === 10 ? { corrections: { unit: "LITRE" } } : {}) });
    expect(line(10, YAOUNDE)?.issues).toMatchObject([{ field: "unit", code: "DIFFERS_FROM_LINE", other: { sheet: DOUALA } }]);
  });

  it("asks before it copies a family down into the empty cells under it", () => {
    const known = { categories: [{ code: "FILTERS", labelFr: "Filtres", labelEn: "Filters" }] };
    const open = run(FILE, { answers: ANSWERS, known });
    const asked = open.questions.filter((question) => question.code.startsWith("fill-down."));
    expect(asked.map((question) => question.heading)).toEqual(["Famille", "Famille"]);
    expect(open.line(6, DOUALA)?.values).not.toHaveProperty("category");
    const copied = run(FILE, { answers: { ...ANSWERS, ...Object.fromEntries(asked.map(({ code }) => [code, "COPY"])) }, known });
    expect(copied.line(6, DOUALA)?.values["category"]).toBe("FILTERS");
  });

  it("reads the parts sheet of a workbook that holds everything", () => {
    const { counts, totals, question, sheets } = run("08-tout-ensemble.xlsx", { known: { onlyBranch: "DLA" }, answers: { "stock-date": "2026-10-31" } });
    expect(sheets.filter((sheet) => sheet.included).map((sheet) => sheet.name)).toEqual(["Pièces"]);
    expect(counts).toMatchObject({ total: 11, ready: 11 });
    expect(totals.find((total) => total.field === "value")).toMatchObject({ ready: 2_727_500 });
    expect(question("stock-date")).toMatchObject({ suggestion: "2026-10-31" });
  });
});
