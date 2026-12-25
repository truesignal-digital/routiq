import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ConfirmTransferArrivalPayload, TransferOrderDetail } from "@routiq/contracts";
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
import { unitWord } from "./unit-word.js";
import { stockQueryKey } from "./useInventoryItems.js";

const arrivalValues = transferCountValues();

export interface TransferArrivalFormProps {
  transfer: TransferOrderDetail;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/** What the receiving store counted. Units missing stay in transit for a later arrival. */
export function TransferArrivalForm({ transfer, client = commandClient, onDismiss }: TransferArrivalFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [ids] = useState(() => ({
    confirmationId: crypto.randomUUID(),
    sourceEntryId: crypto.randomUUID(),
    destinationEntryId: crypto.randomUUID(),
  }));
  const [intent] = useState(() =>
    createCommandIntent<ConfirmTransferArrivalPayload>(client, "confirm-transfer-arrival", 1),
  );
  // Fixed at opening: a refetch must not shift the rows under the typed counts.
  const [expected] = useState(() => transfer.lines.filter((line) => line.inTransitQuantity > 0));
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
  };

  async function send({ economicDate, lines }: TransferCountValues): Promise<CommandFormSent> {
    const result = await intent.submit(
      { transferId: transfer.id, ...ids, economicDate, lines: movedLines(lines) },
      { expectedVersion: transfer.rowVersion },
    );
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm<TransferCountValues, TransferCountValues>(
    arrivalValues,
    "confirm-transfer-arrival",
    1,
    {
      defaults: () => ({
        economicDate: today(),
        lines: expected.map(({ lineKey, inTransitQuantity }) => ({
          lineKey,
          movementId: crypto.randomUUID(),
          quantity: inTransitQuantity,
        })),
      }),
      success: (_outcome, { lines }) => {
        const arrived = lines.map(({ quantity }, index) => Math.min(quantity ?? 0, expected[index]?.inTransitQuantity ?? 0));
        const units = arrived.reduce((sum, quantity) => sum + quantity, 0);
        const sent = expected.reduce((sum, { inTransitQuantity }) => sum + inTransitQuantity, 0);
        return {
          namespace: "stock",
          message: "transferArrived",
          values: { branch: transfer.destination.branch.name, units, missing: sent - units },
        };
      },
      send,
      onDismiss,
      client,
    },
  );

  const counted = state.form.watch("lines");

  return (
    <FormLayout
      kind="line-items"
      form={state}
      title={label("confirm-transfer-arrival")}
      description={t("stock.transfers.count.arrival")}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
      pinned={<TransferFacts transfer={transfer} />}
    >
      {expected.map((line, index) => (
        <QuantityField
          key={line.lineKey}
          name={`lines.${index}.quantity`}
          label={line.item.name}
          unit={unitWord(t, line.item.unit, counted[index]?.quantity)}
          help={t("stock.transfers.count.inTransit", { quantity: line.inTransitQuantity })}
        />
      ))}
      <DateField name="economicDate" label={t("stock.transfers.count.arrivalDate")} />
    </FormLayout>
  );
}
