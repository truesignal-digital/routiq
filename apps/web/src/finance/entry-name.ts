import type { FinanceTraceWaitingEntry } from "@routiq/contracts";
import { localizedLabel } from "@/lib/format.js";

type NamedEntry = Pick<FinanceTraceWaitingEntry, "description" | "category"> & {
  stockMovement?: FinanceTraceWaitingEntry["stockMovement"] | undefined;
};

/** What the money was for: the part that left the store, the words written on it, or its category. */
export function entryName(entry: NamedEntry, language: string | undefined): string {
  if (entry.stockMovement != null) return `${entry.stockMovement.quantity} × ${entry.stockMovement.itemName}`;
  return entry.description ?? localizedLabel(entry.category, language);
}
