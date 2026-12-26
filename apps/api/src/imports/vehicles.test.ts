import { readFileSync } from "node:fs";
import { updateAssetDetailsPayload } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import { evaluateImport, type EvaluatedRowInput } from "./evaluate.js";
import { readImportFile } from "./file/read-file.js";
import { prepareSheets } from "./prepare.js";
import { tidyPlate } from "./company.js";
import { vehicleKind, type VehicleRefs } from "./vehicles.js";

const branch = (code: string, name: string) => ({ code, labelFr: name, labelEn: name });
const REFS: VehicleRefs = {
  assetClasses: [
    { code: "TRUCK", labelFr: "Camion", labelEn: "Truck" },
    { code: "TRAILER", labelFr: "Remorque", labelEn: "Trailer" },
  ],
  fuelTypes: [
    { code: "DIESEL", labelFr: "Gasoil", labelEn: "Diesel" },
    { code: "PETROL", labelFr: "Essence", labelEn: "Petrol" },
  ],
  branches: [branch("DLA", "Douala"), branch("YDE", "Yaoundé"), branch("BFS", "Bafoussam")],
  onlyBranch: undefined,
  presets: ["TRUCKING"],
  existing: [],
};

interface Setup {
  answers?: Record<string, string>;
  refs?: Partial<VehicleRefs>;
  change?: (row: EvaluatedRowInput) => Partial<EvaluatedRowInput>;
}

function run(name: string, { answers = {}, refs = {}, change = () => ({}) }: Setup = {}) {
  const all = { ...REFS, ...refs };
  const file = readImportFile(readFileSync(new URL(`./samples/${name}`, import.meta.url)), name);
  const sheets = prepareSheets(file.sheets, vehicleKind.fields(all));
  const rows = sheets.flatMap((sheet) =>
    sheet.rows.map((row): EvaluatedRowInput => {
      const input = { ...row, id: `${sheet.position}-${row.line}`, sheet: sheet.position, corrections: {}, decision: null };
      return { ...input, ...change(input) };
    }),
  );
  const result = evaluateImport({ kind: vehicleKind, refs: all, sheets, rows, answers, today: "2026-12-25", timezone: "Africa/Douala" });
  return { ...result, sheets, line: (line: number) => result.rows.find((row) => row.line === line) };
}

const says = (row: EvaluatedRowInput, words: string) => row.cells.some((cell) => cell?.kind === "text" && cell.text === words);
/** Two tanks written in one cell, as the person puts it right for all of them at once. */
const oneTank = (row: EvaluatedRowInput) => (says(row, "2 x 300") ? { tankLitres: "600" } : {});
const tanksFixed = (row: EvaluatedRowInput) => ({ corrections: oneTank(row) });

const amount = (result: ReturnType<typeof run>) => result.totals.find((total) => total.field === "acquisitionAmount");

