/** Two calendar days, both counted. */
export interface DayWindow {
  from: string;
  to: string;
}

const lastDayOfMonth = (month: string): string => {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(year, index, 0)).getUTCDate()).padStart(2, "0")}`;
};

/** `YYYY-MM`, `by` months away. */
export const shiftMonth = (month: string, by: number): string => {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
};

/** `months` whole months ending with `last`. */
export const monthsWindow = (last: string, months = 1): DayWindow => ({
  from: `${shiftMonth(last, 1 - months)}-01`,
  to: lastDayOfMonth(last),
});

/**
 * The days an address opens the entries on: a window, or the whole month older
 * links name. One shape for both, so the screen and its loader ask the same
 * question and a link's number equals its rows (#829).
 */
export function searchWindow(search: {
  economicFrom?: string | undefined;
  economicTo?: string | undefined;
  economicMonth?: string | undefined;
}): DayWindow | undefined {
  if (search.economicFrom && search.economicTo) return { from: search.economicFrom, to: search.economicTo };
  return search.economicMonth ? monthsWindow(search.economicMonth) : undefined;
}

/** A window as the entries address spells it. */
export const windowSearch = (window: DayWindow | undefined) => ({
  economicFrom: window?.from,
  economicTo: window?.to,
});

const SEPARATOR = "..";

export const windowKey = (window: DayWindow): string => `${window.from}${SEPARATOR}${window.to}`;

export function windowOfKey(key: string | undefined): DayWindow | undefined {
  const [from, to] = key?.split(SEPARATOR) ?? [];
  return from && to ? { from, to } : undefined;
}
