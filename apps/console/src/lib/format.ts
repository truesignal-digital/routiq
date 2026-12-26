/** "25 décembre 2026, 17:42" and "25 December 2026, 17:42", as the company app writes them (apps/web/src/lib/format.ts). */
export function formatDateTime(iso: string, language: string): string {
  return `${formatDate(iso, language)}, ${formatTime(iso, language)}`;
}

/** "25 décembre 2026" and "25 December 2026". */
export function formatDate(iso: string, language: string): string {
  return new Intl.DateTimeFormat(locale(language), { day: "numeric", month: "long", year: "numeric" }).format(
    new Date(iso),
  );
}

export function formatTime(iso: string, language: string): string {
  return new Intl.DateTimeFormat(locale(language), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(iso),
  );
}

/** "Stock et Achats" and "Stock and Purchasing". */
export function formatList(names: readonly string[], language: string): string {
  return new Intl.ListFormat(locale(language), { type: "conjunction" }).format(names);
}

function locale(language: string): string {
  return language.startsWith("en") ? "en-GB" : "fr-CM";
}
