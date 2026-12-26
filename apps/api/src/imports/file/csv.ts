import { assertWithinLimits, ImportFileError, textCell, trimRow, type Sheet } from "./cell.js";

const SEPARATORS = [";", "\t", ",", "|"] as const;

/** Reads a text table. `name` stands in for the sheet name a CSV does not have. */
export function readCsv(bytes: Uint8Array, name: string): Sheet {
  let text = decode(bytes);
  // Excel reads this first line as an instruction and does not count it as a row.
  const instruction = /^sep=(.)\r?\n/i.exec(text);
  if (instruction !== null) text = text.slice(instruction[0].length);
  const records = split(text, instruction?.[1] ?? separatorOf(text));
  const rows = records.flatMap((record, index) => {
    const cells = trimRow(record.map(textCell));
    return cells.length === 0 ? [] : [{ line: index + 1, hidden: false, cells }];
  });
  const sheet = { name, hidden: false, rows };
  assertWithinLimits(sheet);
  return sheet;
}

/** A byte mark decides; without one, text that is not valid UTF-8 comes from Excel on Windows. */
function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.includes(0)) throw new ImportFileError("IMPORT_FILE_UNREADABLE");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * The separator that cuts the most rows into the same number of columns. Rows
 * that do not fit weigh heavily, or the commas of "12,5" win over a semicolon.
 */
function separatorOf(text: string): string {
  const sample = text.slice(0, 20_000);
  let best: { separator: string; score: number } = { separator: ";", score: 0 };
  for (const separator of SEPARATORS) {
    const widths = new Map<number, number>();
    const records = split(sample, separator, true).slice(0, 50);
    for (const record of records) {
      if (record.length > 1) widths.set(record.length, (widths.get(record.length) ?? 0) + 1);
    }
    for (const [width, count] of widths) {
      const score = (width - 1) * (count / records.length) ** 2;
      if (score > best.score) best = { separator, score };
    }
  }
  return best.separator;
}

/** Quoted cells may hold the separator, a line break or a doubled quote. */
function split(text: string, separator: string, sample = false): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (char === separator) {
      record.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      record.push(cell);
      records.push(record);
      record = [];
      cell = "";
    } else cell += char;
  }
  // An unclosed quote swallows every row after it, so the rest of the file cannot be trusted.
  if (quoted && !sample) throw new ImportFileError("IMPORT_FILE_UNREADABLE", { unclosedQuoteLine: records.length + 1 });
  if (cell !== "" || record.length > 0) records.push([...record, cell]);
  return records;
}
