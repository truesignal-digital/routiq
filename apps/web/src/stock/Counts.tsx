import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ClipboardList, Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  ApproveStockCountPayload,
  RejectStockCountPayload,
  StockCountListItem,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { CommandForm, ReasonField, useCommandSubmission, type CommandSurface } from "@/components/command-form.js";
import { DataTable, type DataTableColumn, type DataTableFilter } from "@/components/data-table.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { everyPage, exportDay } from "@/components/table-export";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatDateTime } from "@/lib/format.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { usePrint } from "@/print/usePrint.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { countStanding, type CountStanding } from "./count-standing.js";
import { CountStatusBadge } from "./CountStatusBadge.js";
import { signedQuantity } from "./CountStockForm.js";
import { ItemPanel } from "./ItemPanel.js";
import type { PartChoice } from "./PartForms.js";
import { canCountStock, canDecideCount } from "./permissions.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { useStockCount, useStockCounts } from "./useStockCounts.js";
import { unitWord } from "./unit-word.js";
import { countSheetPapers } from "./papers.js";

export type CountDecision = "approve" | "reject";

/** The reason of a count in words, with the typed text for OTHER. */
export function useReasonText() {
  const { t } = useTranslation();
  return (row: { reasonCode: StockCountListItem["reasonCode"]; reasonText: string | null }): string | null => {
    if (row.reasonCode === null) return null;
    if (row.reasonCode === "OTHER" && row.reasonText !== null) return row.reasonText;
    return t(`stock.count.reasons.${row.reasonCode}`);
  };
}

function countColumn<T>(id: string, header: string, meta: DataTableColumn<T>["meta"]) {
  return { id, header, meta: { ...meta, label: header } };
}

function useCountColumns(shown: CountStanding | undefined): DataTableColumn<StockCountListItem>[] {
  const { t } = useTranslation();
  const reasonOf = useReasonText();
  return useMemo<DataTableColumn<StockCountListItem>[]>(() => {
    const quantities = (item: StockCountListItem) =>
      t("stock.counts.quantities", {
        counted: item.countedQuantity,
        system: item.systemQuantity,
        difference: signedQuantity(item.differenceQuantity),
      });
    const countedBy = (item: StockCountListItem) =>
      t("stock.counts.countedByLine", {
        name: item.countedBy.displayName ?? "",
        date: formatDate(item.countedAt, undefined, "short"),
      });
    /** Why nobody decided a count: it still waits, or it matched and needed nobody. */
    const undecided = (item: StockCountListItem) =>
      item.decidedBy !== null
        ? null
        : t(item.status === "SUBMITTED" ? "stock.counts.notDecided" : "stock.counts.matched");
    return [
      {
        ...countColumn<StockCountListItem>("part", t("stock.counts.columns.part"), {
          phone: "title",
          exportValue: (item) => item.item.name,
        }),
        cell: ({ row }) => <span className="font-medium">{row.original.item.name}</span>,
      },
      {
        ...countColumn<StockCountListItem>("quantities", t("stock.counts.columns.quantities"), {
          phone: "meta",
          phoneText: quantities,
          exportValue: [
            { label: t("stock.counts.columns.counted"), value: (item) => item.countedQuantity },
            { label: t("stock.counts.columns.system"), value: (item) => item.systemQuantity },
            { label: t("stock.counts.columns.difference"), value: (item) => item.differenceQuantity },
          ],
        }),
        cell: ({ row }) => <span className="tabular-nums">{quantities(row.original)}</span>,
      },
      {
        ...countColumn<StockCountListItem>("reason", t("stock.counts.columns.reason"), {
          phone: "meta",
          phoneText: reasonOf,
          exportValue: (item) => reasonOf(item) ?? t("stock.counts.noDifference"),
        }),
        cell: ({ row }) => reasonOf(row.original) ?? <span className="text-muted-foreground">{t("stock.counts.noDifference")}</span>,
      },
      {
        ...countColumn<StockCountListItem>("countedBy", t("stock.counts.columns.countedBy"), {
          phone: "meta",
          phoneText: countedBy,
          exportValue: [
            { label: t("stock.counts.columns.countedBy"), value: (item) => item.countedBy.displayName },
            { label: t("stock.counts.columns.countedAt"), value: (item) => exportDay(item.countedAt) },
          ],
        }),
        cell: ({ row }) => countedBy(row.original),
      },
      ...(shown === "SUBMITTED" || shown === "RECOUNT"
        ? []
        : [
            {
              ...countColumn<StockCountListItem>("decidedBy", t("stock.counts.columns.decidedBy"), {
                phone: "hidden",
                exportValue: (item) => undecided(item) ?? item.decidedBy?.displayName ?? null,
              }),
              cell: ({ row }: { row: { original: StockCountListItem } }) =>
                undecided(row.original) === null ? (
                  (row.original.decidedBy?.displayName ?? <NotRecorded />)
                ) : (
                  <span className="text-muted-foreground">{undecided(row.original)}</span>
                ),
            },
          ]),
      {
        ...countColumn<StockCountListItem>("status", t("stock.counts.columns.status"), {
          phone: "status",
          exportValue: (item) => t(`stock.counts.status.${countStanding(item)}`),
        }),
        cell: ({ row }) => <CountStatusBadge count={row.original} />,
      },
    ];
  }, [t, reasonOf, shown]);
}

