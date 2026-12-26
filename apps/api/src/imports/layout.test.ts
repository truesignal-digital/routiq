import { describe, expect, it } from "vitest";
import type { Cell, SheetRow } from "./file/cell.js";
import type { ImportField } from "./kind.js";
import { withheldColumns } from "./layout.js";

const cell = (value: string | number): Cell => (typeof value === "number" ? { kind: "number", number: value } : { kind: "text", text: value });
const sheet = (...lines: (string | number)[][]): SheetRow[] => lines.map((cells, index) => ({ line: index + 1, hidden: false, cells: cells.map(cell) }));
const FIELDS: ImportField[] = [
  { code: "day", type: "date", names: ["Date"] },
  { code: "amount", type: "amount", names: ["Montant"] },
];
const withheld = (...lines: (string | number)[][]) => [...withheldColumns(sheet(...lines), 1, FIELDS)];

describe("columns that name pay or a secret", () => {
  it.each(["Salaire", "Salaire net (FCFA)", "Paie", "Paye", "PAYE", "Rémunération", "Salary", "Appointements", "Code PIN", "Code secret", "Mot de passe"])("keeps %s out", (heading) => {
    expect(withheld(["Nom", heading], ["Baobab", 95_000])).toEqual([1]);
  });

  it.each(["Payé par", "PAYÉ PAR", "PAYE PAR", "Payé à", "Payé le", "Montant payé"])("reads %s, which only says that something was paid", (heading) => {
    expect(withheld(["Date", heading], ["12/03/2026", "Espèces"])).toEqual([]);
  });

  it("reads a column of expenses in which one line is a wage", () => {
    expect(withheld(["Date", "Libellé", "Montant"], ["12/03/2026", "Salaire", 95_000])).toEqual([]);
  });

  it("finds a heading beside a year", () => {
    expect(withheld(["Personnel"], ["Nom", "Salaire", 2026], ["Baobab", 95_000, 95_000])).toEqual([1]);
  });

  it("reads the dates of expenses that stand under a title of their own", () => {
    expect(withheld(["Date", "Montant"], ["Salaires"], ["12/03/2026", 95_000])).toEqual([]);
  });

  it("keeps an amount out when a line beside its heading says it is pay", () => {
    expect(withheld(["Date", "Montant"], ["", "Salaires"], ["12/03/2026", 95_000])).toEqual([1]);
  });

  it("finds a heading that stands on another line than the one the person chose", () => {
    expect(withheld(["Personnel", "Mars"], ["Nom", "Salaire"], ["Baobab", 95_000])).toEqual([1]);
  });
});
