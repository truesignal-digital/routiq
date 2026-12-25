import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { StockLevel } from "@routiq/contracts";
import type { DataTableColumn } from "@/components/data-table.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { StatusBadge } from "@/components/status-badge.js";
import { formatMoney } from "@/lib/format.js";
import { useCurrentBranch } from "@/shell/branch-context.js";

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * What the list is for. "record" manages the items, so an item without a
 * warning says whether it is in use. "quantity" answers what the stores hold,
 * so it says whether that is enough, and the quantity leads on a phone.
 */
type PartListAbout = "record" | "quantity";

/** A part's state: below zero first (it wants a count), then below its minimum, then what `about` asks for. */
function PartStatus({ part, about }: {
  part: Pick<StockLevel, "active" | "quantity" | "negativeBalance" | "minimumCheck" | "minimumQuantity">;
  about: PartListAbout;
}) {
  const { t } = useTranslation();
  const low = part.minimumCheck?.below === true;
  if (part.negativeBalance || low) {
    return (
      <span className="flex flex-wrap gap-1">
        {part.negativeBalance && (
          <span data-slot="negative-balance">
            <StatusBadge tone="warning">{t("stock.levels.negative")}</StatusBadge>
          </span>
        )}
        {low && (
          <span data-slot="below-minimum">
            <StatusBadge tone="warning">{t("stock.levels.belowMinimum")}</StatusBadge>
          </span>
        )}
      </span>
    );
  }
  if (part.active && about === "quantity") {
    if (part.quantity === 0) return <StatusBadge tone="neutral">{t("stock.levels.noneOnHand")}</StatusBadge>;
    if (part.minimumCheck !== null) return <StatusBadge tone="success">{t("stock.levels.enough")}</StatusBadge>;
    return (
      <span className="text-xs text-muted-foreground">
        {t(part.minimumQuantity === null ? "stock.levels.noMinimum" : "stock.levels.minimumNotChecked")}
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
 * What is between two stores, beside the quantity on hand and never inside it.
 * Over the whole company, what left and what is on its way are the same goods.
 */
function transitText({ inTransit }: Pick<StockLevel, "inTransit">, everyBranch: boolean, t: Translate): string | null {
  const { outgoingUnits: outgoing, incomingUnits: incoming } = inTransit;
  if (outgoing === 0 && incoming === 0) return null;
  if (everyBranch && outgoing === incoming) return t("stock.levels.inTransit", { count: outgoing });
  return [
    ...(outgoing > 0 ? [t("stock.levels.outgoing", { count: outgoing })] : []),
    ...(incoming > 0 ? [t("stock.levels.incoming", { count: incoming })] : []),
  ].join(" · ");
}

/**
 * The Parts tab's columns (#753, #760): one list row per part on a phone. The
 * quantity is for every reader; average price and value only when the read
 * shows value (Direction, the Administrateur, Finance; Proposed 2). The
 * average is the server's rounded display figure, never added up. "Where"
 * splits the quantity by branch, while more than one branch is in view.
 */
export function usePartColumns(valueShown: boolean, about: PartListAbout = "record"): DataTableColumn<StockLevel>[] {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");
  const { currentBranch, options } = useCurrentBranch();
  const everyBranch = currentBranch === undefined;
  const splitByBranch = everyBranch && options.length > 1;

  return useMemo<DataTableColumn<StockLevel>[]>(() => {
    const whereLine = (part: StockLevel) =>
      part.branches.length === 0
        ? null
        : part.branches.map(({ name, quantity }) => t("stock.levels.branchLine", { branch: name, quantity })).join(" · ");
    const quantityLine = (part: StockLevel) =>
      [t("stock.levels.onHandLine", { quantity: part.quantity }), transitText(part, everyBranch, t)]
        .filter((text) => text !== null)
        .join(" · ");
    const quantityLeads = about === "quantity" || !valueShown;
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
        // The phone row has one figure on its right side: the value where the
        // list shows it, unless the list is about quantities.
        meta: quantityLeads
          ? {
              phone: "value",
              label: t("stock.levels.columns.quantity"),
              phoneText: (part) =>
                about === "quantity" ? t("stock.levels.onHandLine", { quantity: part.quantity }) : quantityLine(part),
            }
          : { phone: "meta", phoneOrder: 1, label: t("stock.levels.columns.quantity"), phoneText: quantityLine },
        cell: ({ row }) => {
          const transit = transitText(row.original, everyBranch, t);
          return (
            <span className="flex flex-col">
              <span className={row.original.quantity < 0 ? "tabular-nums text-warning-foreground" : "tabular-nums"}>
                {row.original.quantity}
              </span>
              {transit !== null && (
                <span data-slot="part-in-transit" className="text-xs text-muted-foreground">
                  {transit}
                </span>
              )}
            </span>
          );
        },
      },
      {
        id: "unit",
        header: t("stock.parts.columns.unit"),
        meta: { phone: "hidden", label: t("stock.parts.columns.unit") },
        cell: ({ row }) => t(`stock.units.${row.original.unit}`),
      },
    ];
    if (splitByBranch) {
      columns.push({
        id: "branches",
        header: t("stock.levels.columns.branches"),
        meta: { phone: "meta", phoneOrder: 3, label: t("stock.levels.columns.branches"), phoneText: whereLine },
        cell: ({ row }) =>
          whereLine(row.original) ?? <span className="text-muted-foreground">{t("stock.levels.noneOnHand")}</span>,
      });
    }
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
            ...(quantityLeads ? { phone: "meta", phoneOrder: 1 } : { phone: "value" }),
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
        meta:
          about === "quantity"
            ? {
                phone: "meta",
                phoneOrder: 2,
                label: t("stock.parts.columns.minimum"),
                phoneText: (part) =>
                  [
                    part.minimumQuantity === null ? null : t("stock.levels.minimumLine", { quantity: part.minimumQuantity }),
                    transitText(part, everyBranch, t),
                  ]
                    .filter((text) => text !== null)
                    .join(" · ") || null,
              }
            : { phone: "hidden", label: t("stock.parts.columns.minimum") },
        cell: ({ row }) =>
          row.original.minimumQuantity === null ? (
            <NotRecorded />
          ) : (
            <span className="flex flex-col">
              <span className="tabular-nums">{row.original.minimumQuantity}</span>
              {/* The minimum is the company's, so beside one branch's quantity it needs the company's. */}
              {row.original.minimumCheck !== null && row.original.minimumCheck.companyQuantity !== row.original.quantity && (
                <span data-slot="company-quantity" className="text-xs text-muted-foreground">
                  {t("stock.levels.companyQuantity", { quantity: row.original.minimumCheck.companyQuantity })}
                </span>
              )}
            </span>
          ),
      },
      {
        id: "status",
        header: t("stock.parts.columns.status"),
        meta: { phone: "status", label: t("stock.parts.columns.status") },
        cell: ({ row }) => <PartStatus part={row.original} about={about} />,
      },
    );
    return columns;
  }, [t, english, valueShown, everyBranch, splitByBranch, about]);
}
