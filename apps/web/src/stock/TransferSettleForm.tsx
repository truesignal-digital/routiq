import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  stockQuantity,
  TRANSFER_SETTLEMENT_OUTCOMES,
  type SettleTransferDiscrepancyPayload,
  type TransferOrderDetail,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, NoteField, QuantityField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { today } from "./transfer-count.js";
import { TransferFacts } from "./TransferFacts.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { unitWord } from "./unit-word.js";

const settleValues = z.object({
  lineKey: z.uuid(),
  outcome: z.enum(TRANSFER_SETTLEMENT_OUTCOMES),
  quantity: stockQuantity,
  reason: z.string().trim().min(1).max(500),
  economicDate: z.iso.date(),
});
type SettleInput = z.input<typeof settleValues>;
type SettleValues = z.output<typeof settleValues>;

export interface TransferSettleFormProps {
  transfer: TransferOrderDetail;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/** What became of units of one line that left the store and never arrived. */
export function TransferSettleForm({ transfer, client = commandClient, onDismiss }: TransferSettleFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [ids] = useState(() => ({
    settlementId: crypto.randomUUID(),
    movementId: crypto.randomUUID(),
    entryId: crypto.randomUUID(),
  }));
  const [intent] = useState(() =>
    createCommandIntent<SettleTransferDiscrepancyPayload>(client, "settle-transfer-discrepancy", 1),
  );
  const [missing] = useState(() => transfer.lines.filter((line) => line.inTransitQuantity > 0));
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
  };

  async function send(values: SettleValues): Promise<CommandFormSent> {
    const result = await intent.submit(
      { transferId: transfer.id, ...ids, ...values },
      { expectedVersion: transfer.rowVersion },
    );
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm<SettleInput, SettleValues>(settleValues, "settle-transfer-discrepancy", 1, {
    defaults: () => {
      const [first] = missing;
      return {
        economicDate: today(),
        ...(first === undefined ? {} : { lineKey: first.lineKey, quantity: first.inTransitQuantity }),
      };
    },
    success: { namespace: "stock", message: "transferSettled" },
    send,
    onDismiss,
    client,
  });

  const { setValue } = state.form;
  const lineKey = state.form.watch("lineKey");
  const line = missing.find((candidate) => candidate.lineKey === lineKey);
  const filledFor = useRef(lineKey);
  useEffect(() => {
    if (line === undefined || filledFor.current === line.lineKey) return;
    filledFor.current = line.lineKey;
    setValue("quantity", line.inTransitQuantity);
  }, [line, setValue]);

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      title={label("settle-transfer-discrepancy")}
      description={t("stock.transfers.settle.description", { branch: transfer.source.branch.name })}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
      pinned={<TransferFacts transfer={transfer} />}
    >
      {missing.length > 1 && (
        <ChoiceField
          name="lineKey"
          label={t("stock.transfers.settle.item")}
          stacked
          options={missing.map((candidate) => ({ value: candidate.lineKey, label: candidate.item.name }))}
        />
      )}
      <ChoiceField
        name="outcome"
        label={t("stock.transfers.settle.outcome")}
        stacked
        options={TRANSFER_SETTLEMENT_OUTCOMES.map((outcome) => ({
          value: outcome,
          label: t(`stock.transfers.outcomes.${outcome}`),
        }))}
      />
      <QuantityField
        name="quantity"
        label={t("stock.transfers.form.quantity")}
        unit={line === undefined ? "" : unitWord(t, line.item.unit, state.form.watch("quantity"))}
        help={line === undefined ? undefined : t("stock.transfers.count.inTransit", { quantity: line.inTransitQuantity })}
      />
      <NoteField name="reason" label={t("stock.transfers.settle.reason")} maxLength={500} />
      <DateField name="economicDate" label={t("stock.transfers.settle.date")} />
    </FormLayout>
  );
}
