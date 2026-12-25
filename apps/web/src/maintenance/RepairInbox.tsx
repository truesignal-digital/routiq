import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { HistoryActor, MaintenanceInbox, MaintenanceInboxItem, MaintenanceInboxSectionCode, NextStep } from "@routiq/contracts";
import { CircleCheck, Hand, ShieldAlert, Truck, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { RecordNumber } from "@/components/record-number";
import { StatusBadge } from "@/components/status-badge.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { formatDateTime, formatRelativeTime } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { cn } from "@/lib/utils.js";
import { whoText } from "@/next-step/next-step-text.js";
import { panelParam, viewerOf, type Viewer } from "@/vehicle/model.js";
import { RowMenu, useStepLabel } from "@/vehicle/parts.js";
import { STEP_ICONS } from "@/vehicle/steps.js";
import { inboxFacts, inboxRecord, inboxSince, inboxSteps } from "./inbox-steps.js";
import type { MaintenanceDialog } from "./MaintenanceDialogs.js";
import { canApproveWorkOrders } from "./permissions.js";
import { personOnRepair } from "./repair-progress.js";
import { PersonMark, RepairStepBadge, RepairStepMark } from "./RepairStatusBadge.js";
import { useMaintenanceInbox } from "./useMaintenance.js";
import { useRunStep } from "./useRowSteps.js";

/** A manager's own work is the yes and the release, so those come first; the workshop starts with what is new. */
const MANAGER_ORDER: readonly MaintenanceInboxSectionCode[] = [
  "WAITING",
  "TO_RELEASE",
  "SENT_BACK",
  "NEW",
  "TAKEN",
  "UNDER_WAY",
  "DONE",
];

const ROWS_SHOWN: Record<MaintenanceInboxSectionCode, number> = {
  SENT_BACK: 10,
  NEW: 10,
  TAKEN: 6,
  UNDER_WAY: 6,
  WAITING: 6,
  TO_RELEASE: 6,
  DONE: 3,
};

/** The list that holds what a section could not. */
const WHOLE_LIST: Record<MaintenanceInboxSectionCode, { to: string; search: Record<string, string> }> = {
  SENT_BACK: { to: "/maintenance/problems", search: { status: "OPEN" } },
  NEW: { to: "/maintenance/problems", search: { status: "OPEN", taker: "nobody" } },
  TAKEN: { to: "/maintenance/problems", search: { status: "OPEN" } },
  UNDER_WAY: { to: "/maintenance/work-orders", search: { status: "APPROVED" } },
  WAITING: { to: "/maintenance/work-orders", search: { only: "to-approve" } },
  TO_RELEASE: { to: "/assets/list", search: { availability: "GROUNDED" } },
  DONE: { to: "/maintenance/work-orders", search: { status: "COMPLETED" } },
};

/** The sections of work somebody has started. */
const STARTED: ReadonlySet<MaintenanceInboxSectionCode> = new Set(["TAKEN", "UNDER_WAY"]);

type InboxSectionRow = MaintenanceInbox["sections"][number] & { rows: number };

/**
 * What a mechanic started comes before what is new, but after a repair that was
 * sent back. Their own rows alone; the server puts those first in the section.
 */
function ownWorkFirst(sections: readonly InboxSectionRow[], viewer: Viewer): InboxSectionRow[] {
  const own = sections.flatMap((section) => {
    if (!STARTED.has(section.code)) return [];
    const mine = section.items.findIndex(
      (item) =>
        personOnIt(section.code, item)?.principalId !== viewer.principalId ||
        inboxSteps(section.code, item, viewer).primary === undefined,
    );
    const rows = Math.min(mine === -1 ? section.items.length : mine, section.rows);
    return rows === 0 ? [] : [{ ...section, rows }];
  });
  const others = sections.filter(({ code }) => !own.some((section) => section.code === code));
  return [
    ...others.filter(({ code }) => code === "SENT_BACK"),
    ...own,
    ...others.filter(({ code }) => code !== "SENT_BACK"),
  ];
}

const personOnIt = (code: MaintenanceInboxSectionCode, { issue, workOrder }: MaintenanceInboxItem): HistoryActor | null =>
  code === "UNDER_WAY" ? workOrder && personOnRepair(workOrder) : (issue?.takenBy ?? null);

/** What arrives, as against what a colleague moves along. */
const ARRIVES: ReadonlySet<MaintenanceInboxSectionCode> = new Set(["SENT_BACK", "NEW", "WAITING", "TO_RELEASE"]);

/**
 * Up to when this person has seen the inbox, on this device. Read once per
 * visit, so what is new stays marked while they work through it.
 */
function useSeenUntil(newest: string | null): string | null {
  const slug = useActiveSession()?.workspaceSlug;
  const person = useMeContext()?.principalId;
  const key = slug === undefined || person === undefined ? undefined : `routiq.maintenance.seen.${slug}.${person}`;
  const [seen] = useState(() => {
    try {
      return key === undefined ? null : localStorage.getItem(key);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (key === undefined || newest === null) return;
    try {
      localStorage.setItem(key, newest);
    } catch {
      // A phone that keeps nothing marks nothing as new.
    }
  }, [key, newest]);
  return seen;
}

/**
 * The workshop's inbox (#885): every open problem and repair by where it
 * stands, worst first, each with its one next step. The same page for every
 * role that reads Maintenance; only the order and the buttons differ.
 */
export function RepairInbox({ onAction }: { onAction: (dialog: MaintenanceDialog) => void }) {
  const { t } = useTranslation();
  const me = useMeContext();
  const inbox = useMaintenanceInbox();
  const viewer = useMemo(() => (me === undefined ? undefined : viewerOf(me)), [me]);
  const sections = useMemo(() => {
    const filled = (inbox.data?.sections ?? [])
      .filter((section) => section.total > 0)
      .map((section) => ({ ...section, rows: ROWS_SHOWN[section.code] }));
    if (canApproveWorkOrders(me?.role, me?.enabledModules)) {
      return filled.toSorted((a, b) => MANAGER_ORDER.indexOf(a.code) - MANAGER_ORDER.indexOf(b.code));
    }
    return viewer === undefined ? filled : ownWorkFirst(filled, viewer);
  }, [inbox.data, me, viewer]);
  const newest = useMemo(
    () =>
      sections
        .flatMap((section) => section.items.map((item) => inboxSince(section.code, item)))
        .reduce((last, at) => (at !== null && (last === null || at > last) ? at : last), null),
    [sections],
  );
  const seenUntil = useSeenUntil(newest);

  if (inbox.isError) {
    return (
      <ErrorState
        message={t("maintenance.inbox.loadFailed")}
        retryLabel={t("maintenance.retry")}
        onRetry={() => void inbox.refetch()}
      />
    );
  }
  if (inbox.data === undefined || viewer === undefined) {
    return <LoadingState label={t("maintenance.inbox.loading")} rows={4} />;
  }
  if (sections.length === 0) {
    return (
      <EmptyState
        icon={<CircleCheck className="size-7" aria-hidden />}
        message={
          <>
            <span className="block text-base font-semibold text-foreground">{t("maintenance.inbox.empty")}</span>
            {t("maintenance.inbox.emptyHint")}
          </>
        }
      />
    );
  }

  // One filled button on the page: the first thing this person can do.
  const first = sections
    .flatMap(({ code, items, rows }) => items.slice(0, rows).map((item) => ({ code, item })))
    .find(({ code, item }) => inboxSteps(code, item, viewer).primary !== undefined)?.item;

  return (
    <div data-slot="repair-inbox" className="flex flex-col gap-6">
      {sections.map(({ code, total, items, rows }) => (
        <InboxSection
          key={code}
          code={code}
          total={total}
          items={items}
          rows={rows}
          viewer={viewer}
          first={first}
          days={inbox.data.doneWindowDays}
          seenUntil={seenUntil}
          onAction={onAction}
        />
      ))}
    </div>
  );
}

function SectionMark({ code }: { code: MaintenanceInboxSectionCode }) {
  switch (code) {
    case "SENT_BACK":
      return <RepairStepMark step="sentBack" />;
    case "NEW":
      return <RepairStepMark step="reported" />;
    case "TAKEN":
      return (
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-info text-black">
          <UserRound className="size-4" />
        </span>
      );
    case "UNDER_WAY":
      return <RepairStepMark step="repairing" />;
    case "WAITING":
      return <RepairStepMark step="signOff" />;
    case "TO_RELEASE":
      return <RepairStepMark step="repaired" />;
    case "DONE":
      return <RepairStepMark step="onTheRoad" tone="neutral" />;
  }
}

function InboxSection({
  code,
  total,
  items,
  rows,
  viewer,
  first,
  days,
  seenUntil,
  onAction,
}: {
  code: MaintenanceInboxSectionCode;
  total: number;
  items: readonly MaintenanceInboxItem[];
  /** How many it shows before "See the others". */
  rows: number;
  viewer: Viewer;
  first: MaintenanceInboxItem | undefined;
  days: number;
  seenUntil: string | null;
  onAction: (dialog: MaintenanceDialog) => void;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, rows);
  const isFresh = (item: MaintenanceInboxItem) => {
    const at = inboxSince(code, item);
    const mine = code === "NEW" && item.issue?.reportedBy.principalId === viewer.principalId;
    return ARRIVES.has(code) && !mine && seenUntil !== null && at !== null && at > seenUntil;
  };
  const fresh = items.filter(isFresh).length;
  const title = `inbox-${code.toLowerCase()}`;

  return (
    <section aria-labelledby={title} data-section={code}>
      <div className="mb-2 flex items-center gap-2.5">
        <SectionMark code={code} />
        <h2 id={title} className="text-base font-semibold">
          {t(`maintenance.inbox.sections.${code}`, { days })}
        </h2>
        <span className="text-sm text-muted-foreground tabular-nums">{total}</span>
        <span role="status" className="empty:hidden">
          {fresh > 0 && <StatusBadge tone="danger">{t("maintenance.inbox.freshCount", { count: fresh })}</StatusBadge>}
        </span>
      </div>
      <Card className="gap-0 py-0">
        <ul className="divide-y">
          {shown.map((item) => (
            <InboxRow
              key={item.workOrder?.id ?? item.issue?.id}
              code={code}
              item={item}
              viewer={viewer}
              lead={item === first}
              fresh={isFresh(item)}
              onAction={onAction}
            />
          ))}
        </ul>
        {items.length > shown.length ? (
          <Button variant="ghost" className="w-full rounded-t-none border-t" onClick={() => setAll(true)}>
            {t("maintenance.inbox.more", { count: total - shown.length })}
          </Button>
        ) : (
          total > items.length && (
            <Link {...WHOLE_LIST[code]} className={cn(buttonVariants({ variant: "ghost" }), "w-full rounded-t-none border-t")}>
              {t("maintenance.inbox.all")}
            </Link>
          )
        )}
      </Card>
    </section>
  );
}

function InboxRow({
  code,
  item,
  viewer,
  lead,
  fresh,
  onAction,
}: {
  code: MaintenanceInboxSectionCode;
  item: MaintenanceInboxItem;
  viewer: Viewer;
  lead: boolean;
  fresh: boolean;
  onAction: (dialog: MaintenanceDialog) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const stepLabel = useStepLabel();
  const { run, busy } = useRunStep(onAction);
  const { issue, workOrder } = item;
  const { asset } = (issue ?? workOrder)!;
  const { primary, others } = inboxSteps(code, item, viewer);
  const record = inboxRecord(item);
  const since = inboxSince(code, item);
  const stands = issue?.status === "OPEN" && issue.safetyCritical;
  const PrimaryIcon = primary === undefined ? Hand : STEP_ICONS[primary.key];

  return (
    <li data-slot="inbox-row" className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3 p-3 md:grid-cols-[2.5rem_minmax(0,1fr)_auto_auto] md:items-center md:px-4">
      <span
        aria-hidden
        className={cn(
          "grid size-10 place-items-center rounded-lg",
          stands ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
        )}
      >
        <Truck className="size-5" />
      </span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-semibold whitespace-nowrap tabular-nums">{asset.assetCode}</span>
          {since !== null && (
            <time dateTime={since} title={formatDateTime(since, locale)} className="text-muted-foreground">
              {formatRelativeTime(since, locale)}
            </time>
          )}
          {fresh && <StatusBadge tone="danger">{t("maintenance.inbox.fresh")}</StatusBadge>}
        </p>
        <Link
          to="/maintenance"
          search={{ panel: panelParam(record) }}
          resetScroll={false}
          className="mt-0.5 line-clamp-2 text-base leading-snug font-medium underline-offset-4 hover:underline"
        >
          {issue?.description ?? workOrder?.description}
        </Link>
        <RowFacts code={code} item={item} stands={stands} yours={primary !== undefined} />
      </div>
      {primary !== undefined && (
        <Button
          variant={lead ? "default" : "outline"}
          className="col-span-3 col-start-1 row-start-2 w-full md:col-span-1 md:col-start-3 md:row-start-1 md:w-auto"
          disabled={busy}
          onClick={() => run(primary, item)}
        >
          <PrimaryIcon aria-hidden />
          {stepLabel(primary)}
        </Button>
      )}
      <span className="col-start-3 row-start-1 md:col-start-4">
        {others.length > 0 && <RowMenu label={asset.assetCode} steps={others.map((step) => ({ step }))} onStep={(step) => run(step, item)} />}
      </span>
    </li>
  );
}

/** What a mechanic needs before opening it: may it move, what came back, who has it, whom it waits for. */
function RowFacts({
  code,
  item,
  stands,
  yours,
}: {
  code: MaintenanceInboxSectionCode;
  item: MaintenanceInboxItem;
  stands: boolean;
  yours: boolean;
}) {
  const { t } = useTranslation();
  const { issue, workOrder, next, releaseBlocked } = item;
  const unknown = t("history.actor.unknown");
  const sentBack = code === "SENT_BACK" ? (issue?.sentBack ?? workOrder?.sentBack) : null;
  const onIt = personOnIt(code, item);
  const rejected = code === "NEW" && workOrder?.status === "REJECTED" ? workOrder : null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      {stands && (
        <span className="inline-flex items-center gap-1 font-medium text-destructive">
          <ShieldAlert className="size-4 shrink-0" aria-hidden />
          {t("maintenance.inbox.cannotDrive")}
        </span>
      )}
      {sentBack != null && (
        <span className="line-clamp-2 text-foreground">
          {t(sentBack.reason === issue?.description ? "maintenance.inbox.sentBackByName" : "maintenance.inbox.sentBackBy", {
            name: sentBack.by.displayName ?? unknown,
            reason: sentBack.reason,
          })}
        </span>
      )}
      {rejected !== null && rejected.rejectReason !== null && (
        <span className="line-clamp-2 text-foreground">
          {t("maintenance.inbox.rejectedBy", {
            name: rejected.rejectedBy?.displayName ?? unknown,
            reason: rejected.rejectReason,
          })}
        </span>
      )}
      {code === "NEW" && issue !== null && rejected === null && (
        <span>{t("maintenance.inbox.reportedBy", { name: issue.reportedBy.displayName ?? unknown })}</span>
      )}
      {(code === "TAKEN" || code === "DONE") && <RepairStepBadge facts={inboxFacts(item)} />}
      {code === "UNDER_WAY" && onIt !== null && (
        <span className="inline-flex items-center gap-1.5">
          <PersonMark name={onIt.displayName} className="size-5 text-[0.6rem]" />
          {onIt.displayName ?? unknown}
        </span>
      )}
      {code === "UNDER_WAY" && onIt === null && workOrder !== null && (
        <span>{t("maintenance.inbox.askedBy", { name: workOrder.createdBy.displayName ?? unknown })}</span>
      )}
      {workOrder !== null && (code === "UNDER_WAY" || code === "WAITING") && (
        <RecordNumber>{recordNumberText(t, "work_order", workOrder.number)}</RecordNumber>
      )}
      {releaseBlocked && <span>{t("maintenance.inbox.blocked")}</span>}
      {!yours && !releaseBlocked && next !== null && <WaitsFor code={code} next={next} />}
    </div>
  );
}

function WaitsFor({ code, next }: { code: MaintenanceInboxSectionCode; next: NextStep }) {
  const { t, i18n } = useTranslation();
  const act = code === "TO_RELEASE" ? "releaseBy" : code === "UNDER_WAY" ? "toDoBy" : "waitsFor";
  return (
    <span>
      {next.people.length === 0
        ? t(`maintenance.inbox.${act}Nobody`)
        : t(`maintenance.inbox.${act}`, { who: whoText(t, i18n.resolvedLanguage, next) })}
    </span>
  );
}
