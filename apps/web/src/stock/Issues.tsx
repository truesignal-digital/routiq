import { PackageMinus, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InventoryUnit, StockIssueListItem, StockMovementListItem } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { PrintButton } from "@/print/PrintButton.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { useMeContext } from "../auth/me.js";
import { canSeeStockValue } from "./permissions.js";
import { remainingOf, type ReturnableIssue } from "./ReturnPartsForm.js";
import { useWorkOrderIssues } from "./useStockMovements.js";
import { unitWord } from "./unit-word.js";
import { issuePapers } from "./papers.js";

type MovementRow = Pick<StockMovementListItem, "id" | "quantity" | "returnedQuantity">;

/** The issue as the return form needs it. */
export function toReturnable(
  row: MovementRow,
  item: { id: string; name: string; unit: InventoryUnit },
  target: string,
): ReturnableIssue {
  return { id: row.id, item, issued: -row.quantity, returned: row.returnedQuantity ?? 0, target };
}

export interface WorkOrderPartsProps {
  workOrder: { id: string; number: number | null; open: boolean };
  /** Opens the issue form on the work order; absent when the viewer may not issue. */
  onIssue?: (() => void) | undefined;
  /** Opens the return form for one issue; absent when the viewer may not return. */
  onReturn?: ((issue: ReturnableIssue) => void) | undefined;
}

/**
 * "Parts from the store" on a work order (#758): what the work order took
 * from the store, how many came back, and, while the work is in progress,
 * Issue parts. Each line returns its parts that were not fitted.
 */
export function WorkOrderParts({ workOrder, onIssue, onReturn }: WorkOrderPartsProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const showValue = canSeeStockValue(me?.role);
  const issues = useWorkOrderIssues(workOrder.id);
  const rows: StockIssueListItem[] = issues.data?.items ?? [];
  const target = recordNumberText(t, "work_order", workOrder.number);

  return (
    <div data-slot="work-order-parts" className="flex flex-col gap-3">
      {issues.isError ? (
        <ErrorState
          message={t("stock.issues.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void issues.refetch()}
        />
      ) : issues.isPending ? (
        <LoadingState label={t("stock.issues.loading")} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("stock.issues.noneOnWorkOrder")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {rows.map((row) => {
            const returnable = toReturnable(row, row.item, target);
            const remaining = remainingOf(returnable);
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="font-medium">{row.item.name}</span>
                  <span className="block text-muted-foreground">
                    {t(returnable.returned > 0 ? "stock.issues.lineSummaryReturned" : "stock.issues.lineSummary", {
                      quantity: returnable.issued,
                      unit: unitWord(t, row.item.unit, returnable.issued),
                      date: formatDate(row.economicDate, undefined, "short"),
                      returned: returnable.returned,
                    })}
                  </span>
                </span>
                {showValue && row.valueMinor !== null && (
                  <span className="tabular-nums">{formatMoney(Math.abs(row.valueMinor))}</span>
                )}
                {onReturn !== undefined && remaining > 0 && (
                  <Button type="button" variant="outline" onClick={() => onReturn(returnable)}>
                    <Undo2 className="size-4" aria-hidden />
                    {label("return-stock")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {workOrder.open && onIssue !== undefined && (
          <Button type="button" variant="outline" onClick={onIssue}>
            <PackageMinus className="size-4" aria-hidden />
            {label("issue-stock")}
          </Button>
        )}
        {rows.length > 0 && (
          <PrintButton
            label={t("stock.issues.print")}
            build={async (context) => (await issuePapers()).workOrderIssuesPaper(rows, workOrder.number, context)}
          />
        )}
      </div>
    </div>
  );
}
