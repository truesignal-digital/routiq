import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ImportFileError, type Cell } from "./cell.js";
import { readImportFile } from "./read-file.js";

const sample = (name: string) => readFileSync(new URL(`../samples/${name}`, import.meta.url));
const read = (name: string) => readImportFile(sample(name), name).sheets;
const show = (cell: Cell | null | undefined): string | number | null =>
  cell == null
    ? null
    : cell.kind === "number"
      ? cell.number
      : cell.kind === "date"
        ? [cell.date, cell.time].filter(Boolean).join(" ")
        : cell.kind === "uncalculated"
          ? "?"
          : cell.text;
const problem = (bytes: Uint8Array, name = "x") => {
  try {
    readImportFile(bytes, name);
  } catch (error) {
    if (error instanceof ImportFileError) return { code: error.code, ...error.metadata };
    throw error;
  }
  return undefined;
};

/** A one-sheet workbook with the given sheet XML. */
function workbook(sheet: string, extra: Record<string, string> = {}): Uint8Array {
  const parts: Record<string, string> = {
    "_rels/.rels": `<Relationships><Relationship Id="r1" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook><sheets><sheet name="A &gt; B" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Type="x/worksheet" Target="/xl/worksheets/s.xml"/><Relationship Id="r2" Type="x/styles" Target="styles.xml"/></Relationships>`,
    "xl/worksheets/s.xml": `<x:worksheet><x:sheetData>${sheet}</x:sheetData></x:worksheet>`,
    ...extra,
  };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])));
}
const cellsOf = (bytes: Uint8Array) => readImportFile(bytes, "x.xlsx").sheets[0]?.rows.map((row) => row.cells.map(show));

