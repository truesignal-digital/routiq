import type { QueryClient } from "@tanstack/react-query";
import type { StockLevel } from "@routiq/contracts";
import type { Paper, PaperContext, PaperSource } from "@/print/paper.js";
import { authed } from "../lib/list-query.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { fetchStockLevels } from "./useStockOverview.js";
import { unitWord } from "./unit-word.js";

type CountedItem = Pick<StockLevel, "name" | "unit" | "quantity">;

/** Every item the store holds, by name; the whole list for a store that holds nothing yet. */
export async function itemsToCount(
  queryClient: QueryClient,
  workspaceSlug: string | undefined,
  branchId: string | undefined,
): Promise<CountedItem[]> {
  const items = await queryClient.fetchQuery({
    queryKey: [...stockQueryKey(workspaceSlug), "count-sheet", branchId],
    staleTime: 0,
    queryFn: authed(async (token, signal) => {
      const all: CountedItem[] = [];
      let cursor: string | null = null;
      do {
        const page = await fetchStockLevels(
          token,
          { ...(branchId === undefined ? {} : { branchId }), ...(cursor === null ? {} : { cursor }) },
          signal,
        );
        all.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== null);
      return all;
    }),
  });
  const held = items.filter((item) => item.quantity !== 0);
  return held.length > 0 ? held : items;
}

/** The sheet for the store the person is working in, its items read now. */
export async function blankCountSheet(context: PaperContext, { queryClient, workspaceSlug }: PaperSource): Promise<Paper> {
  return countSheetPaper(await itemsToCount(queryClient, workspaceSlug, context.currentBranch?.id), context);
}

/**
 * The store's items to count, with nothing in the quantity column: a counter
 * who reads ROUTIQ's figure tends to write it back (the count itself hides it
 * the same way).
 */
export function countSheetPaper(items: readonly Pick<StockLevel, "name" | "unit">[], { t, currentBranch }: PaperContext): Paper {
  return {
    title: t("titles.countSheet"),
    number: null,
    date: null,
    branch: currentBranch?.name ?? t("shell.branch.all"),
    responsible: null,
    blocks: [
      { kind: "text", title: t("count.how"), text: t("count.blind") },
      {
        kind: "table",
        title: t("count.shelf"),
        byHand: true,
        columns: [
          { label: t("line"), units: 1 },
          { label: t("stock.receive.part"), units: 5 },
          { label: t("count.unit"), units: 2 },
          { label: t("count.counted"), units: 2 },
          { label: t("count.remark"), units: 2 },
        ],
        rows: items.map((item, index) => [String(index + 1), item.name, unitWord(t, item.unit, 2), null, null]),
        blankRows: 3,
      },
    ],
    signatures: [
      { label: t("signatures.countedBy") },
      { label: t("signatures.watchedBy") },
      { label: t("signatures.approvedBy") },
    ],
  };
}
