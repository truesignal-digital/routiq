import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Plus, ShoppingCart } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PurchaseExpectedItem, StockLevel, StockSummary } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { DataTable, type DataTableColumn } from "@/components/data-table.js";
import { metricTiles, MetricStrip, moneyMetric, type MetricTile } from "@/components/metric-strip.js";
import { ErrorState, LoadingState } from "@/components/page";
import { everyPage } from "@/components/table-export.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.js";
import { CardRoom } from "@/dashboard/card-room.js";
import { formatCount, formatMoney } from "@/lib/format.js";
import { useBranchScope } from "@/shell/branch-scope.js";
import { OnOrder } from "../purchasing/OnOrder.js";
import { useExpectedItems } from "../purchasing/usePurchaseOrders.js";
import { useStartOrder } from "../purchasing/useStartOrder.js";
import { usePartColumns } from "./columns.js";
import { ItemPanel } from "./ItemPanel.js";
import { OpenWork } from "./OpenWork.js";
import { canReadTransfers } from "./permissions.js";
import { useStockLevels, useStockSummary } from "./useStockOverview.js";

type Translate = ReturnType<typeof useTranslation>["t"];

const LOW_ROWS = 8;
const SHOWN: ReadonlySet<string | undefined> = new Set(["name", "quantity", "minimum"]);

/** Only once an item has a minimum: until then the list under the tiles says how to set one. */
function belowMinimumTile(
  check: NonNullable<StockSummary["belowMinimum"]>,
  scoped: boolean,
  t: Translate,
  language: string | undefined,
): MetricTile {
  const tile = {
    id: "below-minimum",
    label: t("stock.overview.tiles.belowMinimum"),
    info: t("stock.overview.tiles.belowMinimumInfo", { count: check.withoutMinimum }),
  };
  return {
    ...tile,
    value: formatCount(check.below, language),
    tone: check.below > 0 ? "warning" : "neutral",
    hint: t(scoped ? "stock.overview.tiles.belowMinimumHintCompany" : "stock.overview.tiles.belowMinimumHint", {
      count: check.withMinimum,
    }),
    link: { to: "/stock/parts", search: { show: "low" } },
  };
}

/**
 * What left one store and is not confirmed at the other: the reason the store
 * value drops during a transfer. Over the whole company it is one lot of
 * goods; for one branch, what it sent and what it expects are two. Items are
 * counted, never their units.
 */
function inTransitLine({ inTransit, currency }: StockSummary, scoped: boolean, t: Translate): string | null {
  const { outgoingItems: outgoing, incomingItems: incoming, valueMinor } = inTransit;
  if (outgoing === 0 && incoming === 0) return null;
  const value = formatMoney(valueMinor, { currency });
  if (!scoped && outgoing === incoming) return t("stock.overview.inTransit.company", { count: outgoing, value });
  return [
    ...(outgoing > 0 ? [t("stock.overview.inTransit.outgoing", { count: outgoing, value })] : []),
    ...(incoming > 0 ? [t("stock.overview.inTransit.incoming", { count: incoming })] : []),
  ].join(" · ");
}

function stockTiles(
  summary: StockSummary | undefined,
  { scoped, opensTransfers }: { scoped: boolean; opensTransfers: boolean },
  t: Translate,
  language: string | undefined,
): MetricTile[] {
  const negative = summary?.negativeBalanceCount ?? 0;
  const low = summary?.belowMinimum ?? null;
  const transit = summary === undefined ? null : inTransitLine(summary, scoped, t);
  // The value is the sum of the buckets, a part below zero included: say so.
  const hint = [
    ...(negative > 0 ? [t("stock.overview.tiles.valueIncludesFlagged", { count: negative })] : []),
    ...(transit !== null && !opensTransfers ? [transit] : []),
  ].join(" · ");
  return [
    {
      id: "store-value",
      label: t("stock.overview.tiles.value"),
      ...moneyMetric(summary?.storeValueMinor, summary?.currency),
      ...(hint === "" ? {} : { hint }),
      info: `${t("stock.overview.tiles.valueInfo")} ${t("stock.overview.counted")}`,
      link: { to: "/stock/parts" },
      ...(transit !== null && opensTransfers
        ? { secondary: { label: transit, to: "/stock/transfers", search: { status: "IN_TRANSIT" } } }
        : {}),
    },
    // Most stores have minimums: its place is kept while the figures load, so the first one does not shrink.
    ...(summary === undefined ? [{ id: "below-minimum", label: t("stock.overview.tiles.belowMinimum"), value: "" }] : []),
    ...(low === null || low.withMinimum === 0 ? [] : [belowMinimumTile(low, scoped, t, language)]),
    ...(negative === 0
      ? []
      : [
          {
            id: "negative",
            label: t("stock.overview.tiles.negative"),
            value: formatCount(negative, language),
            tone: "warning" as const,
            hint: t("stock.overview.tiles.negativeHint"),
            link: { to: "/stock/parts", search: { show: "negative" } },
          },
        ]),
  ];
}

type Expected = (item: StockLevel) => PurchaseExpectedItem | undefined;

/** What is already coming, so that nobody orders it a second time. */
function onOrderColumn(t: Translate, expected: Expected): DataTableColumn<StockLevel> {
  return {
    id: "on-order",
    header: () => <span className="sr-only">{t("stock.orders.onOrder.label")}</span>,
    meta: {
      phone: "meta",
      phoneOrder: 1,
      label: t("stock.orders.onOrder.label"),
      phoneText: (item) => {
        const coming = expected(item);
        return coming === undefined ? null : <OnOrder expected={coming} asText />;
      },
      exportValue: [
        {
          label: t("stock.orders.onOrder.label"),
          value: (item) => {
            const coming = expected(item);
            return coming === undefined ? null : coming.expectedQuantity - coming.toApproveQuantity;
          },
        },
        {
          label: t("stock.orders.filters.WAITING_APPROVAL"),
          value: (item) => expected(item)?.toApproveQuantity ?? null,
        },
      ],
    },
    cell: ({ row }) => {
      const coming = expected(row.original);
      return coming === undefined ? null : <OnOrder expected={coming} />;
    },
  };
}

