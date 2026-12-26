import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Ban, Check, Clock, PackageCheck, ShoppingCart, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { HistoryActor, PurchaseOrderDetail, PurchaseOrderLineView } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { ContextBox, ContextRow, RecordBody, RecordHeader, RecordTabs, TabCount } from "@/components/record-page.js";
import { StatusBlock, type StatusBlockProps } from "@/components/status-block.js";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format.js";
import { isNotFound } from "@/lib/query-retry.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { PrintButton } from "@/print/PrintButton.js";
import { canCancelOrder, canDecideOrder, canOrder, canReceiveOrder, canSelfApproveOrder } from "@/purchasing/permissions.js";
import { PurchaseDeliveries } from "@/purchasing/PurchaseDeliveries.js";
import { PurchaseOrderDecisionForm, type PurchaseOrderDecision } from "@/purchasing/PurchaseOrderDecisionForm.js";
import { PurchaseOrderForm } from "@/purchasing/PurchaseOrderForm.js";
import { PurchaseOrderHistory } from "@/purchasing/PurchaseOrderHistory.js";
import { PurchaseOrderStatusBadge } from "@/purchasing/PurchaseOrderStatusBadge.js";
import { expectedOf, PurchaseReceiptForm } from "@/purchasing/PurchaseReceiptForm.js";
import { usePurchaseOrder } from "@/purchasing/usePurchaseOrders.js";
import { OtherBranchNotice } from "@/shell/BranchScopeNotices.js";
import { canReadPurchaseOrders } from "@/stock/permissions.js";
import { linesText } from "../stock/items-text.js";
import { useWhoActs } from "../stock/useWhoActs.js";
import { unitWord } from "../stock/unit-word.js";
import { purchaseOrderPapers } from "@/purchasing/papers.js";

