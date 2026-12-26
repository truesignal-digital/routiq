import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import { localizedLabel } from "@/lib/format.js";
import type { PrintListProps } from "@/modules/manifest.js";
import { useEntries } from "./useEntries.js";
import { entryQueryOptions } from "./useEntry.js";
import { entryPapers } from "./papers.js";

/** The expenses and revenue of the Forms page, each printed as its voucher. */
export function PrintVouchers({ search }: PrintListProps) {
  const { t, i18n } = useTranslation();
  const slug = useActiveSession()?.workspaceSlug;
  const fresh = useFreshRecord();
  const entries = useEntries(search === undefined ? {} : { search });
  return (
    <PrintableRecords
      form="money-voucher"
      amounts
      query={entries}
      rowsOf={(page) => page.entries}
      describe={(entry) => ({
        id: entry.id,
        name: entry.entryNumber,
        about: [
          entry.status !== "POSTED" && t(`finance.entries.status.${entry.status}`),
          entry.description ?? localizedLabel(entry.category, i18n.language),
          entry.counterpartyName,
        ]
          .filter(Boolean)
          .join(" · "),
        date: entry.economicDate,
        amount: { minor: entry.amountMinor, currency: entry.currency },
        to: `/finance/entries/${entry.id}`,
        print: async (context) => {
          const [{ entryPaper }, detail] = await Promise.all([
            entryPapers(),
            fresh(entryQueryOptions(slug, entry.id)),
          ]);
          return entryPaper(detail, context);
        },
      })}
    />
  );
}
