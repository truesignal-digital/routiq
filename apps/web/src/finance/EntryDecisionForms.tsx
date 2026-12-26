import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import {
  CANCELLATION_REASON_CODES,
  type approveEntryPayload,
  type CancellationReasonCode,
  type FinancialEntryListItem,
  type rejectEntryPayload,
  type ReverseEntryPayload,
} from "@routiq/contracts";
import {
  CommandForm,
  ReasonField,
  useCommandSubmission,
  type CommandFormBack,
  type CommandSurface,
} from "@/components/command-form.js";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useCommandLabel } from "../commands/labels.js";
import { RecordText } from "@/components/record-number.js";
import { formatMoney, formatMonth, localizedLabel } from "../lib/format.js";
import { notifyCommandError, notifyCommandSuccess } from "../lib/notify.js";
import { useMoneyRefresh } from "../lib/useMoneyRefresh.js";
import { Note } from "../vehicle/parts.js";
import { cancellationPayload, validateRejectionReason } from "./model.js";
import { latePostingPeriod, postingWaitsForReopen, usePeriods } from "./usePeriods.js";

type ApprovePayload = z.infer<typeof approveEntryPayload>;
type RejectPayload = z.infer<typeof rejectEntryPayload>;
type ReversePayload = ReverseEntryPayload;

/** The entry a decision is about, at the version the decider was shown. */
export interface EntryRef {
  id: string;
  rowVersion: number;
}

export interface EntryDecisionHost {
  surface: CommandSurface;
  entry: EntryRef;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  /** After the decision committed and the finance reads were refreshed. */
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

function useDecisionChrome(host: EntryDecisionHost, refresh: () => Promise<void>) {
  return {
    surface: host.surface,
    back: host.back,
    onReload: async () => {
      await refresh();
      host.onDismiss();
    },
    onDismiss: host.onDismiss,
  };
}

export function ApproveEntryForm({
  receiptMissing = false,
  asked,
  ...host
}: EntryDecisionHost & {
  receiptMissing?: boolean | undefined;
  /** From a list, where the entry itself is not on screen: the question names it. */
  asked?: { title: string; description: string } | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useMoneyRefresh();
  const chrome = useDecisionChrome(host, refresh);
  const submission = useCommandSubmission();
  const [note, setNote] = useState("");
  const intent = useRef<CommandIntent<ApprovePayload> | undefined>(undefined);

  async function submit() {
    const trimmed = note.trim();
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<ApprovePayload>(
        host.client ?? commandClient,
        "approve-entry",
        1,
      );
      return intent.current.submit(
        { entryId: host.entry.id, ...(trimmed === "" ? {} : { note: trimmed }) },
        { expectedVersion: host.entry.rowVersion },
      );
    });
    if (!result.ok) return;
    notifyCommandSuccess("finance", "approved", result.outcome.warnings);
    await refresh();
    host.onDone?.();
    host.onDismiss();
  }

  return (
    <CommandForm
      {...chrome}
      title={asked?.title ?? label("approve-entry")}
      description={asked?.description}
      error={submission.error}
      command="approve-entry"
      ready
      submitting={submission.submitting}
      onSubmit={() => void submit()}
    >
      {receiptMissing && <p className="text-sm text-muted-foreground">{t("finance.approvals.approveWithoutReceipt")}</p>}
      <div className="flex flex-col gap-2">
        <Label htmlFor="note">
          {t("finance.approvals.noteLabel")} {t("finance.approvals.optional")}
        </Label>
        <Textarea
          id="note"
          placeholder={t("finance.approvals.notePlaceholder")}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
    </CommandForm>
  );
}

/**
 * Approve is one tap where the entry is read: no dialog, the outcome is a
 * toast. A list asks first when the receipt is missing. One intent per entry,
 * so tapping again after a dropped connection replays the same envelope.
 */
export function useApproveEntry(client?: CommandClient) {
  const refresh = useMoneyRefresh();
  const [submitting, setSubmitting] = useState(false);
  const intents = useRef(new Map<string, CommandIntent<ApprovePayload>>());

  async function approve(entry: EntryRef): Promise<boolean> {
    let intent = intents.current.get(entry.id);
    if (intent === undefined) {
      intent = createCommandIntent<ApprovePayload>(client ?? commandClient, "approve-entry", 1);
      intents.current.set(entry.id, intent);
    }
    setSubmitting(true);
    const result = await intent.submit(
      { entryId: entry.id },
      { expectedVersion: entry.rowVersion },
    );
    setSubmitting(false);
    if (!result.ok) {
      notifyCommandError("finance", result.code);
      return false;
    }
    notifyCommandSuccess("finance", "approved", result.outcome.warnings);
    await refresh();
    return true;
  }

  return { approve, submitting };
}

