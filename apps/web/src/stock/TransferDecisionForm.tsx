import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import type {
  ApproveTransferOrderPayload,
  CancelTransferOrderPayload,
  RejectTransferOrderPayload,
  TransferOrderListItem,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { NoteField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { TransferFacts } from "./TransferFacts.js";
import { stockQueryKey } from "./useInventoryItems.js";

export type TransferDecision = "approve" | "reject" | "cancel";

type DecisionPayload = ApproveTransferOrderPayload | RejectTransferOrderPayload | CancelTransferOrderPayload;

const SUCCESS = {
  approve: "transferApproved",
  reject: "transferRejected",
  cancel: "transferCancelled",
} as const satisfies Record<TransferDecision, string>;

const words = z.string().trim().max(500);
const reasonValues = z.object({ text: words.min(1) });
const noteValues = z.object({ text: words.optional() });
type DecisionValues = { text?: string | undefined };

export interface TransferDecisionFormProps {
  transfer: TransferOrderListItem;
  /** The host keys the form by decision, so each opens with a fresh intent. */
  decision: TransferDecision;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/** Approve, reject or cancel one transfer before anything leaves the store. */
export function TransferDecisionForm({ transfer, decision, client = commandClient, onDismiss }: TransferDecisionFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const command = `${decision}-transfer-order` as const;
  const [intent] = useState(() => createCommandIntent<DecisionPayload>(client, command, 1));
  const needsReason = decision !== "approve";
  const refresh = () => queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });

  async function send({ text = "" }: DecisionValues): Promise<CommandFormSent> {
    const transferId = transfer.id;
    const payload = needsReason ? { transferId, reason: text } : text === "" ? { transferId } : { transferId, note: text };
    const result = await intent.submit(payload, { expectedVersion: transfer.rowVersion });
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm<DecisionValues, DecisionValues>(needsReason ? reasonValues : noteValues, command, 1, {
    defaults: () => ({}),
    success: { namespace: "stock", message: SUCCESS[decision] },
    send,
    onDismiss,
    client,
  });

  const description = {
    approve: t("stock.transfers.decision.approve", { branch: transfer.source.branch.name }),
    reject: t("stock.transfers.decision.reject", {
      name: transfer.requester.displayName ?? t("history.actor.unknown"),
    }),
    cancel: t("stock.transfers.decision.cancelling"),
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
      pinned={<TransferFacts transfer={transfer} />}
    >
      {decision === "approve" && <NoteField name="text" label={t("stock.transfers.decision.note")} maxLength={500} />}
      {needsReason && (
        <NoteField
          name="text"
          label={t(
            decision === "reject" ? "stock.transfers.decision.rejectReason" : "stock.transfers.decision.cancelReason",
          )}
          maxLength={500}
        />
      )}
    </FormLayout>
  );
}
