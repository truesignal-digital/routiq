import type { TFunction } from "i18next";

/** The unit as it reads after a number: "1 piece", "3 pieces". Before a number is typed, the plural. */
export function unitWord(t: TFunction, unit: string, quantity: number | undefined = 2): string {
  return t(`stock.unitWords.${unit}`, { quantity: Math.abs(quantity) });
}
