import {
  APPROVAL_CHAIN_COMMAND_TYPES,
  COMPANY_SETTINGS_ROLES,
  ROLES,
  type ApprovalThresholdsResponse,
} from "@routiq/contracts";
import { and, arrayContains, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import {
  CEILING_BAND_TYPES,
  loadApprovalBands,
  RECORDING_BAND_TYPES,
  WORK_ORDER_BAND_TYPES,
} from "../commands/approval-bands.js";
import { chainSteps, entryRecorderRoles, rolesMovedBy } from "../commands/approval-rule-changes.js";
import { loadApprovalRules } from "../commands/approvals.js";
import type { Db } from "../db/client.js";
import {
  approvalRuleChanges,
  approvalRules,
  auditEvents,
  branches,
  commands,
  principals,
  workspaces,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { isModuleEnabled } from "../modules/registry.js";
import { defineRead } from "./define-read.js";

const ENTRY_BAND_TYPES = [...RECORDING_BAND_TYPES, ...CEILING_BAND_TYPES];

/** Rules kept to one branch or one category: the bands leave them alone. */
async function overrides(tx: TenantTx, workspaceId: string, commandTypes: readonly string[]) {
  const rows = await tx
    .select({
      commandType: approvalRules.commandType,
      branchName: branches.name,
      categoryCode: approvalRules.categoryCode,
      amountMinMinor: approvalRules.amountMinMinor,
      amountMaxMinor: approvalRules.amountMaxMinor,
      requiredRole: approvalRules.requiredRole,
    })
    .from(approvalRules)
    .leftJoin(branches, eq(branches.id, approvalRules.branchId))
    .where(
      and(
        eq(approvalRules.workspaceId, workspaceId),
        inArray(approvalRules.commandType, [...commandTypes]),
        or(isNotNull(approvalRules.branchId), isNotNull(approvalRules.categoryCode)),
      ),
    )
    .orderBy(asc(approvalRules.commandType), asc(branches.name), asc(approvalRules.categoryCode));
  return rows.map((row) => ({
    ...row,
    amountMinMinor: row.amountMinMinor === null ? null : Number(row.amountMinMinor),
    amountMaxMinor: row.amountMaxMinor === null ? null : Number(row.amountMaxMinor),
  }));
}

/** The latest move of the entry chain, named like the notice names it (#422). */
async function lastChainChange(tx: TenantTx, workspaceId: string) {
  const [chain] = await tx
    .select({ changedAt: approvalRuleChanges.changedAt, changedBy: principals.displayName })
    .from(approvalRuleChanges)
    .leftJoin(
      commands,
      and(
        eq(commands.workspaceId, approvalRuleChanges.workspaceId),
        eq(commands.id, approvalRuleChanges.createdByCommandId),
      ),
    )
    .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
    .where(eq(approvalRuleChanges.workspaceId, workspaceId))
    .orderBy(desc(approvalRuleChanges.changedAt), desc(approvalRuleChanges.id))
    .limit(1);
  return chain;
}

/**
 * The latest change to what this screen shows. The work-order limit moves
 * nobody's entries, so it has no notice and its change is read from its audit
 * event.
 */
async function lastChange(tx: TenantTx, workspaceId: string, withMoney: boolean) {
  const chain = withMoney ? await lastChainChange(tx, workspaceId) : undefined;
  const [workOrder] = await tx
    .select({ changedAt: auditEvents.occurredAt, changedBy: principals.displayName })
    .from(auditEvents)
    .leftJoin(principals, eq(principals.id, auditEvents.tenantActorPrincipalId))
    .where(
      and(
        eq(auditEvents.workspaceId, workspaceId),
        eq(auditEvents.entityType, "approval_rule"),
        eq(auditEvents.eventType, "approval-threshold.updated"),
        sql`${auditEvents.beforeState} IS DISTINCT FROM ${auditEvents.afterState}`,
        or(
          arrayContains(auditEvents.changedFields, ["workOrderThresholdMinor"]),
          sql`${auditEvents.afterState} ->> 'commandType' = 'create-work-order'`,
        ),
      ),
    )
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(1);
  const latest =
    chain !== undefined && workOrder !== undefined
      ? chain.changedAt >= workOrder.changedAt
        ? chain
        : workOrder
      : (chain ?? workOrder);
  return latest === undefined
    ? null
    : { changedAt: latest.changedAt.toISOString(), changedBy: latest.changedBy };
}

/**
 * `GET /v1/approval-thresholds` (#354): the Company settings view of the
 * money chain and the work-order limit, for the Director and the
 * Administrators like the command that moves them (#711). Core, like that
 * command: a company with Maintenance and no Finance still has a work-order
 * limit. With Finance off the two money bands are answered, because v3 sends
 * them back unchanged, and nothing else about money entries is.
 */
export function registerApprovalThresholdsReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/approval-thresholds",
      module: "CORE",
      roles: COMPANY_SETTINGS_ROLES,
      branchScope: "workspace",
    },
    async ({ auth, read }): Promise<ApprovalThresholdsResponse> =>
      read(async (tx) => {
        const [workspace] = await tx
          .select({ currency: workspaces.defaultCurrency })
          .from(workspaces)
          .where(eq(workspaces.id, auth.workspaceId));
        const bands = await loadApprovalBands(tx, auth.workspaceId);
        // With Maintenance off there is no order to limit; the rule keeps its amount.
        const withWorkOrders = await isModuleEnabled(tx, auth.workspaceId, "MAINTENANCE");
        const withMoney = await isModuleEnabled(tx, auth.workspaceId, "FINANCE");

        const decisionRules = await loadApprovalRules(tx, auth.workspaceId, "approve-entry");
        const recordRules = new Map(
          await Promise.all(
            APPROVAL_CHAIN_COMMAND_TYPES.map(
              async (commandType) =>
                [commandType, await loadApprovalRules(tx, auth.workspaceId, commandType)] as const,
            ),
          ),
        );
        const roles = (withMoney ? ROLES : []).flatMap((role) => {
          const chains = APPROVAL_CHAIN_COMMAND_TYPES.filter((commandType) =>
            entryRecorderRoles(commandType).includes(role),
          ).map((commandType) => ({
            commandType,
            steps: chainSteps(recordRules.get(commandType) ?? [], decisionRules, role),
          }));
          return chains.length === 0 ? [] : [{ role, chains }];
        });

        return {
          currency: workspace?.currency ?? "XAF",
          version: bands.version,
          recordingThresholdMinor:
            bands.recordingThresholdMinor === null ? null : Number(bands.recordingThresholdMinor),
          financeCeilingMinor:
            bands.financeCeilingMinor === null ? null : Number(bands.financeCeilingMinor),
          workOrderThresholdMinor:
            !withWorkOrders || bands.workOrderThresholdMinor === null
              ? null
              : Number(bands.workOrderThresholdMinor),
          roles,
          overrides: await overrides(tx, auth.workspaceId, [
            ...(withMoney ? ENTRY_BAND_TYPES : []),
            ...(withWorkOrders ? WORK_ORDER_BAND_TYPES : []),
          ]),
          affectedRoles: withMoney ? rolesMovedBy(ENTRY_BAND_TYPES) : [],
          lastChange: await lastChange(tx, auth.workspaceId, withMoney),
        };
      }),
  );
}