const FILTER_KEYS = ["status"] as const;

/** Stock › Counts (#759): every count, newest first; the status filter narrows to the ones to approve. */
export function CountsTab() {
  const navigate = useNavigate();
  const decide = useSearch({ from: "/app/stock/counts", select: (search) => search.decide });
  const [openItem, setOpenItem] = useState<PartChoice | undefined>(undefined);
  return (
    <>
      <CountsList
        onOpenItem={setOpenItem}
        decide={decide}
        onDecided={() => void navigate({ to: ".", replace: true, search: (previous) => ({ ...previous, decide: undefined }) })}
      />
      {openItem !== undefined && <ItemPanel key={openItem.id} part={openItem} onClose={() => setOpenItem(undefined)} />}
    </>
  );
}

export interface CountsListProps {
  /** Opens the item a count is about, for a reader who has nothing to decide on it. */
  onOpenItem?: (item: StockCountListItem["item"]) => void;
  /** The waiting count a link asked to decide: its form opens wherever the count stands in the list. */
  decide?: string | undefined;
  /** That form closed. */
  onDecided?: (() => void) | undefined;
}

/**
 * Stock › Counts (#759): every count, or the ones of one status. An
 * Administrateur opens a waiting count to approve or reject it; Direction only
 * an Administrateur's count; the counter never their own (role-config below).
 */
