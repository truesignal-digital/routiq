import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeftRight, Package } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { StockLevel, StockSummary } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { DataTable } from "@/components/data-table.js";
import { metricTiles, MetricStrip, moneyMetric, type MetricTile } from "@/components/metric-strip.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { formatCount, formatDateTime, formatMoney } from "@/lib/format.js";
import { useBranchScope } from "@/shell/branch-scope.js";
import { usePartColumns } from "./columns.js";
import { MovementsTable } from "./Movements.js";
import { OpenWork } from "./OpenWork.js";
import { canReadTransfers } from "./permissions.js";
import { useStockLedger, useStockLevels, useStockSummary } from "./useStockOverview.js";

type Translate = ReturnType<typeof useTranslation>["t"];

const BALANCE_ROWS = 8;
const CHANGE_ROWS = 6;
/** The item page's columns that the short list leaves out. */
const LEFT_OUT: ReadonlySet<string | undefined> = new Set(["category", "average"]);

/** Low stock has three answers, never merged: some items are low, none is, or no item has a minimum to compare with. */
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
  if (check.withMinimum === 0) {
    return { ...tile, value: null, hint: t("stock.overview.tiles.noMinimum"), link: { to: "/stock/parts" } };
  }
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

function stockTiles(
  summary: StockSummary | undefined,
  scoped: boolean,
  t: Translate,
  language: string | undefined,
): MetricTile[] {
  const negative = summary?.negativeBalanceCount ?? 0;
  // Counts waiting (#759): Direction and the Administrateur decide them; Finance reads none (null).
  const waiting = summary?.countsWaiting ?? null;
  const low = summary?.belowMinimum ?? null;
  return [
    {
      id: "store-value",
      label: t("stock.overview.tiles.value"),
      ...moneyMetric(summary?.storeValueMinor, summary?.currency),
      // The value is the sum of the buckets, a part below zero included: say so.
      ...(negative > 0 ? { hint: t("stock.overview.tiles.valueIncludesFlagged", { count: negative }) } : {}),
      info: t("stock.overview.tiles.valueInfo"),
      link: { to: "/stock/parts" },
    },
    {
      id: "parts",
      label: t("stock.overview.tiles.parts"),
      value: summary === undefined ? null : formatCount(summary.partsInStock, language),
      ...(summary === undefined ? {} : { hint: t("stock.overview.tiles.partsHint", { count: summary.partCount }) }),
      link: { to: "/stock/parts" },
    },
    ...(low === null ? [] : [belowMinimumTile(low, scoped, t, language)]),
    {
      id: "negative",
      label: t("stock.overview.tiles.negative"),
      value: summary === undefined ? null : formatCount(negative, language),
      tone: negative > 0 ? "warning" : "neutral",
      ...(negative > 0 ? { hint: t("stock.overview.tiles.negativeHint") } : {}),
      link: { to: "/stock/parts", search: { show: "negative" } },
    },
    ...(waiting === null
      ? []
      : [
          {
            id: "counts-waiting",
            label: t("stock.overview.tiles.countsWaiting"),
            value: formatCount(waiting, language),
            tone: waiting > 0 ? ("warning" as const) : ("neutral" as const),
            ...(waiting > 0 ? { hint: t("stock.overview.tiles.countsWaitingHint") } : {}),
            link: { to: "/stock/counts" },
          },
        ]),
  ];
}

/**
 * What left one store and has not been confirmed at the other: the reason the
 * store value drops during a transfer. Over the whole company it is one lot of
 * goods; for one branch, what it sent and what it expects are two.
 */
function InTransit({ summary }: { summary: StockSummary }) {
  const { t } = useTranslation();
  const me = useMeContext();
  const { scoped, label } = useBranchScope();
  const { outgoingUnits: outgoing, incomingUnits: incoming, valueMinor } = summary.inTransit;
  if (outgoing === 0 && incoming === 0) return null;
  const value = formatMoney(valueMinor, { currency: summary.currency });
  const sentences =
    !scoped && outgoing === incoming
      ? [t("stock.overview.inTransit.company", { count: outgoing, value })]
      : [
          ...(outgoing > 0
            ? [t(scoped ? "stock.overview.inTransit.outgoing" : "stock.overview.inTransit.outgoingAny", { count: outgoing, value, branch: label })]
            : []),
          ...(incoming > 0
            ? [t(scoped ? "stock.overview.inTransit.incoming" : "stock.overview.inTransit.incomingAny", { count: incoming, branch: label })]
            : []),
        ];
  return (
    <div data-slot="stock-in-transit" className="flex flex-col items-start gap-x-4 gap-y-2 rounded-lg border px-4 py-3 text-sm sm:flex-row sm:items-center">
      <ArrowLeftRight className="size-4 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
      <p className="min-w-0 flex-1">{sentences.join(" ")}</p>
      {canReadTransfers(me?.role) && (
        <Link
          to="/stock/transfers"
          search={{ status: "IN_TRANSIT" }}
          className={buttonVariants({ variant: "outline", size: "desktop-sm" })}
        >
          {t("stock.overview.inTransit.link")}
        </Link>
      )}
    </div>
  );
}

