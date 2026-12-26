import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useController } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { stockQuantity, type InventoryItemOnHand, type IssueStockPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { PinnedField } from "@/components/command-form.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, QuantityField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { recordNumberText } from "@/lib/record-number.js";
import { Note } from "@/vehicle/parts.js";
import { useChosenAsset } from "../assets/useChosenAsset.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { workOrdersQueryOptions } from "../maintenance/useMaintenance.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";
import { useBranchScopedParams } from "../shell/branch-scope.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { unitWord } from "./unit-word.js";
import { stockQueryKey, useInventoryItem } from "./useInventoryItems.js";

/** Where the parts go: a work order in progress (its vehicle), or a vehicle without one. */
export type IssueTarget =
  | { kind: "vehicle"; assetId: string; label: string; branchCode: string }
  | { kind: "work-order"; workOrderId: string; label: string; branchCode: string };

const issuePartsValues = z.object({
  itemId: z.uuid(),
  quantity: stockQuantity,
  economicDate: z.iso.date(),
});
type IssuePartsValues = z.infer<typeof issuePartsValues>;

/** `purpose` when the item is for the vehicle and not for a repair; otherwise it holds the work order's id. */
const VEHICLE_ONLY = "vehicle";
const pinnedValues = issuePartsValues.extend({ assetId: z.uuid().optional(), purpose: z.string().optional() });
/** What the form holds when nobody told it where the items go. */
const askedValues = issuePartsValues.extend({ assetId: z.uuid(), purpose: z.string().min(1) });
type FormInput = z.input<typeof pinnedValues>;
type FormValues = z.output<typeof pinnedValues>;

export function toIssueStockPayload(
  ids: { movementId: string; entryId: string },
  target: IssueTarget,
  values: IssuePartsValues,
): IssueStockPayload {
  return {
    ...ids,
    itemId: values.itemId,
    quantity: values.quantity,
    economicDate: values.economicDate,
    ...(target.kind === "work-order" ? { workOrderId: target.workOrderId } : { assetId: target.assetId }),
  };
}

/**
 * What the store of this branch holds of the part: the parts leave the default
 * store of the vehicle's branch. Undefined while the part's balances load.
 */
export function storeBalance(onHand: readonly InventoryItemOnHand[] | undefined, branchCode: string): number | undefined {
  if (onHand === undefined) return undefined;
  return onHand.filter((store) => store.branchCode === branchCode).reduce((sum, store) => sum + store.quantity, 0);
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The repairs a vehicle's items can go to: only a work order in progress takes them. */
function useRepairsInProgress(assetId: string | undefined) {
  const session = useActiveSession();
  const me = useMeContext();
  const enabled = assetId !== undefined && me?.enabledModules.includes("MAINTENANCE") === true;
  const params = useBranchScopedParams({
    status: "APPROVED" as const,
    branchId: ALL_BRANCHES,
    ...(assetId === undefined ? {} : { assetId }),
  });
  const options = workOrdersQueryOptions(session?.workspaceSlug, params);
  const query = useInfiniteQuery(enabled ? options : { ...options, enabled: false });
  return {
    repairs: enabled ? query.data?.pages.flatMap((page) => page.items) : [],
    failed: enabled && query.isError,
  };
}

export interface IssuePartsFormProps {
  /** Opened from a vehicle or a work order, the items are for it alone; without one, the form asks. */
  target?: IssueTarget | undefined;
  part?: PartChoice | undefined;
  surface?: "dialog" | "panel" | undefined;
  back?: CommandFormBack | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Issue parts (#758, docs/specs/stock.md "Forms"): one part, how many, and
 * the day, to a work order in progress or straight to a vehicle. Opened
 * without either, it asks which vehicle, and which repair when one is in
 * progress, so the cost lands on the repair. The store's
 * balance shows under the quantity; taking more than it holds is allowed (the
 * shelf count is the truth) and the form says the balance will go below zero.
 * The cost goes on the vehicle in Money at the store's average price.
 */
export function IssuePartsForm({
  target,
  part,
  surface,
  back,
  client = commandClient,
  onDone,
  onDismiss,
}: IssuePartsFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [chosen, setChosen] = useState<PartChoice | null>(part ?? null);
  // Minted once per opening: a retry replays the same issue.
  const [ids] = useState(() => ({ movementId: crypto.randomUUID(), entryId: crypto.randomUUID() }));
  const intent = useRef<CommandIntent<IssueStockPayload> | undefined>(undefined);
  const item = useInventoryItem(chosen?.id);
  // Read before sending: afterwards the store may already show the new balance.
  const left = useRef<number | undefined>(undefined);

  async function send(values: FormValues): Promise<CommandFormSent> {
    const goesTo = target ?? askedTarget(values);
    if (goesTo === undefined) return { ok: false, code: "NETWORK_ERROR" };
    left.current = balance === undefined ? undefined : balance - values.quantity;
    intent.current ??= createCommandIntent<IssueStockPayload>(client, "issue-stock", 1);
    const result = await intent.current.submit(toIssueStockPayload(ids, goesTo, values));
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    return result;
  }

  const state = useCommandForm<FormInput, FormValues>(target === undefined ? askedValues : pinnedValues, "issue-stock", 1, {
    defaults: () => ({
      ...(part === undefined ? {} : { itemId: part.id }),
      economicDate: today(),
    }),
    success: (_outcome, { quantity: taken }) => ({
      namespace: "stock",
      message: left.current === undefined ? "issued" : left.current < 0 ? "issuedBelowZero" : "issuedLeft",
      values: {
        quantity: taken,
        unit: chosen === null ? "" : unitWord(t, chosen.unit, taken),
        item: chosen?.name ?? "",
        ...(left.current === undefined ? {} : { left: left.current }),
      },
    }),
    send,
    onDone,
    onDismiss,
    client,
  });

  const { setValue } = state.form;
  const assetId = state.form.watch("assetId");
  const picked = useChosenAsset(target === undefined ? assetId : undefined);
  const { repairs, failed } = useRepairsInProgress(target === undefined ? assetId : undefined);
  const settled = repairs !== undefined || failed;
  const branchCode = target?.branchCode ?? picked.branchCode;
  // One repair in progress is the likely answer; between several, only the person knows.
  const likely = !settled || (repairs?.length ?? 0) > 1 ? "" : (repairs?.[0]?.id ?? VEHICLE_ONLY);
  useEffect(() => {
    if (target === undefined) setValue("purpose", likely);
  }, [target, assetId, likely, setValue]);

  function askedTarget({ assetId: vehicleId, purpose }: FormValues): IssueTarget | undefined {
    if (vehicleId === undefined || purpose === undefined || branchCode === undefined) return undefined;
    return purpose === VEHICLE_ONLY
      ? { kind: "vehicle", assetId: vehicleId, label: "", branchCode }
      : { kind: "work-order", workOrderId: purpose, label: "", branchCode };
  }

  const { field: itemField, fieldState: itemState } = useController({ control: state.form.control, name: "itemId" });
  const quantity = state.form.watch("quantity");
  const balance = chosen === null || branchCode === undefined ? undefined : storeBalance(item.data?.onHand, branchCode);
  const below = balance !== undefined && typeof quantity === "number" && quantity > balance;

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      back={back}
      title={label("issue-stock")}
      description={t("stock.issue.description")}
      pinned={
        target === undefined ? undefined : (
          <PinnedField label={target.kind === "work-order" ? t("stock.issue.workOrder") : t("stock.issue.vehicle")}>
            {target.label}
          </PinnedField>
        )
      }
      ready={target !== undefined || assetId === undefined || (settled && branchCode !== undefined)}
    >
      {target === undefined && <VehicleField name="assetId" label={t("stock.issue.vehicle")} />}
      {target === undefined && repairs !== undefined && repairs.length > 0 && (
        <ChoiceField
          name="purpose"
          label={t("stock.issue.purpose")}
          stacked
          options={[
            ...repairs.map((repair) => ({
              value: repair.id,
              label: t("stock.issue.forRepair", {
                number: recordNumberText(t, "work_order", repair.number),
                description: repair.description,
              }),
            })),
            { value: VEHICLE_ONLY, label: t("stock.issue.vehicleOnly") },
          ]}
        />
      )}
      {target === undefined && failed && (
        <div data-slot="issue-repairs-unread">
          <Note tone="warning">{t("stock.issue.repairsUnread")}</Note>
        </div>
      )}
      <PartPicker
        label={t("stock.receive.part")}
        value={chosen}
        onChange={(next) => {
          setChosen(next);
          itemField.onChange(next?.id);
        }}
        canCreate={false}
        branchCode={branchCode}
        name={itemField.name}
        client={client}
        inputRef={itemField.ref}
        required
        error={itemState.error === undefined ? undefined : t("stock.issue.partRequired")}
      />
      <QuantityField
        name="quantity"
        label={t("stock.receive.quantity")}
        unit={chosen === null ? "" : unitWord(t, chosen.unit, typeof quantity === "number" ? quantity : undefined)}
        help={
          chosen === null || balance === undefined
            ? undefined
            : t("stock.issue.inStore", { quantity: balance, unit: unitWord(t, chosen.unit, balance) })
        }
      />
      {below && (
        <div data-slot="issue-below-balance">
          <Note tone="warning">{t("stock.issue.belowBalance", { balance, after: balance - quantity })}</Note>
        </div>
      )}
      <DateField name="economicDate" label={t("stock.issue.date")} />
    </FormLayout>
  );
}