describe("Excel files", () => {
  it("keeps the row numbers, the hidden row and the kind of each cell", () => {
    const [fleet, legend] = read("01-vehicules-flotte.xlsx");
    expect([fleet?.name, legend?.name]).toEqual(["Flotte", "Légende"]);
    const rows = fleet?.rows ?? [];
    expect(rows.filter((row) => row.hidden).map((row) => row.line)).toEqual([19]);
    expect(rows.map((row) => row.line)).not.toContain(14);
    expect(rows.find((row) => row.line === 6)?.cells.map(show)).toEqual([
      1, "LT 123 AB", "Mercedes-Benz Actros 2640", "Camion", "2008", 400, "315/80 R22.5", 98000, "2009-01-01",
      "18\u00a0500\u00a0000 FCFA", "Douala",
    ]);
    expect(rows.find((row) => row.line === 8)?.cells[8]).toEqual({ kind: "text", text: "23/03/2019" });
    expect(rows.find((row) => row.line === 30)?.cells[8]).toEqual({ kind: "date", date: "2019-03-23" });
  });

  it("counts from 1904 when the workbook does", () => {
    const dates = (read("05-personnel.xlsx")[0]?.rows ?? []).flatMap((row) =>
      row.cells.flatMap((cell) => (cell?.kind === "date" ? [cell.date] : [])),
    );
    expect(dates.sort()[0]).toBe("2014-01-01");
  });

  it("reports a formula without a result, and never reads it as zero", () => {
    const cells = read("11-formules-sans-resultat.xlsx").flatMap((sheet) => sheet.rows.flatMap((row) => row.cells));
    expect(cells.filter((cell) => cell?.kind === "uncalculated")).toHaveLength(10);
    expect(cells).not.toContainEqual({ kind: "number", number: 0 });
  });

  it("names cells in error and hidden sheets", () => {
    const stock = read("03-stock-magasins.xlsx").flatMap((sheet) => sheet.rows.flatMap((row) => row.cells));
    expect(stock.some((cell) => cell?.kind === "error" && cell.text === "#VALUE!")).toBe(true);
    expect(read("08-tout-ensemble.xlsx").filter((sheet) => sheet.hidden).map((sheet) => sheet.name)).toEqual(["Ancien 2019"]);
  });

  it("reads prefixes, inline text, empty text results, booleans and leading zeros", () => {
    const styles = `<styleSheet><numFmts><numFmt numFmtId="170" formatCode="0000"/><numFmt numFmtId="171" formatCode="[$-40C]d\\ mmm\\ yyyy;@"/><numFmt numFmtId="172" formatCode="#,##0&quot; dollars&quot;"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="172"/><xf numFmtId="22"/></cellXfs></styleSheet>`;
    const row = `<x:row><x:c t="inlineStr"><x:is><x:r><x:t>a&amp;</x:t></x:r><x:r><x:t>b</x:t></x:r></x:is></x:c><x:c t="str"><x:f>IF(1,"")</x:f><x:v></x:v></x:c><x:c t="b"><x:v>1</x:v></x:c><x:c s="1"><x:v>42</x:v></x:c><x:c s="2"><x:v>45292</x:v></x:c><x:c s="3"><x:v>45292</x:v></x:c><x:c s="4"><x:v>45292.5</x:v></x:c><x:c r="J1"><x:v>0.30000000000000004</x:v></x:c></x:row>`;
    const file = workbook(row, { "xl/styles.xml": styles });
    expect(readImportFile(file, "x").sheets[0]?.name).toBe("A > B");
    expect(cellsOf(file)).toEqual([["a&b", null, "VRAI", "0042", "2024-01-01", 45292, "2024-01-01 12:00", null, null, 0.3]]);
  });

  it("leaves out the characters the database refuses, wherever the file holds them", () => {
    const row = `<x:row><x:c t="inlineStr"><x:is><x:t>LT&#0; 1_x0000_&#xD800;</x:t></x:is></x:c><x:c t="e"><x:v>#N&#0;/A</x:v></x:c><x:c t="str"><x:v>&#0;</x:v></x:c><x:c><x:v>3</x:v></x:c></x:row>`;
    const file = workbook(row, { "xl/workbook.xml": `<workbook><sheets><sheet name="Parc&#0; 🚚" r:id="r1"/></sheets></workbook>` });
    expect(readImportFile(file, "x").sheets[0]?.name).toBe("Parc 🚚");
    expect(cellsOf(file)).toEqual([["LT 1", "#N/A", null, 3]]);
  });

  it("refuses row numbers that are not numbers or come twice", () => {
    const row = (number: string) => `<x:row r="${number}"><x:c><x:v>1</x:v></x:c></x:row>`;
    for (const rows of [row("x"), row("0"), row("1.5"), row("9999999999"), row("4") + row("4")]) {
      expect(problem(workbook(rows))).toEqual({ code: "IMPORT_FILE_UNREADABLE" });
    }
    expect(readImportFile(workbook(row("4") + row("9")), "x").sheets[0]?.rows.map(({ line }) => line)).toEqual([4, 9]);
  });

  it("refuses what it cannot read whole, with a reason", () => {
    expect(problem(sample("10-ancien-excel-97.xls"))).toEqual({ code: "IMPORT_FILE_OLD_FORMAT" });
    expect(problem(strToU8("<html><table>"))).toEqual({ code: "IMPORT_FILE_OLD_FORMAT" });
    expect(problem(zipSync({ "content.xml": strToU8("<a/>") }))).toEqual({ code: "IMPORT_FILE_OLD_FORMAT" });
    expect(problem(sample("01-vehicules-flotte.xlsx").subarray(0, 4000))).toEqual({ code: "IMPORT_FILE_UNREADABLE" });
    expect(problem(workbook(`<!DOCTYPE x [<!ENTITY a "b">]>`))).toEqual({ code: "IMPORT_FILE_UNREADABLE" });
    expect(problem(workbook(""))).toEqual({ code: "IMPORT_FILE_EMPTY" });
    const row = `<x:row><x:c><x:v>1</x:v></x:c></x:row>`;
    expect(problem(workbook(row.repeat(2001)))).toMatchObject({ code: "IMPORT_FILE_TOO_LARGE", rows: 2001, maxRows: 2000 });
    expect(problem(workbook(" ".repeat(41_000_000)))).toEqual({ code: "IMPORT_FILE_TOO_LARGE", maxMegabytes: 40 });
  });

  it("refuses a small file whose one long text fills thousands of cells", () => {
    const row = `<x:row>${`<x:c t="s"><x:v>0</x:v></x:c>`.repeat(200)}</x:row>`;
    const file = workbook(row.repeat(500), {
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Type="x/worksheet" Target="/xl/worksheets/s.xml"/><Relationship Id="r2" Type="x/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst><si><t>${"a".repeat(1000)}</t></si></sst>`,
    });
    expect(file.length).toBeLessThan(100_000);
    expect(problem(file)).toEqual({ code: "IMPORT_FILE_TOO_LARGE", maxMegabytes: 40 });
  });

  it("tells a locked workbook from an old one", () => {
    const locked = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.from("EncryptedPackage", "utf16le")]);
    expect(problem(locked)).toEqual({ code: "IMPORT_FILE_PASSWORD" });
  });
});

describe("text files", () => {
  it("reads Windows text, the sep line, and a quoted line break as one row", () => {
    const rows = read("02-vehicules-export-excel.csv")[0]?.rows ?? [];
    expect(rows[0]).toMatchObject({ line: 1 });
    expect(rows).toHaveLength(19);
    expect(rows.find((row) => row.line === 5)?.cells.at(-1)).toEqual({ kind: "text", text: "Pare-brise fêlé ;\nà remplacer" });
    expect(rows.map((row) => row.line)).not.toContain(8);
    expect(rows.flatMap((row) => row.cells.map(show))).toContain('Dit "le Vieux"');
  });

  it("reads UTF-8 with a mark and Excel's Unicode text with tabs", () => {
    expect(show(read("09-vehicules-modele-propre.csv")[0]?.rows[0]?.cells[0])).toBe("Code de l'actif");
    expect(read("04-fournisseurs-texte-unicode.csv")[0]?.rows).toHaveLength(16);
    expect(read("07-depenses-logiciel-anglais.csv")[0]?.rows).toHaveLength(63);
  });

  it("is not fooled by commas inside semicolon rows", () => {
    expect(readImportFile(strToU8("a;b\n1,5;2,5\n3,5;4,5"), "x.csv").sheets[0]?.rows[1]?.cells.map(show)).toEqual(["1,5", "2,5"]);
  });

  it("refuses an unclosed quote instead of losing the rows after it", () => {
    expect(problem(strToU8('a;b\n"1;2\n3;4'))).toEqual({ code: "IMPORT_FILE_UNREADABLE", unclosedQuoteLine: 2 });
  });
});
