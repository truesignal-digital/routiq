/**
 * Expense categories only Stock books (#758): a part bought for the store is
 * recorded by Receive parts, which puts it in the store; picking STOCK_PURCHASE
 * by hand would book the money without the parts. STOCK_ADJUSTMENT is written
 * only by an approved count (#759). The manual expense pickers
 * leave them out, except the category an entry being edited already has.
 */
export const STOCK_ONLY_CATEGORY_CODES: readonly string[] = ["STOCK_PURCHASE", "STOCK_ADJUSTMENT"];

export function manualCategories<T extends { code: string }>(categories: readonly T[], keep?: string): T[] {
  return categories.filter((category) => !STOCK_ONLY_CATEGORY_CODES.includes(category.code) || category.code === keep);
}
