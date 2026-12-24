import type { OverviewRange } from "@routiq/contracts";
import { formatDateRange } from "@/lib/format.js";

/**
 * "1–10 October" for a month so far, "July – September 2026" for whole
 * months: an Overview window in words. Core, so every Overview that reads a
 * range (Money, the Dashboard, Trucks, Trips) labels it the same way.
 */
export function windowLabel(
  window: DayWindow,
  range: OverviewRange,
  language: string | undefined,
  style: "long" | "short" = "long",
): string {
  return formatDateRange(window.from, window.to, language, { unit: range === "THIS_MONTH" ? "days" : "months", month: style });
}

/** Two days in words, whole months said as months: "December 2026", "1–24 December". */
export function windowWords(window: DayWindow, language: string | undefined): string {
  const wholeMonths = window.from.endsWith("-01") && !stopsMidMonth(window);
  return formatDateRange(window.from, window.to, language, { unit: wholeMonths ? "months" : "days" });
}

interface DayWindow {
  from: string;
  to: string;
}

/** Which of two compared windows stop before their month does. */
export type PartialWindows = "both" | "period" | "comparison" | "none";

export function partialWindows(period: DayWindow, comparison: DayWindow): PartialWindows {
  const [first, second] = [stopsMidMonth(period), stopsMidMonth(comparison)];
  if (first && second) return "both";
  if (first) return "period";
  return second ? "comparison" : "none";
}

function stopsMidMonth(window: DayWindow): boolean {
  const [year, month, day] = window.to.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  return day < new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** "2026-12" when the window lies in one month, so a link can open that month's entries. */
export function singleMonth(window: DayWindow): string | undefined {
  const month = window.from.slice(0, 7);
  return window.to.startsWith(month) ? month : undefined;
}