/** One purchase order: what it asks for, who decides it, and every version sent. */
export function PurchaseOrderDetailScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const { orderId } = useParams({ from: "/app/stock/orders/$orderId" });
  const allowed = canReadPurchaseOrders(me?.role, me?.enabledModules);
  const query = usePurchaseOrder(orderId, allowed);
  if (me !== undefined && !allowed) {
    return (
      <PermissionDenied
        title={t("stock.page.tabs.orders")}
        icon={<ShoppingCart className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  if (me === undefined || query.isPending) {
    return (
      <PageContainer>
        <LoadingState label={t("stock.orders.loading")} />
      </PageContainer>
    );
  }
  if (query.data === undefined) {
    return (
      <PageContainer>
        {isNotFound(query.error) ? (
          <EmptyState icon={<ShoppingCart className="size-7" aria-hidden />} message={t("stock.orders.notFound")} />
        ) : (
          <ErrorState
            message={t("stock.orders.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void query.refetch()}
          />
        )}
      </PageContainer>
    );
  }
  return <OrderPage order={query.data} />;
}

type OpenForm = PurchaseOrderDecision | "correct" | "receive";

function OrderPage({ order }: { order: PurchaseOrderDetail }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const recordNumber = useRecordNumber();
  const navigate = useNavigate();
  const me = useMeContext();
  const tab = useSearch({ from: "/app/stock/orders/$orderId", select: (search) => search.tab }) ?? "overview";
  const asked = useSearch({ from: "/app/stock/orders/$orderId", select: (search) => search.open });
  const [open, setOpen] = useState<OpenForm | undefined>(
    asked === "receive" && canReceiveOrder(me, order) ? "receive" : undefined,
  );
  const nameOf = useActorName();
  const status = useOrderStatusBlock(order, setOpen);
  const [current] = order.revisions;
  const place = { store: order.store.name, branch: order.branch.name };
  const itemsText = t("stock.orders.facts.items", {
    quantity: order.lines[0]?.quantity ?? 0,
    item: order.lines[0]?.item.name ?? "",
    more: order.lines.length - 1,
  });

  return (
    <PageContainer className="pb-28 md:pb-6">
      <RecordHeader
        name={recordNumber("purchase_order", order.orderNumber)}
        title={order.supplier.name}
        status={<PurchaseOrderStatusBadge order={order} />}
        facts={[
          itemsText,
          formatMoney(order.totalMinor, { currency: order.currency }),
          t("stock.orders.facts.to", place),
          t("stock.orders.facts.requestedBy", {
            name: nameOf(order.requester),
            date: formatDate(order.createdAt, undefined, "short"),
          }),
          recordNumber("purchase_order", order.orderNumber),
        ]}
        actions={
          <>
            <PrintButton
              build={async (context) => (await purchaseOrderPapers()).purchaseOrderPaper(order, context)}
            />
            {canCancelOrder(me, order) && (
              <Button variant="outline" onClick={() => setOpen("cancel")}>
                {label("cancel-purchase-order")}
              </Button>
            )}
          </>
        }
      >
        <OtherBranchNotice branchId={order.branch.id} />
      </RecordHeader>

      <div className="mt-4">
        <StatusBlock {...status} />
      </div>

      <RecordBody
        overview={tab === "overview"}
        tabs={
          <RecordTabs
            label={t("record.tabs.label")}
            overview={{ key: "overview", label: t("stock.orders.tabs.lines"), marker: <TabCount n={order.lines.length} /> }}
            work={[
              {
                key: "deliveries",
                label: t("stock.orders.tabs.receipts"),
                marker: order.deliveries.length > 0 ? <TabCount n={order.deliveries.length} /> : undefined,
              },
            ]}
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
          order.deliveries.length === 0 && current?.decisionNote == null ? undefined : (
            <ContextBox title={t("stock.orders.facts.order")}>
              {order.deliveries.length > 0 && (
                <>
                  <ContextRow
                    label={t("stock.orders.facts.total")}
                    value={formatMoney(order.totalMinor, { currency: order.currency })}
                    strong
                  />
                  <ContextRow
                    label={t("stock.orders.facts.received")}
                    value={formatMoney(
                      order.deliveries.reduce((sum, delivery) => sum + delivery.valueMinor, 0),
                      { currency: order.currency },
                    )}
                  />
                </>
              )}
              {current?.decisionNote != null && (
                <ContextRow label={t("stock.orders.facts.note")} value={current.decisionNote} />
              )}
            </ContextBox>
          )
        }
      >
        {tab === "overview" && <OrderLines order={order} />}
        {tab === "deliveries" && <PurchaseDeliveries order={order} />}
        {tab === "history" && <PurchaseOrderHistory order={order} />}
      </RecordBody>

      {open === "correct" && <PurchaseOrderForm order={order} onDismiss={() => setOpen(undefined)} />}
      {open === "receive" && (
        <PurchaseReceiptForm
          order={order}
          onDismiss={() => {
            setOpen(undefined);
            // A reload or a shared link then shows the order, not a second delivery.
            if (asked !== undefined) {
              void navigate({ to: ".", replace: true, search: (prev) => ({ ...prev, open: undefined }) });
            }
          }}
        />
      )}
      {open !== undefined && open !== "correct" && open !== "receive" && (
        <PurchaseOrderDecisionForm
          key={open}
          order={order}
          decision={open}
          onDismiss={() => setOpen(undefined)}
        />
      )}
    </PageContainer>
  );
}

function useActorName() {
  const { t } = useTranslation();
  return (actor: HistoryActor | null | undefined) => actor?.displayName ?? t("history.actor.unknown");
}

/** What the order waits for and who acts, with the decision beside it. */
function useOrderStatusBlock(order: PurchaseOrderDetail, onOpen: (form: OpenForm) => void): StatusBlockProps {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const nameOf = useActorName();
  const [current] = order.revisions;
  const waiting = order.status === "WAITING_APPROVAL";
  const receiving = order.status === "APPROVED" && order.delivery !== "COMPLETE" && !canReceiveOrder(me, order);
  const who = useWhoActs(
    waiting
      ? {
          after: "submit-purchase-order",
          branchCode: order.branch.code,
          amountMinor: order.totalMinor,
          makerId: order.submittedBy.principalId ?? undefined,
        }
      : receiving
        ? { after: "approve-purchase-order", branchCode: order.branch.code }
        : undefined,
  );
  const withWho = (sentence: string) => (who === undefined ? sentence : `${sentence} ${who}`);

  if (order.status === "CANCELLED") {
    return {
      tone: "neutral",
      icon: Ban,
      lead: t("stock.orders.block.cancelled", { name: nameOf(order.cancellation?.by) }),
      follow: t("stock.orders.block.reason", { reason: order.cancellation?.reason ?? "" }),
    };
  }
  if (order.status === "REJECTED") {
    return {
      tone: "critical",
      icon: X,
      lead: t("stock.orders.block.rejected", { name: nameOf(current?.decidedBy) }),
      follow: t("stock.orders.block.reason", { reason: current?.rejectedReason ?? "" }),
      ...(canOrder(me?.role)
        ? { action: <Button onClick={() => onOpen("correct")}>{t("stock.orders.block.correct")}</Button> }
        : {}),
    };
  }
  if (order.status === "APPROVED") {
    const receive = canReceiveOrder(me, order)
      ? { action: <Button onClick={() => onOpen("receive")}>{label("receive-purchase-order")}</Button> }
      : {};
    if (order.delivery === "COMPLETE") {
      return {
        tone: "success",
        icon: PackageCheck,
        lead: t("stock.orders.block.complete"),
        follow: t("stock.orders.block.completeFollow", { date: formatDate(order.deliveries[0]?.economicDate) }),
      };
    }
    if (order.delivery === "PARTIAL") {
      return {
        tone: "waiting",
        icon: PackageCheck,
        lead: t("stock.orders.block.partial"),
        follow: withWho(
          t("stock.orders.block.expectedFollow", {
            items: linesText(t, order.lines, expectedOf),
            supplier: order.supplier.name,
          }),
        ),
        ...receive,
      };
    }
    return {
      tone: "neutral",
      icon: Check,
      lead: t("stock.orders.block.ordered"),
      follow: withWho(
        t(
          current?.decisionKind === "SELF_APPROVED"
            ? "stock.orders.block.selfApprovedFollow"
            : "stock.orders.block.orderedFollow",
          { name: nameOf(current?.decidedBy) },
        ),
      ),
      ...receive,
    };
  }
  if (canDecideOrder(me, order)) {
    return {
      tone: "waiting",
      icon: Clock,
      lead: t("stock.orders.block.waitingYou"),
      follow: t("stock.orders.block.waitingYouFollow", {
        name: nameOf(order.submittedBy),
        total: formatMoney(order.totalMinor, { currency: order.currency }),
      }),
      action: (
        <>
          <Button variant="outline" onClick={() => onOpen("reject")}>
            {label("reject-purchase-order", "short")}
          </Button>
          <Button onClick={() => onOpen("approve")}>{label("approve-purchase-order", "short")}</Button>
        </>
      ),
    };
  }
  if (canSelfApproveOrder(me, order)) {
    return {
      tone: "waiting",
      icon: Clock,
      lead: t("stock.orders.block.waiting"),
      follow: who === undefined ? t("stock.orders.block.selfFollow") : `${who} ${t("stock.orders.block.selfMay")}`,
      action: (
        <Button variant="outline" onClick={() => onOpen("self-approve")}>
          {label("self-approve-purchase-order", "short")}
        </Button>
      ),
    };
  }
  return {
    tone: "waiting",
    icon: Clock,
    lead: t("stock.orders.block.waiting"),
    follow: who ?? t("stock.orders.block.waitingFollow"),
  };
}

function OrderLines({ order }: { order: PurchaseOrderDetail }) {
  const { t } = useTranslation();
  const columns = useMemo<DataTableColumn<PurchaseOrderLineView>[]>(() => {
    const column = (id: string, meta: DataTableColumn<PurchaseOrderLineView>["meta"]) => {
      const header = t(`stock.orders.lines.${id}`);
      return { id, header, meta: { ...meta, label: header } };
    };
    const quantity = (line: PurchaseOrderLineView) =>
      t("stock.count.quantityUnit", { quantity: line.quantity, unit: unitWord(t, line.item.unit, line.quantity) });
    const received = (line: PurchaseOrderLineView) =>
      t("stock.orders.lines.receivedOf", { received: line.receivedQuantity, ordered: line.quantity });
    const money = (amount: number) => formatMoney(amount, { currency: order.currency });
    return [
      {
        ...column("item", { phone: "title", exportValue: (line) => line.item.name }),
        cell: ({ row }) => <span className="block min-w-40 font-medium whitespace-normal">{row.original.item.name}</span>,
      },
      {
        ...column("quantity", {
          phone: "meta",
          align: "right",
          phoneText: quantity,
          exportValue: [
            { label: t("stock.orders.lines.quantity"), value: (line) => line.quantity },
            { label: t("stock.parts.columns.unit"), value: (line) => t(`stock.units.${line.item.unit}`) },
          ],
        }),
        cell: ({ row }) => <span className="tabular-nums">{quantity(row.original)}</span>,
      },
      {
        ...column("unitPrice", {
          phone: "meta",
          align: "right",
          phoneText: (line) => money(line.unitPriceMinor),
          exportValue: (line) => line.unitPriceMinor,
        }),
        cell: ({ row }) => <span className="tabular-nums">{money(row.original.unitPriceMinor)}</span>,
      },
      {
        ...column("received", { phone: "meta", align: "right", phoneText: received, exportValue: (line) => line.receivedQuantity }),
        cell: ({ row }) => <span className="tabular-nums">{received(row.original)}</span>,
      },
      {
        ...column("total", { phone: "status", align: "right", exportValue: (line) => line.totalMinor }),
        cell: ({ row }) => <span className="font-medium tabular-nums">{money(row.original.totalMinor)}</span>,
      },
    ];
  }, [t, order.currency]);
  return (
    <DataTable
      columns={columns}
      data={order.lines}
      getRowId={(line) => line.lineKey}
      primaryColumn={{ columnId: "item" }}
      exportAs={{ fileName: t("dataTable.fileNames.purchaseLines") }}
    />
  );
}
