import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  FUEL_CATEGORY_CODE,
  recordExpensePayload,
  recordMeterReadingPayload,
  type CommandResult,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { DateTimeField } from "@/components/form/date-fields.js";
import { ChoiceField, FileField, MoneyField, ReadingField } from "@/components/form/fields.js";
import { FormGroup, FormLayout, FormOptional, FormPair } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { localToIso, nowLocal } from "../../lib/local-time.js";
import { canRecordReadings } from "../../activities/permissions.js";
import type { LastReading } from "../../assets/ReadingForm.js";
import { PinnedAssetField } from "../../assets/PinnedAssetField.js";
import { useChosenAsset } from "../../assets/useChosenAsset.js";
import { useMeContext } from "../../auth/me.js";
import { useActiveSession } from "../../auth/store.js";
import { commandClient, type CommandClient } from "../../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../../commands/intent.js";
import { aboveTank, LitresField } from "../../finance/LitresField.js";
import { toRecordExpensePayload } from "../../finance/model.js";
import { SupplierField } from "../../suppliers/SupplierField.js";

type ExpensePayload = ReturnType<typeof toRecordExpensePayload>;
type ReadingPayload = z.infer<typeof recordMeterReadingPayload>;

/** One fill-up as the driver types it, checked by the two contracts it becomes. */
const logFuelValues = z.object({
  assetId: recordMeterReadingPayload.shape.assetId,
  amountMinor: recordExpensePayload.shape.amountMinor,
  litres: recordExpensePayload.shape.litres,
  paymentMethod: recordExpensePayload.shape.paymentMethod,
  at: z.iso.datetime({ local: true }),
  odometer: recordMeterReadingPayload.shape.value.optional(),
  /** The station, picked from the supplier list (ADR-0016): where the fuel was bought. */
  station: recordExpensePayload.shape.supplierId,
  /** Stored receipt photos; they travel on the expense's envelope. */
  receipt: z.array(z.uuid()),
});
type LogFuelValues = z.infer<typeof logFuelValues>;

const PAYMENT_METHODS = recordExpensePayload.shape.paymentMethod.options;

