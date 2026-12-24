import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useController } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { stockQuantity, type InventoryItemOnHand, type IssueStockPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { PinnedField } from "@/components/command-form.js";
import { DateField } from "@/components/form/date-fields.js";
import { QuantityField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { Note } from "@/vehicle/parts.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canCreateParts } from "./permissions.js";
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

export interface IssuePartsFormProps {
  target: IssueTarget;
  part?: PartChoice | undefined;
  surface?: "dialog" | "panel" | undefined;
  back?: CommandFormBack | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Issue parts (#758, docs/specs/stock.md "Forms"): one part, how many, and
 * the day, to a work order in progress or straight to a vehicle. The store's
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
  const me = useMeContext();
  const [chosen, setChosen] = useState<PartChoice | null>(part ?? null);
  // Minted once per opening: a retry replays the same issue.
  const [ids] = useState(() => ({ movementId: crypto.randomUUID(), entryId: crypto.randomUUID() }));
  const intent = useRef<CommandIntent<IssueStockPayload> | undefined>(undefined);
  const item = useInventoryItem(chosen?.id);

  async function send(values: IssuePartsValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<IssueStockPayload>(client, "issue-stock", 1);
    const result = await intent.current.submit(toIssueStockPayload(ids, target, values));
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    return result;
  }

  const state = useCommandForm(issuePartsValues, "issue-stock", 1, {
    defaults: (): Partial<z.input<typeof issuePartsValues>> => ({
      ...(part === undefined ? {} : { itemId: part.id }),
      economicDate: today(),
    }),
    success: { namespace: "stock", message: "issued" },
    send,
    onDone,
    onDismiss,
    client,
  });

  const { field: itemField, fieldState: itemState } = useController({ control: state.form.control, name: "itemId" });
  const quantity = state.form.watch("quantity");
  const unit = chosen === null ? "" : t(`stock.units.${chosen.unit}`);
  const balance = chosen === null ? undefined : storeBalance(item.data?.onHand, target.branchCode);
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
        <PinnedField label={target.kind === "work-order" ? t("stock.issue.workOrder") : t("stock.issue.vehicle")}>
          {target.label}
        </PinnedField>
      }
    >
      <PartPicker
        label={t("stock.receive.part")}
        value={chosen}
        onChange={(next) => {
          setChosen(next);
          itemField.onChange(next?.id);
        }}
        canCreate={canCreateParts(me?.role)}
        client={client}
        inputRef={itemField.ref}
        required
        error={itemState.error === undefined ? undefined : t("stock.issue.partRequired")}
      />
      <QuantityField
        name="quantity"
        label={t("stock.receive.quantity")}
        unit={unit}
        help={balance === undefined ? undefined : t("stock.issue.inStore", { quantity: balance, unit })}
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
