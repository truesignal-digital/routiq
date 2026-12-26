import { COMPANY_SETTINGS_ROLES, setImportColumnsPayload, type SetImportColumnsPayload } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { importSheets } from "../db/schema.js";
import { changeImport, openImport, unknownReference } from "../imports/change.js";
import type { SheetColumn } from "../imports/layout.js";
import type { LoadedImport } from "../imports/load.js";
import { sheetColumns } from "../imports/prepare.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";

type SheetChange = SetImportColumnsPayload["sheets"][number];

/** Which sheets to read, where their headings are, and what each column means. */
const setImportColumns: CommandDefinition<SetImportColumnsPayload> = {
  name: "set-import-columns",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: setImportColumnsPayload,
  branchAuthorization: { kind: "workspace" },
  async execute(tx, ctx, envelope, payload) {
    const loaded = await openImport(tx, ctx, envelope, payload.importId);
    if (loaded.record.status !== "DRAFT") throw new CommandError(409, "IMPORT_ALREADY_CONFIRMED");

    for (const change of payload.sheets) {
      const sheet = loaded.sheets.find((candidate) => candidate.position === change.position);
      if (sheet === undefined) throw unknownReference("importSheet", change.position);
      await tx
        .update(importSheets)
        .set({
          included: change.included,
          headerLine: change.headerLine,
          columns: columnsAfter(loaded, sheet, change),
          rowVersion: sql`${importSheets.rowVersion} + 1`,
        })
        .where(and(eq(importSheets.workspaceId, ctx.workspaceId), eq(importSheets.id, sheet.id)));
    }

    const rowVersion = await changeImport(tx, loaded);
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.columns-set",
      entityType: "import",
      entityId: payload.importId,
      afterState: {
        sheets: payload.sheets.map(({ position, included, headerLine }) => ({ position, included, headerLine })),
      },
      changedFields: ["columns"],
    });
    return { recordId: payload.importId, rowVersion };
  },
};

function columnsAfter({ rows, fields }: LoadedImport, sheet: LoadedImport["sheets"][number], change: SheetChange): SheetColumn[] {
  const own = rows.filter((row) => row.sheetPosition === sheet.position);
  if (change.headerLine === null ? change.included : !own.some((row) => row.line === change.headerLine)) {
    throw unknownReference("importLine", change.headerLine ?? 0);
  }
  const withheld = new Set(sheet.columns.filter((column) => column.withheld === true).map((column) => column.index));
  const columns = change.headerLine === sheet.headerLine ? [...sheet.columns] : sheetColumns(own, change.headerLine, fields, withheld);

  for (const { index, field } of change.columns ?? []) {
    const at = columns.findIndex((column) => column.index === index);
    const column = columns[at];
    if (column === undefined || (field !== null && column.withheld === true)) throw unknownReference("importColumn", index);
    if (field !== null && !fields.some((known) => known.code === field)) throw unknownReference("importField", field);
    columns[at] = { ...column, field, sure: true };
  }
  const used = columns.flatMap((column) => (column.field === null ? [] : [column.field]));
  const twice = used.find((field, at) => used.indexOf(field) !== at);
  if (twice !== undefined) {
    throw new CommandError(400, "VALIDATION_FAILED", { issues: [{ code: "duplicate_field", path: ["sheets", sheet.position, twice] }] });
  }
  return columns;
}

registerCommand(setImportColumns);
