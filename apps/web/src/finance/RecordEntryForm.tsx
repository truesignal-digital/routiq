import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  FUEL_CATEGORY_CODE,
  recordExpensePayload,
  type CommandResult,
  type FinancialEntryDetail,
} from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, FileField, MoneyField, NoteField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { RecordText } from "@/components/record-number";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { todayLocal } from "../lib/local-time.js";
import { PinnedAssetField } from "../assets/PinnedAssetField.js";
import { useChosenAsset } from "../assets/useChosenAsset.js";
import { canViewActivities } from "../activities/permissions.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { manualCategories } from "../categories/manual.js";
import { useCategories } from "../categories/useCategories.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { showsDashboardOverview } from "../dashboard/cards.js";
import { formatDate, formatMonth, localizedLabel } from "../lib/format.js";
import { useMoneyRefresh } from "../lib/useMoneyRefresh.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { useCurrentBranchCode } from "../shell/branch-context.js";
import { useCreatedElsewhereNotice } from "../shell/branch-scope.js";
import { SupplierField } from "../suppliers/SupplierField.js";
import { Note } from "../vehicle/parts.js";
import { aboveTank, LitresField } from "./LitresField.js";
import {
  toRecordExpensePayload,
  toRecordRevenuePayload,
  toUpdatePendingEntryPayload,
  type FinanceFormState,
} from "./model.js";
import { toSettlement, type WhoPaidDraft } from "./payments/who-paid.js";
import { WhoPaidQuestion } from "./payments/WhoPaidQuestion.js";
import { canReadFinance } from "./permissions.js";
import { NO_LISTED_TRIP, TripField } from "./TripField.js";
import { latePostingPeriod, postingWaitsForReopen, usePeriods } from "./usePeriods.js";

export type EntryDirection = "EXPENSE" | "REVENUE";

/** What else the entry's line is attributed to, besides the vehicle. */
export type EntryLink = { workOrderId: string } | { activityId: string };

export interface RecordEntryFormProps {
  surface: "dialog" | "panel";
  initialDirection?: EntryDirection | undefined;
  /** A form opened as "record an expense" does not offer revenue. */
  lockDirection?: boolean | undefined;
  /** Opened from a vehicle: the line is charged to it, shown instead of picked. */
  pinnedAssetId?: string | undefined;
  pinnedAssetLabel?: string | undefined;
  link?: EntryLink | undefined;
  defaultCategoryCode?: string | undefined;
  /**
   * The branch the entry is booked to when the host knows it — a vehicle's
   * home branch. Without one it is the shell's agency, or the picked vehicle's.
   */
  defaultBranchCode?: string | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  /**
   * The entry committed and its confirmation is over: at once when a toast says
   * it, or when the person closes the message naming who acts next. The host
   * closes the form here; the form has already refreshed the money reads.
   */
  onRecorded: (outcome: CommandResult, branchCode: string) => void;
  onDismiss?: (() => void) | undefined;
  /**
   * The author's own pending entry (#85): the same form, pre-filled, saving
   * with update-pending-entry at the version shown. Direction and branch stay
   * as recorded, files go through "attach a receipt", and the host offers
   * this only for a single-line entry, which is all this form writes.
   */
  editing?: FinancialEntryDetail | undefined;
  /**
   * Record again after a "wrong details" cancellation (#426): a new entry,
   * pre-filled from the cancelled one for the person to fix. Nothing links
   * the two; it is a normal recording.
   */
  recordAgainFrom?: FinancialEntryDetail | undefined;
  /**
   * The invoice for a work order that is already completed (#82): the server
   * holds it for review whatever the amount and needs a reason, which the
   * description carries (LATE_COST_REASON_REQUIRED otherwise). A pre-filled
   * entry says so itself (`lateWorkOrderCost`).
   */
  lateCost?: boolean | undefined;
}

type RecordPayload = ReturnType<typeof toRecordExpensePayload>;
type UpdatePayload = ReturnType<typeof toUpdatePendingEntryPayload>;

/** What an entry's single line is attributed to besides the vehicle. */
function lineLink(entry: FinancialEntryDetail): EntryLink | undefined {
  const line = entry.postings[0];
  if (line?.workOrderId) return { workOrderId: line.workOrderId };
  if (line?.activityId) return { activityId: line.activityId };
  return undefined;
}

