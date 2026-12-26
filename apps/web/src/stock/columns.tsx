import { useMemo } from "react";
import { Ban, TrendingDown, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { StockLevel } from "@routiq/contracts";
import type { DataTableColumn, DataTableExportPart } from "@/components/data-table.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { StatusBadge } from "@/components/status-badge.js";
import { formatMoney } from "@/lib/format.js";
import { useCurrentBranch } from "@/shell/branch-context.js";

type Translate = ReturnType<typeof useTranslation>["t"];

/** What the list is for: with "quantity" the quantity leads on a phone, before the value. */
type PartListAbout = "record" | "quantity";

type PartState = Pick<StockLevel, "active" | "negativeBalance" | "minimumCheck">;

function partStatusText({ active, negativeBalance, minimumCheck }: PartState, t: Translate): string {
  const wanting = [
    ...(negativeBalance ? [t("stock.levels.negative")] : []),
    ...(minimumCheck?.below === true ? [t("stock.levels.belowMinimum")] : []),
  ];
  return wanting.length > 0 ? wanting.join(" · ") : t(`stock.parts.status.${active ? "active" : "inactive"}`);
}

/** Below zero (it wants a count) or below its minimum, before in use or not. */
function PartStatus({ part }: { part: PartState }) {
  const { t } = useTranslation();
  const low = part.minimumCheck?.below === true;
  if (part.negativeBalance || low) {
    return (
      <span className="flex flex-wrap gap-1">
        {part.negativeBalance && (
          <span data-slot="negative-balance">
            <StatusBadge tone="danger" icon={TriangleAlert}>{t("stock.levels.negative")}</StatusBadge>
          </span>
        )}
        {low && (
          <span data-slot="below-minimum">
            <StatusBadge tone="warning" icon={TrendingDown}>{t("stock.levels.belowMinimum")}</StatusBadge>
          </span>
        )}
      </span>
    );
  }
  return part.active ? (
    <StatusBadge tone="success">{t("stock.parts.status.active")}</StatusBadge>
  ) : (
    <StatusBadge tone="neutral" icon={Ban}>
      {t("stock.parts.status.inactive")}
    </StatusBadge>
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
 * quantity is for every reader; value only when the read shows it (Direction,
 * the Administrateur, Finance; Proposed 2). "Where" splits the quantity by
 * branch, while more than one branch is in view. Category and average price
 * are in the item panel. With `items`, the whole list, a minimum no row has
 * gets no column.
 */
export function usePartColumns(
  valueShown: boolean,
  about: PartListAbout = "record",
  items?: readonly StockLevel[],
): DataTableColumn<StockLevel>[] {
  const { t } = useTranslation();
  const { currentBranch, options } = useCurrentBranch();
  const everyBranch = currentBranch === undefined;
  const splitByBranch = everyBranch && options.length > 1;
  const minimumShown = items === undefined || items.some((item) => item.minimumQuantity !== null);

  return useMemo<DataTableColumn<StockLevel>[]>(() => {
    const whereLine = (part: StockLevel) =>
      part.branches.length === 0
        ? null
        : part.branches.map(({ name, quantity }) => t("stock.levels.branchLine", { branch: name, quantity })).join(" · ");
    const quantityLine = (part: StockLevel) =>
      [t("stock.levels.onHandLine", { quantity: part.quantity }), transitText(part, everyBranch, t)]
        .filter((text) => text !== null)
        .join(" · ");
    const quantityParts: DataTableExportPart<StockLevel>[] = [
      { label: t("stock.levels.columns.quantity"), value: (part) => part.quantity },
      { label: t("stock.levels.columns.inTransit"), value: (part) => transitText(part, everyBranch, t) },
    ];
    const quantityLeads = about === "quantity" || !valueShown;
    const columns: DataTableColumn<StockLevel>[] = [
      {
        id: "name",
        header: t("stock.parts.columns.name"),
        meta: { phone: "title", label: t("stock.parts.columns.name"), exportValue: (part) => part.name },
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
      },
      {
        id: "quantity",
        header: t("stock.levels.columns.quantity"),
        // The phone row has one figure on its right side: the value where the
        // list shows it, unless the list is about quantities.
        meta: quantityLeads
          ? {
              align: "right",
              phone: "value",
              exportValue: quantityParts,
              label: t("stock.levels.columns.quantity"),
              phoneText: (part) =>
                about === "quantity" ? t("stock.levels.onHandLine", { quantity: part.quantity }) : quantityLine(part),
            }
          : {
              align: "right",
              phone: "meta",
              phoneOrder: 1,
              label: t("stock.levels.columns.quantity"),
              phoneText: quantityLine,
              exportValue: quantityParts,
            },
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
        meta: {
          phone: "hidden",
          label: t("stock.parts.columns.unit"),
          exportValue: (part) => t(`stock.units.${part.unit}`),
        },
        cell: ({ row }) => t(`stock.units.${row.original.unit}`),
      },
    ];
    if (splitByBranch) {
      columns.push({
        id: "branches",
        header: t("stock.levels.columns.branches"),
        meta: {
          phone: "meta",
          phoneOrder: 3,
          label: t("stock.levels.columns.branches"),
          phoneText: whereLine,
          exportValue: whereLine,
        },
        cell: ({ row }) =>
          whereLine(row.original) ?? <span className="text-muted-foreground">{t("stock.levels.noneOnHand")}</span>,
      });
    }
    if (valueShown) {
      columns.push(
        {
          id: "value",
          header: t("stock.levels.columns.value"),
          meta: {
            ...(quantityLeads ? { phone: "meta", phoneOrder: 1 } : { phone: "value" }),
            align: "right",
            label: t("stock.levels.columns.value"),
            phoneText: (item) => (item.valueMinor === null ? null : formatMoney(item.valueMinor)),
            exportValue: (item) => item.valueMinor,
          },
          cell: ({ row }) =>
            row.original.valueMinor === null ? null : (
              <span className="tabular-nums">{formatMoney(row.original.valueMinor)}</span>
            ),
        },
      );
    }
    if (minimumShown) {
      columns.push({
        id: "minimum",
        header: t("stock.parts.columns.minimum"),
        meta:
          about === "quantity"
            ? {
                phone: "meta",
                phoneOrder: 2,
                align: "right",
          label: t("stock.parts.columns.minimum"),
                exportValue: (part) => part.minimumQuantity,
                phoneText: (part) =>
                  [
                    part.minimumQuantity === null ? null : t("stock.levels.minimumLine", { quantity: part.minimumQuantity }),
                    transitText(part, everyBranch, t),
                  ]
                    .filter((text) => text !== null)
                    .join(" · ") || null,
              }
            : {
                phone: "hidden",
                align: "right",
          label: t("stock.parts.columns.minimum"),
                exportValue: (part) => part.minimumQuantity,
              },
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
      });
    }
    columns.push({
      id: "status",
      header: t("stock.parts.columns.status"),
      meta: {
        phone: "status",
        label: t("stock.parts.columns.status"),
        exportValue: (part) => partStatusText(part, t),
      },
      cell: ({ row }) => <PartStatus part={row.original} />,
    });
    return columns;
  }, [t, valueShown, everyBranch, splitByBranch, about, minimumShown]);
}
