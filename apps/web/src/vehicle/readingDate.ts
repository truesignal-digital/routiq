import { formatDate, formatDateTime } from "@/lib/format.js";

/** When a reading was taken: the day alone when a customer's file gave no time (#919). */
export function readingDate(reading: { observedAt: string; observedOn: string | null }, locale: string): string {
  return reading.observedOn === null ? formatDateTime(reading.observedAt, locale) : formatDate(reading.observedOn, locale);
}
