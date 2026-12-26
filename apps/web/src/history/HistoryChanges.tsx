import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { HistoryDiffChange, HistoryName } from "@routiq/contracts";
import { formatDate, formatDateTime, formatLitres, formatMoney, notRecorded } from "@/lib/format.js";
import { HISTORY_CODE_LABEL_KEY } from "./code-labels.js";

type Shown = Exclude<HistoryDiffChange, { kind: "UNAVAILABLE" }>;

/** What a line changed: the old value struck through, then the new one. */
export function HistoryChanges({ changes, currency }: { changes: readonly HistoryDiffChange[]; currency: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  if (changes.length === 0) return null;
  return (
    <ul className="mt-0.5 flex flex-col gap-0.5 text-sm">
      {changes.map((change) => {
        const before = change.kind === "UNAVAILABLE" ? null : changeValue(change, "before", currency, locale, t);
        return (
          <li key={change.field} className="text-muted-foreground">
            {t("history.fieldValue", { field: fieldLabel(change.field, t) })}{" "}
            {change.kind === "UNAVAILABLE" ? (
              t("history.diff.unavailable")
            ) : (
              <>
                {before !== null && (
                  <>
                    <del aria-hidden className="mr-1.5 decoration-muted-foreground/70">
                      {before}
                    </del>
                    <span className="sr-only">{t("history.changedFrom", { value: before })}, </span>
                  </>
                )}
                <span className="text-foreground">
                  {changeValue(change, "after", currency, locale, t) ??
                    (before === null ? notRecorded(locale) : t("history.emptied"))}
                </span>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function fieldLabel(field: string, t: TFunction): string {
  const [scope, key] = field.split(".");
  return scope === "customValues" && key !== undefined
    ? t(`assets.form.custom.${key}`, { defaultValue: t("history.field.customValues") })
    : t(`history.field.${field}`, { defaultValue: t("history.field.other") });
}

/** The numbers that need their unit beside them. */
const LITRE_FIELDS = new Set(["tankLitres", "litres"]);

/** ISO-8601 dates and timestamps, which is the only string shape we reinterpret. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * One side of a change, in words; null when that side is empty. The server has
 * already resolved ids to names and tagged every code with its set (#110,
 * #119): codes read through the labels the rest of the app uses for them, and
 * free values as they were recorded.
 */
function changeValue(
  change: Shown,
  side: "before" | "after",
  currency: string,
  locale: string,
  t: TFunction,
): string | null {
  const list = (items: string[]) =>
    items.length === 0 ? null : new Intl.ListFormat(locale, { type: "unit", style: "short" }).format(items);
  const name = ({ fr, en }: HistoryName) => (locale.startsWith("en") ? en : fr);

  switch (change.kind) {
    case "MONEY": {
      const value = change[side];
      return value === null ? null : formatMoney(value, { currency, locale });
    }
    case "CODE": {
      const value = change[side];
      return value === null ? null : t(HISTORY_CODE_LABEL_KEY[change.codeSet](value));
    }
    case "CODES":
      return list((change[side] ?? []).map((code) => t(HISTORY_CODE_LABEL_KEY[change.codeSet](code))));
    case "NAME": {
      const value = change[side];
      return value === null ? null : name(value);
    }
    case "NAMES":
      return list((change[side] ?? []).map(name));
    case "COUNT": {
      const value = change[side];
      return value === null ? null : String(value);
    }
    case "LINES": {
      const value = change[side];
      if (value === null) return null;
      return value.totalMinor === null
        ? t("history.diff.linesCount", { count: value.count })
        : t("history.diff.lines", { count: value.count, total: formatMoney(value.totalMinor, { currency, locale }) });
    }
    case "VALUE": {
      const value = change[side];
      if (value === null || value === "") return null;
      if (typeof value === "boolean") return t(value ? "history.diff.yes" : "history.diff.no");
      if (typeof value === "number" && LITRE_FIELDS.has(change.field)) return formatLitres(value, locale);
      if (typeof value === "number" || !ISO_DATE_TIME.test(value)) return String(value);
      return value.length === 10 ? formatDate(value, locale) : formatDateTime(value, locale);
    }
  }
}