/** An approver who acted first moves the version or the status: both mean "decided". */
function editErrorCode(code: string): string {
  return code === "INVALID_STATE_TRANSITION" ? "VERSION_CONFLICT" : code;
}

const contract = recordExpensePayload.shape;
const PAYMENT_METHODS = contract.paymentMethod.options;
const DEFAULT_PAYMENT_METHOD = "CASH";

/**
 * The entry as a person tells it, checked by the contract's own rules. The day
 * and the payment method may stay empty: the form sends today and cash, and
 * says so under each field.
 */
function entryValues({ askBranch, askReason }: { askBranch: boolean; askReason: boolean }) {
  return z.object({
    direction: z.enum(["EXPENSE", "REVENUE"]),
    categoryCode: contract.categoryCode,
    amountMinor: contract.amountMinor,
    /** Asked for fuel only. */
    litres: contract.litres,
    assetId: z.uuid().optional(),
    /** Asked for revenue only. */
    activityId: z.union([z.uuid(), z.literal(NO_LISTED_TRIP)]).optional(),
    branchCode: askBranch ? contract.branchCode : contract.branchCode.optional(),
    /** Stored receipt photos; they travel on the entry's envelope. */
    receipt: z.array(z.uuid()),
    supplierId: contract.supplierId,
    counterpartyName: contract.counterpartyName,
    description: askReason ? z.string().trim().min(1).max(500) : contract.description,
    paymentMethod: contract.paymentMethod.optional(),
    paymentReference: contract.paymentReference,
    economicDate: contract.economicDate.optional(),
  });
}
type EntryValues = z.infer<ReturnType<typeof entryValues>>;

/** The trip the person named as the one that earned the money. */
function namedTrip({ direction, activityId }: EntryValues): string | undefined {
  return direction === "REVENUE" && activityId !== NO_LISTED_TRIP ? activityId : undefined;
}

/** Litres belong to a fuel expense and to nothing else (#766). */
function asksLitres({ direction, categoryCode }: Pick<EntryValues, "direction"> & { categoryCode?: string | undefined }) {
  return direction === "EXPENSE" && categoryCode === FUEL_CATEGORY_CODE;
}

/** The recorded entry's server status decides which success line is shown. */
function successMessage(outcome: CommandResult, editing: boolean): string {
  if (editing) return outcome.recordStatus === "POSTED" ? "updatedPosted" : "updated";
  if (outcome.recordStatus === "POSTED") return "posted";
  if (outcome.recordStatus === "SUBMITTED") return "submitted";
  return "recorded";
}

/** The filled keys only: an absent optional field is left out of the payload. */
function filled<T extends object>(values: T): { [Key in keyof T]?: NonNullable<T[Key]> } {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined && value !== null && value !== ""),
  ) as { [Key in keyof T]?: NonNullable<T[Key]> };
}

/**
 * One expense or revenue entry, from the money pages or from a vehicle, asked
 * in the order a person tells it: what for, how much, which truck, the receipt.
 * The entry is a single line equal to its amount; the vehicle, trip and work
 * order it names are dimensions on that line.
 */
