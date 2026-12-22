import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DispatchTransferPayload, TransferOrderDetail } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/form/date-fields.js";
import { QuantityField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { movedLines, today, transferCountValues, type TransferCountValues } from "./transfer-count.js";
import { TransferFacts } from "./TransferFacts.js";
import { stockQueryKey } from "./useInventoryItems.js";

export interface TransferDispatchFormProps {
  transfer: TransferOrderDetail;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/** What the sending store loaded: the approved quantities, unless somebody counts otherwise. */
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
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm<TransferCountValues, TransferCountValues>(transferCountValues, "dispatch-transfer", 1, {
    defaults: () => ({
      economicDate: today(),
      lines: transfer.lines.map(({ lineKey, requestedQuantity }) => ({
        lineKey,
        movementId: crypto.randomUUID(),
        quantity: requestedQuantity,
      })),
    }),
    success: { namespace: "stock", message: "transferDispatched" },
    send,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="line-items"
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
          unit={t(`stock.units.${line.item.unit}`)}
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
      <DateField name="economicDate" label={t("stock.transfers.count.dispatchDate")} />
    </FormLayout>
  );
}
