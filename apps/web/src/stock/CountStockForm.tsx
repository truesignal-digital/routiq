import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useController } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  countedQuantity,
  STOCK_COUNT_REASON_CODES,
  type CountStockPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, QuantityField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { useFollowShellBranch } from "../shell/branch-scope.js";
import { storeBalance } from "./IssuePartsForm.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canCreateParts } from "./permissions.js";
import { unitWord } from "./unit-word.js";
import { stockQueryKey, useInventoryItem } from "./useInventoryItems.js";

/**
 * The count as the form holds it. `systemQuantity` is what the store holds as
 * the form shows it, so the form can ask for a reason as soon as the count
 * differs; it is not sent: the server reads its own when the count arrives,
 * and refuses a missing reason itself (STOCK_COUNT_REASON_REQUIRED).
 */
const countPartsValues = z
  .object({
    itemId: z.uuid(),
    branchCode: z.string().min(1),
    countedQuantity,
    systemQuantity: z.number().int().optional(),
    reasonCode: z.enum(STOCK_COUNT_REASON_CODES).optional(),
    reasonText: z.string().trim().min(1).max(500).optional(),
  })
  .refine(
    (values) =>
      values.systemQuantity === undefined ||
      values.countedQuantity === values.systemQuantity ||
      values.reasonCode !== undefined,
    { path: ["reasonCode"], params: { message: "stock.count.reasonRequired" } },
  )
  .refine((values) => values.reasonCode !== "OTHER" || values.reasonText !== undefined, {
    path: ["reasonText"],
    params: { message: "stock.count.reasonTextRequired" },
  });
type CountPartsValues = z.infer<typeof countPartsValues>;

const OTHER_REASON = ["reasonText"];
const BOTH_REASONS = ["reasonCode", "reasonText"];

export function toCountStockPayload(countId: string, values: CountPartsValues): CountStockPayload {
  const differs = values.systemQuantity === undefined || values.countedQuantity !== values.systemQuantity;
  return {
    countId,
    itemId: values.itemId,
    branchCode: values.branchCode,
    countedQuantity: values.countedQuantity,
    ...(differs && values.reasonCode !== undefined ? { reasonCode: values.reasonCode } : {}),
    ...(differs && values.reasonCode === "OTHER" && values.reasonText !== undefined ? { reasonText: values.reasonText } : {}),
  };
}

/** A signed difference in words-free figures: "−2", "+3", "0". */
export function signedQuantity(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${-value}`;
  return "0";
}

export interface CountStockFormProps {
  part?: PartChoice | undefined;
  /** The counted store's branch, when the host knows it; otherwise the shell's. */
  branchCode?: string | undefined;
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Count a part (#759, docs/specs/stock.md "Forms"): the part and what is on
 * the shelf; once a number is typed, what the system says and, when they
 * differ, why. The system's number stays hidden until then, so nobody copies
 * it instead of counting. A count that differs waits for an Administrateur; the balance
 * changes only when it is approved. A count equal to the system is recorded
 * as checked.
 */
export function CountStockForm({ part, branchCode, surface, client = commandClient, onDone, onDismiss }: CountStockFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  const reference = useAssetRegistrationReference();
  const branches = reference.data?.branches ?? [];
  const [chosen, setChosen] = useState<PartChoice | null>(part ?? null);
  // Minted once per opening: a retry replays the same count.
  const [countId] = useState(() => crypto.randomUUID());
  const intent = useRef<CommandIntent<CountStockPayload> | undefined>(undefined);
  const item = useInventoryItem(chosen?.id);

  async function send(values: CountPartsValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<CountStockPayload>(client, "count-stock", 1);
    const result = await intent.current.submit(toCountStockPayload(countId, values));
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    return result;
  }

  const state = useCommandForm(countPartsValues, "count-stock", 1, {
    defaults: (): Partial<z.input<typeof countPartsValues>> => ({
      ...(part === undefined ? {} : { itemId: part.id }),
      branchCode: branchCode ?? "",
    }),
    success: (outcome) => ({ namespace: "stock", message: outcome.recordStatus === "APPROVED" ? "countMatched" : "counted" }),
    send,
    next: ({ branchCode: store, countedQuantity: shelf, systemQuantity }) =>
      store === "" || typeof shelf !== "number" || systemQuantity === undefined
        ? undefined
        : { after: "count-stock", branchCode: store, countMatches: shelf === systemQuantity },
    onDone,
    onDismiss,
    client,
  });

  const branchField = state.form.watch("branchCode") ?? "";
  useFollowShellBranch(branchCode === undefined ? branches : [], branchField, (code) =>
    state.form.setValue("branchCode", code, { shouldValidate: state.form.formState.isSubmitted }),
  );

  const { field: itemField, fieldState: itemState } = useController({ control: state.form.control, name: "itemId" });
  const counted = state.form.watch("countedQuantity");
  const reasonCode = state.form.watch("reasonCode");
  // Unknown until both the part and the store's branch are chosen.
  const system = chosen === null || branchField === "" ? undefined : storeBalance(item.data?.onHand, branchField);
  const typed = typeof counted === "number" ? counted : undefined;
  const difference = system === undefined || typed === undefined ? undefined : typed - system;
  // With the system's number unread the server decides, and may ask for the reason.
  const asksReason = typed !== undefined && difference !== 0;

  const { setValue } = state.form;
  useEffect(() => {
    setValue("systemQuantity", system);
  }, [setValue, system]);

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      title={label("count-stock")}
      alsoRequired={difference === undefined ? OTHER_REASON : BOTH_REASONS}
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
        name={itemField.name}
        inputRef={itemField.ref}
        required
        error={itemState.error === undefined ? undefined : t("stock.count.partRequired")}
      />
      {branchCode === undefined && branches.length > 1 && (
        <ChoiceField
          name="branchCode"
          label={t("stock.receive.branch")}
          options={branches.map((branch) => ({ value: branch.code, label: branch.name }))}
        />
      )}
      <QuantityField
        name="countedQuantity"
        label={t("stock.count.counted")}
        unit={chosen === null ? "" : unitWord(t, chosen.unit, typed)}
      />
      {chosen !== null && system !== undefined && difference !== undefined && (
        <div className="flex flex-col gap-1 text-sm">
          <p data-slot="count-system">
            <span className="text-muted-foreground">{t("stock.count.system")}</span>{" "}
            <span className="font-semibold tabular-nums">
              {t("stock.count.quantityUnit", { quantity: system, unit: unitWord(t, chosen.unit, system) })}
            </span>
          </p>
          <p data-slot="count-difference">
            <span className="text-muted-foreground">{t("stock.count.difference")}</span>{" "}
            <span className="font-semibold tabular-nums">{signedQuantity(difference)}</span>
          </p>
        </div>
      )}
      {asksReason && (
        <ChoiceField
          name="reasonCode"
          label={t("stock.count.reason")}
          placeholder={t("stock.count.reasonPlaceholder")}
          options={STOCK_COUNT_REASON_CODES.map((code) => ({ value: code, label: t(`stock.count.reasons.${code}`) }))}
        />
      )}
      {asksReason && reasonCode === "OTHER" && (
        <TextField name="reasonText" label={t("stock.count.reasonText")} maxLength={500} autoComplete="off" />
      )}
    </FormLayout>
  );
}
