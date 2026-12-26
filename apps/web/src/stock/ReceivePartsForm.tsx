import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useController } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  STOCK_PAYMENT_METHODS,
  stockQuantity,
  stockUnitPriceMinor,
  type ReceiveStockPayloadV2,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, FileField, MoneyField, QuantityField, TextField } from "@/components/form/fields.js";
import { FormGroup, FormLayout, FormOptional, FormPair } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { useFollowShellBranch } from "../shell/branch-scope.js";
import { SupplierField } from "../suppliers/SupplierField.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canCreateParts } from "./permissions.js";
import { unitWord } from "./unit-word.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { useStockOpenWork } from "./useStockOpenWork.js";
import { Note } from "../vehicle/parts.js";

const isoDay = z.iso.date();

/** The category receive-stock books its invoice under. */
const STOCK_PURCHASE_CATEGORY = "STOCK_PURCHASE";

/** The receipt as the form holds it; `send` turns it into receive-stock's payload. */
const receivePartsValues = z
  .object({
    itemId: z.uuid(),
    branchCode: z.string().min(1),
    quantity: stockQuantity,
    unitPriceMinor: stockUnitPriceMinor,
    economicDate: isoDay,
    supplierId: z.uuid(),
    paymentMethod: z.enum(STOCK_PAYMENT_METHODS),
    /** The invoice photo; it travels on the envelope as `sourceArtifactIds`. */
    invoice: z.array(z.uuid()),
    warrantyStartDate: isoDay.optional(),
    warrantyEndDate: isoDay.optional(),
    warrantyKmLimit: z.number().int().positive().max(10_000_000).optional(),
    paymentReference: z.string().trim().min(1).max(160).optional(),
  })
  .refine(
    (values) =>
      values.warrantyStartDate === undefined ||
      values.warrantyEndDate === undefined ||
      values.warrantyStartDate <= values.warrantyEndDate,
    { path: ["warrantyEndDate"] },
  );
type ReceivePartsValues = z.infer<typeof receivePartsValues>;

