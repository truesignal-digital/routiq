import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { InventoryItem } from "@routiq/contracts";
import type { DataTableColumn } from "@/components/data-table.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { StatusBadge } from "@/components/status-badge.js";

/** The Parts tab's columns: one list row per part on a phone. */
export function usePartColumns(): DataTableColumn<InventoryItem>[] {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");

  return useMemo<DataTableColumn<InventoryItem>[]>(
    () => [
      {
        id: "name",
        header: t("stock.parts.columns.name"),
        meta: { phone: "title", label: t("stock.parts.columns.name") },
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
      },
      {
        id: "unit",
        header: t("stock.parts.columns.unit"),
        meta: { phone: "meta", label: t("stock.parts.columns.unit"), phoneText: (item) => t(`stock.units.${item.unit}`) },
        cell: ({ row }) => t(`stock.units.${row.original.unit}`),
      },
      {
        id: "category",
        header: t("stock.parts.columns.category"),
        meta: {
          phone: "meta",
          label: t("stock.parts.columns.category"),
          phoneText: (item) => (item.category === null ? null : english ? item.category.labelEn : item.category.labelFr),
        },
        cell: ({ row }) => {
          const category = row.original.category;
          if (category === null) return <NotRecorded />;
          return english ? category.labelEn : category.labelFr;
        },
      },
      {
        id: "minimum",
        header: t("stock.parts.columns.minimum"),
        meta: { phone: "hidden", label: t("stock.parts.columns.minimum") },
        cell: ({ row }) =>
          row.original.minimumQuantity === null ? (
            <NotRecorded />
          ) : (
            <span className="tabular-nums">{row.original.minimumQuantity}</span>
          ),
      },
      {
        id: "status",
        header: t("stock.parts.columns.status"),
        meta: { phone: "status", label: t("stock.parts.columns.status") },
        cell: ({ row }) =>
          row.original.active ? (
            <StatusBadge tone="success">{t("stock.parts.status.active")}</StatusBadge>
          ) : (
            <StatusBadge tone="neutral">{t("stock.parts.status.inactive")}</StatusBadge>
          ),
      },
    ],
    [t, english],
  );
}
