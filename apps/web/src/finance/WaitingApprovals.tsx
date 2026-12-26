import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ClipboardCheck } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import type { Row, SortingState, VisibilityState } from "@tanstack/react-table";
import { useMeContext } from "@/auth/me.js";
import {
  DataTable,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableColumn,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { everyRow, exportDay } from "@/components/table-export";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import {
  ApproveEntryForm,
  EntryDecisionButtons,
  RejectEntryForm,
  useApproveEntry,
} from "@/finance/EntryDecisionForms.js";
import { EntryName } from "@/finance/EntryName.js";
import { entryName } from "@/finance/entry-name.js";
import { EntrySummary } from "@/finance/EntrySummary.js";
import { amountKind, isOwnSubmission } from "@/finance/model.js";
import { canApproveEntries } from "@/finance/permissions.js";
import {
  approvalsOutsideBranch,
  approvalsTotal,
  useApprovals,
} from "@/finance/useApprovals.js";
import { toSortParam } from "@/lib/sort-param.js";
import { useAmbientBranchId, useCurrentBranch } from "@/shell/branch-context.js";
import { BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { workspaceToday } from "@/lib/workspace-day.js";
import type { PendingApprovalItem } from "@routiq/contracts";
import { NotRecorded } from "@/components/not-recorded.js";

/** Reject always asks for a reason; Approve asks only about money without a receipt. */
type DecisionDialogState = { decision: "approve" | "reject"; entry: PendingApprovalItem } | undefined;

/** Mirrors the read's own default — oldest first is the queue's honest order. */
const DEFAULT_SORTING: SortingState = [{ id: "submittedAt", desc: false }];

/** The buttons name the entry and the record shows its number; the row leads with what the money was for. */
const DEFAULT_VISIBILITY: VisibilityState = { entryNumber: false };

/** What an approver must know before deciding. A reversal never needs paperwork. */
function receiptMissing(entry: PendingApprovalItem): boolean {
  return entry.evidence?.state === "NOT_SUPPLIED" && entry.reversesEntryId === null;
}

/** Who asks: the approver decides on a person's entry, not on a number. */
const recordedBy = (entry: PendingApprovalItem, t: TFunction): string =>
  t("finance.entries.detail.recordedBy", { name: entry.recordedBy.displayName ?? t("history.actor.unknown") });

/** What the receipt column says, null when none is expected. */
function receiptText(entry: PendingApprovalItem, t: TFunction): string | null {
  if (receiptMissing(entry)) return t("finance.approvals.noReceipt");
  if (entry.evidence === undefined || entry.reversesEntryId !== null) return null;
  return t(`finance.entries.detail.evidence.${entry.evidence.state}`);
}

/** What an approver looks for first: red when the receipt is missing, quiet when there is one or none is expected. */
function Receipt({ entry }: { entry: PendingApprovalItem }) {
  const { t } = useTranslation();
  const words = receiptText(entry, t);
  if (receiptMissing(entry)) {
    return (
      <StatusBadge tone="danger" data-slot="missing-receipt">
        {words}
      </StatusBadge>
    );
  }
  return words === null ? null : <span className="whitespace-normal text-muted-foreground">{words}</span>;
}

/** What the address says for every branch, whichever one the shell is on. */
const ALL_BRANCHES = "all";

/** The queue's fixed page size (apps/api/src/reads/finance.ts). */
const APPROVALS_PAGE_SIZE = 100;

/**
 * The Money page's "Waiting for your approval" view (#314): the entries this
 * viewer may decide, oldest first, with Reject and Approve on each row. It
 * replaced the separate Approvals page; `/finance/approvals` redirects here.
 */
export function WaitingApprovals({
  branch,
  onBranchChange,
}: {
  /** The branch the address names: an id, or `all`. Without one the queue follows the shell. */
  branch: string | undefined;
  onBranchChange: (branch: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const me = useMeContext();
  const canApprove = canApproveEntries(me?.role, me?.enabledModules);

  const [sorting, setSorting] = useState<SortingState>(DEFAULT_SORTING);
  const sort = toSortParam(sorting);
  // A decision queue spans every branch in scope; the shell's agency only
  // presets this filter, which stays visible and can be widened back to all of
  // them.
  //
  // `?branch=all` also arrives from an overflow line elsewhere in the app, which
  // has already told the operator how much sits outside the ambient agency:
  // landing them back on that same narrowing would answer the wrong question.
  const { options: branchOptions } = useCurrentBranch();
  const ambientBranchId = useAmbientBranchId();
  // A link can name a branch its reader does not have: the queue shows theirs instead of an empty one.
  const unknown = branchOptions.length > 0 && !branchOptions.some((option) => option.id === branch);
  const branchId = branch === undefined ? (ambientBranchId ?? "") : branch === ALL_BRANCHES || unknown ? "" : branch;
  const filterValues = useMemo<DataTableFilterValues>(
    () => (branchId === "" ? {} : { branchId }),
    [branchId],
  );
  const branchName = branchOptions.find((branch) => branch.id === branchId)?.name;
  // `sort` rides in the query key, so reordering starts a fresh cursor.
  const approvalsQuery = useApprovals(canApprove, {
    ...(branchId === "" ? {} : { branchId }),
    ...(sort ? { sort } : {}),
  });
  const pendingTotal = approvalsTotal(approvalsQuery.data);
  const pendingElsewhere = approvalsOutsideBranch(approvalsQuery.data);
  const [dialog, setDialog] = useState<DecisionDialogState>(undefined);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(DEFAULT_VISIBILITY);

  // role-config: deciding is an approver's call, never on your own submission
  // (the maker guard the server also enforces), and never above the viewer's
  // approval band, where the server would answer APPROVAL_REQUIRED. Those rows
  // are not this viewer's work, so the view leaves them out; the entries list
  // still shows them as waiting.
  const canDecide = (entry: PendingApprovalItem) =>
    canApprove &&
    !isOwnSubmission(entry.submittedByPrincipalId, me?.principalId) &&
    !entry.directionDecides;

  const entries = (approvalsQuery.data?.pages.flatMap((page) => page.entries) ?? []).filter(
    canDecide,
  );

  const openReject = (entry: PendingApprovalItem) => setDialog({ decision: "reject", entry });

  /** The day the money moved, said only when it was recorded on another day. */
  const timezone = me?.timezone;
  const moneyDate = useCallback(
    (entry: PendingApprovalItem) =>
      timezone === undefined || workspaceToday(timezone, new Date(entry.submittedAt)) === entry.economicDate
        ? null
        : t("finance.approvals.moneyDate", { date: formatDate(entry.economicDate, i18n.resolvedLanguage, "short") }),
    [timezone, i18n.resolvedLanguage, t],
  );

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        columnId: "branchId",
        type: "select",
        placeholder: t("finance.approvals.filters.branch"),
        options: branchOptions.map((branch) => ({
          value: branch.id,
          label: branch.name,
        })),
      },
    ],
    [branchOptions, t],
  );

  // The read declares `sortFields`, so the sortable headers below drive it
  // rather than reordering the loaded page.
  const columns = useMemo<DataTableColumn<PendingApprovalItem>[]>(() => {
    const branchNameOf = (item: PendingApprovalItem) =>
      branchOptions.find((branch) => branch.id === item.branchId)?.name ?? null;
    return [
      {
        id: "category",
        enableHiding: false,
        header: t("finance.entries.detail.whatFor"),
        meta: {
          phone: "title",
          label: t("finance.entries.detail.whatFor"),
          phoneText: (item) => entryName(item, i18n.resolvedLanguage),
          exportValue: (item) => entryName(item, i18n.resolvedLanguage),
        },
        cell: ({ row }) => <EntryName entry={row.original} withVehicle />,
      },
      {
        id: "amount",
        // TanStack refuses to sort a display column, so the accessor is what
        // makes the header interactive; the id stays the read's field name.
        accessorKey: "amountMinor",
        header: t("finance.entries.detail.amount"),
        enableSorting: true,
        meta: {
          phone: "value",
          align: "right",
          label: t("finance.entries.detail.amount"),
          phoneText: (item) =>
            formatMoney(item.amountMinor, {
              currency: item.currency,
              sign: { context: "record" },
            }),
          exportValue: [
            { label: t("finance.entries.detail.amount"), value: (item) => item.amountMinor },
            {
              label: t("finance.entries.detail.direction"),
              value: (item) => t("finance.entries.detail.amountKind", { kind: amountKind(item) }),
            },
          ],
        },
        cell: ({ row }) => (
          <span className="flex flex-col">
            <span className="font-semibold whitespace-nowrap tabular-nums">
              {formatMoney(row.original.amountMinor, {
                currency: row.original.currency,
                sign: { context: "record" },
              })}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("finance.entries.detail.amountKind", { kind: amountKind(row.original) })}
            </span>
          </span>
        ),
      },
      {
        accessorKey: "counterpartyName",
        header: t("finance.entries.detail.counterparty"),
        meta: {
          phone: "meta",
          phoneOrder: 3,
          label: t("finance.entries.detail.counterparty"),
        },
        cell: ({ row }) => (
          <span className="whitespace-normal">{row.original.counterpartyName ?? <NotRecorded />}</span>
        ),
      },
      {
        accessorKey: "submittedAt",
        header: t("finance.approvals.columns.submittedAt"),
        enableSorting: true,
        meta: {
          phone: "meta",
          phoneOrder: 2,
          label: t("finance.approvals.columns.submittedAt"),
          phoneText: (item) =>
            [recordedBy(item, t), moneyDate(item), ...item.assetCodes].filter((part) => part !== null).join(" · "),
          exportValue: [
            { label: t("finance.approvals.columns.submittedAt"), value: (item) => exportDay(item.submittedAt) },
            { label: t("finance.entries.detail.date"), value: (item) => exportDay(item.economicDate) },
            { label: t("finance.approvals.columns.recordedBy"), value: (item) => item.recordedBy.displayName ?? null },
          ],
        },
        cell: ({ row }) => {
          const dated = moneyDate(row.original);
          return (
            <span className="whitespace-normal">
              {formatDate(row.original.submittedAt, undefined, "short")}
              <span className="block text-xs text-muted-foreground">{recordedBy(row.original, t)}</span>
              {dated !== null && <span className="block text-xs text-muted-foreground">{dated}</span>}
            </span>
          );
        },
      },
      {
        id: "receipt",
        header: t("finance.entries.detail.receipt"),
        enableSorting: false,
        meta: {
          phone: "meta",
          phoneOrder: 1,
          label: t("finance.entries.detail.receipt"),
          // On a phone only a missing receipt is news, said in a line of text rather than a badge.
          phoneText: (item) =>
            receiptMissing(item) ? (
              <span data-slot="missing-receipt" className="font-medium text-destructive">
                {t("finance.approvals.noReceipt")}
              </span>
            ) : null,
          exportValue: (item) => receiptText(item, t),
        },
        cell: ({ row }) => <Receipt entry={row.original} />,
      },
      // With one branch every row would say the same.
      ...(branchOptions.length < 2
        ? []
        : [
            {
              id: "branch",
              header: t("finance.approvals.columns.branch"),
              enableSorting: false,
              meta: {
                phone: "meta" as const,
                phoneOrder: 4,
                label: t("finance.approvals.columns.branch"),
                exportValue: branchNameOf,
              },
              // A name not in the loaded options is unknown here, not unrecorded, so the cell stays empty.
              cell: ({ row }: { row: Row<PendingApprovalItem> }) => branchNameOf(row.original),
            },
          ]),
      {
        accessorKey: "entryNumber",
        header: t("finance.entries.detail.entryNumber"),
        enableSorting: true,
        meta: { phone: "hidden", label: t("finance.entries.detail.entryNumber") },
        cell: ({ row }) => (
          <span className="whitespace-nowrap tabular-nums">
            {row.original.entryNumber}
          </span>
        ),
      },
      {
        id: "decision",
        header: () => <span className="sr-only">{t("finance.approvals.columns.decision")}</span>,
        enableHiding: false,
        enableSorting: false,
        // On a phone the buttons sit under the amount, each a 44 px target.
        meta: { phone: "status", label: t("finance.approvals.columns.decision"), exportValue: false },
        cell: ({ row }) => (
          <RowDecision
            entry={row.original}
            onReject={() => openReject(row.original)}
            onAsk={() => setDialog({ decision: "approve", entry: row.original })}
          />
        ),
      },
    ];
  }, [branchOptions, i18n.resolvedLanguage, moneyDate, t]);

  if (approvalsQuery.isError) {
    return (
      <ErrorState
        className="mt-6"
        message={t("finance.approvals.loadFailed")}
        retryLabel={t("finance.approvals.retry")}
        onRetry={() => void approvalsQuery.refetch()}
      />
    );
  }

  return (
    <>
      {branchName !== undefined && !approvalsQuery.isPending && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <BranchScopeLine branch={branchName} count={pendingTotal} />
          {/* A filtered queue is not the whole queue: the work it leaves out
              is named here, and the same line widens back to every branch. */}
          {pendingElsewhere > 0 && (
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-sm"
              onClick={() => onBranchChange(ALL_BRANCHES)}
            >
              {t("finance.approvals.outsideBranch", { count: pendingElsewhere })}
            </Button>
          )}
        </div>
      )}

      <div className="mt-5">
        {/* Changing the branch filter starts a new query, so the queue reports
            `isPending` again. The table renders through it: a full-page loader
            would take the filter away from the approver mid-refinement. */}
        <DataTable
          columns={columns}
          data={entries}
          getRowId={(entry) => entry.id}
          filters={filters}
          filterValues={filterValues}
          onFilterChange={(values) => onBranchChange(values["branchId"] || ALL_BRANCHES)}
          columnVisibility={columnVisibility}
          onColumnVisibilityChange={setColumnVisibility}
          sorting={sorting}
          defaultSorting={DEFAULT_SORTING}
          onSortingChange={setSorting}
          primaryColumn={{ columnId: "category" }}
          exportAs={{
            fileName: t("dataTable.fileNames.approvals"),
            loadAll: () => everyRow(approvalsQuery, (page) => page.entries.filter(canDecide)),
          }}
          rowViewer={{
            title: (entry) => entryName(entry, i18n.resolvedLanguage),
            description: (entry) => entry.entryNumber,
            render: (entry) => <EntrySummary entryId={entry.id} />,
            fullScreen: {
              label: t("finance.entries.viewer.fullScreen"),
              onOpen: (entry) =>
                void navigate({
                  to: "/finance/entries/$entryId",
                  params: { entryId: entry.id },
                }),
            },
            actions: (entry, drawer) =>
              canDecide(entry) ? (
                <EntryDecisionButtons
                  entry={{ id: entry.id, rowVersion: entry.rowVersion }}
                  receiptMissing={receiptMissing(entry)}
                  onApproved={drawer.close}
                  onReject={() => {
                    drawer.close();
                    openReject(entry);
                  }}
                />
              ) : null,
          }}
          loadMore={{
            hasNextPage: approvalsQuery.hasNextPage,
            isFetching: approvalsQuery.isFetchingNextPage,
            onLoadMore: () => void approvalsQuery.fetchNextPage(),
            pageSize: APPROVALS_PAGE_SIZE,
          }}
          emptyState={
            approvalsQuery.isPending ? (
              <LoadingState label={t("finance.approvals.loading")} />
            ) : (
              <EmptyState
                icon={<ClipboardCheck className="size-7" aria-hidden />}
                message={
                  branchName === undefined
                    ? t("finance.approvals.empty")
                    : t("finance.approvals.branchEmpty", { branch: branchName })
                }
                action={
                  // Nothing pending here says nothing about the other
                  // branches, and the queue is where that has to be reachable.
                  branchName === undefined
                    ? undefined
                    : {
                        label: t("finance.approvals.filters.allBranches"),
                        onClick: () => onBranchChange(ALL_BRANCHES),
                      }
                }
              />
            )
          }
        />
      </div>

      {dialog?.decision === "reject" && (
        <RejectEntryForm surface="dialog" entry={dialog.entry} onDismiss={() => setDialog(undefined)} />
      )}
      {dialog?.decision === "approve" && (
        <ApproveEntryForm
          surface="dialog"
          entry={dialog.entry}
          asked={{
            title: t("finance.approvals.askWithoutReceipt", {
              amount: formatMoney(dialog.entry.amountMinor, { currency: dialog.entry.currency }),
            }),
            description: `${entryName(dialog.entry, i18n.resolvedLanguage)} · ${recordedBy(dialog.entry, t)}`,
          }}
          onDismiss={() => setDialog(undefined)}
        />
      )}
    </>
  );
}

/** Reject opens the reason dialog; Approve comes last and commits on the spot, unless the receipt is missing. */
function RowDecision({
  entry,
  onReject,
  onAsk,
}: {
  entry: PendingApprovalItem;
  onReject: () => void;
  onAsk: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { approve, submitting } = useApproveEntry();

  return (
    // Wraps on a phone, where the row's end column has half the width: the
    // two buttons stack instead of spilling over the entry number.
    <span className="flex flex-wrap items-center justify-end gap-2 lg:flex-nowrap">
      <Button
        type="button"
        variant="outline"
        size="desktop-sm"
        disabled={submitting}
        aria-label={t("finance.approvals.decideRow", { action: label("reject-entry"), number: entry.entryNumber })}
        onClick={onReject}
      >
        {label("reject-entry")}
      </Button>
      <Button
        type="button"
        size="desktop-sm"
        disabled={submitting}
        aria-label={t("finance.approvals.decideRow", { action: label("approve-entry"), number: entry.entryNumber })}
        onClick={() =>
          receiptMissing(entry) ? onAsk() : void approve({ id: entry.id, rowVersion: entry.rowVersion })
        }
      >
        {label("approve-entry", submitting ? "submitting" : "label")}
      </Button>
    </span>
  );
}
