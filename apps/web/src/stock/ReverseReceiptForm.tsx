import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  CANCELLATION_REASON_CODES,
  cancellationReasonCode,
  type ReverseStockReceiptPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatMoney } from "@/lib/format.js";
import { Note } from "@/vehicle/parts.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { stockQueryKey, useInventoryItem } from "./useInventoryItems.js";
import { useStockMovement } from "./useStockMovements.js";

/** The reason from reverse-entry's list (#426); words only for Other. */
const reverseReceiptValues = z
  .object({
    reasonCode: cancellationReasonCode,
    reasonText: z.string().trim().max(500).optional(),
  })
  .refine((values) => values.reasonCode !== "OTHER" || (values.reasonText ?? "").trim() !== "", {
    path: ["reasonText"],
  });
type ReverseReceiptValues = z.infer<typeof reverseReceiptValues>;

export interface ReverseReceiptFormProps {
  /** `opening`: an opening receipt, which has no invoice in Money to cancel. */
  receipt: { id: string; partName: string; quantity: number; valueMinor: number; opening?: boolean | undefined };
  surface?: "dialog" | "panel" | undefined;
  back?: CommandFormBack | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Reverse a receipt (Direction, the Administrateur): the parts leave the store
 * at the receipt's own value and its invoice is cancelled in Money with the
 * same reason. The receipt stays in the history, marked reversed. When the
 * store no longer holds what the receipt brought in, the form says where the
 * balance goes before anything is sent. Opened from the receipt, inside its panel.
 */
export function ReverseReceiptForm({
  receipt,
  surface,
  back,
  client = commandClient,
  onDone,
  onDismiss,
}: ReverseReceiptFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const movement = useStockMovement(receipt.id).data;
  const stores = useInventoryItem(movement?.item.id).data?.onHand;
  const [ids] = useState(() => ({ reversalMovementId: crypto.randomUUID(), reversalEntryId: crypto.randomUUID() }));
  const intent = useRef<CommandIntent<ReverseStockReceiptPayload> | undefined>(undefined);

  async function send(values: ReverseReceiptValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<ReverseStockReceiptPayload>(client, "reverse-stock-receipt", 1);
    const text = values.reasonText?.trim();
    const result = await intent.current.submit({
      receiptMovementId: receipt.id,
      ...ids,
      reasonCode: values.reasonCode,
      ...(values.reasonCode === "OTHER" && text !== undefined && text !== "" ? { reasonText: text } : {}),
    });
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    return result;
  }

  const state = useCommandForm(reverseReceiptValues, "reverse-stock-receipt", 1, {
    defaults: (): Partial<z.input<typeof reverseReceiptValues>> => ({}),
    success: { namespace: "stock", message: "receiptReversed" },
    send,
    onDone,
    onDismiss,
    client,
  });
  const reasonCode = state.form.watch("reasonCode");
  // A store the item's read leaves out holds none of it.
  const balance =
    stores === undefined ? undefined : (stores.find(({ locationId }) => locationId === movement?.location.id)?.quantity ?? 0);

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      back={back}
      tone="destructive"
      title={label("reverse-stock-receipt")}
      description={t(receipt.opening === true ? "stock.reverse.openingDescription" : "stock.reverse.description", {
        quantity: receipt.quantity,
        part: receipt.partName,
        total: formatMoney(receipt.valueMinor),
      })}
    >
      {balance !== undefined && balance < receipt.quantity && (
        <Note tone="warning">
          {t("stock.reverse.belowBalance", { quantity: receipt.quantity, balance, after: balance - receipt.quantity })}
        </Note>
      )}
      <ChoiceField
        name="reasonCode"
        label={t("stock.reverse.reason")}
        options={CANCELLATION_REASON_CODES.map((code) => ({ value: code, label: t(`reasonCodes.${code}`) }))}
      />
      {reasonCode === "OTHER" && (
        <TextField name="reasonText" label={t("stock.reverse.otherReason")} maxLength={500} />
      )}
    </FormLayout>
  );
}
