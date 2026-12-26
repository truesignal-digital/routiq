import type { TFunction } from "i18next";
import type { HistoryActor, HistoryLine, HistoryParams } from "@routiq/contracts";
import { formatDate, formatMoney, localizedLabel } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";

/**
 * What a line needs to be shown. Only the first fields are asked of every
 * read: the maintenance detail carries its own shorter events.
 */
export type HistoryLineView = Pick<HistoryLine, "eventId" | "eventType" | "occurredAt" | "actor" | "note" | "noteCode"> &
  Partial<Pick<HistoryLine, "origin" | "subject" | "amountMinor" | "currency" | "params" | "changes" | "files" | "happenedOn" | "happenedAt" | "recordedOn">>;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const number = (value: unknown): number | null => (typeof value === "number" ? value : null);

export function actorName(actor: HistoryActor, t: TFunction): string {
  return actor.scope === "PLATFORM" ? t("history.actor.platform") : (actor.displayName ?? t("history.actor.unknown"));
}

/** "2 × Filtre à huile", "Gasoil (35 litres)". */
function stockText(p: HistoryParams, t: TFunction): string {
  const item = text(p["itemName"]) ?? t("history.stock.item");
  const quantity = number(p["quantity"]);
  if (quantity === null) return item;
  const unit = text(p["unit"]);
  return unit === null || unit === "PIECE"
    ? t("history.stock.pieces", { quantity, item })
    : t("history.stock.measured", { quantity, item, unit: t(`stock.unitWords.${unit}`, { quantity }) });
}

function route(p: HistoryParams, t: TFunction): string | null {
  const from = text(p["originName"]);
  const to = text(p["destinationName"]);
  return from === null || to === null ? null : t("vehicle.trips.route", { from, to });
}

/** What the record is, in a few words; null when it has no name of its own. */
export function recordTitle(entityType: string, p: HistoryParams, t: TFunction, locale: string): string | null {
  const label = (fr: unknown, en: unknown) => localizedLabel({ labelFr: text(fr), labelEn: text(en) }, locale) || null;
  switch (entityType) {
    case "operational_issue":
    case "work_order":
      return text(p["description"]);
    case "activity":
      return route(p, t) ?? text(p["customerName"]) ?? text(p["activityNumber"]);
    case "movement_leg":
      return route(p, t);
    case "document":
      return label(p["documentTypeLabelFr"], p["documentTypeLabelEn"]);
    case "financial_entry":
      return label(p["categoryLabelFr"], p["categoryLabelEn"]) ?? text(p["entryNumber"]);
    case "vehicle_warranty":
      return text(p["supplierName"]);
    case "stock_movement":
      return stockText(p, t);
    default:
      return null;
  }
}

/** "Repairs" inside a sentence is "repairs"; an acronym stays as it is. */
const midSentence = (label: string): string =>
  /^\p{Lu}(?!\p{Lu})/u.test(label) ? label.charAt(0).toLocaleLowerCase() + label.slice(1) : label;

/** Whose money it was, seen from the person the sentence is about. */
function payerValue(p: HistoryParams, actor: HistoryActor): string {
  const name = text(p["payerName"]);
  switch (p["paidBy"]) {
    case "CASH_DESK":
      return "desk";
    case "PERSON":
      return name === null ? "none" : name === actor.displayName ? "self" : "person";
    case "NOT_PAID":
      return name === null ? "unpaid" : "owed";
    default:
      return "none";
  }
}

/** The values an event's sentence may ask for; `who` stays a slot so the name can stand out. */
export function sentenceValues(line: HistoryLineView, who: string, t: TFunction, locale: string): Record<string, unknown> {
  const p = line.params ?? {};
  const title = line.subject === undefined ? null : recordTitle(line.subject.entityType, p, t, locale);
  const what = title !== null && line.subject?.entityType === "financial_entry" ? midSentence(title) : title;
  const money = { currency: line.currency ?? "XAF", locale, sign: { context: "record" } } as const;
  const amount = line.amountMinor ?? null;
  const left = number(p["leftMinor"]);
  const until = text(p["endDate"]);
  const km = number(p["kmLimit"]);
  return {
    who,
    has: what === null ? "no" : "yes",
    what: what ?? "",
    direction: text(p["direction"]) ?? "",
    count: number(p["artifactCount"]) ?? 1,
    readingType: number(p["value"]) === null ? "" : (text(p["readingType"]) ?? ""),
    value: number(p["value"]) ?? 0,
    critical: p["safetyCritical"] === true ? "yes" : "no",
    store: text(p["branchName"]) ?? "",
    hasAmount: amount === null || amount === 0 ? "no" : "yes",
    amount: formatMoney(Math.abs(amount ?? 0), money),
    paid: payerValue(p, line.actor),
    payer: text(p["payerName"]) ?? "",
    way: text(p["paymentDirection"]) ?? "",
    hasParty: text(p["partyName"]) === null ? "no" : "yes",
    party: text(p["partyName"]) ?? "",
    rest: left === null ? "unknown" : left === 0 ? "none" : "some",
    left: formatMoney(left ?? 0, money),
    ends: until === null ? "unknown" : km === null ? "date" : "km",
    until: until === null ? "" : formatDate(until, locale),
    km: km ?? 0,
  };
}

/** The movements a vehicle pays for; one given back arrives below zero and undoes the cost. */
const STOCK_CHARGES = new Set(["stock_movement.issued", "stock_movement.returned"]);

/**
 * What a stock movement was worth, under its sentence. An expense or a payment
 * says its amount in the sentence itself. The server leaves it out for a role
 * that may not see it.
 */
export function lineAmount(line: HistoryLineView, locale: string): string | null {
  const amount = line.amountMinor ?? null;
  if (amount === null || amount === 0 || line.subject?.entityType !== "stock_movement") return null;
  return formatMoney(amount, {
    currency: line.currency ?? "XAF",
    locale,
    sign: STOCK_CHARGES.has(line.eventType) ? { context: "ledger", direction: "EXPENSE" } : { context: "record" },
  });
}

/**
 * The reason a line carries: a listed one in words (#426), else the free text.
 * A note is its own body.
 */
export function lineNote(line: HistoryLineView, t: TFunction): string | null {
  if (line.noteCode !== null && line.noteCode !== "OTHER")
    return t(`reasonCodes.${line.noteCode}`, { defaultValue: line.note ?? t("history.diff.unavailable") });
  return text(line.note) ?? (line.eventType === "note.added" ? text(line.params?.["body"]) : null);
}

/** The record a line is about, by its number: "Ordre de travail OT-0003", "DLA-2026-00010". */
export function recordName(line: HistoryLineView, t: TFunction): string | null {
  const { subject, params } = line;
  if (subject === undefined) return null;
  if (subject.entityType === "work_order" || subject.entityType === "operational_issue") {
    const value = number(params?.["recordNumber"]);
    if (value === null) return null;
    const kind = subject.entityType === "work_order" ? "work_order" : "issue";
    return t(`history.record.${kind}`, { number: recordNumberText(t, kind, value) });
  }
  if (subject.entityType === "vehicle_warranty") return t("history.record.vehicle_warranty");
  if (subject.number === null) return null;
  return subject.entityType === "stock_movement"
    ? t("history.record.stock_movement", { number: subject.number })
    : subject.number;
}
