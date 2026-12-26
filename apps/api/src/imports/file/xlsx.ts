import { unzipSync } from "fflate";
import {
  assertWithinLimits,
  ImportFileError,
  MAX_COLUMNS,
  MAX_OPENED_BYTES,
  MAX_SHEETS,
  storableText, textCell,
  trimRow,
  type Cell,
  type Sheet,
} from "./cell.js";
import { attribute, walkXml } from "./xml.js";

const READ_PARTS = /^(?:_rels\/\.rels|.*\.rels|.*workbook[^/]*\.xml|.*sharedStrings[^/]*\.xml|.*styles[^/]*\.xml|.*worksheets\/[^/]+\.xml)$/i;

/** Number formats Excel numbers itself that show a day. */
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

type Shown = { as: "number" } | { as: "date" } | { as: "padded"; digits: number };

/**
 * Reads an .xlsx workbook, telling apart what a table reader usually hides:
 * hidden rows and sheets, cells in error, and formulas without a result.
 */
export function readXlsx(bytes: Uint8Array): Sheet[] {
  const parts = unzipParts(bytes);
  const workbookPath = targetOfType(relations(parts, "_rels/.rels"), "/officeDocument") ?? "xl/workbook.xml";
  const workbookXml = parts.get(workbookPath);
  if (workbookXml === undefined) {
    // An .ods file and an .xlsb workbook are zips too, without the parts we read.
    throw new ImportFileError("IMPORT_FILE_OLD_FORMAT");
  }
  const links = relations(parts, relationsPath(workbookPath));
  const sharedStrings = readSharedStrings(parts.get(targetOfType(links, "/sharedStrings") ?? ""));
  const formats = readFormats(parts.get(targetOfType(links, "/styles") ?? ""));

  const found: { name: string; hidden: boolean; path: string }[] = [];
  let from1904 = false;
  walkXml(workbookXml, {
    open(name, attributes) {
      if (name === "workbookPr") from1904 = ["1", "true"].includes(attribute(attributes, "date1904") ?? "");
      if (name !== "sheet") return;
      const link = links.get(attribute(attributes, "id") ?? "");
      if (link === undefined || !link.type.endsWith("/worksheet")) return;
      const state = attribute(attributes, "state") ?? "visible";
      found.push({ name: storableText(attribute(attributes, "name") ?? ""), hidden: state !== "visible", path: link.target });
    },
    close() {},
    text() {},
  });
  if (found.length > MAX_SHEETS) {
    throw new ImportFileError("IMPORT_FILE_TOO_LARGE", { sheets: found.length, maxSheets: MAX_SHEETS });
  }

  return found.map(({ name, hidden, path }) => {
    const xml = parts.get(path);
    if (xml === undefined) throw new ImportFileError("IMPORT_FILE_UNREADABLE");
    const sheet = { name, hidden, rows: readRows(xml, sharedStrings, formats, from1904) };
    assertWithinLimits(sheet);
    return sheet;
  });
}

function unzipParts(bytes: Uint8Array): Map<string, string> {
  let total = 0;
  const files = unzipSync(bytes, {
    filter(file) {
      if (!READ_PARTS.test(file.name)) return false;
      total += file.originalSize;
      if (total > MAX_OPENED_BYTES) {
        throw new ImportFileError("IMPORT_FILE_TOO_LARGE", { maxMegabytes: MAX_OPENED_BYTES / 1_000_000 });
      }
      return true;
    },
  });
  return new Map(
    Object.entries(files).map(([name, content]) => {
      const encoding = content[0] === 0xff && content[1] === 0xfe ? "utf-16le" : "utf-8";
      return [name, new TextDecoder(encoding).decode(content)];
    }),
  );
}

type Relations = Map<string, { type: string; target: string }>;

function relationsPath(path: string): string {
  const slash = path.lastIndexOf("/") + 1;
  return `${path.slice(0, slash)}_rels/${path.slice(slash)}.rels`;
}

