import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { CANCELLATION_REASON_CODES, type ReversePaymentPayload, type SettlementPayment } from "@routiq/contracts";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent, type CommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, NoteField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatMoney } from "@/lib/format.js";
import { usePaymentRefresh } from "./useOwed.js";

const cancelValues = z
  .object({
    reasonCode: z.enum(CANCELLATION_REASON_CODES),
    reasonText: z.string().trim().min(1).max(500).optional(),
  })
  .refine((values) => values.reasonCode !== "OTHER" || values.reasonText !== undefined, {
    path: ["reasonText"],
    params: { message: "form.errors.required" },
  });
type CancelValues = z.infer<typeof cancelValues>;

/** Cancel one payment: it stays on the record, and what it settled is owed again. */
export function CancelPaymentForm({
  payment,
  currency,
  client = commandClient,
  onDismiss,
}: {
  payment: Pick<SettlementPayment, "id" | "amountMinor">;
  currency: string;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = usePaymentRefresh();
  // Minted once per opening: a retry replays the same cancellation.
  const [reversalPaymentId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<ReversePaymentPayload> | undefined>(undefined);

  function send({ reasonCode, reasonText }: CancelValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<ReversePaymentPayload>(client, "reverse-payment", 1);
    return intent.current.submit({
      reversalPaymentId,
      originalPaymentId: payment.id,
      reasonCode,
      // Words typed before another reason was picked are not part of it.
      ...(reasonCode === "OTHER" ? { reasonText } : {}),
    });
  }

  const state = useCommandForm<CancelValues, CancelValues>(cancelValues, "reverse-payment", 1, {
    defaults: () => ({}),
    success: { namespace: "finance", message: "paymentCancelled" },
    send,
    onDone: () => void refresh(),
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      tone="destructive"
      form={state}
      title={label("reverse-payment")}
      description={t("finance.payments.cancelDescription", {
        amount: formatMoney(Math.abs(payment.amountMinor), { currency }),
      })}
      alsoRequired={["reasonText"]}
    >
      <ChoiceField
        name="reasonCode"
        stacked
        label={t("finance.payments.cancelReason")}
        options={CANCELLATION_REASON_CODES.map((code) => ({ value: code, label: t(`reasonCodes.${code}`) }))}
      />
      {state.form.watch("reasonCode") === "OTHER" && (
        <NoteField
          name="reasonText"
          label={t("finance.entries.reversal.otherLabel")}
          placeholder={t("finance.entries.reversal.otherPlaceholder")}
          maxLength={500}
        />
      )}
    </FormLayout>
  );
}