describe("a fleet list kept by hand", () => {
  const answered = {
    "hidden-rows": "INCLUDE",
    "asset-code": "PLATE",
    "in-service": "NOT_YET",
    "reading-date": "2026-11-30",
  };

  it("finds the header under the title and matches the company's own headings", () => {
    const { sheets } = run("01-vehicules-flotte.xlsx");
    expect(sheets.map((sheet) => [sheet.name, sheet.included, sheet.headerLine])).toMatchSnapshot();
    expect(sheets[0]?.columns.map((column) => [column.heading, column.field, column.sure])).toMatchSnapshot();
  });

  it("asks what the file does not say instead of deciding it", () => {
    const { questions, counts } = run("01-vehicules-flotte.xlsx");
    expect(questions).toMatchSnapshot();
    expect(counts.toFix).toBe(10);
  });

  it("never makes one number of two tanks written in one cell", () => {
    const result = run("01-vehicules-flotte.xlsx", { answers: answered });
    const two = result.rows.filter((row) => row.original["tankLitres"] === "2 x 300");
    expect(two.map((row) => row.issues)).toEqual(Array(5).fill([{ field: "tankLitres", code: "UNREADABLE" }]));
    expect(two.every((row) => row.values["tankLitres"] === undefined)).toBe(true);
    const sizes = new Set(run("01-vehicules-flotte.xlsx", { answers: answered, change: tanksFixed }).rows.map((row) => row.values["tankLitres"]));
    expect(sizes).toEqual(new Set([400, 600, undefined]));
  });

  it("counts 22 vehicles, leaves the repeated row out and compares with the printed total", () => {
    const result = run("01-vehicules-flotte.xlsx", { answers: answered, change: tanksFixed });
    expect(result.counts).toEqual({ total: 23, ready: 17, toFix: 5, existing: 0, leftOut: 1, saved: 0 });
    expect(result.line(30)).toMatchObject({ state: "LEFT_OUT", reason: "REPEAT", repeats: { sheet: 0, line: 8 } });
    expect(result.line(31)).toMatchObject({ state: "LEFT_OUT", reason: "TOTAL" });
    expect(result.line(33)).toMatchObject({ state: "LEFT_OUT", reason: "NOTE" });
  });

  it("walks from the printed total to its own, through amounts typed as text and the rows that stay out", () => {
    const sheet = amount(run("01-vehicules-flotte.xlsx", { answers: answered, change: tanksFixed }))?.sheets[0];
    expect(sheet?.printed).toBe(482_375_000);
    expect(sheet?.toFile.map((step) => step.why)).toEqual(["AS_TEXT"]);
    expect(sheet?.toReady).toMatchObject([{ why: "TO_FIX", rows: 5 }, { why: "LEFT_OUT", rows: 1, lines: [{ sheet: 0, line: 30 }] }]);
    expect(sheet?.toReady[0]?.lines).toHaveLength(5);
    expect((sheet?.ready ?? 0) - (sheet?.toReady[0]?.amount ?? 0)).toBe(724_625_000);
    const corrected = run("01-vehicules-flotte.xlsx", {
      answers: answered,
      change: (row) => (row.line === 8 ? { corrections: { acquisitionAmount: "1" } } : {}),
    });
    expect(amount(corrected)?.sheets[0]?.toFile).toMatchObject([{ why: "AS_TEXT" }, { why: "CHANGED", rows: 1, lines: [{ line: 8 }] }]);
  });

  it("offers Camion for a word that contains it, and waits for a yes", () => {
    const result = run("01-vehicules-flotte.xlsx", { answers: answered, change: tanksFixed });
    const open = result.rows.filter((row) => row.state === "TO_FIX");
    expect(open.map((row) => row.original["assetClass"])).toEqual(Array(5).fill("camion benne"));
    expect(open[0]?.issues).toEqual([{ field: "assetClass", code: "UNKNOWN_CHOICE", suggestion: "TRUCK" }]);
    const accepted = run("01-vehicules-flotte.xlsx", {
      answers: answered,
      change: (row) => ({ corrections: { ...oneTank(row), ...(says(row, "camion benne") ? { assetClass: "TRUCK" } : {}) } }),
    });
    expect(accepted.counts).toMatchObject({ ready: 22, toFix: 0, leftOut: 1 });
    expect(accepted.line(open[0]?.line ?? 0)?.values).toMatchObject({ assetClass: "TRUCK", "custom.bodyType": "benne" });
  });

  it("leaves the hidden row out when the person says so", () => {
    const result = run("01-vehicules-flotte.xlsx", { answers: { ...answered, "hidden-rows": "LEAVE_OUT" } });
    expect(result.line(19)).toMatchObject({ state: "LEFT_OUT", reason: "HIDDEN", hidden: true });
    expect(result.counts).toMatchObject({ total: 23, leftOut: 2 });
  });

  it("plans the normal commands, with the reading on the day the title gives", () => {
    const result = run("01-vehicules-flotte.xlsx", { answers: { ...answered, "in-service": "SINCE_PURCHASE" } });
    const row = result.rows.find((candidate) => candidate.state === "READY");
    const plan = vehicleKind.plan(row?.values ?? {}, "7d1f3a56-3a53-4f0b-a1f6-0ad0f3b3a111", {
      refs: REFS, matched: new Set(), answers: {}, today: "2026-12-25", timezone: "Africa/Douala",
    });
    expect(plan).toMatchSnapshot();
  });

  it("gives the tank and the fuel type last, to the vehicle as the command before left it", () => {
    const planned = (values: Record<string, string | number>) =>
      vehicleKind.plan(values, "7d1f3a56-3a53-4f0b-a1f6-0ad0f3b3a111", { refs: REFS, matched: new Set(), answers: {}, today: "2026-12-25", timezone: "Africa/Douala" }).at(-1);
    expect(planned({ tankLitres: 400, commissionedOn: "2020-01-01" })).toMatchObject({ name: "update-asset-details", payload: { tankLitres: 400 }, after: "commission-asset" });
    const noService = planned({ fuelTypeCode: "DIESEL" });
    expect(noService).toMatchObject({ after: "register-asset", payload: { fuelTypeCode: "DIESEL" } });
    expect(updateAssetDetailsPayload.safeParse(noService?.payload).success).toBe(true);
    expect(planned({ odometer: 5, readingDate: "2026-01-01" })?.name).toBe("record-meter-reading");
  });
});

