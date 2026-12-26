import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useController, useFieldArray, useWatch, type UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  TRANSFER_ORDER_LINES_MAX,
  transferOrderLine,
  type SubmitTransferOrderPayload,
  type TransferOrderListResponse,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, QuantityField } from "@/components/form/fields.js";
import { FormGroup, FormLayout } from "@/components/form/form-layout.js";
import { Button } from "@/components/ui/button";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useFollowShellBranch } from "../shell/branch-scope.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { unitWord } from "./unit-word.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { useTransferAvailability } from "./useTransferOrders.js";

/**
 * A line and what the sending store can give of its item, once that is read:
 * an unread or failed answer leaves the quantity to the server's own check.
 */
const transferLine = transferOrderLine
  .extend({ available: z.number().optional() })
  .superRefine(({ quantity, available }, context) => {
    if (available === undefined || quantity <= available) return;
    context.addIssue({
      code: "custom",
      path: ["quantity"],
      params: { message: "stock.transfers.form.overAvailable", available },
    });
  });

/** The transfer as the form holds it; `send` adds its id. */
const transferValues = z
  .object({
    sourceBranchCode: z.string().min(1),
    destinationBranchCode: z.string().min(1),
    lines: z.array(transferLine).min(1).max(TRANSFER_ORDER_LINES_MAX),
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
type TransferForm = UseFormReturn<TransferInput, unknown, TransferValues>;
type TransferBranch = TransferOrderListResponse["companyBranches"][number];

/**
 * Where stock leaving `source` may go. One end must be a branch the viewer
 * holds: another branch's stock can only come to one of theirs.
 */
function destinationsFrom(branches: readonly TransferBranch[], source: string): TransferBranch[] {
  const sourceIsMine = branches.find((branch) => branch.code === source)?.held ?? true;
  return branches.filter((branch) => branch.code !== source && (sourceIsMine || branch.held));
}

/** A line nobody filled yet: its key exists, its item and quantity do not. */
const emptyLine = () => ({ lineKey: crypto.randomUUID() }) as TransferInput["lines"][number];

export interface TransferOrderFormProps {
  /** Every branch of the company: the other end is often one the viewer does not hold. */
  branches: readonly TransferBranch[];
  /** `panel` when the host already holds the dialog. */
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  /** The transfer sent, so the host can open it. Called as the form closes, after its confirmation was read. */
  onDone?: ((transferId: string) => void) | undefined;
  onDismiss: () => void;
}

/**
 * Ask to move stock between the stores of two branches
 * (docs/specs/stock-management.md): it waits for a second person of the
 * sending branch, and moves nothing yet.
 */
export function TransferOrderForm({ branches, surface, client = commandClient, onDone, onDismiss }: TransferOrderFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [transferId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<SubmitTransferOrderPayload> | undefined>(undefined);
  const sent = useRef(false);

  async function send(values: TransferValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<SubmitTransferOrderPayload>(client, "submit-transfer-order", 1);
    const lines = values.lines.map(({ lineKey, itemId, quantity }) => ({ lineKey, itemId, quantity }));
    const result = await intent.current.submit({ transferId, ...values, lines });
    // Refused for stock that has gone since: the lines say what is left now.
    if (result.ok || result.code === "TRANSFER_OVER_AVAILABLE") {
      await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    }
    return result;
  }

  const state = useCommandForm<TransferInput, TransferValues>(transferValues, "submit-transfer-order", 1, {
    defaults: () => ({ sourceBranchCode: "", destinationBranchCode: "", lines: [emptyLine()] }),
    success: { namespace: "stock", message: "transferSubmitted" },
    send,
    next: ({ sourceBranchCode }) =>
      sourceBranchCode === "" ? undefined : { after: "submit-transfer-order", branchCode: sourceBranchCode },
    onDone: () => {
      sent.current = true;
    },
    onDismiss: () => {
      onDismiss();
      if (sent.current) onDone?.(transferId);
    },
    client,
  });

  const { control, setValue, getValues } = state.form;
  const source = state.form.watch("sourceBranchCode");
  useFollowShellBranch(branches, source, (code) => setValue("sourceBranchCode", code));
  const destinations = destinationsFrom(branches, source);
  // The one branch left is the answer; a branch no longer offered is not.
  const only = source !== "" && destinations.length === 1 ? destinations[0]?.code : undefined;
  const offered = destinations.map((branch) => branch.code).join(" ");
  useEffect(() => {
    const chosen = getValues("destinationBranchCode");
    const next = only ?? (offered.split(" ").includes(chosen) ? chosen : "");
    if (next !== chosen) setValue("destinationBranchCode", next);
  }, [only, offered, getValues, setValue]);

  const { fields, append, remove } = useFieldArray({ control, name: "lines", keyName: "rowKey" });
  const sourceBranch = branches.find((branch) => branch.code === source);
  const optionsOf = (list: readonly TransferBranch[]) =>
    list.map((branch) => ({ value: branch.code, label: branch.name }));

  return (
    <FormLayout
      kind="line-items"
      form={state}
      surface={surface}
      title={label("submit-transfer-order")}
    >
      <FormGroup title={t("stock.transfers.form.where")}>
        <ChoiceField
          name="sourceBranchCode"
          label={t("stock.transfers.form.from")}
          options={optionsOf(branches)}
          stacked={branches.length > 2}
        />
        <ChoiceField
          name="destinationBranchCode"
          label={t("stock.transfers.form.to")}
          options={optionsOf(destinations)}
          stacked={destinations.length > 2}
          help={sourceBranch?.held === false ? t("stock.transfers.form.toOwnOnly") : undefined}
        />
      </FormGroup>
      <FormGroup title={t("stock.transfers.form.lines")}>
        {fields.map((field, index) => (
          <TransferLineRow
            key={field.rowKey}
            form={state.form}
            source={sourceBranch}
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
  form,
  source,
  index,
  onRemove,
  client,
}: {
  form: TransferForm;
  source: TransferBranch | undefined;
  index: number;
  onRemove: (() => void) | undefined;
  client: CommandClient;
}) {
  const { t } = useTranslation();
  const { control, setValue, trigger } = form;
  const [chosen, setChosen] = useState<PartChoice | null>(null);
  const { field, fieldState } = useController({ control, name: `lines.${index}.itemId` });
  const position = index + 1;

  const stock = useTransferAvailability(source?.code ?? "", chosen?.id);
  const available = stock.isError ? undefined : stock.data?.available;
  const quantity = useWatch({ control, name: `lines.${index}.quantity` });
  const over = available !== undefined && quantity > available;
  // Said while the quantity is typed, not once the whole form is filled.
  const wasOver = useRef(false);
  useEffect(() => {
    setValue(`lines.${index}.available`, available);
    if (over || wasOver.current) void trigger(`lines.${index}.quantity`);
    wasOver.current = over;
  }, [index, available, over, quantity, setValue, trigger]);
  const branch = source?.name ?? "";
  const stockLine =
    source === undefined || chosen === null
      ? undefined
      : available !== undefined
        ? t("stock.transfers.form.available", { branch, available })
        : t(stock.isFetching ? "stock.transfers.form.checking" : "stock.transfers.form.notChecked", { branch });

  return (
    <div data-slot="transfer-line" className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3">
      {onRemove !== undefined && (
        <div className="flex min-h-8 items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t("stock.transfers.form.line", { position })}</span>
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
        </div>
      )}
      <PartPicker
        label={t("stock.transfers.form.item")}
        value={chosen}
        onChange={(next) => {
          setChosen(next);
          field.onChange(next?.id);
        }}
        canCreate={false}
        name={field.name}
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
        unit={chosen === null ? "" : unitWord(t, chosen.unit, typeof quantity === "number" ? quantity : undefined)}
        help={stockLine}
      />
    </div>
  );
}
