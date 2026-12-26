import { updatePersonPayload, type UpdatePersonPayload } from "@routiq/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { memberships, persons } from "../db/schema.js";
import { branchIdsByCode, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";
import { applyMemberDeactivation, applyMemberUpdate } from "./members.js";

type PersonRow = typeof persons.$inferSelect;

async function findPerson(tx: Tx, ctx: CommandContext, personId: string): Promise<PersonRow | undefined> {
  const [row] = await tx
    .select()
    .from(persons)
    .where(and(eq(persons.workspaceId, ctx.workspaceId), eq(persons.id, personId)))
    .limit(1);
  return row;
}

async function stillSignsIn(tx: Tx, ctx: CommandContext, person: PersonRow): Promise<boolean> {
  if (person.membershipId === null) return false;
  const [member] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, ctx.workspaceId),
        eq(memberships.id, person.membershipId),
        isNull(memberships.deactivatedAt),
      ),
    )
    .limit(1);
  return member !== undefined;
}

function personState(row: PersonRow): Record<string, unknown> {
  return {
    branchId: row.branchId,
    displayName: row.displayName,
    personCode: row.personCode,
    phone: row.phone,
    defaultRole: row.defaultRole,
    active: row.active,
    rowVersion: row.rowVersion,
  };
}

/**
 * Corrects a person (#887). An ADMIN needs both ends of a move in their own
 * branches, as with a member's login: a person cannot be sent to, or taken
 * from, a branch the ADMIN does not run. `login` changes the person's own login
 * under the member rules, in this transaction: a refusal of either saves neither.
 */
const updatePerson: CommandDefinition<UpdatePersonPayload> = {
  name: "update-person",
  version: 1,
  module: "ACTIVITIES",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: updatePersonPayload,
  branchAuthorization: {
    kind: "branches",
    resolve: async (tx, ctx, payload) => {
      const person = await findPerson(tx, ctx, payload.personId);
      const target = payload.branchCode === undefined ? [] : await branchIdsByCode(tx, ctx, [payload.branchCode]);
      // A missing person or branch is answered by `execute` as REFERENCE_NOT_FOUND.
      return [...(person ? [person.branchId] : []), ...target];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    if (envelope.expectedVersion === undefined) {
      throw new CommandError(400, "EXPECTED_VERSION_REQUIRED");
    }
    const { personId, branchCode, login, ...fields } = payload;
    const before = await findPerson(tx, ctx, personId);
    if (!before) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "person", referenceCode: personId });
    }
    if (login !== undefined) {
      const { expectedVersion, active, ...changes } = login;
      const edited = [changes.displayName, changes.role, changes.branchScope].some((value) => value !== undefined);
      const members = [
        ...(edited ? [await applyMemberUpdate(tx, ctx, envelope, changes, expectedVersion)] : []),
        ...(active === false ? [await applyMemberDeactivation(tx, ctx, envelope, login.principalId)] : []),
      ];
      if (members.some((member) => member.id !== before.membershipId)) {
        throw new CommandError(422, "REFERENCE_NOT_FOUND", {
          referenceType: "member",
          referenceCode: login.principalId,
          reason: "not-linked",
        });
      }
    }
    const target = branchCode === undefined ? undefined : await resolveTargetBranch(tx, ctx, envelope, branchCode);

    const [after] = await tx
      .update(persons)
      .set({
        ...(fields.displayName === undefined ? {} : { displayName: fields.displayName }),
        ...(fields.personCode === undefined ? {} : { personCode: fields.personCode }),
        ...(fields.phone === undefined ? {} : { phone: fields.phone }),
        ...(fields.defaultRole === undefined ? {} : { defaultRole: fields.defaultRole }),
        ...(fields.active === undefined ? {} : { active: fields.active }),
        ...(target === undefined ? {} : { branchId: target.branch.id }),
        rowVersion: sql`${persons.rowVersion} + 1`,
      })
      .where(
        and(
          eq(persons.workspaceId, ctx.workspaceId),
          eq(persons.id, personId),
          eq(persons.rowVersion, envelope.expectedVersion),
        ),
      )
      .returning();
    if (!after) {
      const current = await findPerson(tx, ctx, personId);
      throw new CommandError(409, "VERSION_CONFLICT", {
        expectedVersion: envelope.expectedVersion,
        currentVersion: current?.rowVersion,
      });
    }

    const beforeState = personState(before);
    const afterState = personState(after);
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "person.updated",
      entityType: "person",
      entityId: personId,
      beforeState,
      afterState,
      changedFields: Object.keys(afterState).filter((field) => beforeState[field] !== afterState[field]),
    });

    const leftWithLogin = before.active && !after.active && (await stillSignsIn(tx, ctx, after));
    return {
      recordId: personId,
      rowVersion: after.rowVersion,
      warnings: [...(target?.warnings ?? []), ...(leftWithLogin ? (["PERSON_LOGIN_STILL_ACTIVE"] as const) : [])],
    };
  },
};

registerCommand(updatePerson);
