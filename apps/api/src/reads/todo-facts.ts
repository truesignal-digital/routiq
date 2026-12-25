import { currentBusinessDate } from "./business-date.js";
import { daysBetween } from "./asset-attention.js";

/** The day To do rows are judged against, in the workspace's own timezone. */
export interface Today {
  timezone: string;
  businessDate: string;
}

/** Whole business days from an instant to today. */
export const daysSince = (at: Date, today: Today) =>
  Math.max(0, daysBetween(currentBusinessDate(at, today.timezone), today.businessDate));

/** Free text cut to what a row's `description` may hold. */
export const clip = (text: string): string => (text.length > 140 ? `${text.slice(0, 139)}…` : text);
