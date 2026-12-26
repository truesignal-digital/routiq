/** "25 décembre 2026, 17:42" and "25 December 2026, 17:42", as the company app writes them (apps/web/src/lib/format.ts). */
export function formatDateTime(iso: string, language: string): string {
  const day = new Intl.DateTimeFormat(locale(language), { day: "numeric", month: "long", year: "numeric" });
  return `${day.format(new Date(iso))}, ${formatTime(iso, language)}`;
}

export function formatTime(iso: string, language: string): string {
  return new Intl.DateTimeFormat(locale(language), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(iso),
  );
}

function locale(language: string): string {
  return language.startsWith("en") ? "en-GB" : "fr-CM";
}
