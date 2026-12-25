import {
  ledgerEntryStatuses,
  listQuery,
  supplierListQuery,
  supplierListResponse,
  supplierSpendQuery,
  supplierSpendResponse,
  type ListSort,
  type SupplierSpendRow,
} from "@routiq/contracts";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import { normalizePartyName } from "../commands/suppliers.js";
import type { Db } from "../db/client.js";
import { categories, financialEntries, parties, workspaces } from "../db/schema.js";
import {
  afterKeyset,
  bindText,
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetOrderBy,
  type KeysetColumn,
} from "./cursor.js";
import { addDays } from "./business-date.js";
import { defineRead, ENTRIES_GATE } from "./define-read.js";
import { ordinaryEntrySql } from "./entry-kind.js";
import { within } from "./finance-overview.js";
import { monthBounds } from "./finance.js";
import { readableEntrySql } from "./money-scope.js";
import { invalidRequest } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";

/** Every role that records expenses: the pickers on the expense and fuel forms read this list. */
export const SUPPLIER_READER_ROLES = ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const;

const listQuerySchema = listQuery(supplierListQuery.shape);

/** By name, the one order the list has; ties broken by id like every keyset list. */
const NAME_SORT: ListSort<"name"> = { field: "name", direction: "asc" };
/** The company's own word for the supplier's type, also when it no longer offers it. */
const supplierTypeJoin = and(
  eq(categories.workspaceId, parties.workspaceId),
  eq(categories.kind, "SUPPLIER_TYPE"),
  eq(categories.code, parties.supplierKind),
);
const supplierTypeColumns = { typeFr: categories.labelFr, typeEn: categories.labelEn };

function supplierTypeOf(row: { kind: string | null; typeFr: string | null; typeEn: string | null }) {
  const code = row.kind ?? "";
  return { code, labelFr: row.typeFr ?? code, labelEn: row.typeEn ?? code };
}

const nameColumn: KeysetColumn = { column: parties.normalizedName, bind: bindText };

