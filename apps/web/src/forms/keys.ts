/**
 * The papers a member can print from the Forms page (#942). Core names each
 * one, its words and its icon; the module that owns the record says who is
 * offered it and how it is printed (`printForms` in its manifest).
 */
export const PRINT_FORM_KEYS = [
  "trip-sheet",
  "problem-report",
  "work-order",
  "purchase-order",
  "delivery",
  "stock-receipt",
  "stock-issue",
  "transfer",
  "count-sheet",
  "money-voucher",
  "payment",
  "vehicle-codes",
] as const;

export type PrintFormKey = (typeof PRINT_FORM_KEYS)[number];
