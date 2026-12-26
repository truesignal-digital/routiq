import {
  nextStepQuery,
  type NextStep,
  type NextStepCommand,
  type NextStepKind,
  type NextStepQuery,
  type NextStepResponse,
  type Role,
} from "@routiq/contracts";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import { loadApprovalRules, matchApproval } from "../commands/approvals.js";
import { listCommandDefinitions } from "../commands/dispatcher.js";
import type { Db } from "../db/client.js";
import { branches, memberships, principals } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { requireScopedAsset } from "./asset-scope.js";
import { ANY_ROLE, defineRead } from "./define-read.js";
import { invalidRequest, notFound } from "./read-gate.js";

interface StepRule {
  /** The command that does the step, whose rules say which roles may. */
  command: string;
  /** Who is asked, first role first: the next one only when nobody holds the one before. */
  roles: readonly Role[];
  /** Nobody decides their own record (MAKER_CANNOT_APPROVE). Repairing has no such rule. */
  excludesMaker: boolean;
  /**
   * The work happens at the branch's store, so someone who belongs to that
   * branch is asked before anyone who covers every branch, whatever their role.
   */
  localFirst?: true;
}

/** The chain of ADR-0009, one row per thing somebody else does. */
const STEP_RULES: Readonly<Record<NextStepKind, StepRule>> = {
  DECIDE_ENTRY: { command: "approve-entry", roles: ["FINANCE", "DIRECTOR"], excludesMaker: true },
  DECIDE_WORK_ORDER: { command: "approve-work-order", roles: ["ADMIN", "DIRECTOR"], excludesMaker: true },
  PLAN_REPAIR: { command: "create-work-order", roles: ["TECHNICIAN", "ADMIN", "DIRECTOR"], excludesMaker: false },
  REPAIR: { command: "complete-work-order", roles: ["TECHNICIAN", "ADMIN", "DIRECTOR"], excludesMaker: false },
  DECIDE_WORK_ORDER_CLOSURE: {
    command: "approve-work-order-closure",
    roles: ["ADMIN", "DIRECTOR"],
    excludesMaker: true,
  },
  RELEASE: { command: "release-asset-to-service", roles: ["ADMIN", "DIRECTOR"], excludesMaker: false },
  DECIDE_STOCK_COUNT: { command: "approve-stock-count", roles: ["ADMIN", "DIRECTOR"], excludesMaker: true },
  DECIDE_PURCHASE_ORDER: { command: "approve-purchase-order", roles: ["ADMIN", "DIRECTOR"], excludesMaker: true },
  DECIDE_TRANSFER_ORDER: { command: "approve-transfer-order", roles: ["ADMIN", "DIRECTOR"], excludesMaker: true },
  RECEIVE_PURCHASE_ORDER: {
    command: "receive-purchase-order",
    roles: ["TECHNICIAN", "ADMIN", "DIRECTOR"],
    excludesMaker: false,
    localFirst: true,
  },
  SEND_TRANSFER: {
    command: "dispatch-transfer",
    roles: ["TECHNICIAN", "ADMIN", "DIRECTOR"],
    excludesMaker: false,
    localFirst: true,
  },
  RECEIVE_TRANSFER: {
    command: "confirm-transfer-arrival",
    roles: ["TECHNICIAN", "ADMIN", "DIRECTOR"],
    excludesMaker: true,
    localFirst: true,
  },
};

/** What can follow each command: a decision when the amount asks for one, then the work. */
const FOLLOWS: Readonly<Record<NextStepCommand, { decision?: NextStepKind; then?: NextStepKind }>> = {
  "record-expense": { decision: "DECIDE_ENTRY" },
  "record-revenue": { decision: "DECIDE_ENTRY" },
  "report-issue": { then: "PLAN_REPAIR" },
  "create-work-order": { decision: "DECIDE_WORK_ORDER", then: "REPAIR" },
  "approve-work-order": { then: "REPAIR" },
  "complete-work-order": { decision: "DECIDE_WORK_ORDER_CLOSURE" },
  "approve-work-order-closure": {},
  "count-stock": { decision: "DECIDE_STOCK_COUNT" },
  "submit-purchase-order": { decision: "DECIDE_PURCHASE_ORDER" },
  "submit-transfer-order": { decision: "DECIDE_TRANSFER_ORDER" },
  "approve-purchase-order": { then: "RECEIVE_PURCHASE_ORDER" },
  "approve-transfer-order": { then: "SEND_TRANSFER" },
  "dispatch-transfer": { then: "RECEIVE_TRANSFER" },
};

