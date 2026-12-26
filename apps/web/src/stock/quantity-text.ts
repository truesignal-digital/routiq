import type { TFunction } from "i18next";
import { formatCount } from "@/lib/format.js";
import { unitWord } from "./unit-word.js";

/** "3 pièces", "1 200 litres": a quantity as a printed line says it. */
export function quantityText(t: TFunction, unit: string, quantity: number): string {
  return t("stock.count.quantityUnit", { quantity: formatCount(quantity), unit: unitWord(t, unit, quantity) });
}