export interface LogFuelFormProps {
  surface: "dialog" | "panel";
  /** Opened from a vehicle, the fuel is for it alone; without one, the form asks which. */
  assetId?: string | undefined;
  assetLabel?: string | undefined;
  /** The given vehicle's home branch: the fuel is booked where the vehicle belongs. */
  branchCode?: string | undefined;
  lastReading?: LastReading | undefined;
  /** What the given vehicle's tank holds, when somebody recorded it. */
  tankLitres?: number | undefined;
  /** The tenant's fuel category; the pilot packs name it FUEL. */
  fuelCategoryCode?: string | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * The driver's fill-up, in one Quick entry form: a FUEL expense on one
 * vehicle, then — when the odometer was read — a meter reading, as two
 * commands in that order. The expense is what the money needs, so it goes
 * first and stands on its own: if the reading is refused, the form says the
 * reading was not saved and offers to send just the reading again.
 */
export function LogFuelForm({
  surface,
  assetId: pinnedAssetId,
  assetLabel,
  branchCode: pinnedBranchCode,
  lastReading: pinnedLastReading,
  tankLitres: pinnedTankLitres,
  fuelCategoryCode = FUEL_CATEGORY_CODE,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: LogFuelFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  // A role the reading command refuses (FINANCE) is not offered the field.
  const withReading = canRecordReadings(me?.role, me?.enabledModules);

  // Both ids are minted once per opening, so any retry replays rather than
  // booking a second fill-up or a second reading.
  const [ids] = useState(() => ({ entryId: crypto.randomUUID(), readingId: crypto.randomUUID() }));
  const expenseIntent = useRef<CommandIntent<ExpensePayload> | undefined>(undefined);
  const readingIntent = useRef<CommandIntent<ReadingPayload> | undefined>(undefined);
  /** Set once the expense committed: from then on only the reading is left. */
  const committed = useRef<CommandResult | undefined>(undefined);
  const [expenseLocked, setExpenseLocked] = useState(false);
  const announced = useRef(false);
  const invalidate = async (...reads: ReadonlyArray<readonly string[]>) => {
    for (const read of reads) {
      await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, ...read] });
    }
  };

  async function send(values: LogFuelValues): Promise<CommandFormSent> {
    let expense = committed.current;
    const { assetId } = values;
    if (expense === undefined) {
      if (branchCode === undefined) return { ok: false, code: "NETWORK_ERROR" };
      expenseIntent.current ??= createCommandIntent<ExpensePayload>(client, "record-expense", 4);
      const station = values.station;
      const result = await expenseIntent.current.submit(
        toRecordExpensePayload({
          entryId: ids.entryId,
          branchCode,
          economicDate: values.at.slice(0, 10),
          categoryCode: fuelCategoryCode,
          amountMinor: values.amountMinor,
          paymentMethod: values.paymentMethod,
          assetId,
          ...(values.litres === undefined ? {} : { litres: values.litres }),
          ...(station === undefined ? {} : { supplierId: station }),
        }),
        values.receipt.length > 0 ? { sourceArtifactIds: values.receipt } : {},
      );
      if (!result.ok) return result;
      expense = result.outcome;
      committed.current = expense;
      setExpenseLocked(true);
      await invalidate(["finance"], ["asset", assetId]);
    }

    if (values.odometer === undefined) return { ok: true, outcome: expense };
    readingIntent.current ??= createCommandIntent<ReadingPayload>(client, "record-meter-reading", 1);
    const reading = await readingIntent.current.submit({
      readingId: ids.readingId,
      assetId,
      readingType: "ODOMETER",
      value: values.odometer,
      observedAt: localToIso(values.at),
      source: "MANUAL",
    });
    if (!reading.ok) return reading;
    await invalidate(["asset", assetId]);
    // One toast for the fill-up, including after a retried reading: the
    // expense was never announced on its own.
    return {
      ok: true,
      outcome: { ...expense, warnings: [...expense.warnings, ...reading.outcome.warnings] },
      extraLines: [t("vehicle.forms.fuel.readingSaved")],
    };
  }

  const fuel = useCommandForm(logFuelValues, "record-expense", 4, {
    defaults: () => ({
      paymentMethod: "CASH" as const,
      at: nowLocal(),
      receipt: [],
      ...(pinnedAssetId === undefined ? {} : { assetId: pinnedAssetId }),
    }),
    // Above the tenant's threshold the expense waits for an approver; the
    // toast says so instead of claiming it was posted.
    success: (outcome) => ({
      namespace: "finance",
      message: outcome.recordStatus === "SUBMITTED" ? "submitted" : "posted",
      values: { direction: "EXPENSE" },
    }),
    send,
    // The reading needs nobody; the line follows the expense's amount.
    next: ({ assetId, amountMinor, litres }) =>
      assetId === undefined || !(amountMinor > 0)
        ? undefined
        : {
            after: "record-expense",
            assetId,
            amountMinor,
            categoryCode: fuelCategoryCode,
            // More than the tank holds is held for review whatever the amount.
            ...(aboveTank(litres, tankLitres) ? { waiting: true, makerId: me?.principalId } : {}),
          },
    onDone: () => {
      announced.current = true;
      onDone?.();
    },
    onDismiss: () => {
      // Closing after a refused reading still leaves a recorded expense
      // behind; the host has to show it.
      if (committed.current !== undefined && !announced.current) onDone?.();
      onDismiss();
    },
    client,
  });
  const odometer = fuel.form.watch("odometer");
  const pickedAssetId = fuel.form.watch("assetId") as string | undefined;
  const picked = useChosenAsset(pinnedAssetId === undefined ? pickedAssetId : undefined);
  const lastReading = pinnedAssetId === undefined ? picked.lastReading : pinnedLastReading;
  const branchCode = pinnedAssetId === undefined ? picked.branchCode : pinnedBranchCode;
  const tankLitres = pinnedAssetId === undefined ? picked.tankLitres : pinnedTankLitres;
  const odometerLast = lastReading?.readingType === "ODOMETER" ? lastReading.value : undefined;

  return (
    <FormLayout
      kind="record"
      form={fuel}
      surface={surface}
      title={label({ command: "record-expense", intent: "fuel" })}
      pinned={
        pinnedAssetId === undefined ? undefined : <PinnedAssetField assetId={pinnedAssetId} label={assetLabel} />
      }
      back={back}
      command={expenseLocked ? "record-meter-reading" : { command: "record-expense", intent: "fuel" }}
      cancelLabel={expenseLocked ? t("commandForm.close") : undefined}
      ready={!expenseLocked || (typeof odometer === "number" && Number.isFinite(odometer))}
    >
      {expenseLocked && fuel.formProps.error !== undefined && (
        <p role="status" className="rounded-lg bg-info/10 px-4 py-3 text-sm text-info-foreground">
          {t("vehicle.forms.fuel.expenseStands")}
        </p>
      )}
      {pinnedAssetId === undefined && (
        <VehicleField name="assetId" label={t("vehicle.forms.pinnedVehicle")} disabled={expenseLocked} />
      )}
      <FormGroup title={t("form.group.howMuch")}>
        <FormPair pair="amount-litres">
          <MoneyField name="amountMinor" label={t("vehicle.forms.logFuel.amount")} main disabled={expenseLocked} />
          <LitresField
            name="litres"
            label={t("finance.record.litresLabel")}
            tankLitres={tankLitres}
            disabled={expenseLocked}
          />
        </FormPair>
        <ChoiceField
          name="paymentMethod"
          label={t("vehicle.forms.logFuel.paymentMethod")}
          disabled={expenseLocked}
          options={PAYMENT_METHODS.map((method) => ({
            value: method,
            label: t(`finance.record.paymentMethods.${method.toLowerCase()}`),
          }))}
        />
        <DateTimeField name="at" label={t("vehicle.forms.logFuel.when")} disabled={expenseLocked} />
      </FormGroup>
      {withReading && (
        <FormGroup title={t("form.group.odometer")}>
          <ReadingField
            name="odometer"
            label={t("vehicle.forms.logFuel.odometer")}
            readingType="ODOMETER"
            last={odometerLast}
          />
        </FormGroup>
      )}
      {!expenseLocked && (
        <>
          <FileField name="receipt" label={t("vehicle.forms.logFuel.receipt")} camera />
          <FormOptional>
            <SupplierField
              name="station"
              label={t("vehicle.forms.logFuel.station")}
              placeholder={t("vehicle.forms.logFuel.stationPlaceholder")}
              defaultKind="FUEL_STATION"
              client={client}
            />
          </FormOptional>
        </>
      )}
    </FormLayout>
  );
}