/**
 * The decision pair for a record surface's footer: Reject hands off to the
 * reason dialog, Approve commits on the spot and comes last.
 */
export function EntryDecisionButtons({
  entry,
  receiptMissing = false,
  client,
  onApproved,
  onReject,
}: {
  entry: EntryRef;
  /** Said before approving, never a reason to block it. */
  receiptMissing?: boolean | undefined;
  client?: CommandClient | undefined;
  onApproved?: (() => void) | undefined;
  onReject: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { approve, submitting } = useApproveEntry(client);

  return (
    <div className="grid grid-cols-2 gap-2">
      {receiptMissing && (
        <p className="col-span-2 text-sm text-muted-foreground">{t("finance.approvals.approveWithoutReceipt")}</p>
      )}
      <Button
        type="button"
        variant="destructive"
        disabled={submitting}
        onClick={onReject}
      >
        {label("reject-entry")}
      </Button>
      <Button
        type="button"
        disabled={submitting}
        onClick={() =>
          void approve(entry).then((approved) => {
            if (approved) onApproved?.();
          })
        }
      >
        {label("approve-entry", submitting ? "submitting" : "label")}
      </Button>
    </div>
  );
}

/** What the reject dialog names: the entry as the approver saw it in the queue or on its record. */
export type RejectableEntry = EntryRef &
  Pick<FinancialEntryListItem, "entryNumber" | "category" | "amountMinor" | "currency" | "recordedBy"> & {
    /** The detail's own words; the queue row has none, so its category stands in. */
    description?: string | null | undefined;
  };

/**
 * Names the entry and what a rejection does (#515): who will read the reason,
 * and that the entry stays in the history without ever counting.
 */
function RejectDescription({ entry }: { entry: RejectableEntry }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const recorder = entry.recordedBy.displayName;
  const text = t("finance.approvals.rejectDescription", {
    number: entry.entryNumber,
    what: entry.description?.trim() || localizedLabel(entry.category, locale),
    amount: formatMoney(entry.amountMinor, { currency: entry.currency, locale, sign: { context: "record" } }),
    named: recorder === null ? "no" : "yes",
    recorder: recorder ?? "",
  });
  return <RecordText text={text} numbers={[entry.entryNumber]} />;
}

export function RejectEntryForm({ entry, ...rest }: EntryDecisionHost & { entry: RejectableEntry }) {
  const host = { ...rest, entry };
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useMoneyRefresh();
  const chrome = useDecisionChrome(host, refresh);
  const submission = useCommandSubmission();
  const [reason, setReason] = useState("");
  const intent = useRef<CommandIntent<RejectPayload> | undefined>(undefined);

  // A refusal must say why: the trail is the only place the motive survives.
  const ready = validateRejectionReason(reason);

  async function submit() {
    if (!ready) return;
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<RejectPayload>(
        host.client ?? commandClient,
        "reject-entry",
        1,
      );
      return intent.current.submit(
        { entryId: host.entry.id, reason },
        { expectedVersion: host.entry.rowVersion },
      );
    });
    if (!result.ok) return;
    const recorder = entry.recordedBy.displayName;
    notifyCommandSuccess("finance", "rejected", result.outcome.warnings, {
      values: { named: recorder === null ? "no" : "yes", name: recorder ?? "" },
    });
    await refresh();
    host.onDone?.();
    host.onDismiss();
  }

  return (
    <CommandForm
      {...chrome}
      title={label("reject-entry")}
      description={<RejectDescription entry={entry} />}
      error={submission.error}
      command="reject-entry"
      tone="destructive"
      ready={ready}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
    >
      <ReasonField
        id="reason"
        label={t("finance.approvals.reasonLabel")}
        placeholder={t("finance.approvals.reasonPlaceholder")}
        value={reason}
        onChange={setReason}
      />
    </CommandForm>
  );
}

/**
 * "Cancel entry" (#426): a posted entry is never edited; cancelling it adds a
 * second entry whose postings take the first out. The reason comes from a
 * short list, with words only for Other. The new entry's id is minted once per
 * opening, so a retry replays the same cancellation instead of booking another.
 */
