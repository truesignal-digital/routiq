import { useState } from "react";
import { Archive, ClipboardCheck, PackageMinus, PackagePlus, Pencil, Plus, ShoppingCart } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { StockLevel } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { FormDialogHeader, RecordSheet } from "@/components/command-form.js";
import { ErrorState, LoadingState } from "@/components/page";
import { Fact, FactsSection } from "@/components/record-page.js";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format.js";
import { useCurrentBranch } from "@/shell/branch-context.js";
import { OnOrder } from "../purchasing/OnOrder.js";
import { useExpectedItems } from "../purchasing/usePurchaseOrders.js";
import { useStartOrder } from "../purchasing/useStartOrder.js";
import { CountStockForm } from "./CountStockForm.js";
import { IssuePartsForm } from "./IssuePartsForm.js";
import { ItemHistory } from "./ItemHistory.js";
import { OpeningStockForm } from "./OpeningStockForm.js";
import { categoryLabel, EditPartForm, type PartChoice } from "./PartForms.js";
import { canCountStock, canEditParts, canIssueStock, canReceiveStock, canRecordOpeningStock } from "./permissions.js";
import { ReceivePartsForm } from "./ReceivePartsForm.js";
import { useInventoryItem } from "./useInventoryItems.js";
import { unitWord } from "./unit-word.js";

type Doing = "receive" | "issue" | "count" | "opening" | "edit";

/**
 * One item in the side panel: how much each store holds, what a person can do
 * with it, and everything that happened to it. It opens from the search and
 * from a line of the list.
 */
export function ItemPanel({
  part,
  level,
  onClose,
}: {
  part: PartChoice;
  /** The item's line in the list, when it is loaded: it carries the price and the value. */
  level?: StockLevel | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const { currentBranch, options } = useCurrentBranch();
  const [doing, setDoing] = useState<Doing | undefined>(undefined);
  const query = useInventoryItem(part.id);
  const item = query.data;
  const { mayOrder, order, form: orderForm } = useStartOrder();
  const coming = useExpectedItems().data?.find(({ itemId }) => itemId === part.id);
  const OrderIcon = coming === undefined ? ShoppingCart : Plus;
  const stop = () => setDoing(undefined);

  const branches = currentBranch === undefined ? options : options.filter(({ id }) => id === currentBranch.id);
  const held = item?.onHand.filter((store) => currentBranch === undefined || store.branchId === currentBranch.id) ?? [];
  const total = held.reduce((sum, store) => sum + store.quantity, 0);
  const unit = unitWord(t, part.unit, total);
  // role-config: what each role starts from an item. Opening stock is offered while a store never held it.
  const canOpen =
    canRecordOpeningStock(me?.role) && item !== undefined && branches.some(({ id }) => !held.some((store) => store.branchId === id));

  return (
    <RecordSheet onClose={onClose}>
      <FormDialogHeader title={item?.name ?? part.name} />
      <div data-slot="item-panel" className="flex flex-col gap-5 p-4">
        {query.isError ? (
          <ErrorState
            message={t("stock.item.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : item === undefined ? (
          <LoadingState label={t("stock.item.loading")} />
        ) : (
          <>
            {!item.active && (
              <div>
                <StatusBadge tone="neutral">{t("stock.parts.status.inactive")}</StatusBadge>
              </div>
            )}
            <FactsSection title={t("stock.levels.columns.quantity")}>
              <Fact
                label={currentBranch?.name ?? t("stock.item.allStores")}
                value={
                  <span className="tabular-nums">
                    {part.unit === "PIECE" ? total : t("stock.receipt.quantityWithUnit", { quantity: total, unit })}
                  </span>
                }
              />
              {held.length > 1 &&
                held.map((store) => (
                  <Fact
                    key={store.locationId}
                    label={store.locationName}
                    value={<span className="tabular-nums">{store.quantity}</span>}
                  />
                ))}
              <Fact
                label={t("stock.parts.columns.minimum")}
                value={item.minimumQuantity === null ? null : <span className="tabular-nums">{item.minimumQuantity}</span>}
              />
              {level?.averageUnitCostMinor != null && (
                <Fact
                  label={t("stock.levels.columns.average")}
                  value={<span className="tabular-nums">{formatMoney(level.averageUnitCostMinor)}</span>}
                />
              )}
              {level?.valueMinor != null && (
                <Fact
                  label={t("stock.levels.columns.value")}
                  value={<span className="tabular-nums">{formatMoney(level.valueMinor)}</span>}
                />
              )}
              {item.category !== null && (
                <Fact label={t("stock.parts.columns.category")} value={categoryLabel(item.category, i18n.language)} />
              )}
            </FactsSection>
            {coming !== undefined && <OnOrder expected={coming} className="flex min-h-11 w-fit items-center" />}
            <div data-slot="item-actions" className="flex flex-wrap gap-2">
              {item.active && canReceiveStock(me?.role) && (
                <Button type="button" onClick={() => setDoing("receive")}>
                  <PackagePlus className="size-4" aria-hidden />
                  {label("receive-stock", "short")}
                </Button>
              )}
              {item.active && mayOrder && (
                <Button
                  type="button"
                  variant={coming === undefined ? "outline" : "ghost"}
                  onClick={() => order(part, held.map(({ branchId }) => branchId))}
                >
                  <OrderIcon className="size-4" aria-hidden />
                  {t(coming === undefined ? "stock.orders.orderItem" : "stock.orders.orderMore")}
                </Button>
              )}
              {item.active && canIssueStock(me?.role) && (
                <Button type="button" variant="outline" onClick={() => setDoing("issue")}>
                  <PackageMinus className="size-4" aria-hidden />
                  {label("issue-stock", "short")}
                </Button>
              )}
              {item.active && canCountStock(me?.role) && (
                <Button type="button" variant="outline" onClick={() => setDoing("count")}>
                  <ClipboardCheck className="size-4" aria-hidden />
                  {label("count-stock", "short")}
                </Button>
              )}
              {item.active && canOpen && (
                <Button type="button" variant="outline" onClick={() => setDoing("opening")}>
                  <Archive className="size-4" aria-hidden />
                  {label("record-opening-stock", "short")}
                </Button>
              )}
              {canEditParts(me?.role) && (
                <Button type="button" variant="outline" onClick={() => setDoing("edit")}>
                  <Pencil className="size-4" aria-hidden />
                  {label("update-inventory-item", "short")}
                </Button>
              )}
            </div>
            <ItemHistory item={part} />
          </>
        )}
      </div>
      {orderForm}
      {doing === "receive" && <ReceivePartsForm part={part} onDismiss={stop} />}
      {doing === "issue" && <IssuePartsForm part={part} onDismiss={stop} />}
      {doing === "count" && <CountStockForm part={part} onDismiss={stop} />}
      {doing === "opening" && <OpeningStockForm part={part} onDismiss={stop} />}
      {doing === "edit" && item !== undefined && <EditPartForm item={item} onDismiss={stop} />}
    </RecordSheet>
  );
}
