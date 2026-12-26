import { Link } from "@tanstack/react-router";
import type { FinancialEntryListItem } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { EntryEventStatus, foldedAmountClass } from "@/finance/EntryCancellation.js";
import { entryName } from "@/finance/entry-name.js";
import { formatDayMonth, formatMoney } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { MONEY_ROWS } from "./MoneyRow.js";

/** Entries as people tell them: what for, when, paid to whom, for which truck, how much. */
export function EntryRows({
  entries,
  everyState = false,
}: {
  entries: readonly FinancialEntryListItem[];
  /** The reader's own entries say where each one stands; elsewhere a counted one stays quiet. */
  everyState?: boolean;
}) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  return (
    <ul className={MONEY_ROWS}>
      {entries.map((entry) => (
        <li key={entry.id}>
          <Link
            to="/finance/entries/$entryId"
            params={{ entryId: entry.id }}
            className="flex min-h-11 items-center justify-between gap-4 hover:bg-muted/50"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{entryName(entry, language)}</span>
              <span className="truncate text-xs text-muted-foreground">
                {[
                  formatDayMonth(entry.economicDate, language, { month: "short" }),
                  entry.counterpartyName,
                  entry.assetCodes.join(", "),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <span className={cn("tabular-nums", foldedAmountClass(entry))}>
                {formatMoney(entry.amountMinor, { currency: entry.currency })}
              </span>
              {(everyState || entry.status !== "POSTED") && <EntryEventStatus entry={entry} />}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
