import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useController, useFieldArray, useWatch, type UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  PURCHASE_ORDER_LINES_MAX,
  purchaseOrderLine,
  purchaseOrderTotal,
  type PurchaseExpectedItem,
  type PurchaseLastPrice,
  type PurchaseOrderDetail,
  type SubmitPurchaseOrderPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, MoneyField, QuantityField } from "@/components/form/fields.js";
import { FormGroup, FormLayout, FormPair } from "@/components/form/form-layout.js";
import { Button } from "@/components/ui/button";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { formatDate, formatDayMonth, formatMoney } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";
import { useFollowShellBranch } from "../shell/branch-scope.js";
import type { PartChoice } from "../stock/PartForms.js";
import { PartPicker } from "../stock/PartPicker.js";
import { canCreateParts } from "../stock/permissions.js";
import { stockQueryKey } from "../stock/useInventoryItems.js";
import { SupplierField } from "../suppliers/SupplierField.js";
import { AlreadyOnOrder } from "./OnOrder.js";
import { useExpectedOnOpening, useLastPurchasePrices } from "./usePurchaseOrders.js";
import { unitWord } from "../stock/unit-word.js";

/** The order as the form holds it; `send` adds the ids. */
const purchaseOrderValues = z.object({
  supplierId: z.uuid(),
  branchCode: z.string().min(1),
  lines: z.array(purchaseOrderLine).min(1).max(PURCHASE_ORDER_LINES_MAX),
});
type PurchaseOrderInput = z.input<typeof purchaseOrderValues>;
type PurchaseOrderValues = z.output<typeof purchaseOrderValues>;
type LineInput = PurchaseOrderInput["lines"][number];

/** A line nobody filled yet: its key exists, its item, quantity and price do not. */
const emptyLine = () => ({ lineKey: crypto.randomUUID() }) as LineInput;

function lineTotal(line: Partial<LineInput> | undefined): number | undefined {
  const { quantity, unitPriceMinor } = line ?? {};
  if (typeof quantity !== "number" || typeof unitPriceMinor !== "number" || quantity <= 0) return undefined;
  return quantity * unitPriceMinor;
}

/** What a new order already knows when it opens: the item in view, and the branch whose store holds it. */
export interface PurchaseOrderStart {
  item?: PartChoice | undefined;
  branchCode?: string | undefined;
}

export interface PurchaseOrderFormProps {
  /** A rejected order to correct; otherwise the form opens a new one. */
  order?: PurchaseOrderDetail | undefined;
  start?: PurchaseOrderStart | undefined;
  /** `panel` when the host already holds the dialog. */
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  /** The order sent, so the host can open it. Called as the form closes, after its confirmation was read. */
  onDone?: ((orderId: string) => void) | undefined;
  onDismiss: () => void;
}

/**
 * Ask to buy (docs/specs/stock-management.md): the supplier, the branch whose
 * store takes the items, and one line per item with its quantity and quoted
 * price. It waits for a second person; the same form corrects a rejected
 * order, which adds a version to it.
 */
