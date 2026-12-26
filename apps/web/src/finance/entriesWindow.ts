import { monthsWindow, shiftMonth, type DayWindow } from "../lib/months.js";

export { monthsWindow, shiftMonth, type DayWindow };

/**
 * The days an address opens the entries on: a window, either end alone, or the
 * whole month older links name. One shape for both, so the screen and its
 * loader ask the same question and a link's number equals its rows (#829).
 */
export function searchWindow(search: {
  economicFrom?: string | undefined;
  economicTo?: string | undefined;
  economicMonth?: string | undefined;
}): { economicFrom?: string; economicTo?: string } {
  const { economicFrom, economicTo, economicMonth } = search;
  if (!economicFrom && !economicTo && economicMonth) {
    const { from, to } = monthsWindow(economicMonth);
    return { economicFrom: from, economicTo: to };
  }
  return { ...(economicFrom ? { economicFrom } : {}), ...(economicTo ? { economicTo } : {}) };
}

/** A window as the entries address spells it. */
export const windowSearch = (window: DayWindow | undefined) => ({
  economicFrom: window?.from,
  economicTo: window?.to,
});