const MAX_NAMED = 3;

interface Member {
  principalId: string;
  displayName: string;
  role: Role;
  allBranches: boolean;
  branchIds: string[];
}

/** "Nadège Biloa Etoundi" is "Nadège E.": enough to find a colleague, no more. */
export function shortName(displayName: string): string {
  const words = displayName.trim().split(/\s+/);
  const first = words[0] ?? displayName;
  const last = words.length > 1 ? words.at(-1) : undefined;
  return last === undefined ? first : `${first} ${[...last][0]?.toLocaleUpperCase("fr")}.`;
}

function tenantDefinition(name: string) {
  const definition = listCommandDefinitions().find((candidate) => candidate.name === name && candidate.scope !== "platform");
  if (definition === undefined || !("allowedRoles" in definition)) throw new Error(`no tenant command ${name}`);
  return definition;
}

function activeMembers(tx: TenantTx, workspaceId: string): Promise<Member[]> {
  return tx
    .select({
      principalId: memberships.principalId,
      displayName: principals.displayName,
      role: memberships.role,
      allBranches: memberships.allBranches,
      branchIds: memberships.branchIds,
    })
    .from(memberships)
    .innerJoin(principals, eq(principals.id, memberships.principalId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(principals.principalType, "HUMAN"),
        isNull(memberships.deactivatedAt),
        isNull(principals.disabledAt),
      ),
    )
    .orderBy(asc(principals.displayName), asc(memberships.id));
}

async function branchOf(tx: TenantTx, auth: AuthContext, query: NextStepQuery): Promise<string | undefined> {
  if (query.assetId !== undefined) return (await requireScopedAsset(tx, auth, query.assetId)).branchId;
  if (query.branchCode === undefined) return undefined;
  const [branch] = await tx
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.workspaceId, auth.workspaceId), eq(branches.code, query.branchCode)));
  if (branch === undefined) throw notFound();
  return branch.id;
}

/**
 * `GET /v1/next-step`: the people who act after a command, by name and role.
 * Runs the same rules the commands run, so it names nobody the API would
 * refuse. Any member may ask: a new driver has to know who answers them, and
 * it says no more than the history of the record will.
 */
export function registerNextStepReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/next-step", module: "CORE", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, auth, modules, read }): Promise<NextStepResponse> => {
      const parsed = nextStepQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const query = parsed.data;
      if (!modules.has(tenantDefinition(query.after).module)) return { steps: [] };

      return read(async (tx) => {
        const branchId = await branchOf(tx, auth, query);
        const context = {
          ...(branchId === undefined ? {} : { branchId }),
          ...(query.categoryCode === undefined ? {} : { categoryCode: query.categoryCode }),
          amountMinor: query.amountMinor ?? 0,
        };
        const members = await activeMembers(tx, auth.workspaceId);
        // A finished repair is asked about by its reader, who may not be the person who did it.
        const afterRepair = query.after === "approve-work-order-closure";
        const makerId = query.waiting === true || afterRepair ? query.makerId : auth.principalId;
        const makerRole = members.find((member) => member.principalId === makerId)?.role;

        const mayRun = async (command: string, role: Role) =>
          tenantDefinition(command).allowedRoles.includes(role) &&
          matchApproval(await loadApprovalRules(tx, auth.workspaceId, command), role, context).outcome ===
            "AUTO_APPROVED";

        const stepFor = async (kind: NextStepKind): Promise<NextStep> => {
          const rule = STEP_RULES[kind];
          // Whoever declares the work done never puts the vehicle back themselves (SELF_RELEASE_FORBIDDEN).
          const excludesMaker =
            rule.excludesMaker || (kind === "RELEASE" && (query.after === "complete-work-order" || afterRepair));
          let everywhere: NextStep | undefined;
          for (const role of rule.roles) {
            // Direction decides an Administrateur's own count, never a Technicien's (docs/specs/stock.md).
            if (kind === "DECIDE_STOCK_COUNT" && role === "DIRECTOR" && makerRole !== "ADMIN") continue;
            if (!(await mayRun(rule.command, role))) continue;
            const able = ableMembers(members, role, branchId, excludesMaker && makerId !== undefined ? [makerId] : []);
            if (able.length === 0) continue;
            if (rule.localFirst !== true || branchId === undefined) return named(kind, able, auth);
            const local = able.filter((member) => !member.allBranches);
            if (local.length > 0) return named(kind, local, auth);
            everywhere ??= named(kind, able, auth);
          }
          if (everywhere !== undefined) return everywhere;
          // A Director with no colleague to ask approves their own order (self-approve-purchase-order).
          const maker = members.find((member) => member.principalId === makerId);
          if (kind === "DECIDE_PURCHASE_ORDER" && maker && (await mayRun("self-approve-purchase-order", maker.role))) {
            return named(kind, [maker], auth);
          }
          return { kind, people: [], others: 0 };
        };

        const { decision, then } = FOLLOWS[query.after];
        const kinds: NextStepKind[] = [];
        const waits =
          decision !== undefined &&
          (query.waiting === true ||
            (query.after === "count-stock"
              ? query.countMatches !== true
              : matchApproval(await loadApprovalRules(tx, auth.workspaceId, query.after), auth.role, context)
                  .outcome !== "AUTO_APPROVED"));
        if (waits) kinds.push(decision);
        if (
          query.after === "complete-work-order" &&
          query.waiting !== true &&
          query.costLineMinor !== undefined &&
          modules.has(tenantDefinition("record-expense").module) &&
          matchApproval(await loadApprovalRules(tx, auth.workspaceId, "record-expense"), auth.role, {
            ...context,
            amountMinor: query.costLineMinor,
          }).outcome !== "AUTO_APPROVED"
        ) {
          kinds.push("DECIDE_ENTRY");
        }
        if (then !== undefined) kinds.push(then);
        if (query.vehicleStops === true) kinds.push("RELEASE");

        const steps: NextStep[] = [];
        for (const kind of kinds) steps.push(await stepFor(kind));
        return { steps };
      });
    },
  );
}

