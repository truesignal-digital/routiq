import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useController, useFieldArray, type Control } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { TRANSFER_ORDER_LINES_MAX, transferOrderLine, type SubmitTransferOrderPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, QuantityField } from "@/components/form/fields.js";
import { FormGroup, FormLayout } from "@/components/form/form-layout.js";
import { Button } from "@/components/ui/button";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { useFollowShellBranch } from "../shell/branch-scope.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canCreateParts } from "./permissions.js";
import { stockQueryKey } from "./useInventoryItems.js";

/** The transfer as the form holds it; `send` adds its id. */
const transferValues = z
  .object({
    sourceBranchCode: z.string().min(1),
    destinationBranchCode: z.string().min(1),
    lines: z.array(transferOrderLine).min(1).max(TRANSFER_ORDER_LINES_MAX),
  })
  .superRefine((values, context) => {
    if (values.sourceBranchCode === values.destinationBranchCode) {
      context.addIssue({
        code: "custom",
        path: ["destinationBranchCode"],
        params: { message: "stock.transfers.form.sameBranch" },
      });
    }
    const seen = new Set<string>();
    values.lines.forEach(({ itemId }, index) => {
      if (seen.has(itemId)) {
        context.addIssue({
          code: "custom",
          path: ["lines", index, "itemId"],
          params: { message: "stock.transfers.form.itemTwice" },
        });
      }
      seen.add(itemId);
    });
  });
type TransferInput = z.input<typeof transferValues>;
type TransferValues = z.output<typeof transferValues>;

/** A line nobody filled yet: its key exists, its item and quantity do not. */
const emptyLine = () => ({ lineKey: crypto.randomUUID() }) as TransferInput["lines"][number];

export interface TransferOrderFormProps {
  client?: CommandClient | undefined;
  /** The transfer sent, so the host can open it. */
  onDone?: ((transferId: string) => void) | undefined;
  onDismiss: () => void;
}

/**
 * Ask to move stock between the stores of two branches
 * (docs/specs/stock-management.md): it waits for a second person of the
 * sending branch, and moves nothing yet.
 */
export function TransferOrderForm({ client = commandClient, onDone, onDismiss }: TransferOrderFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const branches = useAssetRegistrationReference().data?.branches ?? [];
  const [transferId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<SubmitTransferOrderPayload> | undefined>(undefined);

  async function send(values: TransferValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<SubmitTransferOrderPayload>(client, "submit-transfer-order", 1);
    const result = await intent.current.submit({ transferId, ...values });
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    return result;
  }

  const state = useCommandForm<TransferInput, TransferValues>(transferValues, "submit-transfer-order", 1, {
    defaults: () => ({ sourceBranchCode: "", destinationBranchCode: "", lines: [emptyLine()] }),
    success: { namespace: "stock", message: "transferSubmitted" },
    send,
    onDone: () => onDone?.(transferId),
    onDismiss,
    client,
  });

  const { control, setValue, getValues } = state.form;
  const source = state.form.watch("sourceBranchCode");
  useFollowShellBranch(branches, source, (code) => setValue("sourceBranchCode", code));
  // With two branches, naming one end names the other.
  const other = branches.length === 2 ? branches.find((branch) => branch.code !== source)?.code : undefined;
  useEffect(() => {
    if (source === "" || other === undefined) return;
    if (getValues("destinationBranchCode") !== other) setValue("destinationBranchCode", other);
  }, [source, other, getValues, setValue]);

  const { fields, append, remove } = useFieldArray({ control, name: "lines", keyName: "rowKey" });
  const options = branches.map((branch) => ({ value: branch.code, label: branch.name }));

  return (
    <FormLayout
      kind="line-items"
      form={state}
      title={label("submit-transfer-order")}
      description={t("stock.transfers.form.description")}
    >
      <FormGroup title={t("stock.transfers.form.where")}>
        <ChoiceField name="sourceBranchCode" label={t("stock.transfers.form.from")} options={options} stacked={options.length > 2} />
        <ChoiceField name="destinationBranchCode" label={t("stock.transfers.form.to")} options={options} stacked={options.length > 2} />
      </FormGroup>
      <FormGroup title={t("stock.transfers.form.lines")}>
        {fields.map((field, index) => (
          <TransferLineRow
            key={field.rowKey}
            control={control}
            index={index}
            onRemove={fields.length > 1 ? () => remove(index) : undefined}
            client={client}
          />
        ))}
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={fields.length >= TRANSFER_ORDER_LINES_MAX}
          onClick={() => append(emptyLine(), { shouldFocus: false })}
        >
          <Plus className="size-4" aria-hidden />
          {t("stock.transfers.form.addLine")}
        </Button>
      </FormGroup>
    </FormLayout>
  );
}

function TransferLineRow({
  control,
  index,
  onRemove,
  client,
}: {
  control: Control<TransferInput, unknown, TransferValues>;
  index: number;
  onRemove: (() => void) | undefined;
  client: CommandClient;
}) {
  const { t } = useTranslation();
  const me = useMeContext();
  const [chosen, setChosen] = useState<PartChoice | null>(null);
  const { field, fieldState } = useController({ control, name: `lines.${index}.itemId` });
  const position = index + 1;

  return (
    <div data-slot="transfer-line" className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{t("stock.transfers.form.line", { position })}</span>
        {onRemove !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            aria-label={t("stock.transfers.form.removeLine", { position })}
            onClick={onRemove}
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      <PartPicker
        label={t("stock.transfers.form.item")}
        value={chosen}
        onChange={(next) => {
          setChosen(next);
          field.onChange(next?.id);
        }}
        canCreate={canCreateParts(me?.role)}
        client={client}
        inputRef={field.ref}
        required
        error={
          fieldState.error === undefined
            ? undefined
            : chosen === null
              ? t("stock.transfers.form.itemRequired")
              : fieldState.error.message
        }
      />
      <QuantityField
        name={`lines.${index}.quantity`}
        label={t("stock.transfers.form.quantity")}
        unit={chosen === null ? "" : t(`stock.units.${chosen.unit}`)}
      />
    </div>
  );
}
