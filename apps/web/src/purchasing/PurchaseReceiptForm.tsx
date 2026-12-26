import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  PURCHASE_REFUSAL_REASONS,
  receivePurchaseOrderPayload,
  stockQuantity,
  type PurchaseOrderDetail,
  type PurchaseOrderLineView,
  type ReceivePurchaseOrderPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, QuantityField, TextField } from "@/components/form/fields.js";
import { FormGroup, FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { unitWord } from "../stock/unit-word.js";
import { stockQueryKey } from "../stock/useInventoryItems.js";

const counted = stockQuantity.or(z.literal(0)).optional();

const purchaseReceiptValues = z
  .object({
    lines: z.array(
      z
        .object({
          lineKey: z.uuid(),
          movementId: z.uuid(),
          accepted: counted,
          refused: counted,
          reason: z.enum(PURCHASE_REFUSAL_REASONS).optional(),
        })
        .refine((line) => !line.refused || line.reason !== undefined, {
          path: ["reason"],
          params: { message: "stock.orders.receive.reasonRequired" },
        }),
    ),
    economicDate: z.iso.date(),
    deliveryNoteNumber: receivePurchaseOrderPayload.shape.deliveryNoteNumber.or(z.literal("")),
  })
  .refine((values) => values.lines.some((line) => line.accepted || line.refused), {
    path: ["lines", 0, "accepted"],
    params: { message: "stock.orders.receive.nothing" },
  });
type PurchaseReceiptValues = z.infer<typeof purchaseReceiptValues>;

/** What a line still waits for. */
export function expectedOf(line: Pick<PurchaseOrderLineView, "quantity" | "receivedQuantity">): number {
  return Math.max(0, line.quantity - line.receivedQuantity);
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface PurchaseReceiptFormProps {
  order: PurchaseOrderDetail;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * One delivery against an approved order (docs/specs/stock-management.md):
 * what went into the store, line by line, prefilled with what the order still
 * expects, and what was left with the supplier and why. It asks for no price:
 * the goods enter at the approved one.
 */
export function PurchaseReceiptForm({ order, client = commandClient, onDone, onDismiss }: PurchaseReceiptFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const recordNumber = useRecordNumber();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [ids] = useState(() => ({ receiptId: crypto.randomUUID(), entryId: crypto.randomUUID() }));
  const [expected] = useState(() => order.lines.filter((line) => expectedOf(line) > 0));
  const [reasons] = useState(() => expected.map((_, index) => `lines.${index}.reason`));
  const intent = useRef<CommandIntent<ReceivePurchaseOrderPayload> | undefined>(undefined);

  async function send({ lines, economicDate, deliveryNoteNumber }: PurchaseReceiptValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<ReceivePurchaseOrderPayload>(client, "receive-purchase-order", 1);
    const result = await intent.current.submit({
      orderId: order.id,
      ...ids,
      economicDate,
      ...(deliveryNoteNumber ? { deliveryNoteNumber } : {}),
      lines: lines.flatMap(({ lineKey, movementId, accepted }) =>
        accepted ? [{ lineKey, movementId, quantity: accepted }] : [],
      ),
      refusals: lines.flatMap(({ lineKey, refused, reason }) =>
        refused && reason !== undefined ? [{ lineKey, quantity: refused, reason }] : [],
      ),
    });
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    return result;
  }

  const state = useCommandForm(purchaseReceiptValues, "receive-purchase-order", 1, {
    defaults: () => ({
      lines: expected.map((line) => ({
        lineKey: line.lineKey,
        movementId: crypto.randomUUID(),
        accepted: expectedOf(line),
      })),
      economicDate: today(),
      deliveryNoteNumber: "",
    }),
    success: (_outcome, values) => ({
      namespace: "stock",
      message: "orderReceived",
      values: {
        expected: expected.reduce(
          (sum, line, index) => sum + Math.max(0, expectedOf(line) - (values.lines[index]?.accepted ?? 0)),
          0,
        ),
      },
    }),
    send,
    onDone,
    onDismiss,
    client,
  });
  const lines = state.form.watch("lines");

  return (
    <FormLayout
      kind="line-items"
      form={state}
      title={label("receive-purchase-order")}
      alsoRequired={reasons}
      description={t("stock.orders.receive.description")}
      pinned={
        <p data-slot="receipt-order" className="text-sm font-medium">
          {t("stock.orders.receive.from", {
            number: recordNumber("purchase_order", order.orderNumber),
            supplier: order.supplier.name,
            store: order.store.name,
            branch: order.branch.name,
          })}
        </p>
      }
    >
      <FormGroup title={t("stock.orders.receive.what")}>
        {expected.map((line, index) => (
          <DeliveredLine key={line.lineKey} line={line} index={index} counts={lines[index]} />
        ))}
      </FormGroup>
      <FormGroup title={t("stock.orders.receive.delivery")}>
        <DateField name="economicDate" label={t("stock.orders.receive.date")} />
        <TextField name="deliveryNoteNumber" label={t("stock.orders.receive.note")} />
      </FormGroup>
    </FormLayout>
  );
}

function DeliveredLine({
  line,
  index,
  counts,
}: {
  line: PurchaseOrderLineView;
  index: number;
  counts: { accepted?: number | undefined; refused?: number | undefined } | undefined;
}) {
  const { t } = useTranslation();
  const unit = (quantity: number | undefined) => unitWord(t, line.item.unit, quantity);
  return (
    <div
      role="group"
      aria-label={line.item.name}
      data-slot="delivered-line"
      className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3"
    >
      <div>
        <p className="text-sm font-medium">{line.item.name}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {t("stock.orders.receive.progress", {
            expected: expectedOf(line),
            ordered: line.quantity,
            unit: unit(expectedOf(line)),
          })}
        </p>
      </div>
      <QuantityField name={`lines.${index}.accepted`} label={t("stock.orders.receive.accepted")} unit={unit(counts?.accepted)} />
      <QuantityField
        name={`lines.${index}.refused`}
        label={t("stock.orders.receive.refused")}
        help={index === 0 ? t("stock.orders.receive.refusedHelp") : undefined}
        unit={unit(counts?.refused)}
      />
      {Boolean(counts?.refused) && (
        <ChoiceField
          name={`lines.${index}.reason`}
          label={t("stock.orders.receive.reason")}
          options={PURCHASE_REFUSAL_REASONS.map((reason) => ({ value: reason, label: t(`stock.orders.refusal.${reason}`) }))}
        />
      )}
    </div>
  );
}
