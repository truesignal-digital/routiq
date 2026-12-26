import {
  disableModulePayload,
  enableModulePayload,
  isModuleOn,
  MODULE_CODES,
  moduleToggleRefusal,
  moduleToggleV2Payload,
  type CommandEnvelope,
  type ModuleToggleV2Payload,
  type HistoryEventType,
} from "@routiq/contracts";
import { moduleToggleV3Payload, type ModuleToggleV3Payload } from "@routiq/contracts/console";
import { and, eq, sql } from "drizzle-orm";
import type { OperatorContext } from "../auth/types.js";
import { workspaceModules } from "../db/schema.js";
import {
  appendPlatformAuditEvent,
  CommandError,
  registerPlatformCommand,
  type CommandExecuteResult,
  type Tx,
} from "./dispatcher.js";
import { requiresWorkspaceTarget, workspaceBySlug } from "./platform-target.js";

const FULL_FIELDS = [
  "id",
  "workspaceId",
  "moduleCode",
  "enabled",
  "updatedByCommandId",
  "updatedAt",
  "rowVersion",
];

/**
 * Advisory-lock class for module changes, distinct from those of members.ts and
 * branch-admin.ts: Postgres advisory locks share one global space.
 */
const MODULE_TOGGLE_LOCK_CLASS = 8243;

/** v2 asks for no reason; v3 requires one. The rest is the same command. */
type TogglePayload = ModuleToggleV2Payload & Partial<Pick<ModuleToggleV3Payload, "reason">>;

/**
 * Module flags are entitlements the vendor grants (ADR-0005): only a vendor
 * operator changes them, through the platform pipeline, naming the workspace.
 * The receipt and the audit event carry `scope = 'PLATFORM'` and the tenant's
 * workspace id, so the change is on the platform trail and in the tenant's own
 * history, with its reason since v3. Turning a module off only hides it: every
 * record it holds stays. A module another one requires (the manifests'
 * `requires`) cannot go off while that one is on, and that one cannot come on
 * without it. A module every company keeps (`alwaysOn`) never goes off.
 */
function moduleToggleCommand(name: string, enabled: boolean, eventType: HistoryEventType): void {
  const command = {
    scope: "platform" as const,
    name,
    resolveWorkspace: (tx: Tx, _ctx: OperatorContext, _envelope: CommandEnvelope, payload: TogglePayload) =>
      workspaceBySlug(tx, payload.workspaceSlug),

    async execute(
      tx: Tx,
      ctx: OperatorContext,
      envelope: CommandEnvelope,
      payload: TogglePayload,
      workspaceId: string,
    ): Promise<CommandExecuteResult> {
      // One change at a time per company: two at once would each check the
      // dependencies before the other one's change is there to see.
      await tx.execute(
        sql`select pg_advisory_xact_lock(${MODULE_TOGGLE_LOCK_CLASS}, hashtext(${workspaceId}))`,
      );
      const refusal = moduleToggleRefusal(payload.moduleCode, enabled, await modulesOn(tx, workspaceId));
      if (refusal !== undefined) throw new CommandError(409, refusal.code, refusal.metadata);

      const [existingRow] = await tx
        .select()
        .from(workspaceModules)
        .where(
          and(
            eq(workspaceModules.workspaceId, workspaceId),
            eq(workspaceModules.moduleCode, payload.moduleCode),
          ),
        )
        .limit(1);

      const patch = {
        enabled,
        updatedByCommandId: envelope.commandId,
        updatedAt: new Date(),
        rowVersion: existingRow ? existingRow.rowVersion + 1 : 1,
      };

      const [row] = existingRow
        ? await tx
            .update(workspaceModules)
            .set(patch)
            .where(eq(workspaceModules.id, existingRow.id))
            .returning()
        : await tx
            .insert(workspaceModules)
            .values({ workspaceId, moduleCode: payload.moduleCode, ...patch })
            .returning();
      if (!row) throw new Error("workspace_modules write returned no row");

      const reason = payload.reason === undefined ? {} : { reason: payload.reason };
      await appendPlatformAuditEvent(tx, ctx, workspaceId, envelope, {
        eventType,
        entityType: "workspace_module",
        entityId: row.id,
        ...(existingRow ? { beforeState: moduleState(existingRow) } : {}),
        afterState: { ...moduleState(row), ...reason },
        changedFields: [
          ...(existingRow ? ["enabled", "updatedByCommandId", "rowVersion", "updatedAt"] : FULL_FIELDS),
          ...Object.keys(reason),
        ],
      });

      return { recordId: row.id, rowVersion: patch.rowVersion };
    },
  };

  registerPlatformCommand<ModuleToggleV2Payload>({ ...command, version: 2, payloadSchema: moduleToggleV2Payload });
  registerPlatformCommand<ModuleToggleV3Payload>({ ...command, version: 3, payloadSchema: moduleToggleV3Payload });
}

moduleToggleCommand("enable-module", true, "module.enabled");
moduleToggleCommand("disable-module", false, "module.disabled");

for (const [name, payloadSchema] of [
  ["enable-module", enableModulePayload],
  ["disable-module", disableModulePayload],
] as const) {
  registerPlatformCommand({
    scope: "platform",
    name,
    version: 1,
    payloadSchema,
    resolveWorkspace: requiresWorkspaceTarget,
    execute: requiresWorkspaceTarget,
  });
}

async function modulesOn(tx: Tx, workspaceId: string) {
  const rows = await tx
    .select({ moduleCode: workspaceModules.moduleCode, enabled: workspaceModules.enabled })
    .from(workspaceModules)
    .where(eq(workspaceModules.workspaceId, workspaceId));
  const byCode = new Map(rows.map((row) => [row.moduleCode, row]));
  return new Set(MODULE_CODES.filter((code) => isModuleOn(code, byCode.get(code))));
}

function moduleState(row: typeof workspaceModules.$inferSelect): Record<string, unknown> {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    moduleCode: row.moduleCode,
    enabled: row.enabled,
    updatedByCommandId: row.updatedByCommandId,
    updatedAt: row.updatedAt.toISOString(),
    rowVersion: row.rowVersion,
  };
}
