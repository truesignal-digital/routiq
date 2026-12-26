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