export function registerSupplierReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  /**
   * The supplier list (ADR-0016). Core and workspace-wide: a garage serves every
   * branch, so the caller's branch scope narrows nothing here. Only parties in
   * the supplier role.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/suppliers", module: "CORE", roles: SUPPLIER_READER_ROLES, branchScope: "workspace" },
    async ({ req, auth, read }) => {
      const parsed = listQuerySchema.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { q, kind, includeInactive, status, cursor, limit } = parsed.data;

      const decodedCursor = cursor ? decodeKeysetCursor(cursor, NAME_SORT) : undefined;
      if (cursor && !decodedCursor) throw invalidRequest();

      const conditions: SQL[] = [
        eq(parties.workspaceId, auth.workspaceId),
        sql`${parties.supplierKind} is not null`,
      ];
      if (status !== undefined) conditions.push(eq(parties.active, status === "ACTIVE"));
      else if (includeInactive !== "true") conditions.push(eq(parties.active, true));
      if (kind) conditions.push(eq(parties.supplierKind, kind));
      const needle = q === undefined ? "" : normalizePartyName(q);
      // strpos, not LIKE: a name holding % or _ needs no escaping.
      if (needle !== "") {
        const found = [parties.normalizedName, parties.town, categories.labelFr, categories.labelEn].map(
          (column) => sql`strpos(lower(${column}), ${needle}) > 0`,
        );
        conditions.push(or(...found)!);
      }
      if (decodedCursor) {
        conditions.push(afterKeyset(nameColumn, NAME_SORT.direction, parties.id, decodedCursor));
      }

      const rows = await read((tx) =>
        tx
          .select({
            id: parties.id,
            displayName: parties.displayName,
            normalizedName: parties.normalizedName,
            kind: parties.supplierKind,
            ...supplierTypeColumns,
            contactName: parties.contactName,
            phone: parties.phone,
            email: parties.email,
            address: parties.address,
            town: parties.town,
            locationNote: parties.locationNote,
            active: parties.active,
            rowVersion: parties.rowVersion,
          })
          .from(parties)
          .leftJoin(categories, supplierTypeJoin)
          .where(and(...conditions))
          .orderBy(...keysetOrderBy(nameColumn, NAME_SORT.direction, parties.id))
          // One extra row is the has-next probe, never returned.
          .limit(limit + 1),
      );

      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor =
        rows.length > limit && last !== undefined
          ? encodeKeysetCursor(NAME_SORT, last.normalizedName, last.id)
          : null;

      return supplierListResponse.parse({
        items: page.map(({ normalizedName: _normalizedName, typeFr, typeEn, ...item }) => ({
          ...item,
          type: supplierTypeOf({ kind: item.kind, typeFr, typeEn }),
        })),
        nextCursor,
      });
    },
  );

  /**
   * Spend per supplier for a month (#754). The ledger's own rule: expenses in a
   * ledger status (posted, and cancelled originals whose cancellation rows
   * carry the negative amount), counted in the month (`within`), in the workspace currency,
   * inside the caller's branch and money scope (`readableEntrySql`, so a driver
   * sees only the expenses they recorded). Grouped by the supplier the entry
   * names by id; entries naming none form the last row.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/supplier-spend", ...ENTRIES_GATE, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = supplierSpendQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { month } = parsed.data;
      const { from, to } = monthBounds(month);

      return read(async (tx) => {
        const [workspace] = await tx
          .select({ currency: workspaces.defaultCurrency })
          .from(workspaces)
          .where(eq(workspaces.id, auth.workspaceId));
        const currency = workspace?.currency ?? "XAF";

        const groups = await tx
          .select({
            partyId: financialEntries.partyId,
            amountMinor: sql<string>`sum(${financialEntries.amountMinor})::text`,
            // Lines as the Entries list it opens shows them: a cancellation in the
            // same month folds into its original, one alone is its own line.
            entryCount: sql<number>`count(distinct coalesce(${financialEntries.reversesEntryId}, ${financialEntries.id}))::int`,
          })
          .from(financialEntries)
          .where(
            and(
              readableEntrySql(auth),
              // Money paid to someone. An allocation (a part's cost moved from
              // the store to a vehicle, #758) pays no supplier: counted here it
              // would add a line to "No supplier" that Money never lists.
              ordinaryEntrySql(),
              eq(financialEntries.direction, "EXPENSE"),
              inArray(financialEntries.status, [...ledgerEntryStatuses]),
              eq(financialEntries.currency, currency),
              within({ from, to: addDays(to, -1) }),
            ),
          )
          .groupBy(financialEntries.partyId);

        const partyIds = groups.flatMap((group) => (group.partyId === null ? [] : [group.partyId]));
        const suppliers =
          partyIds.length === 0
            ? []
            : await tx
                .select({
                  id: parties.id,
                  displayName: parties.displayName,
                  kind: parties.supplierKind,
                  ...supplierTypeColumns,
                  active: parties.active,
                })
                .from(parties)
                .leftJoin(categories, supplierTypeJoin)
                .where(and(eq(parties.workspaceId, auth.workspaceId), inArray(parties.id, partyIds)));
        const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));

        let total = 0n;
        const linked: Array<SupplierSpendRow & { amount: bigint }> = [];
        let unlinked: { amount: bigint; entryCount: number } | undefined;
        for (const group of groups) {
          const amount = BigInt(group.amountMinor);
          total += amount;
          const supplier = group.partyId === null ? undefined : supplierById.get(group.partyId);
          if (supplier === undefined || supplier.kind === null) {
            // Only the null group lands here: every party_id resolves through
            // the composite FK, and only suppliers are ever stored on entries.
            unlinked = {
              amount: (unlinked?.amount ?? 0n) + amount,
              entryCount: (unlinked?.entryCount ?? 0) + group.entryCount,
            };
            continue;
          }
          linked.push({
            supplier: {
              id: supplier.id,
              displayName: supplier.displayName,
              kind: supplier.kind,
              type: supplierTypeOf(supplier),
              active: supplier.active,
            },
            amountMinor: serializeMinor(amount),
            entryCount: group.entryCount,
            amount,
          });
        }
        linked.sort((a, b) =>
          a.amount === b.amount
            ? a.supplier!.displayName.localeCompare(b.supplier!.displayName)
            : a.amount > b.amount
              ? -1
              : 1,
        );

        return supplierSpendResponse.parse({
          month,
          currency,
          rows: [
            ...linked.map(({ amount: _amount, ...row }) => row),
            ...(unlinked === undefined
              ? []
              : [{ supplier: null, amountMinor: serializeMinor(unlinked.amount), entryCount: unlinked.entryCount }]),
          ],
          totalMinor: serializeMinor(total),
        });
      });
    },
  );
}
