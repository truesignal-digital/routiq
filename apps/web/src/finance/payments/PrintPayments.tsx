import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { entryName } from "@/finance/entry-name.js";
import { entryQueryOptions } from "@/finance/useEntry.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import type { PrintListProps } from "@/modules/manifest.js";
import { aboutText } from "./PaymentForm.js";
import { owedDetailQueryOptions, usePayments } from "./useOwed.js";
import { partyName } from "./words.js";
import { paymentPapers } from "../papers.js";

/** The payments of the Forms page, each printed for both sides to sign. */
export function PrintPayments({ search }: PrintListProps) {
  const { t } = useTranslation();
  const slug = useActiveSession()?.workspaceSlug;
  const fresh = useFreshRecord();
  return (
    <PrintableRecords
      form="payment"
      amounts
      query={usePayments({ search })}
      rowsOf={(page) => page.items}
      describe={(row) => ({
        id: row.id,
        name: partyName(row.party) ?? t("finance.owed.notNamed"),
        about:
          [row.cancelled && t("finance.entries.status.REVERSED"), aboutText(row)].filter(Boolean).join(" · ") || null,
        date: row.paidOn,
        amount: { minor: Math.abs(row.amountMinor), currency: row.currency },
        print: async (context) => {
          const [{ paymentPaper }, settlement] = await Promise.all([
            paymentPapers(),
            fresh(owedDetailQueryOptions(slug, row.settlementId)),
          ]);
          const payment = settlement.payments.find(({ id }) => id === row.id);
          if (payment === undefined) throw new Error("PAYMENT_NOT_FOUND");
          const expense = await fresh(entryQueryOptions(slug, settlement.entryId));
          return paymentPaper(
            {
              payment,
              settlement,
              cancellation: settlement.payments.find(({ reversesPaymentId }) => reversesPaymentId === row.id),
              about: entryName(expense, context.locale),
              entryNumber: expense.entryNumber,
            },
            context,
          );
        },
      })}
    />
  );
}