export function CountsList({ onOpenItem, decide, onDecided }: CountsListProps) {
  const { t } = useTranslation();
  const me = useMeContext();
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  const queryClient = useQueryClient();
  const print = usePrint();
  const printBlank = () =>
    print(async (context) =>
      (await countSheetPapers()).blankCountSheet(context, { queryClient, workspaceSlug }),
    );
  const [filterValues, setFilterValues] = useUrlFilters(FILTER_KEYS);
  const shown = filterValues.status as CountStanding | undefined;
  const filters: DataTableFilter[] = [
    {
      columnId: "status",
      type: "select",
      placeholder: t("stock.counts.columns.status"),
      options: [
        { value: "SUBMITTED", label: t("stock.counts.filters.waiting") },
        { value: "RECOUNT", label: t("stock.counts.filters.recount") },
        { value: "APPROVED", label: t("stock.counts.filters.approved") },
        { value: "REJECTED", label: t("stock.counts.filters.rejected") },
      ],
    },
  ];
  const counts = useStockCounts({ standing: shown });
  const linked = useStockCount(decide);
  const rows = counts.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = useCountColumns(shown);
  const [picked, setPicked] = useState<{ count: StockCountListItem; decision: CountDecision } | undefined>(undefined);
  // role-config: who decides which count (docs/specs/stock.md, Proposed 3).
  const canDecide = (row: StockCountListItem) => row.status === "SUBMITTED" && canDecideCount(me, row);
  const decisionOn = (count: StockCountListItem) =>
    ({ count, decision: countStanding(count) === "RECOUNT" ? "reject" : "approve" }) as const;
  // Kept once found: a count refused as outdated leaves the list of those to approve while its form still says why.
  const [asked, setAsked] = useState<StockCountListItem | undefined>(undefined);
  const found = linked.data ?? undefined;
  if (found !== undefined && asked?.id !== found.id && canDecide(found)) setAsked(found);
  const deciding = picked ?? (asked === undefined || asked.id !== decide ? undefined : decisionOn(asked));

  return (
    <>
      <BranchScopeLine
        className="mb-3"
        count={counts.isPending ? undefined : rows.length}
        hasMore={counts.hasNextPage}
      />
      {counts.isError || linked.isError ? (
        <ErrorState
          message={t("stock.counts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => {
            if (counts.isError) void counts.refetch();
            if (linked.isError) void linked.refetch();
          }}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "part" }}
          filters={filters}
          filterValues={filterValues}
          onFilterChange={setFilterValues}
          listActions={canCountStock(me?.role) ? [{ key: "printBlank", label: t("common.printBlank"), icon: Printer, onSelect: printBlank }] : []}
          exportAs={{ fileName: t("dataTable.fileNames.counts"), loadAll: () => everyPage(counts) }}
          onRowClick={(row) => (canDecide(row) ? setPicked(decisionOn(row)) : onOpenItem?.(row.item))}
          loadMore={{
            hasNextPage: counts.hasNextPage,
            isFetching: counts.isFetchingNextPage,
            onLoadMore: () => void counts.fetchNextPage(),
          }}
          emptyState={
            counts.isPending ? (
              <LoadingState label={t("stock.counts.loading")} />
            ) : (
              <BranchScopedEmptyState
                icon={<ClipboardList className="size-7" aria-hidden />}
                firstRun={{ message: t(`stock.counts.empty.${shown ?? "ALL"}`) }}
              />
            )
          }
        />
      )}
      {deciding !== undefined && (
        <StockCountDecisionForm
          key={`${deciding.count.id}-${deciding.decision}`}
          surface="dialog"
          count={deciding.count}
          decision={deciding.decision}
          onReject={(count) => setPicked({ count, decision: "reject" })}
          onDismiss={() => {
            setPicked(undefined);
            if (decide !== undefined) onDecided?.();
          }}
        />
      )}
    </>
  );
}

export interface StockCountDecisionFormProps {
  /** A decision on an existing record: the centred dialog (guard H18). */
  surface: Extract<CommandSurface, "dialog">;
  count: StockCountListItem;
  decision: CountDecision;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  /** Opens the reject form for the count as last known: offered when approval is blocked. */
  onReject?: ((count: StockCountListItem) => void) | undefined;
  onDismiss: () => void;
}

/**
 * Approve or reject one count (#759): a decision on an existing record, so a
 * centred dialog. It shows what was counted, what the system said then and
 * what the store holds now. A rejection needs a reason.
 *
 * Owner decision (#843, 2026-12-17): a stale count (the store moved
 * since the count, or that cannot be checked) cannot be approved. The dialog
 * says so and offers Reject instead. The read's `stale` flag decides it up
 * front; a STOCK_COUNT_STALE answer from the server, when the list was out of
 * date, blocks approval the same way and refreshes the list.
 */
