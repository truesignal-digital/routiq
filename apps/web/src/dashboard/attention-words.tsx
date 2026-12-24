import type { TFunction } from "i18next";
import type { ComingUpRow, TODO_DECISION_CODES, TodoRow } from "@routiq/contracts";
import {
  CalendarCheck,
  CalendarClock,
  ClipboardCheck,
  Fuel,
  ReceiptText,
  Route,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import type { ToDoItem } from "@/components/overview/to-do-list.js";
import { formatDate, formatMoney, formatMonth, formatPercent, localizedLabel, startOfSentence } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { whoText } from "@/next-step/next-step-text.js";

/** The icon's colour by how urgent the row is: safety red, warning amber, the rest muted. */
const SEVERITY_COLOUR: Record<TodoRow["severity"], string> = {
  CRITICAL: "text-destructive",
  WARNING: "text-warning-foreground",
  INFO: "text-muted-foreground",
};

export interface AttentionTarget {
  to: string;
  search?: Record<string, string>;
}

/** Where a row's one button leads. Summed rows open the list behind them across every branch, as they count. */
export function todoTarget(row: TodoRow): AttentionTarget {
  const assetId = row.asset?.id;
  // The decider's queue refuses everyone else: they see the same expenses in the list.
  if (row.code === "ENTRIES_WITH_OTHERS") {
    return { to: "/finance/entries", search: { status: "SUBMITTED", branch: "all" } };
  }
  switch (row.link.kind) {
    case "asset":
      return row.code === "VEHICLE_GROUNDED"
        ? { to: `/assets/${row.link.id}/maintenance` }
        : { to: `/assets/${row.link.id}` };
    case "operational_issue":
      return assetId === undefined
        ? { to: "/maintenance", search: { tab: "issues" } }
        : { to: `/assets/${assetId}/maintenance`, search: { panel: `issue:${row.link.id}` } };
    case "document":
      return assetId === undefined
        ? { to: "/assets" }
        : { to: `/assets/${assetId}/documents`, search: { panel: `document:${row.link.id}` } };
    case "approvals":
      return { to: "/finance/approve", search: { branch: "all" } };
    case "entries_evidence_missing":
      return { to: "/finance/entries", search: { evidence: "MISSING", branch: "all" } };
    case "posting_period":
      return { to: "/finance/periods" };
    case "planning":
      return { to: "/activities" };
    case "work_order":
      return assetId === undefined
        ? { to: "/maintenance/work-orders", search: { only: "to-approve", branch: "all" } }
        : { to: `/assets/${assetId}/maintenance`, search: { panel: `work_order:${row.link.id}` } };
    case "work_orders_to_approve":
      return { to: "/maintenance/work-orders", search: { only: "to-approve", branch: "all" } };
    case "purchase_order":
      return { to: `/stock/orders/${row.link.id}` };
    case "purchase_orders":
      return { to: "/stock/orders", search: { status: "WAITING_APPROVAL", branch: "all" } };
    case "transfer_order":
      return { to: `/stock/transfers/${row.link.id}` };
    case "transfer_orders":
      return { to: "/stock/transfers", search: { status: "WAITING_APPROVAL", branch: "all" } };
    case "stock_counts":
      return { to: "/stock/counts", search: { branch: "all" } };
  }
}

/** Typed by the contract's codes, so a new decision row cannot miss its words. */
const DECISIONS: Record<(typeof TODO_DECISION_CODES)[number], true> = {
  WORK_ORDERS_TO_APPROVE: true,
  REPAIRS_TO_APPROVE: true,
  PURCHASE_ORDERS_TO_APPROVE: true,
  TRANSFERS_TO_APPROVE: true,
  COUNTS_TO_APPROVE: true,
};

/** Which sentence a grounded vehicle's row reads: the repair's stage. */
const repairStage = (p: TodoRow["params"]) =>
  p.readyForRelease === true ? "Ready" : p.workOrderPlanned === true ? "Planned" : "";

/**
 * One To do row in the reader's language: the server sends a code and
 * allowlisted facts, and each part is one message. What the reader cannot do
 * says who can, and its button only opens it.
 */
export function todoItem(row: TodoRow, t: TFunction, locale: string | undefined): ToDoItem {
  const p = row.params;
  const key = `dashboard.todo.rows.${row.code}`;
  const money = (minor: number | undefined) =>
    minor === undefined ? "" : formatMoney(minor, { currency: p.currency ?? "XAF", ...(locale === undefined ? {} : { locale }) });
  const what =
    p.description ?? localizedLabel({ labelFr: p.categoryLabelFr ?? null, labelEn: p.categoryLabelEn ?? null }, locale);
  const values = {
    asset: row.asset?.assetCode ?? "",
    daysLeft: p.daysLeft ?? 0,
    description: p.description ?? "",
    what,
    type: localizedLabel(
      { labelFr: p.documentTypeLabelFr ?? null, labelEn: p.documentTypeLabelEn ?? null },
      locale,
    ),
    date: formatDate(p.expiresAt ?? row.since, locale),
    since: formatDate(row.since, locale),
    count: p.count ?? 0,
    amount: money(p.amountMinor),
    median: money(p.medianMinor),
    percent: p.percentAbove === undefined ? "" : formatPercent(p.percentAbove, locale),
    month: formatMonth(p.periodCode, locale),
    submitted: p.submittedCount ?? 0,
    missing: p.evidenceMissingCount ?? 0,
    supplier: p.supplierName ?? "",
    from: p.fromBranch ?? "",
    to: p.toBranch ?? "",
    item: p.itemName ?? "",
  };
  if (row.code in DECISIONS) {
    const named = p.count === 1 ? "One" : "";
    return {
      key: `${row.code}:${row.link.id ?? row.link.kind}:${p.currency ?? ""}`,
      icon: <TodoIcon row={row} />,
      title: t(`${key}.title${named}`, values),
      detail: t(`${key}.detail${named}`, values),
      action: { label: t("dashboard.todo.see"), ...todoTarget(row) },
    };
  }
  const grounded = row.code === "VEHICLE_GROUNDED";
  const expenses = row.code === "ENTRIES_AWAITING_APPROVAL" || row.code === "ENTRIES_WITH_OTHERS";
  const revenue = p.direction === "REVENUE";
  // One waiting entry is named; several are counted.
  const one = expenses && p.count === 1 && what !== "";
  const nothingLeft = row.code === "PERIOD_OPEN" && p.submittedCount === 0 && p.evidenceMissingCount === 0;
  const title = one
    ? "dashboard.todo.oneToApprove"
    : row.code === "ISSUE_UNPLANNED" && p.safetyCritical === true
      ? `${key}.titleSafety`
      : expenses
        ? revenue
          ? "dashboard.todo.toApproveRevenue"
          : "dashboard.todo.toApprove"
        : nothingLeft
          ? `${key}.titleReady`
          : `${key}.title`;
  const detail = one
    ? p.paidTo === undefined
      ? t("dashboard.todo.oneDetail", values)
      : t("dashboard.todo.oneDetailPaidTo", { ...values, paidTo: p.paidTo })
    : nothingLeft
      ? undefined
      : expenses
        ? t("dashboard.todo.toApproveDetail", values)
        : t(grounded ? `${key}.detail${repairStage(p)}` : `${key}.detail`, values);
  const waitsFor = row.waitsFor;
  const forOthers = waitsFor !== undefined && !waitsFor.people.some((person) => person.isYou);
  const parts = [
    ...(detail === undefined ? [] : [detail]),
    ...(!forOthers
      ? []
      : [
          waitsFor.people.length === 0
            ? t("dashboard.todo.waitsForNobody")
            : t("dashboard.todo.waitsFor", { who: whoText(t, locale, waitsFor) }),
        ]),
  ];
  return {
    key: `${row.code}:${row.link.id ?? row.link.kind}:${p.direction ?? ""}:${p.currency ?? ""}`,
    icon: <TodoIcon row={row} />,
    title: startOfSentence(t(title, values), locale),
    ...(parts.length === 0 ? {} : { detail: parts.join(" · ") }),
    action: {
      label: t(forOthers ? "dashboard.todo.see" : grounded ? `${key}.action${repairStage(p)}` : `${key}.action`),
      ...todoTarget(row),
    },
  };
}

function TodoIcon({ row }: { row: TodoRow }) {
  const className = cn("size-4", SEVERITY_COLOUR[row.severity]);
  switch (row.code) {
    case "VEHICLE_GROUNDED":
      return <TriangleAlert className={className} aria-hidden />;
    case "ISSUE_UNPLANNED":
      return <Wrench className={className} aria-hidden />;
    case "DOCUMENT_EXPIRED":
    case "DOCUMENT_EXPIRING":
      return <CalendarClock className={className} aria-hidden />;
    case "ENTRIES_AWAITING_APPROVAL":
    case "ENTRIES_WITH_OTHERS":
    case "WORK_ORDERS_TO_APPROVE":
    case "REPAIRS_TO_APPROVE":
    case "PURCHASE_ORDERS_TO_APPROVE":
    case "TRANSFERS_TO_APPROVE":
    case "COUNTS_TO_APPROVE":
      return <ClipboardCheck className={className} aria-hidden />;
    case "ENTRIES_EVIDENCE_MISSING":
      return <ReceiptText className={className} aria-hidden />;
    case "PERIOD_OPEN":
      return <CalendarCheck className={className} aria-hidden />;
    case "FUEL_PER_KM_HIGH":
      return <Fuel className={className} aria-hidden />;
  }
}

export interface ComingUpLine extends AttentionTarget {
  key: string;
  icon: "document" | "trips";
  title: string;
  detail: string;
}

/** A Coming up row in words, with the page it opens. */
export function comingUpLine(row: ComingUpRow, t: TFunction, locale: string | undefined): ComingUpLine {
  const p = row.params;
  const key = `dashboard.comingUp.rows.${row.code}`;
  const values = {
    asset: row.asset?.assetCode ?? "",
    type: localizedLabel(
      { labelFr: p.documentTypeLabelFr ?? null, labelEn: p.documentTypeLabelEn ?? null },
      locale,
    ),
    date: formatDate(row.dueDate, locale),
    days: p.daysLeft ?? 0,
    count: p.plannedCount ?? 0,
    without: p.withoutVehicleCount ?? 0,
  };
  const target: AttentionTarget =
    row.link.kind === "document" && row.asset !== null
      ? { to: `/assets/${row.asset.id}/documents`, search: { panel: `document:${row.link.id}` } }
      : { to: "/activities" };
  return {
    key: `${row.code}:${row.link.id ?? row.dueDate}`,
    icon: row.code === "DOCUMENT_DUE" ? "document" : "trips",
    title: t(`${key}.title`, values),
    detail: t(`${key}.detail`, values),
    ...target,
  };
}

export function ComingUpIcon({ icon }: { icon: ComingUpLine["icon"] }) {
  return icon === "document" ? (
    <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
  ) : (
    <Route className="size-4 text-muted-foreground" aria-hidden />
  );
}