export function PurchaseOrderForm({
  order,
  start,
  surface,
  client = commandClient,
  onDone,
  onDismiss,
}: PurchaseOrderFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const recordNumber = useRecordNumber();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const reference = useAssetRegistrationReference();
  const branches = reference.data?.branches ?? [];
  // Minted once per opening: a retry replays the same order and version.
  const [ids] = useState(() => ({ orderId: order?.id ?? crypto.randomUUID(), revisionId: crypto.randomUUID() }));
  const intent = useRef<CommandIntent<SubmitPurchaseOrderPayload> | undefined>(undefined);
  const sent = useRef(false);

  async function send(values: PurchaseOrderValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<SubmitPurchaseOrderPayload>(client, "submit-purchase-order", 1);
    const result = await intent.current.submit(
      { ...ids, ...values },
      order === undefined ? {} : { expectedVersion: order.rowVersion },
    );
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    return result;
  }

  const state = useCommandForm<PurchaseOrderInput, PurchaseOrderValues>(purchaseOrderValues, "submit-purchase-order", 1, {
    defaults: () => ({
      branchCode: order?.branch.code ?? start?.branchCode ?? "",
      ...(order === undefined ? {} : { supplierId: order.supplier.id }),
      lines:
        order === undefined
          ? [start?.item === undefined ? emptyLine() : { ...emptyLine(), itemId: start.item.id }]
          : order.lines.map(({ lineKey, item, quantity, unitPriceMinor }) => ({
              lineKey,
              itemId: item.id,
              quantity,
              unitPriceMinor,
            })),
    }),
    success: { namespace: "stock", message: "orderSubmitted" },
    send,
    next: (values) =>
      values.branchCode === ""
        ? undefined
        : {
            after: "submit-purchase-order",
            branchCode: values.branchCode,
            amountMinor: values.lines.reduce((sum, line) => sum + (lineTotal(line) ?? 0), 0),
          },
    onDone: () => {
      sent.current = true;
    },
    onDismiss: () => {
      onDismiss();
      if (sent.current) onDone?.(ids.orderId);
    },
    client,
  });

  const { control } = state.form;
  const branchField = state.form.watch("branchCode");
  useFollowShellBranch(order === undefined ? branches : [], branchField, (code) =>
    state.form.setValue("branchCode", code, { shouldValidate: state.form.formState.isSubmitted }),
  );
  const { fields, append, remove } = useFieldArray({ control, name: "lines", keyName: "rowKey" });
  const lines = state.form.watch("lines");
  const lastPrices = useLastPurchasePrices(state.form.watch("supplierId")).data;
  const expected = useExpectedOnOpening(branches.find(({ code }) => code === branchField)?.id ?? ALL_BRANCHES);
  const complete = lines.length > 0 && lines.every((line) => lineTotal(line) !== undefined);

  return (
    <FormLayout
      kind="line-items"
      form={state}
      surface={surface}
      title={
        order === undefined
          ? label("submit-purchase-order")
          : t("stock.orders.form.correctTitle", { number: recordNumber("purchase_order", order.orderNumber) })
      }
      description={order === undefined ? undefined : t("stock.orders.form.correctDescription")}
    >
      <FormGroup title={t("stock.orders.form.who")}>
        <SupplierField
          name="supplierId"
          label={t("stock.orders.form.supplier")}
          defaultKind="PARTS_SELLER"
          client={client}
        />
        {order === undefined && branches.length > 1 && (
          <ChoiceField
            name="branchCode"
            label={t("stock.orders.form.branch")}
            options={branches.map((branch) => ({ value: branch.code, label: branch.name }))}
          />
        )}
      </FormGroup>
      <FormGroup title={t("stock.orders.form.lines")}>
        {fields.map((field, index) => (
          <OrderLineRow
            key={field.rowKey}
            form={state.form}
            index={index}
            lastPrices={lastPrices}
            expected={expected.data}
            expectedUnknown={expected.isError}
            item={
              order === undefined
                ? field.itemId === start?.item?.id ? start?.item : undefined
                : order.lines.find((line) => line.lineKey === field.lineKey)?.item
            }
            total={lineTotal(lines[index])}
            onRemove={fields.length > 1 ? () => remove(index) : undefined}
            client={client}
          />
        ))}
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={fields.length >= PURCHASE_ORDER_LINES_MAX}
          onClick={() => append(emptyLine(), { shouldFocus: false })}
        >
          <Plus className="size-4" aria-hidden />
          {t("stock.orders.form.addLine")}
        </Button>
        <p data-slot="order-total" className="flex items-baseline justify-between gap-4 border-t pt-3 text-sm">
          <span className="font-medium">{t("stock.orders.form.total")}</span>
          <span className="text-base font-semibold tabular-nums">
            {complete ? formatMoney(Number(purchaseOrderTotal(lines))) : ""}
          </span>
        </p>
      </FormGroup>
    </FormLayout>
  );
}

/** "Last price: 125 000 FCFA, 3 Dec", with the year once it is not this one. */
function LastPrice({ price }: { price: PurchaseLastPrice }) {
  const { t } = useTranslation();
  const amount = formatMoney(price.unitPriceMinor);
  const sent = new Date(price.submittedAt);
  const date =
    sent.getFullYear() === new Date().getFullYear()
      ? formatDayMonth(sent, undefined, { month: "short" })
      : formatDate(sent, undefined, "short");
  const [before, after] = t("stock.orders.form.lastPrice", { amount, date }).split(amount);
  return (
    <p data-slot="last-price" className="-mt-1 text-end text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">
      {before}
      <span className="font-medium text-foreground">{amount}</span>
      {after}
    </p>
  );
}