/** The role's members who cover the branch, its own people before those who cover every branch. */
function ableMembers(
  members: readonly Member[],
  role: Role,
  branchId: string | undefined,
  excludedIds: readonly string[],
): Member[] {
  return members
    .filter(
      (member) =>
        member.role === role &&
        !excludedIds.includes(member.principalId) &&
        (branchId === undefined || member.allBranches || member.branchIds.includes(branchId)),
    )
    .sort((left, right) => Number(left.allBranches) - Number(right.allBranches));
}

/** Who decides each waiting entry, in the order given. */
export function entryDecisionSteps(
  tx: TenantTx,
  auth: AuthContext,
  entries: ReadonlyArray<{ branchId: string; amountMinor: bigint; makerId: string }>,
): Promise<NextStep[]> {
  return stepsFor(
    tx,
    auth,
    "DECIDE_ENTRY",
    entries.map(({ branchId, amountMinor, makerId }) => ({ branchId, amountMinor, makerIds: [makerId] })),
  );
}

/** The stages of a repair, from the problem to the vehicle back on the road. */
export type RepairStep = "PLAN_REPAIR" | "DECIDE_WORK_ORDER" | "REPAIR" | "DECIDE_WORK_ORDER_CLOSURE" | "RELEASE";

/**
 * One step of `GET /v1/next-step` for many records at once, in the order
 * given, so a list names the same person the form did.
 */
export async function stepsFor(
  tx: TenantTx,
  auth: AuthContext,
  kind: "DECIDE_ENTRY" | "DECIDE_PURCHASE_ORDER" | RepairStep,
  records: ReadonlyArray<{ branchId: string; amountMinor?: bigint; makerIds?: readonly string[] }>,
): Promise<NextStep[]> {
  if (records.length === 0) return [];
  const { command, roles } = STEP_RULES[kind];
  const { allowedRoles } = tenantDefinition(command);
  const members = await activeMembers(tx, auth.workspaceId);
  const rules = await loadApprovalRules(tx, auth.workspaceId, command);
  return records.map(({ branchId, amountMinor = 0n, makerIds = [] }) => {
    const context = { branchId, amountMinor: amountMinor < 0n ? -amountMinor : amountMinor };
    for (const role of roles) {
      if (!allowedRoles.includes(role)) continue;
      if (matchApproval(rules, role, context).outcome !== "AUTO_APPROVED") continue;
      const able = ableMembers(members, role, branchId, makerIds);
      if (able.length > 0) return named(kind, able, auth);
    }
    return { kind, people: [], others: 0 };
  });
}

function named(kind: NextStepKind, able: readonly Member[], auth: AuthContext): NextStep {
  return {
    kind,
    people: able.slice(0, MAX_NAMED).map((member) => ({
      name: shortName(member.displayName),
      role: member.role,
      isYou: member.principalId === auth.principalId,
    })),
    others: Math.max(0, able.length - MAX_NAMED),
  };
}
