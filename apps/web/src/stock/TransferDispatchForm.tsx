import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DispatchTransferPayload, TransferOrderDetail, TransferOrderLineView } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/form/date-fields.js";
import { QuantityField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { movedLines, today, transferCountValues, type CountLimit, type TransferCountValues } from "./transfer-count.js";
import { TransferFacts } from "./TransferFacts.js";
import { TransferShortage } from "./TransferShortage.js";
import { unitWord } from "./unit-word.js";
import { stockQueryKey } from "./useInventoryItems.js";

export interface TransferDispatchFormProps {
  transfer: TransferOrderDetail;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/** The most a line can send: what was approved, and never more than the store holds. */
const limitOf = ({ requestedQuantity, sourceOnHand }: TransferOrderLineView): CountLimit =>
  sourceOnHand === null || sourceOnHand >= requestedQuantity
    ? { most: requestedQuantity, message: "stock.transfers.count.overApproved" }
    : { most: Math.max(0, sourceOnHand), message: "stock.transfers.count.overOnHand" };

/** What the sending store loaded: the approved quantities, or what is left of them in the store. */
export function TransferDispatchForm({ transfer, client = commandClient, onDismiss }: TransferDispatchFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [intent] = useState(() => createCommandIntent<DispatchTransferPayload>(client, "dispatch-transfer", 1));
  const refresh = () => queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });

  async function send({ economicDate, lines }: TransferCountValues): Promise<CommandFormSent> {
    const result = await intent.submit(
      { transferId: transfer.id, economicDate, lines: movedLines(lines) },
      { expectedVersion: transfer.rowVersion },
    );
    // Refused for stock that has gone since: the lines say what is left now.
    if (result.ok || result.code === "TRANSFER_DISPATCH_OVER_LIMIT") await refresh();
    return result;
  }

  const dispatchValues = useMemo(() => {
    const limits = new Map(transfer.lines.map((line) => [line.lineKey, limitOf(line)]));
    return transferCountValues((lineKey) => limits.get(lineKey));
  }, [transfer.lines]);

  const state = useCommandForm<TransferCountValues, TransferCountValues>(dispatchValues, "dispatch-transfer", 1, {
    defaults: () => ({
      economicDate: today(),
      lines: transfer.lines.map((line) => ({
        lineKey: line.lineKey,
        movementId: crypto.randomUUID(),
        quantity: limitOf(line).most,
      })),
    }),
    success: (_outcome, { lines }) => ({
      namespace: "stock",
      message: "transferDispatched",
      values: { branch: transfer.destination.branch.name, units: lines.reduce((sum, { quantity }) => sum + (quantity ?? 0), 0) },
    }),
    send,
    next: () => ({ after: "dispatch-transfer", branchCode: transfer.destination.branch.code }),
    onDismiss,
    client,
  });

  const counted = state.form.watch("lines");
  const staying = transfer.lines.flatMap((line, index) => {
    const sent = counted[index]?.quantity ?? 0;
    return sent < line.requestedQuantity ? [{ line, sent }] : [];
  });

  const nothingLeft = transfer.lines.every((line) => limitOf(line).most === 0);

  return (
    <FormLayout
      kind="line-items"
      ready={!nothingLeft}
      form={state}
      title={label("dispatch-transfer")}
      description={t("stock.transfers.count.dispatch", { branch: transfer.destination.branch.name })}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
      pinned={<TransferFacts transfer={transfer} />}
    >
      {transfer.lines.map((line, index) => (
        <QuantityField
          key={line.lineKey}
          name={`lines.${index}.quantity`}
          label={line.item.name}
          unit={unitWord(t, line.item.unit, counted[index]?.quantity)}
          help={
            line.sourceOnHand === null
              ? t("stock.transfers.count.approved", { quantity: line.requestedQuantity })
              : t("stock.transfers.count.approvedOnHand", {
                  quantity: line.requestedQuantity,
                  onHand: line.sourceOnHand,
                })
          }
        />
      ))}
      {staying.length > 0 && (
        <TransferShortage
          title={t(nothingLeft ? "stock.transfers.count.none" : "stock.transfers.count.staying")}
          follow={t(nothingLeft ? "stock.transfers.count.noneFollow" : "stock.transfers.count.stayingFollow")}
        >
          {staying.map(({ line, sent }) => (
            <li key={line.lineKey}>
              {t("stock.transfers.count.stayingLine", {
                item: line.item.name,
                sent,
                count: line.requestedQuantity - sent,
                requested: line.requestedQuantity,
              })}
            </li>
          ))}
        </TransferShortage>
      )}
      <DateField name="economicDate" label={t("stock.transfers.count.dispatchDate")} />
    </FormLayout>
  );
}
