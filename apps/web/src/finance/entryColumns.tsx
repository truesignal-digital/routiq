import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DataTableColumn } from "@/components/data-table.js";
import type { FinancialEntryListItem } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";
import { EntryLinks } from "@/finance/EntryLinks.js";
import { EntryEventStatus, foldedAmountClass, isFolded } from "@/finance/EntryCancellation.js";
import { EntryName } from "@/finance/EntryName.js";
import { entryName } from "@/finance/entry-name.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { NotRecorded } from "@/components/not-recorded.js";

export type FinanceEntryColumnId =
  | "entryNumber"
  | "status"
  | "economicDate"
  | "postedAt"
  | "category"
  | "amount"
  | "counterpartyName"
  | "linkedTo";

/**
 * One definition per column of the entries list.
 *
 * `enableSorting` marks the columns `/v1/finance/entries` declares as
 * `sortFields`; their ids are the field names the read expects, and a screen
 * that turns sorting on must forward it as the `sort` param. The rest are not
 * sortable — a header control over them could only reorder the loaded page and
 * would misrepresent everything past the cursor.
 */
function buildColumns(
  t: (key: string) => string,
  language: string | undefined,
): Record<FinanceEntryColumnId, DataTableColumn<FinancialEntryListItem>> {
  return {
    entryNumber: {
      accessorKey: "entryNumber",
      header: t("finance.entries.detail.entryNumber"),
      enableSorting: true,
      meta: { phone: "meta", phoneOrder: 3, label: t("finance.entries.detail.entryNumber") },
      cell: ({ row }) => (
        <span className="tabular-nums whitespace-nowrap">{row.original.entryNumber}</span>
      ),
    },
    status: {
      accessorKey: "status",
      header: t("finance.entries.detail.status"),
      meta: { phone: "status", label: t("finance.entries.detail.status") },
      cell: ({ row }) => (
        <div className="flex flex-wrap items-start gap-2">
          <EntryEventStatus entry={row.original} />
          {row.original.isLatePosting && (
            <StatusBadge tone="warning">
              {t("finance.entries.detail.latePosting")}
            </StatusBadge>
          )}
        </div>
      ),
    },
    economicDate: {
      accessorKey: "economicDate",
      header: t("finance.entries.detail.date"),
      enableSorting: true,
      meta: {
        phone: "meta",
        phoneOrder: 1,
        label: t("finance.entries.detail.date"),
        phoneText: (entry) =>
          [formatDate(entry.economicDate, undefined, "short"), ...entry.assetCodes].join(" · "),
      },
      cell: ({ row }) => formatDate(row.original.economicDate, undefined, "short"),
    },
    postedAt: {
      accessorKey: "postedAt",
      header: t("finance.entries.detail.postingDate"),
      enableSorting: true,
      meta: { phone: "hidden", label: t("finance.entries.detail.postingDate") },
      cell: ({ row }) => formatDate(row.original.postedAt, undefined, "short"),
    },
    category: {
      id: "category",
      enableHiding: false,
      header: t("finance.entries.detail.whatFor"),
      meta: {
        phone: "title",
        label: t("finance.entries.detail.whatFor"),
        phoneText: (entry) => entryName(entry, language),
      },
      cell: ({ row }) => (
        <EntryName entry={row.original} withVehicle />
      ),
    },
    amount: {
      id: "amount",
      // The accessor is what makes the column sortable at all — TanStack
      // refuses to sort a display column. The id stays `amount` because that
      // is the field name the read declares.
      accessorKey: "amountMinor",
      header: t("finance.entries.detail.amount"),
      enableSorting: true,
      meta: { phone: "value", label: t("finance.entries.detail.amount") },
      cell: ({ row }) => (
        <span
          className={cn(
            "text-right tabular-nums font-semibold whitespace-nowrap",
            foldedAmountClass(row.original),
          )}
        >
          {formatMoney(row.original.amountMinor, {
            currency: row.original.currency,
            sign: { context: "ledger", direction: row.original.direction },
          })}
          {isFolded(row.original) && (
            <span className="sr-only"> {t("finance.entries.events.countsZero")}</span>
          )}
        </span>
      ),
    },
    counterpartyName: {
      accessorKey: "counterpartyName",
      header: t("finance.entries.detail.counterparty"),
      meta: {
        phone: "meta",
        phoneOrder: 2,
        label: t("finance.entries.detail.counterparty"),
      },
      cell: ({ row }) => (
        <span className="whitespace-normal">{row.original.counterpartyName ?? <NotRecorded />}</span>
      ),
    },
    linkedTo: {
      id: "linkedTo",
      header: t("finance.entries.detail.linkedTo"),
      meta: { phone: "hidden", label: t("finance.entries.detail.linkedTo") },
      cell: ({ row }) => (
        <span className="whitespace-normal">
          <EntryLinks links={row.original.links} />
        </span>
      ),
    },
  };
}

/**
 * Columns in the requested order. Pass a module-level constant for `ids` — the
 * memo keys off its identity, and a literal rebuilt each render would defeat it.
 */
export function useFinanceEntryColumns(
  ids: readonly FinanceEntryColumnId[],
): DataTableColumn<FinancialEntryListItem>[] {
  const { t, i18n } = useTranslation();

  return useMemo(() => {
    const columns = buildColumns(t, i18n.resolvedLanguage);
    return ids.map((id) => columns[id]);
    // `t` is stable across a language change, so the language itself is the dep
    // that rebuilds the localized headers and cells.
  }, [ids, i18n.resolvedLanguage, t]);
}