function Section({ slot, title, description, link, children }: {
  slot: string;
  title: string;
  description: string;
  link: { to: string; label: string };
  children: ReactNode;
}) {
  return (
    <Card data-slot={slot}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {children}
        <Link to={link.to} className={`${buttonVariants({ variant: "outline" })} self-start`}>
          {link.label}
        </Link>
      </CardContent>
    </Card>
  );
}

/** What each item holds, the ones below their minimum first. */
function Balances({ lowCount, minimumsChecked }: { lowCount: number; minimumsChecked: boolean }) {
  const { t } = useTranslation();
  const low = useStockLevels({ only: "below_minimum" }, lowCount > 0);
  const all = useStockLevels();
  const first = all.data?.pages[0];
  const columns = usePartColumns(first?.valueShown ?? false, "quantity").filter((column) => !LEFT_OUT.has(column.id));
  const lowItems: StockLevel[] = lowCount > 0 ? (low.data?.pages[0]?.items ?? []) : [];
  const lowIds = new Set(lowItems.map((item) => item.id));
  const rows = [...lowItems, ...(first?.items ?? []).filter((item) => !lowIds.has(item.id))].slice(0, BALANCE_ROWS);
  const failed = all.isError || (lowCount > 0 && low.isError);
  const pending = all.isPending || (lowCount > 0 && low.isPending);

  return (
    <Section
      slot="stock-balances"
      title={t("stock.overview.balances.title")}
      description={[
        t(lowCount > 0 ? "stock.overview.balances.lowFirst" : "stock.overview.balances.byName"),
        ...(minimumsChecked ? [] : [t("stock.overview.minimumsNotChecked")]),
      ].join(" ")}
      link={{ to: "/stock/parts", label: t("stock.overview.balances.all") }}
    >
      {failed ? (
        <ErrorState
          message={t("stock.parts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void Promise.all([all.refetch(), ...(lowCount > 0 ? [low.refetch()] : [])])}
        />
      ) : (
        <DataTable
          columns={columns}
          data={pending ? [] : rows}
          getRowId={(row) => row.id}
          showRowCount={false}
          emptyState={
            pending ? (
              <LoadingState label={t("stock.parts.loading")} />
            ) : (
              <EmptyState icon={<Package className="size-7" aria-hidden />} message={t("stock.parts.empty")} />
            )
          }
        />
      )}
    </Section>
  );
}

/** The newest movements, each with the record that explains it. */
function LatestChanges() {
  const { t } = useTranslation();
  const ledger = useStockLedger();
  const first = ledger.data?.pages[0];
  return (
    <Section
      slot="stock-latest-changes"
      title={t("stock.overview.changes.title")}
      description={t("stock.overview.changes.description")}
      link={{ to: "/stock/movements", label: t("stock.overview.changes.all") }}
    >
      {ledger.isError ? (
        <ErrorState
          message={t("stock.movements.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void ledger.refetch()}
        />
      ) : (
        <MovementsTable
          rows={first?.items.slice(0, CHANGE_ROWS) ?? []}
          valueShown={first?.valueShown ?? false}
          showRowCount={false}
          emptyState={
            ledger.isPending ? (
              <LoadingState label={t("stock.movements.loading")} />
            ) : (
              <EmptyState icon={<ArrowLeftRight className="size-7" aria-hidden />} message={t("stock.movements.empty")} />
            )
          }
        />
      )}
    </Section>
  );
}

/**
 * Stock › Overview (#760, stock.html "Stock page"): the stores in figures,
 * what waits and for whom, what each item holds and why it last changed.
 * Every part follows the shell's branch. Direction, the Administrateur and
 * Finance only.
 */
export function StockOverview() {
  const { t, i18n } = useTranslation();
  const { scoped, label } = useBranchScope();
  const summaryQuery = useStockSummary();
  const summary = summaryQuery.data;
  const tiles = metricTiles(stockTiles(summary, scoped, t, i18n.resolvedLanguage));

  return (
    <div data-slot="stock-overview" className="flex flex-col gap-4">
      {summary !== undefined && (
        <p data-slot="overview-scope" className="text-sm text-muted-foreground">
          {t("stock.overview.scope", {
            branch: scoped ? label : t("shell.branch.all"),
            time: formatDateTime(summary.asOf, i18n.resolvedLanguage),
          })}
        </p>
      )}
      {summaryQuery.isError && (
        <ErrorState
          message={t("stock.overview.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void summaryQuery.refetch()}
        />
      )}
      {tiles !== undefined && (
        <MetricStrip tiles={tiles} isPending={summaryQuery.isPending} isError={summaryQuery.isError} />
      )}
      {summary !== undefined && <InTransit summary={summary} />}
      <OpenWork />
      <Balances lowCount={summary?.belowMinimum?.below ?? 0} minimumsChecked={summary?.belowMinimum !== null} />
      <LatestChanges />
      <p data-slot="stock-overview-counted" className="text-xs text-muted-foreground">
        {t("stock.overview.counted")}
      </p>
    </div>
  );
}
