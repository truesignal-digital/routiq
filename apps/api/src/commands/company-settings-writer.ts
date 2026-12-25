import type { CommandEnvelope } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { companySettings } from "../db/schema.js";
import { checkOptimisticVersion, CommandError, type CommandContext, type Tx } from "./dispatcher.js";

export interface LockedCompanySettings {
  /** 0 while the workspace has no row: the first change of any setting inserts it. */
  version: number;
  summarySchedule: typeof companySettings.$inferSelect.summarySchedule | null;
  logoArtifactId: string | null;
  theme: typeof companySettings.$inferSelect.theme;
}

/** The workspace's settings, held for this command, at the version the caller saw. */
export async function lockCompanySettings(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
): Promise<LockedCompanySettings> {
  const [row] = await tx
    .select({
      version: companySettings.rowVersion,
      summarySchedule: companySettings.summarySchedule,
      logoArtifactId: companySettings.logoArtifactId,
      theme: companySettings.theme,
    })
    .from(companySettings)
    .where(eq(companySettings.workspaceId, ctx.workspaceId))
    .for("update");
  const current = row ?? { version: 0, summarySchedule: null, logoArtifactId: null, theme: null };
  checkOptimisticVersion(envelope, current.version);
  return current;
}

/** Writes one change over what `lockCompanySettings` returned; answers the new version. */
export async function writeCompanySettings(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  { version }: LockedCompanySettings,
  change: Partial<Pick<typeof companySettings.$inferInsert, "summarySchedule" | "logoArtifactId" | "theme">>,
): Promise<number> {
  const [written] =
    version === 0
      ? await tx
          .insert(companySettings)
          .values({
            ...change,
            workspaceId: ctx.workspaceId,
            createdByCommandId: envelope.commandId,
            updatedByCommandId: envelope.commandId,
          })
          // A first change committed by someone else since the read.
          .onConflictDoNothing()
          .returning({ rowVersion: companySettings.rowVersion })
      : await tx
          .update(companySettings)
          .set({
            ...change,
            updatedByCommandId: envelope.commandId,
            updatedAt: sql`now()`,
            rowVersion: version + 1,
          })
          .where(and(eq(companySettings.workspaceId, ctx.workspaceId), eq(companySettings.rowVersion, version)))
          .returning({ rowVersion: companySettings.rowVersion });
  if (written === undefined) {
    throw new CommandError(409, "VERSION_CONFLICT", { expectedVersion: version, currentVersion: version + 1 });
  }
  return written.rowVersion;
}