describe("a CSV exported from Excel", () => {
  const answered = { branch: "DLA", "asset-code": "PLATE", "in-service": "NOT_YET", "reading-date": "2026-11-30" };

  it("matches 18 rows and names the two that cannot be used as they stand", () => {
    const result = run("02-vehicules-export-excel.csv", { answers: answered });
    expect(result.counts).toEqual({ total: 18, ready: 16, toFix: 2, existing: 0, leftOut: 0, saved: 0 });
    expect(result.blankLines).toBe(2);
    expect(result.rows.filter((row) => row.state === "TO_FIX").map((row) => [row.line, row.issues])).toEqual([
      [9, [{ field: "odometer", code: "UNREADABLE" }]],
      [14, [{ field: "acquisitionDate", code: "UNREADABLE" }]],
    ]);
    expect(amount(result)?.sheets[0]?.file).toBe(351_450_000);
    expect(result.rows.reduce((sum, row) => sum + Number(row.values["odometer"] ?? 0), 0)).toBe(2_867_610);
  });

  it("takes a correction and keeps what the file said", () => {
    const result = run("02-vehicules-export-excel.csv", {
      answers: answered,
      change: (row) => (row.line === 9 ? { corrections: { odometer: null } } : row.line === 14 ? { corrections: { acquisitionDate: "29/02/2020" } } : {}),
    });
    expect(result.counts).toMatchObject({ ready: 18, toFix: 0 });
    expect(result.line(9)).toMatchObject({ original: { odometer: "HS" }, corrected: ["odometer"] });
    expect(result.line(14)?.values["acquisitionDate"]).toBe("2020-02-29");
  });

  it("asks before it copies a purchase date down into the empty cells under it", () => {
    // Lines 5 and 6 leave their date empty. Line 6 is corrected by hand.
    const emptied = (row: EvaluatedRowInput) =>
      row.line === 5 || row.line === 6
        ? {
            cells: row.cells.map((cell, index) => (index === dates ? null : cell)),
            ...(row.line === 6 ? { corrections: { acquisitionDate: "15/06/2021" } } : {}),
          }
        : {};
    const whole = run("02-vehicules-export-excel.csv", { answers: answered });
    expect(whole.questions.filter((question) => question.code.startsWith("fill-down."))).toEqual([]);
    const dates = whole.sheets[0]?.columns.find((column) => column.field === "acquisitionDate")?.index;

    const asked = run("02-vehicules-export-excel.csv", { answers: answered, change: emptied });
    const question = asked.questions.find((candidate) => candidate.code.startsWith("fill-down."));
    expect(question).toMatchObject({ rows: 1, options: [{ code: "COPY" }, { code: "LEAVE_EMPTY" }] });
    expect(question?.answer).toBeUndefined();
    expect(asked.line(5)?.values).not.toHaveProperty("acquisitionDate");

    const answer = (code: string) =>
      run("02-vehicules-export-excel.csv", { answers: { ...answered, [question?.code ?? ""]: code }, change: emptied });
    expect(answer("COPY").line(5)?.values["acquisitionDate"]).toBe(whole.line(4)?.values["acquisitionDate"]);
    expect(answer("COPY").line(6)?.values["acquisitionDate"]).toBe("2021-06-15");
    expect(answer("LEAVE_EMPTY").line(5)?.values).not.toHaveProperty("acquisitionDate");
  });

  it("asks for the branch instead of choosing one", () => {
    const result = run("02-vehicules-export-excel.csv");
    expect(result.questions.filter((question) => question.answer === undefined).map((question) => question.code)).toEqual([
      "asset-code", "branch", "in-service", "reading-date",
    ]);
    const single = run("02-vehicules-export-excel.csv", { refs: { onlyBranch: "DLA" } });
    expect(single.questions.map((question) => question.code)).not.toContain("branch");
    expect(single.line(2)?.values["branch"]).toBe("DLA");
  });

  it("recognises vehicles that are already in ROUTIQ by their plate, however it is typed", () => {
    const first = run("02-vehicules-export-excel.csv", { answers: answered });
    const plate = String(first.line(2)?.values["registrationNumber"]);
    const result = run("02-vehicules-export-excel.csv", {
      answers: answered,
      refs: { existing: [{ id: "a1", assetCode: "OTHER", plate: plate.toLowerCase().replace(/ /g, "-"), chassis: null }] },
    });
    expect(result.line(2)).toMatchObject({ state: "EXISTING", existingId: "a1" });
    expect(result.counts).toMatchObject({ existing: 1, total: 18 });
  });

  it("asks only about vehicles that are not in ROUTIQ yet, and nothing when none is left", () => {
    const vehicles = run("02-vehicules-export-excel.csv").rows.flatMap((row, index) =>
      row.values["registrationNumber"] === undefined
        ? []
        : [{ id: `a${index}`, assetCode: `V${index}`, plate: String(row.values["registrationNumber"]), chassis: null }],
    );
    expect(vehicles).toHaveLength(18);
    const some = run("02-vehicules-export-excel.csv", { refs: { existing: vehicles.slice(2) } });
    expect(some.counts).toMatchObject({ existing: 16 });
    expect(new Set(some.questions.map((question) => question.rows))).toEqual(new Set([2]));
    const none = run("02-vehicules-export-excel.csv", { refs: { existing: vehicles } });
    expect(none.counts).toMatchObject({ existing: 18 });
    expect(none.questions).toEqual([]);
  });

  it("names an unreadable purchase date once, and asks for the service day only when there is no date", () => {
    const answers = { ...answered, "in-service": "SINCE_PURCHASE" };
    const unreadable = run("02-vehicules-export-excel.csv", { answers });
    expect(unreadable.line(14)?.issues).toEqual([{ field: "acquisitionDate", code: "UNREADABLE" }]);
    const emptied = run("02-vehicules-export-excel.csv", {
      answers,
      change: (row) => (row.line === 14 ? { corrections: { acquisitionDate: null } } : {}),
    });
    expect(emptied.line(14)?.issues).toEqual([{ field: "commissionedOn", code: "REQUIRED" }]);
  });
});

