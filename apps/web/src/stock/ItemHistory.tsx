import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InventoryUnit, StockMovementListItem } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { formatDate, formatMoney } from "@/lib/format.js";
import { useCurrentBranch } from "@/shell/branch-context.js";
import { useReasonText } from "./Counts.js";
import { toReturnable } from "./Issues.js";
import { formatSignedCount, isValueCorrection, movementSource, movementTitle, OPENS_RECEIPT, whyText } from "./Movements.js";
import { MovementState } from "./MovementState.js";
import { canIssueStock } from "./permissions.js";
import { ReceiptPanel } from "./Receipts.js";
import { remainingOf, ReturnPartsForm, type ReturnableIssue } from "./ReturnPartsForm.js";
import { usePartMovements } from "./useStockMovements.js";

/**
 * Everything that happened to one item, newest first, in one list: what came
 * in, what went out and where, what came back and what a count corrected
 * (#757, #758, #759). A receipt opens with its invoice and warranty; the
 * workshop puts back items of an issue from its line.
 */
export function ItemHistory({ item }: { item: { id: string; name: string; unit: InventoryUnit } }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const { options } = useCurrentBranch();
  // role-config: who puts items back.
  const canReturn = canIssueStock(me?.role);
  const movements = usePartMovements(item.id);
  const rows = movements.data?.pages.flatMap((page) => page.items) ?? [];
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [returning, setReturning] = useState<ReturnableIssue | undefined>(undefined);

  const reasonOf = useReasonText();

  const details = (row: StockMovementListItem): string =>
    [
      formatDate(row.economicDate, undefined, "short"),
      isValueCorrection(row) ? null : whyText(row, t),
      ...(row.count == null
        ? []
        : [
            reasonOf(row.count),
            t("stock.counts.people", {
              counter: row.count.countedBy.displayName ?? "",
              approver: row.count.approvedBy?.displayName ?? "",
            }),
          ]),
      options.length > 1 ? row.location.name : null,
      row.kind === "RECEIPT" && row.unitPriceMinor !== null
        ? t("stock.receipts.quantityPriceLine", {
            quantity: row.quantity,
            price: formatMoney(row.unitPriceMinor, { currency: row.currency }),
          })
        : null,
      row.warrantyEndDate === null
        ? null
        : t("stock.receipts.warrantyLine", { date: formatDate(row.warrantyEndDate, undefined, "short") }),
    ]
      .filter((text) => text !== null)
      .join(" · ");

  return (
    <section data-slot="item-history" aria-labelledby="item-history-title" className="flex flex-col gap-2">
      <h3 id="item-history-title" className="text-sm font-semibold">
        {t("stock.item.history")}
      </h3>
      {movements.isError ? (
        <ErrorState
          message={t("stock.item.historyFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void movements.refetch()}
        />
      ) : movements.isPending ? (
        <LoadingState label={t("stock.item.historyLoading")} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("stock.item.historyEmpty")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {rows.map((row) => {
            const source = movementSource(row, me);
            const returnable = row.kind === "ISSUE" ? toReturnable(row, item, row.asset?.assetCode ?? item.name) : undefined;
            const content = (
              <>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium">{movementTitle(row, t)}</span>
                  <span className="text-muted-foreground">{details(row)}</span>
                  {isValueCorrection(row) && (
                    <span className="text-muted-foreground">
                      {row.valueMinor === null
                        ? whyText(row, t)
                        : t("stock.movements.valueCorrectedBy", {
                            amount: formatMoney(row.valueMinor, { currency: row.currency, sign: { context: "net" } }),
                          })}
                    </span>
                  )}
                  <MovementState row={row} />
                </span>
                <span className="whitespace-nowrap font-medium tabular-nums">{formatSignedCount(row.quantity)}</span>
              </>
            );
            return (
              <li key={row.id} className="flex flex-col text-sm">
                {OPENS_RECEIPT.has(row.kind) ? (
                  <button type="button" onClick={() => setOpen(row.id)} className={LINE}>
                    {content}
                    <Chevron />
                  </button>
                ) : source !== undefined ? (
                  <Link to={source.to} {...(source.search === undefined ? {} : { search: source.search })} className={LINE}>
                    {content}
                    <Chevron />
                  </Link>
                ) : (
                  <div className="flex items-start gap-3 px-3 py-2.5">{content}</div>
                )}
                {canReturn && returnable !== undefined && remainingOf(returnable) > 0 && (
                  <div className="px-3 pb-2.5">
                    <Button type="button" variant="outline" onClick={() => setReturning(returnable)}>
                      <Undo2 className="size-4" aria-hidden />
                      {label("return-stock")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {movements.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          disabled={movements.isFetchingNextPage}
          onClick={() => void movements.fetchNextPage()}
        >
          {t("stock.item.historyMore")}
        </Button>
      )}
      {open !== undefined && (
        <ReceiptPanel key={open} movementId={open} onOpen={setOpen} onClose={() => setOpen(undefined)} />
      )}
      {returning !== undefined && (
        <ReturnPartsForm key={returning.id} issue={returning} onDismiss={() => setReturning(undefined)} />
      )}
    </section>
  );
}

const LINE =
  "flex w-full items-start gap-3 px-3 py-2.5 text-start outline-none hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50";

function Chevron(): ReactNode {
  return <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />;
}