/** One button per row: the list is there so that somebody orders. It steps back once an order is on its way. */
function orderColumn(t: Translate, order: (item: StockLevel) => void, expected: Expected): DataTableColumn<StockLevel> {
  return {
    id: "order",
    header: () => <span className="sr-only">{t("stock.orders.orderItem")}</span>,
    meta: { phone: "status", label: t("stock.orders.orderItem"), exportValue: false },
    cell: ({ row }) => {
      const again = expected(row.original) !== undefined;
      const Icon = again ? Plus : ShoppingCart;
      return (
        <div className="flex justify-end">
          <Button
            type="button"
            variant={again ? "ghost" : "outline"}
            size="desktop-sm"
            aria-label={t(again ? "stock.orders.orderMoreNamedItem" : "stock.orders.orderNamedItem", { item: row.original.name })}
            onClick={() => order(row.original)}
          >
            <Icon className="size-4" aria-hidden />
            {t(again ? "stock.orders.orderMore" : "stock.orders.orderItem")}
          </Button>
        </div>
      );
    },
  };
}

/** The items below their minimum, by name, so that somebody orders them. */
function RunningOut({ check }: { check: StockSummary["belowMinimum"] }) {
  const { t } = useTranslation();
  const below = check?.below ?? 0;
  const low = useStockLevels({ only: "below_minimum" }, below > 0);
  const { mayOrder, order, form: orderForm } = useStartOrder();
  const parts = usePartColumns(false, "quantity");
  const { data: coming } = useExpectedItems(below > 0);
  const columns = useMemo<DataTableColumn<StockLevel>[]>(() => {
    const byItem = new Map(coming?.map((item) => [item.itemId, item]));
    const expected: Expected = ({ id }) => byItem.get(id);
    return [
      ...parts.filter((column) => SHOWN.has(column.id)),
      ...(byItem.size > 0 ? [onOrderColumn(t, expected)] : []),
      ...(mayOrder ? [orderColumn(t, (item) => order(item, item.branches.map(({ id }) => id)), expected)] : []),
    ];
  }, [parts, coming, mayOrder, order, t]);
  const items: StockLevel[] = low.data?.pages[0]?.items ?? [];
  const [open, setOpen] = useState<StockLevel | undefined>(undefined);

  return (
    <Card data-slot="stock-running-out">
      <CardHeader>
        <CardTitle>{t("stock.overview.runningOut.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {below === 0 ? (
          <p className="text-sm text-muted-foreground">
            {check === null
              ? t("stock.overview.minimumsNotChecked")
              : t(check.withMinimum === 0 ? "stock.overview.runningOut.noMinimum" : "stock.overview.runningOut.none")}
          </p>
        ) : low.isError ? (
          <ErrorState
            message={t("stock.parts.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void low.refetch()}
          />
        ) : (
          <DataTable
            columns={columns}
            data={items.slice(0, LOW_ROWS)}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "name" }}
            onRowClick={setOpen}
            // The card shows the first ones; the file holds every item below its minimum.
            exportAs={{ fileName: t("dataTable.fileNames.lowParts"), loadAll: () => everyPage(low) }}
            emptyState={<LoadingState label={t("stock.parts.loading")} />}
          />
        )}
        {check?.withMinimum === 0 && (
          <Link to="/stock/parts" className={`${buttonVariants({ variant: "outline" })} self-start`}>
            {t("stock.overview.runningOut.chooseItem")}
          </Link>
        )}
        {below > LOW_ROWS && (
          <Link
            to="/stock/parts"
            search={{ show: "low" }}
            className={`${buttonVariants({ variant: "outline" })} self-start`}
          >
            {t("stock.overview.runningOut.all", { count: below })}
          </Link>
        )}
      </CardContent>
      {orderForm}
      {open !== undefined && <ItemPanel key={open.id} part={open} level={open} onClose={() => setOpen(undefined)} />}
    </Card>
  );
}

/**
 * Stock › Overview (#760): what the stores are worth, what waits for a person
 * and which items are about to run out. Every part follows the shell's branch.
 * Direction, the Administrateur and Finance only.
 */
export function StockOverview() {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const { scoped } = useBranchScope();
  const summaryQuery = useStockSummary();
  const summary = summaryQuery.data;
  const tiles = metricTiles(
    stockTiles(summary, { scoped, opensTransfers: canReadTransfers(me?.role) }, t, i18n.resolvedLanguage),
  );

  return (
    <div data-slot="stock-overview" className="flex flex-col gap-4">
      {summaryQuery.isError && (
        <ErrorState
          message={t("stock.overview.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void summaryQuery.refetch()}
        />
      )}
      {tiles !== undefined && (
        // The line under each figure comes with the figure: its height is kept from the start.
        <div className="grid min-h-38 sm:min-h-24">
          <MetricStrip tiles={tiles} isPending={summaryQuery.isPending} isError={summaryQuery.isError} />
        </div>
      )}
      <CardRoom card="stock-open-work">
        <OpenWork />
      </CardRoom>
      {summary !== undefined && <RunningOut check={summary.belowMinimum} />}
    </div>
  );
}
