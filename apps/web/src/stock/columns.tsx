import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { StockLevel } from "@routiq/contracts";
import type { DataTableColumn } from "@/components/data-table.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { StatusBadge } from "@/components/status-badge.js";
import { formatMoney } from "@/lib/format.js";

/** A part's state: below zero first (it wants a count), then active or not. */
function PartStatus({ part }: { part: Pick<StockLevel, "active" | "negativeBalance"> }) {
  const { t } = useTranslation();
  if (part.negativeBalance) {
    return (
      <span data-slot="negative-balance">
        <StatusBadge tone="warning">{t("stock.levels.negative")}</StatusBadge>
      </span>
    );
  }
  return part.active ? (
    <StatusBadge tone="success">{t("stock.parts.status.active")}</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">{t("stock.parts.status.inactive")}</StatusBadge>
  );
}

/**
 * The Parts tab's columns (#753, #760): one list row per part on a phone. The
 * quantity is for every reader; average price and value only when the read
 * shows value (Direction, the Administrateur, Finance; Proposed 2). The
 * average is the server's rounded display figure, never added up.
 */
export function usePartColumns(valueShown: boolean): DataTableColumn<StockLevel>[] {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");

  return useMemo<DataTableColumn<StockLevel>[]>(() => {
    const quantityLine = (part: StockLevel) => t("stock.levels.onHandLine", { quantity: part.quantity });
    const columns: DataTableColumn<StockLevel>[] = [
      {
        id: "name",
        header: t("stock.parts.columns.name"),
        meta: { phone: "title", label: t("stock.parts.columns.name") },
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
      },
      {
        id: "category",
        header: t("stock.parts.columns.category"),
        meta: {
          phone: "meta",
          phoneOrder: 2,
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
        id: "quantity",
        header: t("stock.levels.columns.quantity"),
        // With value shown, the value takes the phone row's right side and the
        // quantity rides in the meta line; without it, the quantity is the figure.
        meta: valueShown
          ? { phone: "meta", phoneOrder: 1, label: t("stock.levels.columns.quantity"), phoneText: quantityLine }
          : { phone: "value", label: t("stock.levels.columns.quantity"), phoneText: quantityLine },
        cell: ({ row }) => (
          <span className={row.original.quantity < 0 ? "tabular-nums text-warning-foreground" : "tabular-nums"}>
            {row.original.quantity}
          </span>
        ),
      },
      {
        id: "unit",
        header: t("stock.parts.columns.unit"),
        meta: { phone: "hidden", label: t("stock.parts.columns.unit") },
        cell: ({ row }) => t(`stock.units.${row.original.unit}`),
      },
    ];
    if (valueShown) {
      columns.push(
        {
          id: "average",
          header: t("stock.levels.columns.average"),
          meta: { phone: "hidden", label: t("stock.levels.columns.average") },
          cell: ({ row }) =>
            row.original.averageUnitCostMinor === null ? (
              <span className="text-muted-foreground">{t("stock.levels.noneOnHand")}</span>
            ) : (
              <span className="tabular-nums">{formatMoney(row.original.averageUnitCostMinor)}</span>
            ),
        },
        {
          id: "value",
          header: t("stock.levels.columns.value"),
          meta: {
            phone: "value",
            label: t("stock.levels.columns.value"),
            phoneText: (item) => (item.valueMinor === null ? null : formatMoney(item.valueMinor)),
          },
          cell: ({ row }) =>
            row.original.valueMinor === null ? null : (
              <span className="tabular-nums">{formatMoney(row.original.valueMinor)}</span>
            ),
        },
      );
    }
    columns.push(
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
        cell: ({ row }) => <PartStatus part={row.original} />,
      },
    );
    return columns;
  }, [t, english, valueShown]);
}
