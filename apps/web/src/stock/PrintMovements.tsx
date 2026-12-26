import { useTranslation } from "react-i18next";
import type { StockLedgerItem } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import type { PrintListProps } from "@/modules/manifest.js";
import { movementStateText } from "./MovementState.js";
import { whyText } from "./Movements.js";
import { stockMovementQueryOptions } from "./useStockMovements.js";
import { useStockLedger } from "./useStockOverview.js";
import { issuePapers, receiptPapers } from "./papers.js";

function useMovementLine() {
  const { t } = useTranslation();
  return (row: StockLedgerItem) => ({
    id: row.id,
    name: t("forms.movement", { number: String(row.movementNumber), count: String(Math.abs(row.quantity)), item: row.item.name }),
    about: [...movementStateText(row, t), whyText(row, t), row.location.name].filter(Boolean).join(" · "),
    date: row.economicDate,
  });
}

/** What came into the store, each printed as its receipt. */
export function PrintReceipts({ search }: PrintListProps) {
  const slug = useActiveSession()?.workspaceSlug;
  const fresh = useFreshRecord();
  const line = useMovementLine();
  return (
    <PrintableRecords
      form="stock-receipt"
      query={useStockLedger({ kind: "RECEIPT", search })}
      rowsOf={(page) => page.items}
      describe={(row) => ({
        ...line(row),
        print: async (context) => {
          const [{ receiptPaper }, detail] = await Promise.all([
            receiptPapers(),
            fresh(stockMovementQueryOptions(slug, row.id)),
          ]);
          return receiptPaper(detail, context);
        },
      })}
    />
  );
}

/** What was taken out of the store. */
export function PrintIssues({ search }: PrintListProps) {
  const slug = useActiveSession()?.workspaceSlug;
  const fresh = useFreshRecord();
  const line = useMovementLine();
  return (
    <PrintableRecords
      form="stock-issue"
      query={useStockLedger({ kind: "ISSUE", search })}
      rowsOf={(page) => page.items}
      describe={(row) => ({
        ...line(row),
        print: async (context) => {
          const [{ issuePaper }, detail] = await Promise.all([issuePapers(), fresh(stockMovementQueryOptions(slug, row.id))]);
          return issuePaper(detail, context);
        },
      })}
    />
  );
}
