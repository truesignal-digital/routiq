import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ArrowLeftRight, Ban, Check, Clock, TriangleAlert, Truck, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { HistoryActor, TransferOrderDetail, TransferOrderLineView } from "@routiq/contracts";
import { useMeContext, type MeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { ContextBox, ContextRow, RecordBody, RecordHeader, RecordTabs, TabCount } from "@/components/record-page.js";
import { StatusBlock, type StatusBlockProps } from "@/components/status-block.js";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format.js";
import { isNotFound } from "@/lib/query-retry.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { PrintButton } from "@/print/PrintButton.js";
import {
  canCancelTransfer,
  canConfirmTransfer,
  canDecideTransfer,
  canDispatchTransfer,
  canReadTransfers,
  canSettleTransfer,
} from "@/stock/permissions.js";
import { TransferArrivalForm } from "@/stock/TransferArrivalForm.js";
import { TransferDecisionForm, type TransferDecision } from "@/stock/TransferDecisionForm.js";
import { TransferDispatchForm } from "@/stock/TransferDispatchForm.js";
import { TransferHistory } from "@/stock/TransferHistory.js";
import { TransferSettleForm } from "@/stock/TransferSettleForm.js";
import { linesShort } from "@/stock/TransferShortage.js";
import { linesText } from "@/stock/items-text.js";
import { TransferStatusBadge, unitsNotSent } from "@/stock/TransferStatusBadge.js";
import { useTransferOrder } from "@/stock/useTransferOrders.js";
import { useWhoActs } from "../stock/useWhoActs.js";
import { unitWord } from "../stock/unit-word.js";
import { transferOrderPapers } from "@/stock/papers.js";

/** One transfer between two stores: what moves, who acts next, and what happened. */
export function TransferOrderDetailScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const { transferId } = useParams({ from: "/app/stock/transfers/$transferId" });
  const query = useTransferOrder(transferId);
  if (me !== undefined && !canReadTransfers(me.role)) {
    return (
      <PermissionDenied
        title={t("stock.page.tabs.transfers")}
        icon={<ArrowLeftRight className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  if (me === undefined || query.isPending) {
    return (
      <PageContainer>
        <LoadingState label={t("stock.transfers.loading")} />
      </PageContainer>
    );
  }
  if (query.data === undefined) {
    return (
      <PageContainer>
        {isNotFound(query.error) ? (
          <EmptyState icon={<ArrowLeftRight className="size-7" aria-hidden />} message={t("stock.transfers.notFound")} />
        ) : (
          <ErrorState
            message={t("stock.transfers.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void query.refetch()}
          />
        )}
      </PageContainer>
    );
  }
  return <TransferPage transfer={query.data} />;
}

type OpenForm = TransferDecision | "dispatch" | "arrival" | "settle";

function TransferPage({ transfer }: { transfer: TransferOrderDetail }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const recordNumber = useRecordNumber();
  const navigate = useNavigate();
  const me = useMeContext();
  const tab = useSearch({ from: "/app/stock/transfers/$transferId", select: (search) => search.tab }) ?? "overview";
  const [open, setOpen] = useState<OpenForm | undefined>(undefined);
  const dismiss = () => setOpen(undefined);
  const nameOf = useActorName();
  const status = useTransferStatusBlock(transfer, setOpen);
  const { source, destination, decision } = transfer;
  const itemsText = t("stock.transfers.facts.items", {
    quantity: transfer.lines[0]?.requestedQuantity ?? 0,
    item: transfer.lines[0]?.item.name ?? "",
    more: transfer.lines.length - 1,
  });

  return (
    <PageContainer className="pb-28 md:pb-6">
      <RecordHeader
        name={recordNumber("transfer_order", transfer.transferNumber)}
        title={t("stock.transfers.route", { from: source.branch.name, to: destination.branch.name })}
        status={<TransferStatusBadge transfer={transfer} />}
        facts={[
          itemsText,
          t("stock.transfers.facts.requestedBy", {
            name: nameOf(transfer.requester),
            date: formatDate(transfer.createdAt, undefined, "short"),
          }),
          recordNumber("transfer_order", transfer.transferNumber),
        ]}
        actions={
          <>
            <PrintButton
              build={async (context) => (await transferOrderPapers()).transferOrderPaper(transfer, context)}
            />
            {canCancelTransfer(me, transfer) && (
              <Button variant="outline" onClick={() => setOpen("cancel")}>
                {label("cancel-transfer-order")}
              </Button>
            )}
          </>
        }
      />

      <div className="mt-4">
        <StatusBlock {...status} />
      </div>

      <RecordBody
        overview={tab === "overview"}
        tabs={
          <RecordTabs
            label={t("record.tabs.label")}
            overview={{
              key: "overview",
              label: t("stock.transfers.tabs.lines"),
              marker: <TabCount n={transfer.lines.length} />,
            }}
            history={{ key: "history", label: t("record.tabs.history") }}
            active={tab}
            onSelect={(next) =>
              void navigate({
                to: ".",
                replace: true,
                search: (prev) => ({ ...prev, tab: next === "overview" ? undefined : next }),
              })
            }
          />
        }
        lead={
          decision?.approved === true && decision.note !== null ? (
            <ContextBox title={t("stock.transfers.facts.note")}>
              <p className="text-sm">{decision.note}</p>
            </ContextBox>
          ) : undefined
        }
      >
        {tab === "overview" && <TransferLines transfer={transfer} />}
        {tab === "history" && <TransferHistory transfer={transfer} />}
      </RecordBody>

      {(open === "approve" || open === "reject" || open === "cancel") && (
        <TransferDecisionForm key={open} transfer={transfer} decision={open} onDismiss={dismiss} />
      )}
      {open === "dispatch" && <TransferDispatchForm transfer={transfer} onDismiss={dismiss} />}
      {open === "arrival" && <TransferArrivalForm transfer={transfer} onDismiss={dismiss} />}
      {open === "settle" && <TransferSettleForm transfer={transfer} onDismiss={dismiss} />}
    </PageContainer>
  );
}

function useActorName() {
  const { t } = useTranslation();
  return (actor: HistoryActor | null | undefined) => actor?.displayName ?? t("history.actor.unknown");
}

/** The step the transfer waits for, while it is somebody else's. */
function whoActsAsk(me: MeContext | undefined, transfer: TransferOrderDetail): Parameters<typeof useWhoActs>[0] {
  const { status, source, destination } = transfer;
  if (status === "WAITING_APPROVAL" && !canDecideTransfer(me, transfer)) {
    return { after: "submit-transfer-order", branchCode: source.branch.code, makerId: transfer.requester.principalId ?? undefined };
  }
  if (status === "APPROVED" && !canDispatchTransfer(me, transfer)) {
    return { after: "approve-transfer-order", branchCode: source.branch.code };
  }
  if (status === "IN_TRANSIT" && !canConfirmTransfer(me, transfer)) {
    return { after: "dispatch-transfer", branchCode: destination.branch.code, makerId: transfer.dispatch?.by.principalId ?? undefined };
  }
  return undefined;
}

/** What the transfer waits for and who acts, with the action beside it. */
function useTransferStatusBlock(transfer: TransferOrderDetail, onOpen: (form: OpenForm) => void): StatusBlockProps {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const nameOf = useActorName();
  const from = transfer.source.branch.name;
  const to = transfer.destination.branch.name;
  const missing = unitsNotSent(transfer);
  const withNotSent = (sentence: string) =>
    missing === 0
      ? sentence
      : `${sentence} ${t("stock.transfers.block.notSent", {
          items: linesText(t, transfer.lines, (line) => line.requestedQuantity - (line.dispatchedQuantity ?? line.requestedQuantity)),
        })}`;

  const who = useWhoActs(whoActsAsk(me, transfer));

  switch (transfer.status) {
    case "CANCELLED":
      return {
        tone: "neutral",
        icon: Ban,
        lead: t("stock.transfers.block.cancelled", { name: nameOf(transfer.cancellation?.by) }),
        follow: t("stock.transfers.block.reason", { reason: transfer.cancellation?.reason ?? "" }),
      };
    case "REJECTED":
      return {
        tone: "critical",
        icon: X,
        lead: t("stock.transfers.block.rejected", { name: nameOf(transfer.decision?.by) }),
        follow: t("stock.transfers.block.reason", { reason: transfer.decision?.note ?? "" }),
      };
    case "COMPLETE":
      return {
        tone: "success",
        icon: Check,
        lead: t("stock.transfers.block.complete"),
        follow: withNotSent(
          t(
            transfer.settlements.length === 0
              ? "stock.transfers.block.completeFollow"
              : "stock.transfers.block.completeSettledFollow",
            { to },
          ),
        ),
      };
    case "WAITING_APPROVAL": {
      const short = linesShort(transfer.lines);
      return canDecideTransfer(me, transfer)
        ? {
            tone: "waiting",
            icon: Clock,
            lead: t("stock.transfers.block.waitingYou"),
            follow: t("stock.transfers.block.waitingYouFollow", { name: nameOf(transfer.requester), from, to }),
            notes: short.map((line) => ({
              key: line.lineKey,
              icon: TriangleAlert,
              body: t("stock.transfers.decision.shortLine", {
                item: line.item.name,
                available: line.sourceAvailable,
                requested: line.requestedQuantity,
              }),
            })),
            action: (
              <>
                <Button variant="outline" onClick={() => onOpen("reject")}>
                  {label("reject-transfer-order", "short")}
                </Button>
                <Button variant={short.length > 0 ? "outline" : "default"} onClick={() => onOpen("approve")}>
                  {label("approve-transfer-order", "short")}
                </Button>
              </>
            ),
          }
        : {
            tone: "waiting",
            icon: Clock,
            lead: t("stock.transfers.block.waiting"),
            follow:
              who ??
              t(
                transfer.requester.principalId === me?.principalId
                  ? "stock.transfers.block.waitingOwnFollow"
                  : "stock.transfers.block.waitingFollow",
                { from },
              ),
          };
    }
    case "APPROVED":
      return {
        tone: "waiting",
        icon: Truck,
        lead: t("stock.transfers.block.approved"),
        follow: who ?? t("stock.transfers.block.approvedFollow", { from }),
        ...(canDispatchTransfer(me, transfer)
          ? { action: <Button onClick={() => onOpen("dispatch")}>{label("dispatch-transfer", "short")}</Button> }
          : {}),
      };
    case "IN_TRANSIT": {
      const confirms = canConfirmTransfer(me, transfer);
      const settles = canSettleTransfer(me, transfer);
      const dispatched = me !== undefined && transfer.dispatch?.by.principalId === me.principalId;
      return {
        tone: "waiting",
        icon: Truck,
        lead: t("stock.transfers.block.inTransit", {
          to,
          items: linesText(t, transfer.lines, (line) => line.inTransitQuantity),
        }),
        follow: withNotSent(
          who ?? t(dispatched ? "stock.transfers.block.inTransitOwnFollow" : "stock.transfers.block.inTransitFollow", { to }),
        ),
        ...(confirms || settles
          ? {
              action: (
                <>
                  {settles && (
                    <Button variant="outline" onClick={() => onOpen("settle")}>
                      {label("settle-transfer-discrepancy", "short")}
                    </Button>
                  )}
                  {confirms && (
                    <Button onClick={() => onOpen("arrival")}>{label("confirm-transfer-arrival", "short")}</Button>
                  )}
                </>
              ),
            }
          : {}),
      };
    }
  }
}

function TransferLines({ transfer }: { transfer: TransferOrderDetail }) {
  const { t } = useTranslation();
  const settled = transfer.lines.some((line) => line.settledQuantity > 0);
  const columns = useMemo<DataTableColumn<TransferOrderLineView>[]>(() => {
    const heading = (id: string) => t(`stock.transfers.lines.${id}`);
    const inUnits = (line: TransferOrderLineView, quantity: number) =>
      t("stock.count.quantityUnit", { quantity, unit: unitWord(t, line.item.unit, quantity) });
    const count = (
      id: string,
      quantityOf: (line: TransferOrderLineView) => number | null,
    ): DataTableColumn<TransferOrderLineView> => ({
      id,
      header: heading(id),
      meta: {
        phone: "meta",
        align: "right",
        label: heading(id),
        phoneText: (line) => {
          const quantity = quantityOf(line);
          return quantity === null ? null : t("stock.transfers.lines.phone", { label: heading(id), quantity });
        },
        exportValue: quantityOf,
      },
      cell: ({ row }) => {
        const quantity = quantityOf(row.original);
        return quantity === null ? null : <span className="tabular-nums">{inUnits(row.original, quantity)}</span>;
      },
    });
    // Before the dispatch nothing is confirmed or on the road: 0 would read as a count.
    const afterDispatch = (line: TransferOrderLineView, quantity: number) =>
      line.dispatchedQuantity === null ? null : quantity;
    return [
      {
        id: "item",
        header: heading("item"),
        meta: {
          phone: "title",
          label: heading("item"),
          exportValue: [
            { label: heading("item"), value: (line) => line.item.name },
            { label: t("stock.parts.columns.unit"), value: (line) => t(`stock.units.${line.item.unit}`) },
          ],
        },
        cell: ({ row }) => <span className="block min-w-40 font-medium whitespace-normal">{row.original.item.name}</span>,
      },
      count("requested", (line) => line.requestedQuantity),
      count("dispatched", (line) => line.dispatchedQuantity),
      count("confirmed", (line) => afterDispatch(line, line.confirmedQuantity)),
      count("inTransit", (line) => afterDispatch(line, line.inTransitQuantity)),
      ...(settled ? [count("settled", (line) => line.settledQuantity)] : []),
    ];
  }, [t, settled]);
  return (
    <DataTable
      columns={columns}
      data={transfer.lines}
      getRowId={(line) => line.lineKey}
      primaryColumn={{ columnId: "item" }}
      exportAs={{ fileName: t("dataTable.fileNames.transferLines") }}
    />
  );
}
