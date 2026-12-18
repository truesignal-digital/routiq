import { STOCK_ONLY_CATEGORY_CODES } from "@routiq/contracts";

export function manualCategories<T extends { code: string }>(categories: readonly T[], keep?: string): T[] {
  return categories.filter((category) => !STOCK_ONLY_CATEGORY_CODES.includes(category.code) || category.code === keep);
}
