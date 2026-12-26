import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useController } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  countedQuantity,
  STOCK_COUNT_REASON_CODES,
  type CountStockPayloadV2,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, QuantityField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { ErrorState } from "@/components/page";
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
 * The count as the form holds it. `systemQuantity` is what the form shows the
 * store to hold, so the form can ask for a reason as soon as the count
 * differs. It is sent with the count: the server refuses the count when the
 * store holds something else by then (STOCK_COUNT_STALE).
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
  .refine((values) => values.systemQuantity !== undefined, {
    path: ["countedQuantity"],
    params: { message: "stock.count.systemUnknown" },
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

/** The form shows them only once the count differs, and then they are required. */
const REASONS = ["reasonCode", "reasonText"];

export function toCountStockPayload(
  countId: string,
  values: CountPartsValues & { systemQuantity: number },
): CountStockPayloadV2 {
  const differs = values.countedQuantity !== values.systemQuantity;
  return {
    countId,
    itemId: values.itemId,
    branchCode: values.branchCode,
    countedQuantity: values.countedQuantity,
    shownQuantity: values.systemQuantity,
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
 * as checked. The system's number, once shown, stays: a read that finds the
 * store changed must not turn "one lost" into "one found" under the person. The
 * server then refuses the count, and the form keeps the number without its
 * reason, shows what the store holds now and asks to count again.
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
  const intent = useRef<CommandIntent<CountStockPayloadV2> | undefined>(undefined);
  const item = useInventoryItem(chosen?.id);
  // The system's number the person counts against, until the server refuses it.
  const [shown, setShown] = useState<{ itemId: string; branchCode: string; quantity: number } | undefined>(undefined);

  async function send(values: CountPartsValues): Promise<CommandFormSent> {
    const { systemQuantity } = values;
    if (systemQuantity === undefined) throw new Error("count-stock needs the quantity the form showed");
    intent.current ??= createCommandIntent<CountStockPayloadV2>(client, "count-stock", 2);
    const result = await intent.current.submit(toCountStockPayload(countId, { ...values, systemQuantity }));
    if (!result.ok && result.code !== "STOCK_COUNT_STALE") return result;
    if (!result.ok) {
      const onHand = result.metadata?.["onHandQuantity"];
      if (typeof onHand === "number") setShown({ itemId: values.itemId, branchCode: values.branchCode, quantity: onHand });
      // The reason explained a difference that no longer exists.
      state.form.setValue("reasonCode", undefined);
      state.form.setValue("reasonText", undefined);
    }
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    // The shared sentence for this code speaks to whoever decides a saved count; this one was never saved.
    return result.ok ? result : { ok: false, code: "countStoreChanged" };
  }

  const state = useCommandForm(countPartsValues, "count-stock", 2, {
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
  const known = chosen !== null && branchField !== "";
  const itemId = chosen?.id;
  const system = !known
    ? undefined
    : shown !== undefined && shown.itemId === itemId && shown.branchCode === branchField
      ? shown.quantity
      : storeBalance(item.data?.onHand, branchField);
  const typed = typeof counted === "number" ? counted : undefined;
  const difference = system === undefined || typed === undefined ? undefined : typed - system;
  const asksReason = difference !== undefined && difference !== 0;

  const showing = typed !== undefined;
  useEffect(() => {
    if (showing && itemId !== undefined && system !== undefined) setShown({ itemId, branchCode: branchField, quantity: system });
  }, [showing, itemId, branchField, system]);

  const { setValue, trigger } = state.form;
  const waited = state.form.formState.errors.countedQuantity !== undefined;
  useEffect(() => {
    setValue("systemQuantity", system);
    if (system !== undefined && waited) void trigger("countedQuantity");
  }, [setValue, trigger, system, waited]);

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      title={label("count-stock")}
      alsoRequired={REASONS}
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
      {known && system === undefined && item.isError && (
        <ErrorState
          className="py-4"
          message={t("stock.count.systemFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void item.refetch()}
        />
      )}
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