/**
 * One item with its quantity and price. The price starts from the last
 * approved order to the supplier and follows it until somebody types one.
 */
function OrderLineRow({
  form,
  index,
  lastPrices,
  expected,
  expectedUnknown,
  item,
  total,
  onRemove,
  client,
}: {
  form: UseFormReturn<PurchaseOrderInput, unknown, PurchaseOrderValues>;
  index: number;
  lastPrices: readonly PurchaseLastPrice[] | undefined;
  /** What the chosen branch already waits for. */
  expected: readonly PurchaseExpectedItem[] | undefined;
  expectedUnknown: boolean;
  /** The item the line starts from. */
  item: PartChoice | undefined;
  total: number | undefined;
  onRemove: (() => void) | undefined;
  client: CommandClient;
}) {
  const { t } = useTranslation();
  const me = useMeContext();
  const [chosen, setChosen] = useState<PartChoice | null>(item ?? null);
  const { field, fieldState } = useController({ control: form.control, name: `lines.${index}.itemId` });
  const quantity = useWatch({ control: form.control, name: `lines.${index}.quantity` });
  const position = index + 1;
  const priceName = `lines.${index}.unitPriceMinor` as const;
  const last = lastPrices?.find((price) => price.itemId === chosen?.id);
  const coming = expected?.find(({ itemId }) => itemId === chosen?.id);
  const lastPriceMinor = last?.unitPriceMinor;
  // Refs, so an answer that lands while somebody types sees the typing.
  const priceTyped = useRef(form.getValues(priceName) !== undefined);
  const pricedItemId = useRef(item?.id);

  useEffect(() => {
    if (priceTyped.current || Object.is(form.getValues(priceName), lastPriceMinor)) return;
    // The form holds an empty amount as undefined, which its input type leaves out.
    form.setValue(priceName, lastPriceMinor as number, { shouldValidate: form.formState.isSubmitted });
  }, [form, priceName, lastPriceMinor, chosen?.id]);

  return (
    <div data-slot="order-line" className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3">
      {onRemove !== undefined && (
        <div className="flex min-h-8 items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t("stock.orders.form.line", { position })}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            aria-label={t("stock.orders.form.removeLine", { position })}
            onClick={onRemove}
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      )}
      <PartPicker
        label={t("stock.orders.form.item")}
        value={chosen}
        onChange={(next) => {
          if (next !== null) {
            // Another item's price means nothing here, typed or not.
            if (pricedItemId.current !== undefined && pricedItemId.current !== next.id) priceTyped.current = false;
            pricedItemId.current = next.id;
          }
          setChosen(next);
          field.onChange(next?.id);
        }}
        canCreate={canCreateParts(me?.role)}
        client={client}
        name={field.name}
        inputRef={field.ref}
        required
        error={fieldState.error === undefined ? undefined : t("stock.orders.form.itemRequired")}
      />
      {coming !== undefined && <AlreadyOnOrder expected={coming} />}
      {expectedUnknown && chosen !== null && (
        <p className="text-[13px] text-muted-foreground">{t("stock.orders.form.onOrderUnknown")}</p>
      )}
      <FormPair pair="quantity-unit-price">
        <QuantityField
          name={`lines.${index}.quantity`}
          label={t("stock.orders.form.quantity")}
          unit={chosen === null ? "" : unitWord(t, chosen.unit, typeof quantity === "number" ? quantity : undefined)}
        />
        <MoneyField
          name={priceName}
          label={t("stock.orders.form.unitPrice")}
          onTyped={() => {
            priceTyped.current = true;
          }}
        />
      </FormPair>
      {last !== undefined && <LastPrice price={last} />}
      {total !== undefined && (
        <p className="text-end text-sm font-medium tabular-nums">{formatMoney(total)}</p>
      )}
    </div>
  );
}
