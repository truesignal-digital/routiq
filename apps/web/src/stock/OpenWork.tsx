import { useState } from "react";
import { ArrowLeftRight, ChevronRight, ClipboardCheck, ShoppingCart } from "lucide-react";
import { useTranslation } from "react-i18next";
import { STOCK_OPEN_WORK_LIMIT, type StockOpenWorkItem, type StockOpenWorkKind } from "@routiq/contracts";
import { useMeContext, type MeContext } from "@/auth/me.js";
import { TO_DO_LIMIT, ToDoList, type ToDoItem } from "@/components/overview/to-do-list.js";
import { ErrorState, LoadingState } from "@/components/page";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { useCardRoom } from "@/dashboard/card-room.js";
import { formatDateTime, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { cn } from "@/lib/utils";
import { itemsText } from "./items-text.js";
import { canReadTransfers, mayApproveOwnOrder } from "./permissions.js";
import { useStockOpenWork } from "./useStockOpenWork.js";

type Translate = ReturnType<typeof useTranslation>["t"];

const ICONS = {
  COUNT: ClipboardCheck,
  PURCHASE_ORDER: ShoppingCart,
  TRANSFER: ArrowLeftRight,
} as const satisfies Record<StockOpenWorkKind, unknown>;

/** The colour the record's own page gives this state: the button already says whose turn it is. */
const TONES: Readonly<Record<StockOpenWorkItem["step"], StatusBadgeTone>> = {
  DECIDE_COUNT: "warning",
  RECOUNT: "warning",
  DECIDE_ORDER: "warning",
  CORRECT_ORDER: "danger",
  RECEIVE_ORDER: "info",
  DECIDE_TRANSFER: "warning",
  DISPATCH_TRANSFER: "info",
  CONFIRM_ARRIVAL: "info",
  SETTLE_MISSING: "warning",
};

function titleOf(item: StockOpenWorkItem, t: Translate): string {
  if (item.kind === "COUNT") return t("stock.openWork.countOf", { item: item.count?.item.name ?? "" });
  return recordNumberText(t, item.kind === "TRANSFER" ? "transfer_order" : "purchase_order", item.number);
}

function aboutText(item: StockOpenWorkItem, t: Translate): string | null {
  if (item.count !== null) {
    return t("stock.openWork.about.count", { counted: item.count.countedQuantity, system: item.count.systemQuantity });
  }
  if (item.order !== null) {
    return t("stock.openWork.about.order", {
      supplier: item.order.supplierName,
      total: formatMoney(item.order.totalMinor, { currency: item.order.currency }),
    });
  }
  if (item.transfer !== null) {
    const { source, destination, itemCount, onlyItem } = item.transfer;
    return t("stock.openWork.about.transfer", {
      from: source.name,
      to: destination.name,
      items: itemsText(t, itemCount, onlyItem),
    });
  }
  return null;
}

function statusText(item: StockOpenWorkItem, t: Translate): string {
  if (item.step === "RECEIVE_ORDER" && (item.order?.receivedUnits ?? 0) > 0) return t("stock.orders.delivery.PARTIAL");
  return t(`stock.openWork.status.${item.step}`);
}

function nextText(item: StockOpenWorkItem, t: Translate): string {
  return t(`stock.openWork.next.${item.step}`, {
    received: item.order?.receivedUnits ?? 0,
    ordered: item.order?.orderedUnits ?? 0,
    items: item.transfer === null ? "" : itemsText(t, item.transfer.itemCount, item.transfer.onlyItem),
    to: item.transfer?.destination.name ?? "",
  });
}

/**
 * Who takes the step, for a row the viewer can't act on. The server's roles,
 * not this file's: it also decides `canAct`. A member with the right role and branch who still may not act did
 * an earlier step, so the row says why it has no button for them.
 */
function whoText(item: StockOpenWorkItem, me: MeContext | undefined, t: Translate, language: string | undefined): string {
  const values = {
    roles: new Intl.ListFormat(language, { type: "disjunction" }).format(item.roles.map((role) => t(`users.roles.${role}`))),
    branch: item.branch.name,
  };
  const holdsRole =
    me !== undefined &&
    item.roles.includes(me.role) &&
    (me.branchScope === "ALL" || me.branchScope.includes(item.branch.id));
  if (
    holdsRole &&
    item.step === "DECIDE_ORDER" &&
    item.handedOverBy.principalId === me.principalId &&
    mayApproveOwnOrder(me.role)
  ) {
    return t("stock.openWork.who.ownOrder");
  }
  return t(holdsRole ? "stock.openWork.who.another" : "stock.openWork.who.role", values);
}

function pageOf(item: StockOpenWorkItem, me: MeContext | undefined): string | undefined {
  if (item.kind === "COUNT") return "/stock/counts";
  if (item.kind === "PURCHASE_ORDER") return `/stock/orders/${item.id}`;
  // Finance reads the row, but the transfer's own page is not theirs.
  return canReadTransfers(me?.role) ? `/stock/transfers/${item.id}` : undefined;
}

/** The steps whose button does not say it all: why a count can't be approved, how much came, how much is missing. */
const SAYS_MORE: ReadonlySet<StockOpenWorkItem["step"]> = new Set(["RECOUNT", "RECEIVE_ORDER", "SETTLE_MISSING"]);

export function openWorkRow(
  item: StockOpenWorkItem,
  me: MeContext | undefined,
  t: Translate,
  language: string | undefined,
): ToDoItem {
  const Icon = ICONS[item.kind];
  const page = pageOf(item, me);
  return {
    key: `${item.kind}:${item.id}`,
    icon: <Icon className="size-4" aria-hidden />,
    title: (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {titleOf(item, t)}
        <StatusBadge tone={TONES[item.step]}>{statusText(item, t)}</StatusBadge>
      </span>
    ),
    detail: (
      <span data-slot="open-work-detail" data-step={item.step} className="mt-1 flex flex-col gap-0.5">
        <span>{aboutText(item, t)}</span>
        {SAYS_MORE.has(item.step) && <span className="text-sm text-foreground">{nextText(item, t)}</span>}
        {!item.canAct && <span className="text-sm text-foreground">{whoText(item, me, t, language)}</span>}
        <span>
          {t(`stock.openWork.since.${item.step}`, {
            name: item.handedOverBy.displayName ?? t("history.actor.unknown"),
            time: formatDateTime(item.waitingSince, language),
          })}
        </span>
      </span>
    ),
    ...(page === undefined
      ? {}
      : {
          action: {
            label: t(item.canAct ? `stock.openWork.action.${item.step}` : "stock.openWork.open"),
            to: page,
            ...(item.kind === "COUNT" && item.canAct ? { search: { status: item.step === "RECOUNT" ? "RECOUNT" : "SUBMITTED", decide: item.id } } : {}),
            ...(item.step === "RECEIVE_ORDER" && item.canAct ? { search: { open: "receive" } } : {}),
          },
        }),
  };
}

/**
 * What has to happen next in the stores: every count, purchase order and
 * transfer that waits for someone, with the role that takes the step and the
 * person who handed it over. The viewer's own come first, in the server's order.
 * `onlyMine` is for a page about something else: one line says how many wait,
 * and opens the viewer's own rows, then the others.
 */
export function OpenWork({ onlyMine = false }: { onlyMine?: boolean }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const me = useMeContext();
  const query = useStockOpenWork();
  const room = useCardRoom(query.data !== undefined);
  const [opened, setOpened] = useState(!onlyMine);
  const [expanded, setExpanded] = useState(false);
  const work = query.data;
  const items = work?.items ?? [];
  // A company with one branch has nowhere to transfer to.
  const kinds = work?.kinds.filter((kind) => kind !== "TRANSFER" || me?.oneBranch !== true) ?? [];
  const mine = items.filter((item) => item.canAct);
  const first = (onlyMine ? mine : items).slice(0, TO_DO_LIMIT);
  const shown = expanded ? items : first;

  // The line keeps its height from the first paint, so the list under it does not move.
  if (!query.isError && (!opened || (onlyMine && items.length === 0))) {
    return (
      <div data-slot="stock-open-work" className="flex min-h-13.5 items-center justify-between gap-3 rounded-lg border px-3 py-1 text-sm desktop:min-h-11">
        <p data-slot="open-work-summary">
          {work === undefined
            ? t("stock.openWork.loading")
            : items.length === 0
              ? t("stock.openWork.empty")
              : t("stock.openWork.summary", { mine: mine.length, others: items.length - mine.length })}
        </p>
        {items.length > 0 && (
          <Button type="button" variant="outline" size="desktop-sm" className="shrink-0" onClick={() => setOpened(true)}>
            {t("stock.openWork.show")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <Card ref={room.card} data-slot="stock-open-work" style={{ minHeight: room.minHeight }}>
      <CardHeader>
        <CardTitle>{t("stock.openWork.title")}</CardTitle>
        {work !== undefined && items.length > 0 && (
          <CardDescription data-slot="open-work-summary">
            {t("stock.openWork.summary", { mine: mine.length, others: items.length - mine.length })}
          </CardDescription>
        )}
        {/* The line is kept while the work loads, so the rows do not move when it comes. */}
        {query.isPending && <CardDescription aria-hidden>{"\u00A0"}</CardDescription>}
      </CardHeader>
      <CardContent ref={room.content} className={cn("flex flex-col gap-3", room.spare && "flex-1 justify-center")}>
        {query.isError ? (
          <ErrorState
            message={t("stock.openWork.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : work === undefined ? (
          <LoadingState label={t("stock.openWork.loading")} rows={2} />
        ) : (
          <>
            {(shown.length > 0 || items.length === 0) && (
              <ToDoList
                items={shown.map((item) => openWorkRow(item, me, t, language))}
                empty={t("stock.openWork.empty")}
                limit={shown.length}
                actionBelowOnPhone
              />
            )}
            {items.length > first.length && (
              <Button type="button" variant="outline" className="self-start" onClick={() => setExpanded(!expanded)}>
                {expanded ? t("stock.openWork.showFewer") : t("stock.openWork.showAll", { count: items.length })}
              </Button>
            )}
            {!work.complete && (
              <p data-slot="open-work-covers" className="text-xs text-muted-foreground">
                {t("stock.openWork.incomplete", { limit: STOCK_OPEN_WORK_LIMIT })}
              </p>
            )}
          </>
        )}
        {work !== undefined && <ApprovalPaths kinds={kinds} />}
      </CardContent>
    </Card>
  );
}

/** Who does what, in order, for the kinds this viewer reads. */
function ApprovalPaths({ kinds }: { kinds: readonly StockOpenWorkKind[] }) {
  const { t } = useTranslation();
  return (
    <details data-slot="approval-paths" className="group border-t pt-2">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
        {t("stock.openWork.path.title")}
      </summary>
      <dl className="flex flex-col gap-3 pb-2 text-sm">
        {kinds.map((kind) => (
          <div key={kind}>
            <dt className="font-medium">{t(`stock.openWork.path.${kind}.name`)}</dt>
            <dd className="text-muted-foreground">{t(`stock.openWork.path.${kind}.steps`)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