function relations(parts: ReadonlyMap<string, string>, path: string): Relations {
  const links: Relations = new Map();
  const xml = parts.get(path);
  if (xml === undefined) return links;
  const folder = path.slice(0, path.lastIndexOf("_rels/"));
  walkXml(xml, {
    open(name, attributes) {
      const id = attribute(attributes, "Id");
      const target = attribute(attributes, "Target");
      if (name !== "Relationship" || id === undefined || target === undefined) return;
      links.set(id, {
        type: attribute(attributes, "Type") ?? "",
        target: target.startsWith("/") ? target.slice(1) : new URL(target, `x:/${folder}`).pathname.slice(1),
      });
    },
    close() {},
    text() {},
  });
  return links;
}

function targetOfType(links: Relations, type: string): string | undefined {
  return [...links.values()].find((link) => link.type.endsWith(type))?.target;
}

function readSharedStrings(xml: string | undefined): string[] {
  const strings: string[] = [];
  if (xml === undefined) return strings;
  let current = "";
  let inText = false;
  let phonetic = false;
  walkXml(xml, {
    open(name) {
      if (name === "si") current = "";
      if (name === "rPh") phonetic = true;
      if (name === "t") inText = true;
    },
    close(name) {
      if (name === "si") strings.push(unescapeExcel(current));
      if (name === "rPh") phonetic = false;
      if (name === "t") inText = false;
    },
    text(text) {
      if (inText && !phonetic) current += text;
    },
  });
  return strings;
}

