import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  PAYMENT_METHODS,
  type OwedDetailResponse,
  type RecordPaymentInput,
  type SettlementState,
} from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useWorkspaceToday } from "@/auth/workspace-day.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent, type CommandIntent } from "@/commands/intent.js";
import { ErrorState, LoadingState } from "@/components/page";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, FileField, MoneyField, NoteField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormOptional, FormPair } from "@/components/form/form-layout.js";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatMoney } from "@/lib/format.js";
import { paymentMethodsFor } from "./permissions.js";
import { useOwedDetail, usePaymentRefresh } from "./useOwed.js";
import { owedSentence, PAYMENT_INTENT, partyName } from "./words.js";

type Owed = NonNullable<SettlementState["owed"]>;

/** What the dialog needs of what is owed: a list row, or one answer read on its own. */
export type PayableSettlement = Pick<SettlementState, "settlementId" | "party" | "currency"> & { owed: Owed };

function paymentValues(owedMinor: number, today: string, owedText: string) {
  return z.object({
    // Never more than what is left: money cannot run ahead of the record.
    amountMinor: z
      .number()
      .int()
      .positive()
      .refine((amount) => amount <= owedMinor, {
        params: { message: "finance.payments.overOwed", amount: owedText },
      }),
    method: z.enum(PAYMENT_METHODS),
    paidOn: z.iso.date().refine((day) => day <= today, { params: { message: "finance.payments.notYet" } }),
    receipt: z.array(z.uuid()),
    reference: z.string().trim().min(1).max(160).optional(),
    note: z.string().trim().min(1).max(500).optional(),
  });
}
type PaymentValues = z.infer<ReturnType<typeof paymentValues>>;

export function toRecordPayment(
  paymentId: string,
  settlement: PayableSettlement,
  values: PaymentValues,
): RecordPaymentInput {
  return {
    paymentId,
    settlementId: settlement.settlementId,
    direction: settlement.owed.kind === "TAKE_BACK" ? "IN" : "OUT",
    amountMinor: values.amountMinor,
    currency: "XAF",
    method: values.method,
    paidOn: values.paidOn,
    ...(values.reference === undefined ? {} : { reference: values.reference.trim() }),
    ...(values.note === undefined ? {} : { note: values.note.trim() }),
  };
}

/**
 * One payment against what is owed (ADR-0019): the amount is what is left, the
 * method cash between people, the day today. Less may be paid; the rest stays
 * on the list.
 */
export function PaymentForm({
  settlement,
  about,
  client = commandClient,
  onDone,
  onDismiss,
}: {
  settlement: PayableSettlement;
  /** The vehicle and the repair the money is for. */
  about?: string | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const me = useMeContext();
  const today = useWorkspaceToday();
  const refresh = usePaymentRefresh();
  const { owed, currency, party } = settlement;
  const owedText = formatMoney(owed.amountMinor, { currency });
  // Minted once per opening: a retry replays the same payment.
  const [paymentId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<RecordPaymentInput> | undefined>(undefined);
  const schema = useMemo(() => paymentValues(owed.amountMinor, today, owedText), [owed.amountMinor, today, owedText]);

  async function send(values: PaymentValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<RecordPaymentInput>(client, "record-payment", 1);
    const result = await intent.current.submit(
      toRecordPayment(paymentId, settlement, values),
      values.receipt.length > 0 ? { sourceArtifactIds: values.receipt } : {},
    );
    // Somebody else paid meanwhile: what is left on screen is no longer true.
    if (!result.ok && result.code === "PAYMENT_OVER_OWED") await refresh();
    return result;
  }

  const state = useCommandForm(schema, "record-payment", 1, {
    defaults: () => ({
      amountMinor: owed.amountMinor,
      paidOn: today,
      receipt: [],
      ...(owed.kind === "PAY" ? {} : { method: "CASH" as const }),
    }),
    success: (_outcome, values) => {
      const left = owed.amountMinor - values.amountMinor;
      return {
        namespace: "finance",
        message: `paid.${owed.kind}`,
        values: {
          amount: formatMoney(values.amountMinor, { currency }),
          named: partyName(party) === undefined ? "no" : "yes",
          name: partyName(party) ?? "",
          rest: left > 0 ? "yes" : "no",
          left: formatMoney(left, { currency }),
        },
      };
    },
    send,
    onDone: () => {
      void refresh();
      onDone?.();
    },
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      title={owedSentence(t, owed.kind, party, owedText)}
      description={about}
      command={PAYMENT_INTENT[owed.kind]}
    >
      <FormPair pair="amount-date">
        <MoneyField name="amountMinor" label={t("finance.payments.amount")} main />
        <DateField name="paidOn" label={t("finance.payments.paidOn")} max={today} />
      </FormPair>
      <ChoiceField
        name="method"
        label={t("finance.payments.method")}
        options={paymentMethodsFor(me?.role).map((method) => ({
          value: method,
          label: t(`finance.record.paymentMethods.${method.toLowerCase()}`),
        }))}
      />
      <FormOptional>
        <FileField name="receipt" label={t("finance.payments.receipt")} camera />
        <TextField name="reference" label={t("finance.payments.reference")} maxLength={160} />
        <NoteField name="note" label={t("finance.payments.note")} maxLength={500} />
      </FormOptional>
    </FormLayout>
  );
}

/** "TRK-01 · Brake pads", what the money is for. */
export function aboutText({ asset, workOrder }: {
  asset: { assetCode: string } | null;
  workOrder: { description: string } | null;
}): string {
  return [asset?.assetCode, workOrder?.description].filter(Boolean).join(" · ");
}

/**
 * The payment opened from a link, such as a To do row: it reads the answer
 * first, and says so when there is nothing left or somebody else confirms.
 */
export function PaymentDialog({
  settlementId,
  client,
  onDismiss,
}: {
  settlementId: string;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const detail = useOwedDetail(settlementId);
  const data = detail.data;
  if (data !== undefined && data.owed !== null && data.canPay) {
    return (
      <PaymentForm
        settlement={{ ...data, owed: data.owed }}
        about={aboutText(data)}
        client={client}
        onDismiss={onDismiss}
      />
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {data === undefined
              ? t("finance.payments.title")
              : data.owed === null
                ? t("finance.owed.state.SETTLED")
                : owedSentence(t, data.owed.kind, data.party, formatMoney(data.owed.amountMinor, { currency: data.currency }))}
          </DialogTitle>
          {data !== undefined && (
            <DialogDescription>
              {data.owed === null
                ? aboutText(data)
                : t(data.isYou ? "finance.payments.notYourself" : "finance.payments.notYours")}
            </DialogDescription>
          )}
        </DialogHeader>
        {detail.isPending && <LoadingState label={t("finance.owed.loading")} rows={2} />}
        {detail.isError && (
          <ErrorState
            message={t("finance.owed.loadFailed")}
            retryLabel={t("finance.entries.retry")}
            onRetry={() => void detail.refetch()}
          />
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDismiss}>
            {t("commandForm.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
