import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ClipboardList, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  ApproveStockCountPayload,
  RejectStockCountPayload,
  StockCountListItem,
  StockCountStatus,
  StockMovementListItem,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { CommandForm, ReasonField, useCommandSubmission, type CommandSurface } from "@/components/command-form.js";
import { DataTable, type DataTableColumn, type DataTableRowAction } from "@/components/data-table.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatDateTime } from "@/lib/format.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { signedQuantity } from "./CountStockForm.js";
import { canDecideCount } from "./permissions.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { usePartMovements } from "./useStockMovements.js";
import { useStockCounts } from "./useStockCounts.js";

export type CountDecision = "approve" | "reject";

/** The reason of a count in words, with the typed text for OTHER. */
function useReasonText() {
  const { t } = useTranslation();
  return (row: { reasonCode: StockCountListItem["reasonCode"]; reasonText: string | null }): string | null => {
    if (row.reasonCode === null) return null;
    if (row.reasonCode === "OTHER" && row.reasonText !== null) return row.reasonText;
    return t(`stock.count.reasons.${row.reasonCode}`);
  };
}

function CountStatus({ status }: { status: StockCountStatus }) {
  const { t } = useTranslation();
  const tone = status === "SUBMITTED" ? "warning" : status === "APPROVED" ? "success" : "neutral";
  return <StatusBadge tone={tone}>{t(`stock.counts.status.${status}`)}</StatusBadge>;
}

function useCountColumns(): DataTableColumn<StockCountListItem>[] {
  const { t } = useTranslation();
  const reasonOf = useReasonText();
  return useMemo<DataTableColumn<StockCountListItem>[]>(
    () => [
      {
        id: "part",
        header: t("stock.counts.columns.part"),
        meta: { phone: "title", label: t("stock.counts.columns.part") },
        cell: ({ row }) => <span className="font-medium">{row.original.item.name}</span>,
      },
      {
        id: "quantities",
        header: t("stock.counts.columns.quantities"),
        meta: {
          phone: "meta",
          label: t("stock.counts.columns.quantities"),
          phoneText: (item) =>
            t("stock.counts.quantities", {
              counted: item.countedQuantity,
              system: item.systemQuantity,
              difference: signedQuantity(item.differenceQuantity),
            }),
        },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {t("stock.counts.quantities", {
              counted: row.original.countedQuantity,
              system: row.original.systemQuantity,
              difference: signedQuantity(row.original.differenceQuantity),
            })}
          </span>
        ),
      },
      {
        id: "reason",
        header: t("stock.counts.columns.reason"),
        meta: { phone: "meta", label: t("stock.counts.columns.reason"), phoneText: (item) => reasonOf(item) },
        cell: ({ row }) => reasonOf(row.original) ?? <span className="text-muted-foreground">{t("stock.counts.noDifference")}</span>,
      },
      {
        id: "countedBy",
        header: t("stock.counts.columns.countedBy"),
        meta: {
          phone: "meta",
          label: t("stock.counts.columns.countedBy"),
          phoneText: (item) =>
            t("stock.counts.countedByLine", {
              name: item.countedBy.displayName ?? "",
              date: formatDate(item.countedAt.slice(0, 10), undefined, "short"),
            }),
        },
        cell: ({ row }) =>
          t("stock.counts.countedByLine", {
            name: row.original.countedBy.displayName ?? "",
            date: formatDate(row.original.countedAt.slice(0, 10), undefined, "short"),
          }),
      },
      {
        id: "decidedBy",
        header: t("stock.counts.columns.decidedBy"),
        meta: {
          phone: "hidden",
          label: t("stock.counts.columns.decidedBy"),
        },
        cell: ({ row }) =>
          row.original.decidedBy === null ? (
            row.original.status === "SUBMITTED" ? (
              <span className="text-muted-foreground">{t("stock.counts.waiting")}</span>
            ) : (
              <span className="text-muted-foreground">{t("stock.counts.matched")}</span>
            )
          ) : (
            (row.original.decidedBy.displayName ?? <NotRecorded />)
          ),
      },
      {
        id: "status",
        header: t("stock.counts.columns.status"),
        meta: { phone: "status", label: t("stock.counts.columns.status") },
        cell: ({ row }) => <CountStatus status={row.original.status} />,
      },
    ],
    [t, reasonOf],
  );
}

