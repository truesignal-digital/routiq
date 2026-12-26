import { useTranslation } from "react-i18next";
import { formatDayLong, localDayKey } from "@/lib/format.js";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar day of a moment, or of a day that has no hour. */
export const dayKey = (at: string): string => (DATE_ONLY.test(at) ? at : localDayKey(at));

/**
 * Splits a run of dated things by calendar day, in the order given: a day only
 * ends where the date changes, so an appended page continues the run it
 * belongs to.
 */
export function byDay<T>(items: readonly T[], at: (item: T) => string): Array<{ key: string; at: string; items: T[] }> {
  const days: Array<{ key: string; at: string; items: T[] }> = [];
  for (const item of items) {
    const key = dayKey(at(item));
    const current = days.at(-1);
    if (current?.key === key) current.items.push(item);
    else days.push({ key, at: at(item), items: [item] });
  }
  return days;
}

export function HistoryDayHeading({ at }: { at: string }) {
  const { t, i18n } = useTranslation();
  const key = dayKey(at);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return (
    <h3 className="pb-2 text-xs font-semibold text-muted-foreground">
      {key === localDayKey(new Date())
        ? t("history.today")
        : key === localDayKey(yesterday)
          ? t("history.yesterday")
          : formatDayLong(at, i18n.language)}
    </h3>
  );
}