export function ReverseEntryForm({
  onReversed,
  onRecordAgain,
  onOpenWorkOrder,
  ...host
}: Omit<EntryDecisionHost, "entry"> & {
  /** With the day it counts for: a closed month sends the cancellation to another one. */
  entry: EntryRef & { economicDate: string };
  /** The cancellation entry just created, for a host that wants to show it. */
  onReversed?: ((reversalEntryId: string, reasonCode: CancellationReasonCode) => void) | undefined;
  /**
   * After a "wrong details" cancellation: the host opens the recording form
   * pre-filled from the cancelled entry. Without it the form just closes.
   */
  onRecordAgain?: (() => void) | undefined;
  /**
   * A work-order cost the viewer may not book (#559): after a "wrong details"
   * cancellation the form says who records it again and offers the way to the
   * work order instead of Record again. A host passes this or `onRecordAgain`.
   */
  onOpenWorkOrder?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const refresh = useMoneyRefresh();
  const chrome = useDecisionChrome(host, refresh);
  const submission = useCommandSubmission();
  const periods = usePeriods().data;
  const { economicDate } = host.entry;
  const month = formatMonth(economicDate.slice(0, 7), i18n.language);
  const lateMonth = latePostingPeriod(periods, economicDate);
  const [reversalEntryId] = useState(() => crypto.randomUUID());
  const [reasonCode, setReasonCode] = useState<CancellationReasonCode>();
  const [reasonText, setReasonText] = useState("");
  const [recordAgain, setRecordAgain] = useState(false);
  const intent = useRef<CommandIntent<ReversePayload> | undefined>(undefined);

  const payload = cancellationPayload(reasonCode, reasonText);

  async function submit() {
    if (payload === undefined) return;
    const result = await submission.run(() => {
      intent.current ??= createCommandIntent<ReversePayload>(
        host.client ?? commandClient,
        "reverse-entry",
        2,
      );
      return intent.current.submit(
        { reversalEntryId, originalEntryId: host.entry.id, ...payload },
        { expectedVersion: host.entry.rowVersion },
      );
    });
    if (!result.ok) return;
    notifyCommandSuccess("finance", "reversed", result.outcome.warnings);
    // A cancellation rewrites this entry and adds one to the list; nothing else moves.
    await refresh();
    host.onDone?.();
    onReversed?.(reversalEntryId, payload.reasonCode);
    if (payload.reasonCode === "WRONG_DETAILS" && (onRecordAgain !== undefined || onOpenWorkOrder !== undefined)) {
      setRecordAgain(true);
      return;
    }
    host.onDismiss();
  }

  return (
    <CommandForm
      {...chrome}
      title={label("reverse-entry")}
      description={t("finance.entries.reversal.description")}
      error={submission.error}
      command="reverse-entry"
      tone="destructive"
      ready={payload !== undefined}
      submitting={submission.submitting}
      onSubmit={() => void submit()}
      done={
        !recordAgain
          ? undefined
          : onRecordAgain !== undefined
            ? {
                title: t("finance.entries.reversal.recordAgainTitle"),
                body: t("finance.entries.reversal.recordAgainBody"),
                action: { label: t("finance.entries.reversal.recordAgain"), onClick: onRecordAgain },
              }
            : onOpenWorkOrder !== undefined
              ? {
                  title: t("finance.entries.reversal.recordAgainTitle"),
                  body: t("finance.entries.reversal.workOrderHandOffBody"),
                  action: { label: t("finance.entries.reversal.openWorkOrder"), onClick: onOpenWorkOrder },
                }
              : undefined
      }
    >
      {postingWaitsForReopen(periods, economicDate) && (
        <Note tone="warning">{t("finance.entries.reversal.lockedMonthHint", { month })}</Note>
      )}
      {lateMonth !== undefined && (
        <Note tone="warning">
          {t("finance.entries.reversal.lateMonthHint", { month, postedIn: formatMonth(lateMonth, i18n.language) })}
        </Note>
      )}
      <fieldset className="flex flex-col gap-3">
        <legend id="cancel-reason-label" className="mb-3 text-sm font-medium">
          {t("finance.entries.reversal.reasonLabel")}
          <span aria-hidden className="text-destructive">
            *
          </span>
        </legend>
        <RadioGroup
          aria-labelledby="cancel-reason-label"
          aria-required
          value={reasonCode ?? null}
          onValueChange={(value) => setReasonCode(value as CancellationReasonCode)}
        >
          {CANCELLATION_REASON_CODES.map((code) => (
            <Label key={code} className="flex min-h-11 items-center gap-3 font-normal">
              <RadioGroupItem value={code} />
              {t(`reasonCodes.${code}`)}
            </Label>
          ))}
        </RadioGroup>
      </fieldset>
      {reasonCode === "OTHER" && (
        <ReasonField
          id="cancel-reason-text"
          label={t("finance.entries.reversal.otherLabel")}
          placeholder={t("finance.entries.reversal.otherPlaceholder")}
          value={reasonText}
          onChange={setReasonText}
        />
      )}
      {reasonCode === "WRONG_DETAILS" && onOpenWorkOrder !== undefined && (
        <p className="text-sm text-muted-foreground">{t("finance.entries.reversal.workOrderHandOffHint")}</p>
      )}
    </CommandForm>
  );
}