/** Excel writes control characters as _x000D_. */
function unescapeExcel(text: string): string {
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** How each cell style shows its number, by style index. */
function readFormats(xml: string | undefined): Shown[] {
  const custom = new Map<number, string>();
  const styles: Shown[] = [];
  if (xml === undefined) return styles;
  let inCellStyles = false;
  walkXml(xml, {
    open(name, attributes) {
      if (name === "numFmt") {
        custom.set(Number(attribute(attributes, "numFmtId")), attribute(attributes, "formatCode") ?? "");
      }
      if (name === "cellXfs") inCellStyles = true;
      if (name === "xf" && inCellStyles) {
        const id = Number(attribute(attributes, "numFmtId") ?? 0);
        styles.push(shownAs(id, custom.get(id)));
      }
    },
    close(name) {
      if (name === "cellXfs") inCellStyles = false;
    },
    text() {},
  });
  return styles;
}

function shownAs(id: number, code: string | undefined): Shown {
  if (code === undefined) return BUILT_IN_DATES.has(id) ? { as: "date" } : { as: "number" };
  // Only the letters outside quotes, brackets and escapes are part of the format.
  const letters = code.replace(/"[^"]*"|\[[^\]]*\]|\\.|_./g, "").split(";")[0] ?? "";
  if (/^0{2,}$/.test(letters)) return { as: "padded", digits: letters.length };
  if (/general|standard/i.test(letters)) return { as: "number" };
  if (/[yd]/i.test(letters) || (/m/i.test(letters) && !/[hs]/i.test(letters))) return { as: "date" };
  return { as: "number" };
}

/** The last row an Excel sheet can have. */
const LAST_LINE = 1_048_576;

function readRows(xml: string, strings: readonly string[], formats: readonly Shown[], from1904: boolean): Sheet["rows"] {
  const rows: Sheet["rows"] = [];
  const seen = new Set<number>();
  let line = 0;
  let hidden = false;
  let cells: (Cell | null)[] = [];
  let column = -1;
  let type = "n";
  let style = 0;
  let value = "";
  let hasValue = false;
  let hasFormula = false;
  let reading = false;
  let phonetic = false;

  walkXml(xml, {
    open(name, attributes) {
      switch (name) {
        case "row":
          line = Number(attribute(attributes, "r") ?? line + 1);
          if (!Number.isInteger(line) || line < 1 || line > LAST_LINE || seen.has(line)) throw new ImportFileError("IMPORT_FILE_UNREADABLE");
          seen.add(line);
          hidden = ["1", "true"].includes(attribute(attributes, "hidden") ?? "");
          cells = [];
          column = -1;
          break;
        case "c": {
          const reference = attribute(attributes, "r");
          column = reference === undefined ? column + 1 : columnOf(reference);
          type = attribute(attributes, "t") ?? "n";
          style = Number(attribute(attributes, "s") ?? 0);
          value = "";
          hasValue = false;
          hasFormula = false;
          break;
        }
        case "f":
          hasFormula = true;
          break;
        case "v":
          hasValue = true;
          reading = true;
          break;
        case "t":
          reading = !phonetic;
          break;
        case "rPh":
          phonetic = true;
          break;
        default:
      }
    },
    close(name) {
      switch (name) {
        case "v":
        case "t":
          reading = false;
          break;
        case "rPh":
          phonetic = false;
          break;
        case "c": {
          const cell = toCell({ type, value, hasValue, hasFormula }, strings, formats[style], from1904);
          if (cell === null) break;
          if (column >= MAX_COLUMNS) {
            throw new ImportFileError("IMPORT_FILE_TOO_LARGE", { columns: column + 1, maxColumns: MAX_COLUMNS });
          }
          cells[column] = cell;
          break;
        }
        case "row": {
          const kept = trimRow(cells);
          if (kept.length > 0) rows.push({ line, hidden, cells: kept });
          break;
        }
        default:
      }
    },
    text(text) {
      if (reading) value += text;
    },
  });
  return rows;
}

function columnOf(reference: string): number {
  let column = 0;
  for (const letter of /^[A-Z]+/i.exec(reference)?.[0].toUpperCase() ?? "A") {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  return column - 1;
}

function toCell(
  found: { type: string; value: string; hasValue: boolean; hasFormula: boolean },
  strings: readonly string[],
  shown: Shown | undefined,
  from1904: boolean,
): Cell | null {
  const { type, value } = found;
  // A formula whose result is an empty text is empty. Any other formula without a result was never calculated.
  if (found.hasFormula && value === "" && !(type === "str" && found.hasValue)) return { kind: "uncalculated" };
  if (value === "") return null;
  switch (type) {
    case "s": {
      const text = strings[Number(value)];
      if (text === undefined) throw new ImportFileError("IMPORT_FILE_UNREADABLE");
      return textCell(text);
    }
    case "str":
    case "inlineStr":
      return textCell(unescapeExcel(value));
    case "e":
      return { kind: "error", text: storableText(value) };
    case "b":
      return { kind: "text", text: value === "1" ? "VRAI" : "FAUX" };
    case "d":
      return isoCell(value);
    default: {
      const number = Number(value);
      if (!Number.isFinite(number)) return textCell(value);
      if (shown?.as === "date") return dateCell(number, from1904) ?? { kind: "number", number };
      if (shown?.as === "padded" && Number.isInteger(number) && number >= 0) {
        return { kind: "text", text: String(number).padStart(shown.digits, "0") };
      }
      // Excel shows 15 digits; more is noise from its own arithmetic.
      return { kind: "number", number: Number(number.toPrecision(15)) };
    }
  }
}

function isoCell(value: string): Cell | null {
  const found = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(value);
  if (found?.[1] === undefined) return textCell(value);
  return withTime(found[1], found[2]);
}

function withTime(date: string, time: string | undefined): Cell {
  return time === undefined || time === "00:00" ? { kind: "date", date } : { kind: "date", date, time };
}

const DAY_MS = 86_400_000;
/** The last day Excel knows, 31 December 9999. */
const LAST_SERIAL = 2_958_465;

function dateCell(serial: number, from1904: boolean): Cell | undefined {
  if (serial < 0 || serial > LAST_SERIAL) return undefined;
  // Excel believes 29 February 1900 existed, so its days before 1 March 1900 are one lower.
  const start = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
  const iso = new Date(start + Math.round(serial * 1440) * (DAY_MS / 1440)).toISOString();
  return withTime(iso.slice(0, 10), iso.slice(11, 16));
}