describe("the ROUTIQ template", () => {
  it("is read whole, with only the service date left to ask", () => {
    const result = run("09-vehicules-modele-propre.csv", { answers: { "in-service": "NOT_YET" } });
    expect(result.questions.filter((question) => question.answer === undefined)).toEqual([]);
    expect(result.counts).toEqual({ total: 12, ready: 12, toFix: 0, existing: 0, leftOut: 0, saved: 0 });
    expect(amount(result)?.ready).toBe(311_400_000);
    expect(result.rows.map((row) => row.values["assetCode"])).toEqual(
      Array.from({ length: 12 }, (_, index) => `VH${String(index + 1).padStart(3, "0")}`),
    );
  });

  it("refuses a code another vehicle has, and a second row that says something else", () => {
    const taken = run("09-vehicules-modele-propre.csv", {
      answers: { "in-service": "NOT_YET" },
      refs: { existing: [{ id: "a1", assetCode: "vh001", plate: "ZZ 999 ZZ", chassis: null }] },
    });
    expect(taken.line(2)).toMatchObject({ state: "TO_FIX", issues: [{ field: "assetCode", code: "TAKEN" }] });
    const differs = run("09-vehicules-modele-propre.csv", {
      answers: { "in-service": "NOT_YET" },
      change: (row) => (row.line === 3 ? { corrections: { assetCode: "VH001" } } : {}),
    });
    expect(differs.line(3)).toMatchObject({ state: "TO_FIX", issues: [{ code: "REPEAT_DIFFERS", other: { line: 2 } }] });
  });

  it("does not offer a branch the person cannot write to", () => {
    const result = run("09-vehicules-modele-propre.csv", { refs: { branches: [branch("YDE", "Yaoundé")] } });
    expect(result.counts).toMatchObject({ ready: 0, toFix: 12 });
    expect(result.line(2)?.issues).toEqual([{ field: "branch", code: "UNKNOWN_CHOICE" }]);
  });
});

it("writes a plate the usual way", () => {
  expect(["lt.318.ef", "LT318EF", "LT-318-EF", " lt 318 ef "].map(tidyPlate)).toEqual(Array(4).fill("LT 318 EF"));
  expect(tidyPlate("ce tr 1234")).toBe("CE TR 1234");
});