export function StockCountDecisionForm({
  surface,
  count: opened,
  decision,
  client = commandClient,
  onDone,
  onReject,
  onDismiss,
}: StockCountDecisionFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const reasonOf = useReasonText();
  const submission = useCommandSubmission();
  const [text, setText] = useState("");
  const [ids] = useState(() => ({ movementId: crypto.randomUUID(), entryId: crypto.randomUUID() }));
  const command = decision === "approve" ? "approve-stock-count" : "reject-stock-count";
  // CountsList keys the form by count and decision, so Reject gets a fresh intent.
  const [intent] = useState(() => createCommandIntent<ApproveStockCountPayload | RejectStockCountPayload>(client, command, 1));
  const refreshStock = () => queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
  // The count as last known: a STOCK_COUNT_STALE answer updates what the store
  // holds, and Reject opens with the same figure.
  const [count, setCount] = useState(opened);
  const trimmed = text.trim();
  const blocked = decision === "approve" && count.stale;
  const ready = decision === "approve" ? !blocked : trimmed !== "";
  const quantity = (value: number) => t("stock.count.quantityUnit", { quantity: value, unit: unitWord(t, count.item.unit, value) });

  async function submit() {
    if (!ready) return;
    const payload = decision === "approve"
      ? { countId: count.id, ...ids, ...(trimmed === "" ? {} : { note: trimmed }) }
      : { countId: count.id, reason: trimmed };
    const result = await submission.run(() => intent.submit(payload, { expectedVersion: count.rowVersion }));
    if (!result.ok) {
      if (result.code === "STOCK_COUNT_STALE") {
        // The list was out of date: show the stale explanation instead of a
        // banner, and refresh the list behind the dialog.
        submission.setError(undefined);
        const onHand = result.metadata?.["onHandQuantity"];
        setCount({ ...count, stale: true, ...(typeof onHand === "number" ? { onHandQuantity: onHand } : {}) });
        await refreshStock();
      }
      return;
    }
    notifyCommandSuccess("stock", decision === "approve" ? "countApproved" : "countRejected", result.outcome.warnings);
    await refreshStock();
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    onDone?.();
    onDismiss();
  }

  return (
    <CommandForm
      surface={surface}
      kind="decision"
      title={label(command)}
      description={t(decision === "approve" ? "stock.counts.approveHint" : "stock.counts.rejectHint", { part: count.item.name })}
      error={submission.error}
      command={command}
      tone={decision === "reject" ? "destructive" : "default"}
      ready={ready}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
      onReload={async () => {
        await refreshStock();
        onDismiss();
      }}
      onDismiss={onDismiss}
    >
      <dl data-slot="count-decision-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t("stock.counts.columns.status")}</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <CountStatusBadge count={count} />
          {count.stale && !blocked && t("stock.openWork.next.RECOUNT")}
        </dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.counted")}</dt>
        <dd className="tabular-nums">{quantity(count.countedQuantity)}</dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.systemThen")}</dt>
        <dd className="tabular-nums">{quantity(count.systemQuantity)}</dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.systemNow")}</dt>
        <dd className="tabular-nums">{quantity(count.onHandQuantity)}</dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.reason")}</dt>
        <dd>{reasonOf(count) ?? t("stock.counts.noDifference")}</dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.countedBy")}</dt>
        <dd>
          {t("stock.counts.countedByLine", {
            name: count.countedBy.displayName ?? "",
            date: formatDateTime(count.countedAt),
          })}
        </dd>
      </dl>
      {blocked ? (
        <div
          role="alert"
          data-slot="count-decision-stale"
          className="flex flex-col gap-2 rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning-foreground"
        >
          <p>{t("errors.STOCK_COUNT_STALE")}</p>
          {onReject !== undefined && (
            <Button type="button" variant="outline" className="self-start" onClick={() => onReject(count)}>
              {label("reject-stock-count")}
            </Button>
          )}
        </div>
      ) : (
        decision === "approve" && (
          <>
            <p data-slot="count-decision-change" className="text-sm">
              {t("stock.counts.change", {
                change: signedQuantity(count.countedQuantity - count.systemQuantity),
                counted: count.countedQuantity,
                unit: unitWord(t, count.item.unit, count.countedQuantity),
              })}
            </p>
            {onReject !== undefined && (
              <Button type="button" variant="outline" className="self-start" onClick={() => onReject(count)}>
                {label("reject-stock-count")}
              </Button>
            )}
          </>
        )
      )}
      {decision === "reject" ? (
        <ReasonField id="count-decision-text" label={t("stock.counts.rejectReason")} value={text} onChange={setText} />
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor="count-decision-text">
            {t("stock.counts.note")} {t("stock.counts.optional")}
          </Label>
          <Textarea id="count-decision-text" maxLength={500} value={text} onChange={(event) => setText(event.target.value)} />
        </div>
      )}
    </CommandForm>
  );
}