type CountsShown = "SUBMITTED" | "APPROVED" | "REJECTED";

export interface CountsListProps {
  shown: CountsShown;
}

/**
 * Stock › Counts (#759): "Counts waiting" first, then the decided ones. An
 * Administrateur approves or rejects from a row's menu; Direction only an
 * Administrateur's count; the counter never their own (role-config below).
 */
export function CountsList({ shown }: CountsListProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const counts = useStockCounts({ status: shown });
  const rows = counts.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = useCountColumns();
  const [deciding, setDeciding] = useState<{ count: StockCountListItem; decision: CountDecision } | undefined>(undefined);

  // role-config: who decides which count (docs/specs/stock.md, Proposed 3).
  const rowActions = (row: StockCountListItem): DataTableRowAction<StockCountListItem>[] =>
    row.status === "SUBMITTED" && canDecideCount(me, row)
      ? [
          {
            key: "approve",
            label: label("approve-stock-count"),
            icon: Check,
            onSelect: () => setDeciding({ count: row, decision: "approve" }),
          },
          {
            key: "reject",
            label: label("reject-stock-count"),
            icon: X,
            onSelect: () => setDeciding({ count: row, decision: "reject" }),
          },
        ]
      : [];

  return (
    <>
      {counts.isError ? (
        <ErrorState
          message={t("stock.counts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void counts.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "part" }}
          rowActions={rowActions}
          loadMore={{
            hasNextPage: counts.hasNextPage,
            isFetching: counts.isFetchingNextPage,
            onLoadMore: () => void counts.fetchNextPage(),
          }}
          emptyState={
            counts.isPending ? (
              <LoadingState label={t("stock.counts.loading")} />
            ) : (
              <EmptyState icon={<ClipboardList className="size-7" aria-hidden />} message={t(`stock.counts.empty.${shown}`)} />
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
          onReject={(count) => setDeciding({ count, decision: "reject" })}
          onDismiss={() => setDeciding(undefined)}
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
 * Proposed (#843, pending the owner's choice): a stale count (the store moved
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
  const approveIntent = useRef<CommandIntent<ApproveStockCountPayload> | undefined>(undefined);
  const rejectIntent = useRef<CommandIntent<RejectStockCountPayload> | undefined>(undefined);
  const command = decision === "approve" ? "approve-stock-count" : "reject-stock-count";
  // The count as last known: a STOCK_COUNT_STALE answer updates what the store
  // holds, and Reject opens with the same figure.
  const [count, setCount] = useState(opened);
  const trimmed = text.trim();
  const blocked = decision === "approve" && count.stale;
  const ready = decision === "approve" ? !blocked : trimmed !== "";
  const unit = t(`stock.units.${count.item.unit}`);

  async function submit() {
    if (!ready) return;
    const result = await submission.run(() => {
      if (decision === "approve") {
        approveIntent.current ??= createCommandIntent<ApproveStockCountPayload>(client, "approve-stock-count", 1);
        return approveIntent.current.submit(
          { countId: count.id, ...ids, ...(trimmed === "" ? {} : { note: trimmed }) },
          { expectedVersion: count.rowVersion },
        );
      }
      rejectIntent.current ??= createCommandIntent<RejectStockCountPayload>(client, "reject-stock-count", 1);
      return rejectIntent.current.submit({ countId: count.id, reason: trimmed }, { expectedVersion: count.rowVersion });
    });
    if (!result.ok) {
      if (result.code === "STOCK_COUNT_STALE") {
        // The list was out of date: show the stale explanation instead of a
        // banner, and refresh the list behind the dialog.
        submission.setError(undefined);
        const onHand = result.metadata?.["onHandQuantity"];
        setCount({ ...count, stale: true, ...(typeof onHand === "number" ? { onHandQuantity: onHand } : {}) });
        await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
      }
      return;
    }
    notifyCommandSuccess("stock", decision === "approve" ? "countApproved" : "countRejected", result.outcome.warnings);
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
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
        await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
        onDismiss();
      }}
      onDismiss={onDismiss}
    >
      <dl data-slot="count-decision-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t("stock.counts.facts.counted")}</dt>
        <dd className="tabular-nums">{t("stock.count.quantityUnit", { quantity: count.countedQuantity, unit })}</dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.systemThen")}</dt>
        <dd className="tabular-nums">{t("stock.count.quantityUnit", { quantity: count.systemQuantity, unit })}</dd>
        <dt className="text-muted-foreground">{t("stock.counts.facts.systemNow")}</dt>
        <dd className="tabular-nums">{t("stock.count.quantityUnit", { quantity: count.onHandQuantity, unit })}</dd>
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
          <p className="font-semibold">{t("stock.counts.staleTitle")}</p>
          <p>{t("stock.counts.staleBody", { part: count.item.name })}</p>
          {onReject !== undefined && (
            <Button type="button" variant="outline" className="self-start" onClick={() => onReject(count)}>
              {label("reject-stock-count")}
            </Button>
          )}
        </div>
      ) : (
        decision === "approve" && (
          <p data-slot="count-decision-change" className="text-sm">
            {t("stock.counts.change", {
              change: signedQuantity(count.countedQuantity - count.systemQuantity),
              counted: count.countedQuantity,
              unit,
            })}
          </p>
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

function usePartCountColumns(): DataTableColumn<StockMovementListItem>[] {
  const { t } = useTranslation();
  const reasonOf = useReasonText();
  return useMemo<DataTableColumn<StockMovementListItem>[]>(
    () => [
      {
        id: "date",
        header: t("stock.counts.columns.date"),
        meta: { phone: "title", label: t("stock.counts.columns.date") },
        cell: ({ row }) => <span className="font-medium">{formatDate(row.original.economicDate, undefined, "short")}</span>,
      },
      {
        id: "change",
        header: t("stock.counts.columns.quantities"),
        meta: {
          phone: "meta",
          label: t("stock.counts.columns.quantities"),
          phoneText: (item) =>
            item.count == null
              ? signedQuantity(item.quantity)
              : t("stock.counts.historyQuantities", { counted: item.count.countedQuantity, change: signedQuantity(item.quantity) }),
        },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.count == null
              ? signedQuantity(row.original.quantity)
              : t("stock.counts.historyQuantities", {
                  counted: row.original.count.countedQuantity,
                  change: signedQuantity(row.original.quantity),
                })}
          </span>
        ),
      },
      {
        id: "reason",
        header: t("stock.counts.columns.reason"),
        meta: { phone: "meta", label: t("stock.counts.columns.reason"), phoneText: (item) => (item.count == null ? null : reasonOf(item.count)) },
        cell: ({ row }) => (row.original.count == null ? <NotRecorded /> : reasonOf(row.original.count)),
      },
      {
        id: "people",
        header: t("stock.counts.columns.people"),
        meta: {
          phone: "meta",
          label: t("stock.counts.columns.people"),
          phoneText: (item) =>
            item.count == null
              ? null
              : t("stock.counts.people", {
                  counter: item.count.countedBy.displayName ?? "",
                  approver: item.count.approvedBy?.displayName ?? "",
                }),
        },
        cell: ({ row }) =>
          row.original.count == null ? (
            <NotRecorded />
          ) : (
            t("stock.counts.people", {
              counter: row.original.count.countedBy.displayName ?? "",
              approver: row.original.count.approvedBy?.displayName ?? "",
            })
          ),
      },
    ],
    [t, reasonOf],
  );
}

/**
 * A part's Counts history (#759): every approved adjustment of the part,
 * newest first, with what was counted, the change, the reason, who counted
 * and who approved.
 */
export function PartCounts({ item }: { item: { id: string; name: string } }) {
  const { t } = useTranslation();
  const movements = usePartMovements(item.id, "COUNTS");
  const rows = movements.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = usePartCountColumns();

  return (
    <section data-slot="part-counts" aria-labelledby="part-counts-title" className="flex flex-col gap-3">
      <h2 id="part-counts-title" className="text-base font-semibold">
        {t("stock.counts.historyTitle")}
      </h2>
      {movements.isError ? (
        <ErrorState
          message={t("stock.counts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void movements.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "date" }}
          loadMore={{
            hasNextPage: movements.hasNextPage,
            isFetching: movements.isFetchingNextPage,
            onLoadMore: () => void movements.fetchNextPage(),
          }}
          emptyState={
            movements.isPending ? (
              <LoadingState label={t("stock.counts.loading")} />
            ) : (
              <EmptyState
                icon={<ClipboardList className="size-7" aria-hidden />}
                message={t("stock.counts.historyEmpty", { part: item.name })}
              />
            )
          }
        />
      )}
    </section>
  );
}
