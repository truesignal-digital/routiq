import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useController } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { stockQuantity, stockUnitPriceMinor, type RecordOpeningStockPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, MoneyField, NoteField, QuantityField } from "@/components/form/fields.js";
import { FormGroup, FormLayout, FormOptional, FormPair } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatMoney } from "@/lib/format.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { useFollowShellBranch } from "../shell/branch-scope.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canCreateParts } from "./permissions.js";
import { unitWord } from "./unit-word.js";
import { stockQueryKey } from "./useInventoryItems.js";

/** The opening receipt as the form holds it; `send` turns it into record-opening-stock's payload. */
const openingStockValues = z.object({
  itemId: z.uuid(),
  branchCode: z.string().min(1),
  quantity: stockQuantity,
  unitPriceMinor: stockUnitPriceMinor,
  economicDate: z.iso.date(),
  note: z.string().trim().min(1).max(500).optional(),
});
type OpeningStockValues = z.infer<typeof openingStockValues>;

export function toRecordOpeningStockPayload(movementId: string, values: OpeningStockValues): RecordOpeningStockPayload {
  return {
    movementId,
    itemId: values.itemId,
    branchCode: values.branchCode,
    quantity: values.quantity,
    unitPriceMinor: values.unitPriceMinor,
    economicDate: values.economicDate,
    ...(values.note === undefined ? {} : { note: values.note.trim() }),
  };
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface OpeningStockFormProps {
  /** The part, when the form opens from it; otherwise picked in the form. */
  part?: PartChoice | undefined;
  /** The branch whose store holds the parts, when the host knows it; otherwise the shell's. */
  branchCode?: string | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Record opening stock (docs/specs/stock.md, owner decision 2026-12-15): parts
 * already on the shelf when the company starts using Stock, with what one
 * cost. They go into the branch's store at that price, so the store's value
 * and the cost of parts later taken out are right from day one. Nothing is
 * written in Money: those parts were paid for before ROUTIQ. Direction and
 * the Administrateur record it; no supplier, payment or invoice.
 */
export function OpeningStockForm({ part, branchCode, client = commandClient, onDone, onDismiss }: OpeningStockFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  const reference = useAssetRegistrationReference();
  const branches = reference.data?.branches ?? [];
  const [chosen, setChosen] = useState<PartChoice | null>(part ?? null);
  // Minted once per opening of the form: a retry replays the same movement.
  const [movementId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<RecordOpeningStockPayload> | undefined>(undefined);

  async function send(values: OpeningStockValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<RecordOpeningStockPayload>(client, "record-opening-stock", 1);
    const result = await intent.current.submit(toRecordOpeningStockPayload(movementId, values));
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    return result;
  }

  const state = useCommandForm(openingStockValues, "record-opening-stock", 1, {
    defaults: (): Partial<z.input<typeof openingStockValues>> => ({
      ...(part === undefined ? {} : { itemId: part.id }),
      branchCode: branchCode ?? "",
      economicDate: today(),
    }),
    success: () => ({ namespace: "stock", message: "openingRecorded" }),
    send,
    onDone,
    onDismiss,
    client,
  });

  const branchField = state.form.watch("branchCode") ?? "";
  useFollowShellBranch(branchCode === undefined ? branches : [], branchField, (code) =>
    state.form.setValue("branchCode", code, { shouldValidate: state.form.formState.isSubmitted }),
  );

  const { field: itemField, fieldState: itemState } = useController({ control: state.form.control, name: "itemId" });
  const quantity = state.form.watch("quantity");
  const unitPrice = state.form.watch("unitPriceMinor");
  const total =
    typeof quantity === "number" && typeof unitPrice === "number" && quantity > 0 && unitPrice > 0
      ? quantity * unitPrice
      : undefined;
  const unit = chosen === null ? "" : unitWord(t, chosen.unit, typeof quantity === "number" ? quantity : undefined);

  return (
    <FormLayout
      kind="record"
      form={state}
      title={label("record-opening-stock")}
      description={t("stock.opening.description")}
    >
      <FormGroup title={t("stock.opening.groups.what")}>
        <PartPicker
          label={t("stock.receive.part")}
          value={chosen}
          onChange={(next) => {
            setChosen(next);
            itemField.onChange(next?.id);
          }}
          canCreate={canCreateParts(me?.role)}
          client={client}
          name={itemField.name}
          inputRef={itemField.ref}
          required
          error={itemState.error === undefined ? undefined : t("stock.opening.partRequired")}
        />
        <FormPair pair="quantity-unit-price">
          <QuantityField name="quantity" label={t("stock.opening.quantity")} unit={unit} />
          <MoneyField name="unitPriceMinor" label={t("stock.receive.unitPrice")} />
        </FormPair>
        <p data-slot="opening-total" className="text-sm">
          <span className="text-muted-foreground">{t("stock.opening.total")}</span>{" "}
          <span className="font-semibold tabular-nums">{total === undefined ? "" : formatMoney(total)}</span>
        </p>
        <DateField name="economicDate" label={t("stock.opening.date")} />
        {branchCode === undefined && branches.length > 1 && (
          <ChoiceField
            name="branchCode"
            label={t("stock.receive.branch")}
            options={branches.map((branch) => ({ value: branch.code, label: branch.name }))}
          />
        )}
      </FormGroup>
      <FormOptional>
        <NoteField name="note" label={t("stock.opening.note")} maxLength={500} />
      </FormOptional>
    </FormLayout>
  );
}
