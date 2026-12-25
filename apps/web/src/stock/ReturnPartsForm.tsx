import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { stockQuantity, type ReturnStockPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { DateField } from "@/components/form/date-fields.js";
import { QuantityField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import type { PartChoice } from "./PartForms.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { unitWord } from "./unit-word.js";

const returnPartsValues = z.object({
  quantity: stockQuantity,
  economicDate: z.iso.date(),
});
type ReturnPartsValues = z.infer<typeof returnPartsValues>;

/** The issue parts come back from: how many left the store, and how many already came back. */
export interface ReturnableIssue {
  id: string;
  item: PartChoice;
  /** Parts issued, as a positive count. */
  issued: number;
  returned: number;
  /** The vehicle or work order it went to, in words. */
  target: string;
}

/** What may still come back of an issue. */
export function remainingOf(issue: Pick<ReturnableIssue, "issued" | "returned">): number {
  return Math.max(0, issue.issued - issue.returned);
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface ReturnPartsFormProps {
  issue: ReturnableIssue;
  surface?: "dialog" | "panel" | undefined;
  back?: CommandFormBack | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Return parts (#758): parts of one issue that were not fitted go back to the
 * store. At most what is still out; the vehicle's cost goes down by the same
 * share of the issue's cost.
 */
export function ReturnPartsForm({ issue, surface, back, client = commandClient, onDone, onDismiss }: ReturnPartsFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [ids] = useState(() => ({ movementId: crypto.randomUUID(), entryId: crypto.randomUUID() }));
  const intent = useRef<CommandIntent<ReturnStockPayload> | undefined>(undefined);
  const remaining = remainingOf(issue);
  const unit = (quantity: number | undefined) => unitWord(t, issue.item.unit, quantity);

  async function send(values: ReturnPartsValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<ReturnStockPayload>(client, "return-stock", 1);
    const result = await intent.current.submit({
      ...ids,
      issueMovementId: issue.id,
      quantity: values.quantity,
      economicDate: values.economicDate,
    });
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    return result;
  }

  const state = useCommandForm(returnPartsValues, "return-stock", 1, {
    defaults: (): Partial<z.input<typeof returnPartsValues>> => ({ economicDate: today() }),
    success: { namespace: "stock", message: "returned" },
    send,
    onDone,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      back={back}
      title={label("return-stock")}
      description={t("stock.return.description", { part: issue.item.name, target: issue.target })}
    >
      <QuantityField
        name="quantity"
        label={t("stock.receive.quantity")}
        unit={unit(state.form.watch("quantity"))}
        help={t("stock.return.remaining", { remaining, unit: unit(remaining) })}
      />
      <DateField name="economicDate" label={t("stock.return.date")} />
    </FormLayout>
  );
}
