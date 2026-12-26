import { createHash } from "node:crypto";
import { COMPANY_SETTINGS_ROLES, startImportPayload, type StartImportPayload } from "@routiq/contracts";
import { and, eq, ne } from "drizzle-orm";
import { imports, importRows, importSheets, sourceArtifacts } from "../db/schema.js";
import { inWorkspace } from "../db/tenant.js";
import { ImportFileError, type Sheet } from "../imports/file/cell.js";
import { CSV_MIME, readImportFile, XLSX_MIME } from "../imports/file/read-file.js";
import { unknownReference } from "../imports/change.js";
import { importKind } from "../imports/kind.js";
import { mayImport, mayOpenImport } from "../imports/load.js";
import { prepareSheets } from "../imports/prepare.js";
import { enabledModuleSet } from "../reads/read-gate.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";

interface PreparedFile {
  artifact: typeof sourceArtifacts.$inferSelect;
  sheets: Sheet[];
}

const ROWS_PER_INSERT = 500;

/**
 * Reads an uploaded file into a draft (ADR-0021). The rows are kept as the file
 * has them; nothing becomes a record before `confirm-import`.
 */
const startImport: CommandDefinition<StartImportPayload, PreparedFile> = {
  name: "start-import",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: startImportPayload,
  branchAuthorization: { kind: "workspace" },

  async prepare({ db, storage }, ctx, { artifactId }) {
    if (storage === undefined) throw new Error("start-import needs the file storage");
    const [artifact] = await inWorkspace(db, ctx.workspaceId, (tx) =>
      tx
        .select()
        .from(sourceArtifacts)
        .where(
          and(
            eq(sourceArtifacts.workspaceId, ctx.workspaceId),
            eq(sourceArtifacts.id, artifactId),
            eq(sourceArtifacts.uploadedByPrincipalId, ctx.principalId),
          ),
        ),
    );
    if (artifact === undefined || ![XLSX_MIME, CSV_MIME].includes(artifact.mimeType)) {
      throw unknownReference("sourceArtifact", artifactId);
    }
    const file = await storage.getObject(artifact.storageKey);
    if (file === null || createHash("sha256").update(file.body).digest("hex") !== artifact.sha256) {
      throw new CommandError(422, "IMPORT_FILE_UNREADABLE");
    }
    try {
      return { artifact, sheets: readImportFile(file.body, artifact.originalFileName ?? "").sheets };
    } catch (error) {
      if (error instanceof ImportFileError) throw new CommandError(422, error.code, error.metadata);
      throw error;
    }
  },

  async execute(tx, ctx, envelope, payload, _approval, { artifact, sheets }) {
    if (!envelope.sourceArtifactIds.includes(payload.artifactId)) throw unknownReference("sourceArtifact", payload.artifactId);
    const kind = importKind(payload.kind);
    if (kind === undefined) throw unknownReference("importKind", payload.kind);
    const refusal = mayImport(ctx, kind, await enabledModuleSet(tx, ctx.workspaceId));
    if (refusal === "MODULE_DISABLED") throw new CommandError(403, refusal, { module: kind.module });
    if (refusal !== undefined) throw new CommandError(403, refusal, { command: "start-import.v1" });

    const [used] = await tx
      .select({ id: imports.id, preparedByPrincipalId: imports.preparedByPrincipalId })
      .from(imports)
      .where(
        and(
          eq(imports.workspaceId, ctx.workspaceId),
          eq(imports.kind, kind.code),
          eq(imports.sha256, artifact.sha256),
          ne(imports.status, "DISCARDED"),
        ),
      );
    if (used !== undefined) {
      throw new CommandError(409, "IMPORT_FILE_ALREADY_USED", mayOpenImport(ctx, used) ? { importId: used.id } : undefined);
    }

    const prepared = prepareSheets(sheets, kind.fields(await kind.load(tx, ctx)));
    const own = { workspaceId: ctx.workspaceId, importId: payload.importId, createdByCommandId: envelope.commandId };
    await tx.insert(imports).values({
      id: payload.importId,
      workspaceId: ctx.workspaceId,
      kind: kind.code,
      artifactId: artifact.id,
      fileName: artifact.originalFileName ?? "",
      sha256: artifact.sha256,
      preparedByPrincipalId: ctx.principalId,
      createdByCommandId: envelope.commandId,
    });
    await tx.insert(importSheets).values(prepared.map(({ rows: _rows, ...sheet }) => ({ ...own, ...sheet })));
    const rows = prepared.flatMap((sheet) => sheet.rows.map((row) => ({ ...own, ...row, sheetPosition: sheet.position })));
    for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) {
      await tx.insert(importRows).values(rows.slice(start, start + ROWS_PER_INSERT));
    }

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.started",
      entityType: "import",
      entityId: payload.importId,
      afterState: { kind: kind.code, fileName: artifact.originalFileName, sheets: prepared.length, lines: rows.length },
    });
    return { recordId: payload.importId, rowVersion: 1, recordStatus: "DRAFT" };
  },
};

registerCommand(startImport);
