import { assertStorable, ImportFileError, type Sheet } from "./cell.js";
import { readCsv } from "./csv.js";
import { readXlsx } from "./xlsx.js";

export const IMPORT_FILE_MAX_BYTES = 10_000_000;
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const CSV_MIME = "text/csv";

export interface ReadFile {
  mimeType: typeof XLSX_MIME | typeof CSV_MIME;
  sheets: Sheet[];
}

const starts = (bytes: Uint8Array, mark: readonly number[]) => mark.every((byte, index) => bytes[index] === byte);

/**
 * Reads a company's own Excel or CSV file. The content decides what it is, not
 * its name. Throws ImportFileError with a reason the person can act on.
 */
export function readImportFile(bytes: Uint8Array, fileName: string): ReadFile {
  if (bytes.length > IMPORT_FILE_MAX_BYTES) {
    throw new ImportFileError("IMPORT_FILE_TOO_LARGE", { maxMegabytes: IMPORT_FILE_MAX_BYTES / 1_000_000 });
  }
  const file = read(bytes, fileName);
  if (file.sheets.every((sheet) => sheet.rows.length === 0)) throw new ImportFileError("IMPORT_FILE_EMPTY");
  assertStorable(file.sheets);
  return file;
}

function read(bytes: Uint8Array, fileName: string): ReadFile {
  if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    // Excel puts a password-protected workbook inside the old container format.
    const locked = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes("EncryptedPackage", 0, "utf16le");
    throw new ImportFileError(locked ? "IMPORT_FILE_PASSWORD" : "IMPORT_FILE_OLD_FORMAT");
  }
  if (starts(bytes, [0x50, 0x4b])) {
    try {
      return { mimeType: XLSX_MIME, sheets: readXlsx(bytes) };
    } catch (error) {
      if (error instanceof ImportFileError) throw error;
      throw new ImportFileError("IMPORT_FILE_UNREADABLE");
    }
  }
  // Some programs save a web page or XML under an Excel name.
  if (/^\s*<(?:!doctype|html|table|\?xml|meta)/i.test(Buffer.from(bytes.subarray(0, 200)).toString("latin1").replace(/^ï»¿/, ""))) {
    throw new ImportFileError("IMPORT_FILE_OLD_FORMAT");
  }
  return { mimeType: CSV_MIME, sheets: [readCsv(bytes, fileName.replace(/\.[^.]*$/, ""))] };
}
