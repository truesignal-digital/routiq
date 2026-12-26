import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import type {
  ApprovePurchaseOrderPayload,
  CancelPurchaseOrderPayload,
  PurchaseOrderDetail,
  RejectPurchaseOrderPayload,
  SelfApprovePurchaseOrderPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { NoteField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatMoney } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { stockQueryKey } from "../stock/useInventoryItems.js";

export type PurchaseOrderDecision = "approve" | "self-approve" | "reject" | "cancel";

type DecisionPayload =
  | ApprovePurchaseOrderPayload
  | RejectPurchaseOrderPayload
  | SelfApprovePurchaseOrderPayload
  | CancelPurchaseOrderPayload;

const SUCCESS = {
  approve: "orderApproved",
  "self-approve": "orderApproved",
  reject: "orderRejected",
  cancel: "orderCancelled",
} as const satisfies Record<PurchaseOrderDecision, string>;

const words = z.string().trim().max(500);
/** Rejecting and cancelling need a reason; an approval may carry a note. */
const reasonValues = z.object({ text: words.min(1) });
const noteValues = z.object({ text: words.optional() });
type DecisionValues = { text?: string | undefined };

export interface PurchaseOrderDecisionFormProps {
  order: PurchaseOrderDetail;
  /** The host keys the form by order and decision, so each opens with a fresh intent. */
  decision: PurchaseOrderDecision;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/**
 * Approve, reject or cancel one purchase order, or a Director's approval of
 * their own. It names the items, the supplier, the total and the store, so
 * nobody decides a number.
 */
export function PurchaseOrderDecisionForm({
  order,
  decision,
  client = commandClient,
  onDismiss,
}: PurchaseOrderDecisionFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const recordNumber = useRecordNumber();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const command = `${decision}-purchase-order` as const;
  const [intent] = useState(() => createCommandIntent<DecisionPayload>(client, command, 1));
  const needsReason = decision === "reject" || decision === "cancel";
  const refresh = () => queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });

  function payload(text: string): DecisionPayload {
    const version = { orderId: order.id, revisionId: order.revisionId };
    if (decision === "cancel") return { orderId: order.id, reason: text };
    if (decision === "reject") return { ...version, reason: text };
    if (decision === "approve" && text !== "") return { ...version, note: text };
    return version;
  }

  async function send(values: DecisionValues): Promise<CommandFormSent> {
    const result = await intent.submit(payload(values.text ?? ""), { expectedVersion: order.rowVersion });
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm<DecisionValues, DecisionValues>(needsReason ? reasonValues : noteValues, command, 1, {
    defaults: () => ({}),
    success: { namespace: "stock", message: SUCCESS[decision] },
    send,
    next: () =>
      decision === "approve" || decision === "self-approve"
        ? { after: "approve-purchase-order", branchCode: order.branch.code }
        : undefined,
    onDismiss,
    client,
  });

  const description = {
    approve: t("stock.orders.decision.approve", { store: order.store.name }),
    "self-approve": t("stock.orders.decision.self"),
    reject: t("stock.orders.decision.reject", { name: order.submittedBy.displayName ?? t("history.actor.unknown") }),
    cancel: t("stock.orders.decision.cancelling"),
  }[decision];

  return (
    <FormLayout
      kind="decision"
      form={state}
      title={label(command)}
      description={description}
      tone={needsReason ? "destructive" : "default"}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
      pinned={
        <dl data-slot="order-decision-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t("stock.orders.tabs.lines")}</dt>
          <dd>
            {t("stock.orders.facts.items", {
              quantity: order.lines[0]?.quantity ?? 0,
              item: order.lines[0]?.item.name ?? "",
              more: order.lines.length - 1,
            })}
          </dd>
          <dt className="text-muted-foreground">{t("stock.orders.columns.supplier")}</dt>
          <dd>{order.supplier.name}</dd>
          <dt className="text-muted-foreground">{t("stock.orders.columns.total")}</dt>
          <dd className="font-medium tabular-nums">{formatMoney(order.totalMinor, { currency: order.currency })}</dd>
          <dt className="text-muted-foreground">{t("stock.orders.columns.store")}</dt>
          <dd>{t("stock.orders.storeLine", { store: order.store.name, branch: order.branch.name })}</dd>
          <dt className="text-muted-foreground">{t("stock.orders.columns.number")}</dt>
          <dd className="tabular-nums">{recordNumber("purchase_order", order.orderNumber)}</dd>
        </dl>
      }
    >
      {decision === "approve" && <NoteField name="text" label={t("stock.orders.decision.note")} maxLength={500} />}
      {needsReason && (
        <NoteField
          name="text"
          label={t(decision === "reject" ? "stock.orders.decision.rejectReason" : "stock.orders.decision.cancelReason")}
          maxLength={500}
        />
      )}
    </FormLayout>
  );
}
