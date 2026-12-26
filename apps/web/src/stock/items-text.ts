import type { TFunction } from "i18next";
import { unitWord } from "./unit-word.js";

export interface ItemQuantity {
  name: string;
  unit: string;
  quantity: number;
}

/**
 * How much of several items, in words. One item says its quantity in its own
 * unit; several are counted as items, because litres and pieces add up to
 * nothing anyone can count.
 */
export function itemsText(t: TFunction, count: number, only: ItemQuantity | null | undefined): string {
  return only == null
    ? t("stock.transfers.itemsLine", { count })
    : t("stock.transfers.itemsQuantity", {
        item: only.name,
        quantity: only.quantity,
        unit: unitWord(t, only.unit, only.quantity),
      });
}

/** The same, from a record's own lines: those at zero are left out. */
export function linesText<Line extends { item: { name: string; unit: string } }>(
  t: TFunction,
  lines: readonly Line[],
  quantityOf: (line: Line) => number,
): string {
  const items = new Map<string, ItemQuantity>();
  for (const line of lines) {
    const quantity = quantityOf(line);
    if (quantity <= 0) continue;
    const { name, unit } = line.item;
    items.set(name, { name, unit, quantity: quantity + (items.get(name)?.quantity ?? 0) });
  }
  const [first] = items.values();
  return itemsText(t, items.size, items.size === 1 ? first : null);
}
