import { COMPANY_SETTINGS_ROLES, discardImportPayload, type DiscardImportPayload } from "@routiq/contracts";
import { changeImport, openImport } from "../imports/change.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";

/** Puts a draft away, so its file can be used again. The file and its rows stay in the history. */
const discardImport: CommandDefinition<DiscardImportPayload> = {
  name: "discard-import",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: discardImportPayload,
  branchAuthorization: { kind: "workspace" },
  async execute(tx, ctx, envelope, payload) {
    const loaded = await openImport(tx, ctx, envelope, payload.importId);
    if (loaded.record.status !== "DRAFT") throw new CommandError(409, "IMPORT_ALREADY_CONFIRMED");
    const rowVersion = await changeImport(tx, loaded, { status: "DISCARDED" });
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.discarded",
      entityType: "import",
      entityId: payload.importId,
      beforeState: { status: "DRAFT" },
      afterState: { status: "DISCARDED" },
      changedFields: ["status"],
    });
    return { recordId: payload.importId, rowVersion, recordStatus: "DISCARDED" };
  },
};

registerCommand(discardImport);
