import {
  COMPANY_LOGO_PURPOSE,
  COMPANY_SETTINGS_ROLES,
  removeCompanyLogoPayload,
  setCompanyLogoPayload,
  setCompanyThemePayload,
  updateCompanyDetailsPayload,
  type CommandEnvelope,
  type RemoveCompanyLogoPayload,
  type SetCompanyLogoPayload,
  type SetCompanyThemePayload,
  type UpdateCompanyDetailsPayload,
} from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { sourceArtifacts, workspaces } from "../db/schema.js";
import { lockCompanySettings, writeCompanySettings } from "./company-settings-writer.js";
import {
  appendAuditEvent,
  appendNoChangeAuditEvent,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";

/**
 * The company's name, logo and theme (#889). Company settings, so the Director's and
 * the Administrators' (ADR-0013), and the whole workspace's whatever the
 * caller's branches. A value already in force writes nothing but the
 * command.no_change event (#153).
 */
const shared = {
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  branchAuthorization: { kind: "workspace" },
} as const;

const updateCompanyDetails: CommandDefinition<UpdateCompanyDetailsPayload> = {
  ...shared,
  name: "update-company-details",
  payloadSchema: updateCompanyDetailsPayload,
  async execute(tx, ctx, envelope, payload) {
    const current = await lockCompanySettings(tx, ctx, envelope);
    const [workspace] = await tx
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.workspaceId))
      .for("update");
    if (workspace === undefined) throw new Error("update-company-details: workspace row missing");
    if (workspace.name === payload.name) {
      await appendNoChangeAuditEvent(tx, ctx, envelope, { name: payload.name });
      return { recordId: ctx.workspaceId, rowVersion: current.version };
    }

    await tx.update(workspaces).set({ name: payload.name }).where(eq(workspaces.id, ctx.workspaceId));
    const rowVersion = await writeCompanySettings(tx, ctx, envelope, current, {});
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "company-settings.details-changed",
      entityType: "company_settings",
      entityId: ctx.workspaceId,
      beforeState: { name: workspace.name },
      afterState: { name: payload.name },
      changedFields: ["name"],
    });
    return { recordId: ctx.workspaceId, rowVersion };
  },
};

async function changeLogo(tx: Tx, ctx: CommandContext, envelope: CommandEnvelope, logoArtifactId: string | null) {
  const current = await lockCompanySettings(tx, ctx, envelope);
  if (logoArtifactId !== null) {
    const [upload] = await tx
      .select({ id: sourceArtifacts.id })
      .from(sourceArtifacts)
      .where(
        and(
          eq(sourceArtifacts.workspaceId, ctx.workspaceId),
          eq(sourceArtifacts.id, logoArtifactId),
          eq(sourceArtifacts.purpose, COMPANY_LOGO_PURPOSE),
        ),
      );
    // Another company's upload, a receipt and an unknown id answer alike.
    if (upload === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "companyLogo", referenceId: logoArtifactId });
    }
  }
  if (current.logoArtifactId === logoArtifactId) {
    await appendNoChangeAuditEvent(tx, ctx, envelope, { logoArtifactId });
    return { recordId: ctx.workspaceId, rowVersion: current.version };
  }

  const rowVersion = await writeCompanySettings(tx, ctx, envelope, current, { logoArtifactId });
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: logoArtifactId === null ? "company-settings.logo-removed" : "company-settings.logo-changed",
    entityType: "company_settings",
    entityId: ctx.workspaceId,
    beforeState: { logoArtifactId: current.logoArtifactId },
    afterState: { logoArtifactId },
    changedFields: ["logoArtifactId"],
  });
  return { recordId: ctx.workspaceId, rowVersion };
}

const setCompanyLogo: CommandDefinition<SetCompanyLogoPayload> = {
  ...shared,
  name: "set-company-logo",
  payloadSchema: setCompanyLogoPayload,
  execute: (tx, ctx, envelope, { artifactId }) => changeLogo(tx, ctx, envelope, artifactId),
};

/** The file itself stays, like every upload; the audit trail still names it. */
const removeCompanyLogo: CommandDefinition<RemoveCompanyLogoPayload> = {
  ...shared,
  name: "remove-company-logo",
  payloadSchema: removeCompanyLogoPayload,
  execute: (tx, ctx, envelope) => changeLogo(tx, ctx, envelope, null),
};

const setCompanyTheme: CommandDefinition<SetCompanyThemePayload> = {
  ...shared,
  name: "set-company-theme",
  payloadSchema: setCompanyThemePayload,
  async execute(tx, ctx, envelope, { theme }) {
    const current = await lockCompanySettings(tx, ctx, envelope);
    if (current.theme === theme) {
      await appendNoChangeAuditEvent(tx, ctx, envelope, { theme });
      return { recordId: ctx.workspaceId, rowVersion: current.version };
    }

    const rowVersion = await writeCompanySettings(tx, ctx, envelope, current, { theme });
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "company-settings.theme-changed",
      entityType: "company_settings",
      entityId: ctx.workspaceId,
      beforeState: { theme: current.theme },
      afterState: { theme },
      changedFields: ["theme"],
    });
    return { recordId: ctx.workspaceId, rowVersion };
  },
};

registerCommand(updateCompanyDetails);
registerCommand(setCompanyLogo);
registerCommand(removeCompanyLogo);
registerCommand(setCompanyTheme);