export function toReceiveStockPayload(
  ids: { movementId: string; entryId: string },
  values: ReceivePartsValues,
): ReceiveStockPayloadV2 {
  return {
    ...ids,
    itemId: values.itemId,
    branchCode: values.branchCode,
    quantity: values.quantity,
    unitPriceMinor: values.unitPriceMinor,
    economicDate: values.economicDate,
    supplierId: values.supplierId,
    paymentMethod: values.paymentMethod,
    ...(values.paymentReference === undefined ? {} : { paymentReference: values.paymentReference.trim() }),
    ...(values.warrantyStartDate === undefined ? {} : { warrantyStartDate: values.warrantyStartDate }),
    ...(values.warrantyEndDate === undefined ? {} : { warrantyEndDate: values.warrantyEndDate }),
    ...(values.warrantyKmLimit === undefined ? {} : { warrantyKmLimit: values.warrantyKmLimit }),
  };
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface ReceivePartsFormProps {
  /** The part, when the form opens from it; otherwise picked in the form. */
  part?: PartChoice | undefined;
  /** The receiving branch, when the host knows it; otherwise the shell's. */
  branchCode?: string | undefined;
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/** More than these are a list to open, not one to read in a form. */
const ORDERS_NAMED = 3;

/** Goods that answer an order are received there, or the order would wait for them for ever. */
function WaitingOrders() {
  const { t } = useTranslation();
  const orders = (useStockOpenWork().data?.items ?? []).filter((item) => item.step === "RECEIVE_ORDER" && item.canAct);
  if (orders.length === 0) return null;
  const links =
    orders.length > ORDERS_NAMED
      ? [{ to: "/stock/orders", text: t("stock.page.tabs.orders") }]
      : orders.map((order) => ({
          to: `/stock/orders/${order.id}`,
          text: [recordNumberText(t, "purchase_order", order.number), order.order?.supplierName].filter(Boolean).join(" · "),
        }));
  return (
    <Note>
      {t("stock.receive.orderWaits", { count: orders.length })}
      {links.map(({ to, text }) => (
        <Link key={to} to={to} className="flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
          {text}
        </Link>
      ))}
    </Note>
  );
}

/**
 * Receive parts (#757, docs/specs/stock.md "Forms"): one part per receipt,
 * its quantity and unit price with the total shown, the date, the supplier
 * from the list (created in place when missing), how it was paid and the invoice photo; the warranty folds under "More
 * details". The parts go into the branch's store; the invoice is an expense
 * in Money that waits for approval above the band, which the toast says.
 */
export function ReceivePartsForm({
  part,
  branchCode,
  surface,
  client = commandClient,
  onDone,
  onDismiss,
}: ReceivePartsFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  const reference = useAssetRegistrationReference();
  const branches = reference.data?.branches ?? [];
  const [chosen, setChosen] = useState<PartChoice | null>(part ?? null);
  // Minted once per opening: a retry replays the same receipt and invoice.
  const [ids] = useState(() => ({ movementId: crypto.randomUUID(), entryId: crypto.randomUUID() }));
  const intent = useRef<CommandIntent<ReceiveStockPayloadV2> | undefined>(undefined);

  async function send(values: ReceivePartsValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<ReceiveStockPayloadV2>(client, "receive-stock", 2);
    const result = await intent.current.submit(
      toReceiveStockPayload(ids, values),
      values.invoice.length > 0 ? { sourceArtifactIds: values.invoice } : {},
    );
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance"] });
    return result;
  }

  const state = useCommandForm(receivePartsValues, "receive-stock", 2, {
    defaults: () => ({
      ...(part === undefined ? {} : { itemId: part.id }),
      branchCode: branchCode ?? "",
      economicDate: today(),
      paymentMethod: "CASH" as const,
      invoice: [],
    }),
    // Above the band the invoice waits in Money: the toast says so instead
    // of claiming the money was booked.
    success: (outcome, { quantity: received }) => ({
      namespace: "stock",
      message: outcome.children?.some((child) => child.status === "SUBMITTED") ? "receivedInvoiceWaits" : "received",
      values: {
        quantity: received,
        unit: chosen === null ? "" : unitWord(t, chosen.unit, received),
        item: chosen?.name ?? "",
      },
    }),
    send,
    // The invoice is judged by the rules of an expense for stock.
    next: ({ quantity: count, unitPriceMinor: price, branchCode: store }) =>
      typeof count !== "number" || typeof price !== "number" || !store
        ? undefined
        : { after: "record-expense", amountMinor: count * price, branchCode: store, categoryCode: STOCK_PURCHASE_CATEGORY },
    onDone,
    onDismiss,
    client,
  });

  const branchField = state.form.watch("branchCode");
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
      surface={surface}
      title={label("receive-stock")}
      description={t("stock.receive.description")}
    >
      <FormGroup title={t("stock.receive.groups.what")}>
        <WaitingOrders />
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
          error={itemState.error === undefined ? undefined : t("stock.receive.partRequired")}
        />
        <FormPair pair="quantity-unit-price">
          <QuantityField name="quantity" label={t("stock.receive.quantity")} unit={unit} />
          <MoneyField name="unitPriceMinor" label={t("stock.receive.unitPrice")} />
        </FormPair>
        <p data-slot="receipt-total" className="text-sm">
          <span className="text-muted-foreground">{t("stock.receive.total")}</span>{" "}
          <span className="font-semibold tabular-nums">{total === undefined ? "" : formatMoney(total)}</span>
        </p>
        <DateField name="economicDate" label={t("stock.receive.date")} />
        {branchCode === undefined && branches.length > 1 && (
          <ChoiceField
            name="branchCode"
            label={t("stock.receive.branch")}
            options={branches.map((branch) => ({ value: branch.code, label: branch.name }))}
          />
        )}
      </FormGroup>
      <FormGroup title={t("stock.receive.groups.invoice")}>
        <SupplierField name="supplierId" label={t("stock.receive.supplier")} defaultKind="PARTS_SELLER" client={client} />
        <ChoiceField
          name="paymentMethod"
          label={t("stock.receive.paymentMethod")}
          options={STOCK_PAYMENT_METHODS.map((method) => ({
            value: method,
            label: t(`finance.record.paymentMethods.${method.toLowerCase()}`),
          }))}
        />
        <FileField name="invoice" label={t("stock.receive.invoice")} camera />
      </FormGroup>
      <FormOptional>
        <FormPair pair="issued-expires">
          <DateField name="warrantyStartDate" label={t("stock.receive.warrantyStart")} />
          <DateField name="warrantyEndDate" label={t("stock.receive.warrantyEnd")} quickDays={false} />
        </FormPair>
        <QuantityField name="warrantyKmLimit" label={t("stock.receive.warrantyKm")} unit={t("stock.receive.kmUnit")} />
        <TextField name="paymentReference" label={t("stock.receive.paymentReference")} maxLength={160} />
      </FormOptional>
    </FormLayout>
  );
}