export function RecordEntryForm({
  surface,
  initialDirection = "EXPENSE",
  lockDirection = false,
  pinnedAssetId,
  pinnedAssetLabel,
  link,
  defaultCategoryCode,
  defaultBranchCode,
  client = commandClient,
  back,
  onRecorded,
  onDismiss,
  editing,
  recordAgainFrom,
  lateCost: lateCostProp = false,
}: RecordEntryFormProps) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  const refreshMoney = useMoneyRefresh();
  const me = useMeContext();
  const createdElsewhereNotice = useCreatedElsewhereNotice();
  const prefill = editing ?? recordAgainFrom;
  // Recorded again or edited on a completed work order, it is a late invoice too (#613).
  const lateCost = lateCostProp || prefill?.lateWorkOrderCost === true;
  const entryLink = prefill === undefined ? link : lineLink(prefill);
  // The garage's bill after the repair: who paid it, once, instead of a payment method (ADR-0019).
  const asksWhoPaid = lateCost && editing === undefined;
  const [whoPaid, setWhoPaid] = useState<WhoPaidDraft>({});
  const asksMethod = !asksWhoPaid && !editing?.settlement;

  const reference = useAssetRegistrationReference();
  const branches = reference.data?.branches ?? [];
  const shellBranchCode = useCurrentBranchCode();
  const recordedBranch = branches.find((branch) => branch.id === prefill?.branchId);
  const knownBranchCode =
    defaultBranchCode ??
    (prefill === undefined
      ? (shellBranchCode ?? (branches.length === 1 ? branches[0]?.code : undefined))
      : recordedBranch?.code);
  const askBranch = editing === undefined && knownBranchCode === undefined;

  // The new entry starts with the cancelled one's receipts; any of them can be taken off (#728).
  const receipts = (recordAgainFrom?.evidenceFiles ?? []).map(({ artifactId, originalFileName, sizeBytes, mimeType }) => ({
    artifactId,
    name: originalFileName ?? mimeType,
    sizeBytes,
    mimeType,
  }));

  const [entryId] = useState(() => editing?.id ?? crypto.randomUUID());
  // Created on first submit, not on render: cancelling opens no intent.
  const expenseIntent = useRef<CommandIntent<RecordPayload> | undefined>(undefined);
  const revenueIntent = useRef<CommandIntent<RecordPayload> | undefined>(undefined);
  const updateIntent = useRef<CommandIntent<UpdatePayload> | undefined>(undefined);
  const committed = useRef<{ outcome: CommandResult; branchCode: string } | undefined>(undefined);

  async function send(values: EntryValues): Promise<CommandFormSent> {
    const branchCode = values.branchCode ?? knownBranchCode ?? "";
    const entry: FinanceFormState = {
      entryId,
      branchCode,
      economicDate: values.economicDate ?? todayLocal(),
      categoryCode: values.categoryCode,
      amountMinor: values.amountMinor,
      paymentMethod: values.paymentMethod ?? DEFAULT_PAYMENT_METHOD,
      ...filled({
        counterpartyName: values.counterpartyName,
        supplierId: values.direction === "EXPENSE" && editing === undefined && !(asksWhoPaid && whoPaid.answer === "NOT_PAID")
            ? values.supplierId
            : undefined,
        description: values.description,
        litres: asksLitres(values) ? values.litres : undefined,
        paymentReference: values.paymentReference,
        assetId: values.assetId,
        activityId: namedTrip(values),
      }),
      ...entryLink,
    };

    if (editing !== undefined) {
      updateIntent.current ??= createCommandIntent<UpdatePayload>(client, "update-pending-entry", 2);
      const result = await updateIntent.current.submit(toUpdatePendingEntryPayload(entry), {
        expectedVersion: editing.rowVersion,
      });
      if (!result.ok) return { ok: false, code: editErrorCode(result.code) };
      committed.current = { outcome: result.outcome, branchCode };
      return result;
    }

    const proof = values.receipt.length > 0 ? { sourceArtifactIds: values.receipt } : {};
    let result;
    if (values.direction === "EXPENSE") {
      expenseIntent.current ??= createCommandIntent<RecordPayload>(client, "record-expense", 4);
      const settlement = asksWhoPaid ? toSettlement(whoPaid) : null;
      result = await expenseIntent.current.submit(
        { ...toRecordExpensePayload(entry), ...(settlement === null ? {} : { settlement }) },
        proof,
      );
    } else {
      revenueIntent.current ??= createCommandIntent<RecordPayload>(client, "record-revenue", 1);
      result = await revenueIntent.current.submit(toRecordRevenuePayload(entry), proof);
    }
    if (!result.ok) return result;
    committed.current = { outcome: result.outcome, branchCode };
    const extraLines = [...(createdElsewhereNotice({ branchCode })?.extraLines ?? [])];
    // Their Home is their own work, with the entries that still need a receipt.
    const homeIsTheirWork = me !== undefined && !showsDashboardOverview(me.role, me.enabledModules);
    if (homeIsTheirWork && result.outcome.warnings.includes("EVIDENCE_MISSING")) {
      extraLines.push(t("finance.record.receiptOnHome", { list: t("dashboard.mine.missingReceipts") }));
      const warnings = result.outcome.warnings.filter((code) => code !== "EVIDENCE_MISSING");
      return { ...result, outcome: { ...result.outcome, warnings }, extraLines };
    }
    return { ...result, extraLines };
  }

  const schema = useMemo(() => entryValues({ askBranch, askReason: lateCost }), [askBranch, lateCost]);
  const [command, version] =
    editing !== undefined
      ? (["update-pending-entry", 2] as const)
      : initialDirection === "EXPENSE"
        ? (["record-expense", 4] as const)
        : (["record-revenue", 1] as const);
  const entryForm = useCommandForm(schema, command, version, {
    defaults: () => ({
      receipt: receipts.map(({ artifactId }) => artifactId),
      ...(prefill === undefined
        ? {
            direction: initialDirection,
            ...filled({ categoryCode: defaultCategoryCode, assetId: pinnedAssetId }),
          }
        : {
            direction: prefill.direction,
            categoryCode: prefill.category.code,
            amountMinor: prefill.amountMinor,
            paymentMethod: PAYMENT_METHODS.find((method) => method === prefill.paymentMethod),
            economicDate: prefill.economicDate,
            // Never matched to a supplier by name (ADR-0016): a copied entry picks its supplier again.
            ...filled({
              counterpartyName: prefill.counterpartyName,
              description: prefill.description,
              litres: prefill.litres,
              paymentReference: prefill.paymentReference,
              assetId: prefill.postings[0]?.assetId ?? pinnedAssetId,
            }),
          }),
    }),
    success: (outcome, { direction }) => ({
      namespace: "finance",
      message: successMessage(outcome, editing !== undefined),
      values: { direction },
    }),
    send,
    // An edit keeps the approver it already waits for.
    next: (values) => {
      const { direction, amountMinor, categoryCode, litres, branchCode: typedBranch } = values;
      const branchCode = typedBranch ?? knownBranchCode;
      if (editing !== undefined || !(amountMinor > 0) || branchCode === undefined) return undefined;
      return {
        after: direction === "EXPENSE" ? "record-expense" : "record-revenue",
        amountMinor,
        categoryCode,
        branchCode,
        // A late invoice, or more fuel than the tank holds, is held for review whatever the amount.
        ...(lateCost || (asksLitres(values) && aboveTank(litres, picked.tankLitres)) ? { waiting: true, makerId: me?.principalId } : {}),
      };
    },
    onDone: () => {
      const values = entryForm.form.getValues();
      const { assetId } = values;
      void refreshMoney();
      for (const read of [
        ...(assetId === undefined ? [] : [["asset", assetId]]),
        ...(entryLink === undefined && namedTrip(values) === undefined ? [] : [["activities"], ["maintenance"]]),
      ]) {
        void queryClient.invalidateQueries({ queryKey: ["ws", slug, ...read] });
      }
    },
    onDismiss: () => {
      if (committed.current === undefined) onDismiss?.();
      else onRecorded(committed.current.outcome, committed.current.branchCode);
    },
    client,
  });

  const { form } = entryForm;
  const direction = form.watch("direction");
  const pickedAssetId = form.watch("assetId");
  /** The vehicle the chosen trip filled in, as opposed to one the person chose. */
  const [tripVehicle, setTripVehicle] = useState<string | undefined>(undefined);
  // A trip belongs to one vehicle: another vehicle asks again.
  useEffect(() => {
    if (pickedAssetId === tripVehicle) return;
    form.resetField("activityId");
    setTripVehicle(undefined);
  }, [pickedAssetId, tripVehicle, form]);
  const askTrip =
    direction === "REVENUE" &&
    editing === undefined &&
    entryLink === undefined &&
    canViewActivities(me?.enabledModules);
  const sentDate = form.watch("economicDate");
  const amountMinor = form.watch("amountMinor") ?? 0;
  const day = sentDate ?? todayLocal();
  const askLitres = asksLitres({ direction, categoryCode: form.watch("categoryCode") });
  // Litres typed before the category changed would be refused, out of sight.
  useEffect(() => {
    if (!askLitres && form.getValues("litres") !== undefined) form.setValue("litres", undefined);
  }, [askLitres, form]);
  const picked = useChosenAsset(askBranch || askLitres ? pickedAssetId : undefined);
  const pickedBranchCode = branches.find((branch) => branch.code === picked.branchCode)?.code;
  // The money belongs where the truck does; the person can still say otherwise.
  useEffect(() => {
    if (askBranch && pickedBranchCode !== undefined) form.setValue("branchCode", pickedBranchCode);
  }, [askBranch, pickedBranchCode, form]);

  const categories = useCategories(direction === "EXPENSE" ? "EXPENSE_CATEGORY" : "REVENUE_CATEGORY");
  const choices = manualCategories(categories.data ?? [], editing?.category.code);
  const onlyCategory = choices.length === 1 ? choices[0]?.code : undefined;
  useEffect(() => {
    if (onlyCategory !== undefined && form.getValues("categoryCode") === undefined) {
      form.setValue("categoryCode", onlyCategory);
    }
  }, [onlyCategory, form]);
  // role-config: only the ledger readers may read the months; for the others the form stays silent.
  const periods = usePeriods(editing === undefined && canReadFinance(me?.role, me?.enabledModules));
  const waitsForReopen = editing === undefined && postingWaitsForReopen(periods.data, day);
  const lateMonth = editing === undefined ? latePostingPeriod(periods.data, day) : undefined;

  const loadFailure = (key: string) => (
    <span role="alert" className="text-destructive">
      {t(key)}
    </span>
  );
  const whenEmpty = (value: string) => t("finance.record.whenEmpty", { value });
  const knownBranch = branches.find((branch) => branch.code === knownBranchCode);
  const branchField = (
    <ChoiceField
      name="branchCode"
      label={t("finance.record.branchLabel")}
      placeholder={t("finance.record.chooseBranch")}
      disabled={reference.isPending || reference.isError}
      options={branches.map((branch) => ({ value: branch.code, label: branch.name }))}
      help={
        reference.isError
          ? loadFailure("finance.record.branchesFailed")
          : knownBranch === undefined
            ? undefined
            : whenEmpty(knownBranch.name)
      }
    />
  );

  return (
    <FormLayout
      kind="record"
      form={entryForm}
      ready={!asksWhoPaid || toSettlement(whoPaid) !== null}
      hint={
        asksWhoPaid && whoPaid.answer === "CASH_DESK" && toSettlement(whoPaid) === null
          ? t("finance.whoPaid.cashMissing")
          : undefined
      }
      surface={surface}
      back={back}
      command={editing !== undefined ? command : direction === "EXPENSE" ? "record-expense" : "record-revenue"}
      title={
        editing !== undefined ? (
          <RecordText
            text={t("finance.edit.title", { number: editing.entryNumber })}
            numbers={[editing.entryNumber]}
          />
        ) : lockDirection || prefill !== undefined ? (
          label(direction === "EXPENSE" ? "record-expense" : "record-revenue")
        ) : (
          t("finance.record.title")
        )
      }
      description={editing === undefined ? undefined : t("finance.edit.description")}
      conflict={
        editing === undefined
          ? undefined
          : { title: t("finance.edit.decidedTitle"), body: t("finance.edit.decidedBody") }
      }
      pinned={
        pinnedAssetId === undefined ? undefined : <PinnedAssetField assetId={pinnedAssetId} label={pinnedAssetLabel} />
      }
    >
      {!lockDirection && prefill === undefined && (
        <Tabs
          value={direction}
          onValueChange={(value) => {
            if (value !== "EXPENSE" && value !== "REVENUE") return;
            form.setValue("direction", value);
            // Expense and revenue draw from different category lists, so the old
            // pick cannot survive the flip. Clearing it is not the person leaving
            // the field empty, so it raises no error (#449).
            form.resetField("categoryCode", { defaultValue: undefined as never });
          }}
        >
          <TabsList className="w-full">
            <TabsTrigger value="EXPENSE">{t("finance.record.expenseLabel")}</TabsTrigger>
            <TabsTrigger value="REVENUE">{t("finance.record.revenueLabel")}</TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      <ChoiceField
        name="categoryCode"
        label={t("finance.record.categoryLabel")}
        placeholder={t("finance.record.chooseCategory")}
        disabled={categories.isPending || categories.isError}
        options={choices.map((category) => ({
          value: category.code,
          label: localizedLabel(category),
        }))}
        help={categories.isError ? loadFailure("finance.record.categoriesFailed") : undefined}
      />
      <MoneyField
        name="amountMinor"
        label={t("finance.record.amountLabel")}
        help={lateCost ? t("finance.record.lateCostHint") : undefined}
        main
      />
      {asksWhoPaid && (
        <WhoPaidQuestion value={whoPaid} onChange={setWhoPaid} costMinor={amountMinor} client={client} />
      )}
      {askLitres && (
        <LitresField name="litres" label={t("finance.record.litresLabel")} tankLitres={picked.tankLitres} />
      )}
      {lateCost ? (
        <NoteField
          name="description"
          label={t("finance.record.lateCostReasonLabel")}
          placeholder={t("finance.record.lateCostReasonPlaceholder")}
        />
      ) : (
        <TextField
          name="description"
          label={t("finance.record.descriptionLabel")}
          placeholder={t("finance.record.descriptionPlaceholder", { direction })}
          maxLength={500}
        />
      )}
      {/* Before the vehicle: people know the trip that was paid, and it names its vehicle. */}
      {askTrip && (
        <TripField
          name="activityId"
          label={t("finance.record.tripLabel")}
          assetId={pickedAssetId === tripVehicle ? undefined : pickedAssetId}
          onVehicle={(assetId) => {
            setTripVehicle(assetId);
            form.setValue("assetId", assetId);
          }}
        />
      )}
      {pinnedAssetId === undefined && (
        <VehicleField
          name="assetId"
          label={t("finance.record.assetLabel")}
          help={
            direction === "EXPENSE" && pickedAssetId === undefined ? t("finance.record.noAssetHint") : undefined
          }
        />
      )}
      {askBranch && branchField}
      {editing === undefined && (
        <FileField name="receipt" label={t("finance.record.receiptLabel", { direction })} camera initialFiles={receipts} />
      )}
      {waitsForReopen ? (
        <Note tone="warning">{t("finance.record.lockedMonthHint", { month: formatMonth(day.slice(0, 7), i18n.language) })}</Note>
      ) : (
        lateMonth !== undefined && (
          <Note tone="warning">
            {t("finance.record.lateMonthHint", {
              month: formatMonth(day.slice(0, 7), i18n.language),
              postedIn: formatMonth(lateMonth, i18n.language),
            })}
          </Note>
        )
      )}
      <FormOptional
        summary={t(asksMethod ? "finance.record.foldSummary" : "finance.record.foldSummaryDate", {
          date: sentDate === undefined ? t("dateField.today") : formatDate(sentDate, i18n.language),
          method: t(`finance.record.paymentMethods.${(form.watch("paymentMethod") ?? DEFAULT_PAYMENT_METHOD).toLowerCase()}`),
        })}
      >
        {asksWhoPaid && whoPaid.answer === "NOT_PAID" ? null : direction === "EXPENSE" && editing === undefined ? (
          <SupplierField
            name="supplierId"
            label={t("finance.record.supplierLabel")}
            defaultKind={askLitres ? "FUEL_STATION" : "GARAGE"}
            client={client}
            help={
              prefill?.counterpartyName
                ? t("finance.record.typedBefore", { name: prefill.counterpartyName })
                : undefined
            }
          />
        ) : (
          // The supplier an entry names stays as recorded: an edit changes the
          // amount and its details, not who was paid (ADR-0016).
          (editing === undefined || editing.supplierId === null) && (
            <TextField
              name="counterpartyName"
              label={t(direction === "EXPENSE" ? "finance.record.paidToLabel" : "finance.record.receivedFromLabel")}
              maxLength={160}
            />
          )
        )}
        <DateField
          name="economicDate"
          label={t("finance.record.economicDateLabel")}
          help={prefill === undefined ? whenEmpty(t("dateField.today")) : undefined}
        />
        {asksMethod && (
          <ChoiceField
            name="paymentMethod"
            label={t("finance.record.paymentMethodLabel")}
            help={prefill === undefined ? whenEmpty(t("finance.record.paymentMethods.cash")) : undefined}
            options={PAYMENT_METHODS.map((method) => ({
              value: method,
              label: t(`finance.record.paymentMethods.${method.toLowerCase()}`),
            }))}
          />
        )}
        <TextField
          name="paymentReference"
          label={t("finance.record.paymentRefLabel")}
          placeholder={t("finance.record.paymentRefPlaceholder")}
          maxLength={160}
        />
        {!askBranch && editing === undefined && branches.length > 1 && branchField}
      </FormOptional>
      {editing !== undefined && (
        <dl className="flex flex-col gap-3 text-sm">
          {editing.supplierId !== null && (
            <div data-slot="entry-supplier">
              <dt className="font-medium">{t("finance.record.supplierLabel")}</dt>
              <dd className="text-muted-foreground">{editing.counterpartyName ?? t("common.notRecorded")}</dd>
            </div>
          )}
          <div>
            <dt className="font-medium">{t("finance.record.branchLabel")}</dt>
            <dd className="text-muted-foreground">
              {recordedBranch === undefined
                ? t("finance.edit.branchUnknown")
                : `${recordedBranch.name} (${recordedBranch.code})`}
            </dd>
          </div>
        </dl>
      )}
    </FormLayout>
  );
}
