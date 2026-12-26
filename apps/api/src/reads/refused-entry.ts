import { and, asc, eq, gt, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "../auth/types.js";
import { auditEvents, commands, financialEntries } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { aliased } from "./entry-cancellation.js";
import { readableEntrySql } from "./money-scope.js";

const maker = alias(commands, "refused_maker");
const later = alias(financialEntries, "recorded_again");
const laterMaker = alias(commands, "recorded_again_maker");

/** How long a refusal stays on its maker's first page when nobody records the money again. */
const REFUSAL_SHOWN_DAYS = 14;

type RefusedEntry = Pick<
  typeof financialEntries.$inferSelect,
  "id" | "direction" | "amountMinor" | "currency" | "createdByCommandId"
>;

/**
 * The first entry the same person recorded after a refusal, for the same money.
 * No record links the two, so the amount, the direction and the maker decide.
 * A second refusal still answers the first: the newest one is then what waits.
 * An entry never answers itself, even when the clock steps back between the two.
 */
export async function recordedAgainAfter(
  tx: TenantTx,
  auth: AuthContext,
  refused: RefusedEntry,
  refusedAt: Date,
): Promise<{ entryId: string; entryNumber: string } | null> {
  const [again] = await tx
    .select({ entryId: financialEntries.id, entryNumber: financialEntries.entryNumber })
    .from(financialEntries)
    .innerJoin(
      commands,
      and(
        eq(commands.workspaceId, financialEntries.workspaceId),
        eq(commands.id, financialEntries.createdByCommandId),
      ),
    )
    .where(
      and(
        readableEntrySql(auth),
        ne(financialEntries.id, refused.id),
        eq(financialEntries.direction, refused.direction),
        eq(financialEntries.currency, refused.currency),
        eq(financialEntries.amountMinor, refused.amountMinor),
        gt(financialEntries.createdAt, refusedAt),
        sql`${commands.initiatedByPrincipalId} = (
          select ${maker.initiatedByPrincipalId} from ${aliased(commands, "refused_maker")}
          where ${maker.workspaceId} = ${auth.workspaceId} and ${maker.id} = ${refused.createdByCommandId}
        )`,
      ),
    )
    .orderBy(asc(financialEntries.createdAt), asc(financialEntries.id))
    .limit(1);
  return again ?? null;
}

/** `recordedAgainAfter` as a filter over the entries list: refused, within the last `days` when given, and not recorded again. */
export function refusalNotAnsweredSql(days?: number): SQL {
  return sql`${financialEntries.status} = 'REJECTED' and exists (
    select 1 from ${auditEvents}
    where ${auditEvents.workspaceId} = ${financialEntries.workspaceId}
      and ${auditEvents.entityType} = 'financial_entry'
      and ${auditEvents.entityId} = ${financialEntries.id}
      and ${auditEvents.eventType} = 'financial_entry.rejected'
      ${days === undefined ? sql`` : sql`and ${auditEvents.occurredAt} > now() - make_interval(days => ${days})`}
      and not exists (
        select 1 from ${aliased(financialEntries, "recorded_again")}
        join ${aliased(commands, "recorded_again_maker")} on ${laterMaker.workspaceId} = ${later.workspaceId}
          and ${laterMaker.id} = ${later.createdByCommandId}
        join ${aliased(commands, "refused_maker")} on ${maker.workspaceId} = ${financialEntries.workspaceId}
          and ${maker.id} = ${financialEntries.createdByCommandId}
        where ${later.workspaceId} = ${financialEntries.workspaceId}
          and ${later.id} <> ${financialEntries.id}
          and ${later.direction} = ${financialEntries.direction}
          and ${later.currency} = ${financialEntries.currency}
          and ${later.amountMinor} = ${financialEntries.amountMinor}
          and ${later.createdAt} > ${auditEvents.occurredAt}
          and ${laterMaker.initiatedByPrincipalId} = ${maker.initiatedByPrincipalId}
      )
  )`;
}

/** What its maker is asked to answer: refused lately, and not recorded again. */
export function refusalToAnswerSql(): SQL {
  return refusalNotAnsweredSql(REFUSAL_SHOWN_DAYS);
}
