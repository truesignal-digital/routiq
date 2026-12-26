import type { ImportResponse, ImportRow } from "@routiq/contracts";

export const IMPORT_ID = "0b9d0c1e-0000-4000-8000-000000000001";
export const ROW_ID = "0b9d0c1e-0000-4000-8000-0000000000a1";

const examples = { registrationNumber: "LT 482 KB", assetClass: "camion benne", acquisitionAmount: "28 500 000" };

/** A draft import of three vehicles, as the server reads it: one row to fix, one question open. */
export function openImport(overrides: Partial<ImportResponse> = {}): ImportResponse {
  return {
    id: IMPORT_ID,
    kind: "VEHICLES",
    fileName: "flotte.xlsx",
    status: "DRAFT",
    preparedBy: "Awa Direction",
    createdAt: "2026-12-20T08:00:00.000Z",
    rowVersion: 3,
    mayConfirm: true,
    sheets: [
      {
        position: 0,
        name: "Parc",
        hidden: false,
        included: true,
        headerLine: 4,
        rows: 3,
        columns: [
          { index: 0, heading: "Immat", field: "registrationNumber", sure: true, examples: [examples.registrationNumber] },
          { index: 1, heading: "Genre", field: "assetClass", sure: false, examples: [examples.assetClass] },
          { index: 2, heading: "Prix", field: "acquisitionAmount", sure: true, examples: [examples.acquisitionAmount] },
          { index: 3, heading: "Chauffeur", field: null, sure: false, examples: ["Paul"] },
        ],
        firstLines: [
          { line: 1, cells: ["PARC AUTOMOBILE"] },
          { line: 4, cells: ["Immat", "Genre", "Prix", "Chauffeur"] },
        ],
      },
    ],
    fields: [
      { code: "registrationNumber", type: "text", required: true },
      {
        code: "assetClass",
        type: "choice",
        required: true,
        choices: [
          { code: "TRUCK", labelFr: "Camion", labelEn: "Truck" },
          { code: "BUS", labelFr: "Bus", labelEn: "Bus" },
        ],
      },
      { code: "acquisitionAmount", type: "amount" },
    ],
    questions: [{ code: "branch", type: "choice", options: [{ code: "DLA", labelFr: "Douala", labelEn: "Douala" }, { code: "YDE", labelFr: "Yaoundé", labelEn: "Yaoundé" }], rows: 3 }],
    counts: { total: 3, ready: 2, waiting: 0, toFix: 1, existing: 0, leftOut: 0, saved: 0 },
    blankLines: 0,
    otherLines: 1,
    differing: 0,
    totals: [
      {
        field: "acquisitionAmount",
        ready: 41_500_000,
        saved: 0,
        sheets: [
          {
            sheet: 0,
            printed: 60_000_000,
            toFile: [{ why: "AS_TEXT", amount: 10_000_000, rows: 1, lines: [{ sheet: 0, line: 6, amount: 10_000_000 }] }],
            file: 70_000_000,
            toReady: [{ why: "TO_FIX", amount: -28_500_000, rows: 1, lines: [{ sheet: 0, line: 8, amount: -28_500_000 }] }],
            ready: 41_500_000,
          },
        ],
        unknown: { rows: 0, lines: [] },
      },
    ],
    problems: [],
    groups: [{ values: { assetClass: "BUS" }, rows: 2 }],
    behind: [{ why: "TO_FIX", rows: 1, lines: [{ sheet: 0, line: 8 }] }],
    compared: [],
    ...overrides,
  };
}

/** Line 8: a vehicle type the company does not have. */
export function importRow(overrides: Partial<ImportRow> = {}): ImportRow {
  return {
    id: ROW_ID,
    sheet: 0,
    line: 8,
    hidden: false,
    state: "TO_FIX",
    original: { ...examples },
    values: { registrationNumber: "LT 482 KB", acquisitionAmount: 28_500_000 },
    corrected: {},
    issues: [{ field: "assetClass", code: "UNKNOWN_CHOICE" }],
    notes: [],
    ...overrides,
  };
}
