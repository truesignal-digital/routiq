import type { FinancialEntryListItem } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { entryName } from "@/finance/entry-name.js";
import { localizedLabel } from "@/lib/format.js";

/** What the money was for, with its category under it when the words say more than the category does. */
export function EntryName({
  entry,
  withVehicle = false,
}: {
  entry: Pick<FinancialEntryListItem, "description" | "category" | "stockMovement" | "assetCodes">;
  withVehicle?: boolean;
}) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const name = entryName(entry, language);
  const category = localizedLabel(entry.category, language);
  const under = [...(name === category ? [] : [category]), ...(withVehicle ? entry.assetCodes : [])];
  return (
    <span className="whitespace-normal">
      {name}
      {under.length > 0 && <span className="block text-xs text-muted-foreground">{under.join(" · ")}</span>}
    </span>
  );
}
