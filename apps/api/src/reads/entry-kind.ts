import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { financialEntries } from "../db/schema.js";

/**
 * What the company spent or earned (docs/specs/stock.md, "The allocation
 * entry"): every entry but an allocation, which only moves a part's cost from
 * the store to a vehicle (#758). Not the same as money that left: a repair
 * nobody has paid for yet is an ordinary entry too (ADR-0019). The one predicate every read that LISTS or COUNTS entries
 * adds: Money's entry list, the approval queue, the export, the entry counts
 * on Home and in the months, the missing-receipt counts.
 *
 * Reads that SUM postings (a vehicle's Money, Profit / Loss, Company Costs,
 * per-category totals) never add it: an allocation's postings are how the
 * vehicle sees its parts and Company Costs see what is still in the store.
 */
export function ordinaryEntrySql(entries: { entryKind: AnyPgColumn } = financialEntries): SQL {
  return sql`${entries.entryKind} = 'ORDINARY'`;
}
