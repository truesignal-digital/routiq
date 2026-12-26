import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/page";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CardRoom, roomRange } from "@/dashboard/card-room.js";
import { LATE_NOTICE } from "@/dashboard/late-notices.js";
import { expectCard, forgetCard, usePageOwner, wasOnPage } from "@/dashboard/page-memory.js";
import { useEntries } from "@/finance/useEntries.js";
import { cn } from "@/lib/utils.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";
import { EntryRows } from "./EntryRows.js";
import { CARD_LINK, MoneyCard, type MoneyPage } from "./money-page.js";

const SHOWN = 5;
const NONE_ABOVE: ReadonlySet<string> = new Set();

/** The filters these cards use, as both the read and the list's address spell them. */
interface CardFilter {
  direction?: "EXPENSE";
  economicFrom?: string;
  economicTo?: string;
  recordedBy?: "ME";
  evidence?: "MISSING";
  refused?: "OPEN";
  /** The list opens in this order by itself, so its address leaves it out. */
  sort?: "economicDate:desc";
}

/** The first rows of the entries list under one filter, and a link to that same list. */
export function EntriesCard({
  slot,
  title,
  empty,
  params,
  waitFor = true,
  everyState,
  shown = SHOWN,
  listedAbove = NONE_ABOVE,
}: {
  slot: string;
  title: string;
  empty: string;
  params: CardFilter;
  /** False while what the filter depends on is still read. */
  waitFor?: boolean;
  everyState?: boolean;
  shown?: number;
  /**
   * Entries another card already shows: left out here, and the card with them
   * when nothing else is left. "unread" until known, so that no row is taken
   * away from under a finger.
   */
  listedAbove?: ReadonlySet<string> | "unread";
}) {
  const { t } = useTranslation();
  const query = useEntries(params, waitFor);
  const page = listedAbove === "unread" ? undefined : query.data?.pages[0];
  const entries = page?.entries.filter((entry) => listedAbove === "unread" || !listedAbove.has(entry.id)) ?? [];
  if (entries.length === 0 && (page?.entries.length ?? 0) > 0) return null;
  const { sort: _inListOrder, ...search } = params;
  return (
    <MoneyCard
      slot={slot}
      title={title}
      ready={page !== undefined || query.isError}
      action={
        entries.length > shown ? (
          <Link to="/finance/entries" search={search} className={CARD_LINK}>
            {t("dashboard.seeAll")}
          </Link>
        ) : null
      }
    >
      {query.isError ? (
        <ErrorState
          message={t("home.recent.loadFailed")}
          retryLabel={t("home.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : entries.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <EntryRows entries={entries.slice(0, shown)} {...(everyState === undefined ? {} : { everyState })} />
      )}
    </MoneyCard>
  );
}

/** The filter behind Latest expenses; its loader asks with the same one. */
export const latestExpenses = (period: { from: string; to: string } | undefined): CardFilter => ({
  direction: "EXPENSE",
  sort: "economicDate:desc",
  ...(period === undefined ? {} : { economicFrom: period.from, economicTo: period.to }),
});

/** The period's last expenses, waiting ones included and marked. */
export function LatestExpenses({ page: { overview } }: { page: Pick<MoneyPage, "overview"> }) {
  const { t } = useTranslation();
  return (
    <EntriesCard
      slot="money-latest"
      title={t("dashboard.latest.title")}
      empty={t("dashboard.latest.empty")}
      params={latestExpenses(overview?.period)}
      waitFor={overview !== undefined}
    />
  );
}

const MY_ENTRIES_SHOWN = 3;

/** The reader's last entries, without those the cards above already ask something about. */
export function MyEntries() {
  const { t } = useTranslation();
  const reads = [useEntries(MY_REFUSED), useEntries(MY_MISSING_RECEIPTS)];
  const above = new Set(reads.flatMap(({ data }) => data?.pages[0]?.entries.map((entry) => entry.id) ?? []));
  return (
    <EntriesCard
      slot="my-entries"
      title={t(above.size > 0 ? "dashboard.mine.otherEntries" : "dashboard.mine.entries")}
      empty={t("dashboard.mine.noEntries")}
      params={MY_ENTRIES}
      shown={MY_ENTRIES_SHOWN}
      listedAbove={reads.some(({ data, isError }) => data === undefined && !isError) ? "unread" : above}
      everyState
    />
  );
}

export const MY_ENTRIES: CardFilter = { recordedBy: "ME" };
/** What an approver refused and nobody has recorded again: rare, so the card shows only then. */
export const MY_REFUSED: CardFilter = { recordedBy: "ME", refused: "OPEN" };
export const MY_MISSING_RECEIPTS: CardFilter = { recordedBy: "ME", evidence: "MISSING" };

const REFUSED_CARD = "my-refused";
/** About how tall: enough to keep a place for a card not yet drawn on this device. */
const CARD_HEADER = 72;
const ENTRY_ROW = 72;

/**
 * The reader's refused entries, each one a tap from "Record again". It is no
 * list of its own elsewhere, so every row shows and there is no "See all".
 * They come first on the page, when there are any: known before the page is
 * drawn, or on it last time. One learnt after that is said in a notice, which
 * puts the card in its place when the reader asks.
 */
export function useMyRefused(enabled = true): { card: ReactNode; notice: ReactNode } {
  const { t } = useTranslation();
  const owner = usePageOwner();
  const query = useEntries(MY_REFUSED, enabled);
  const range = roomRange(undefined, useAmbientBranchId());
  const entries = query.data?.pages[0]?.entries;
  const count = entries?.length;
  const [placed, setPlaced] = useState(() => enabled && (count === undefined ? wasOnPage(owner, REFUSED_CARD) : count > 0));
  const asked = useRef(false);

  useEffect(() => {
    if (count === 0) forgetCard(owner, REFUSED_CARD);
    else if (count !== undefined) expectCard(owner, REFUSED_CARD, range, CARD_HEADER + count * ENTRY_ROW);
  }, [owner, range, count]);

  useEffect(() => {
    if (!placed || !asked.current) return;
    asked.current = false;
    document.querySelector(`[data-slot='${REFUSED_CARD}']`)?.scrollIntoView({ block: "center" });
  }, [placed]);

  const card = placed ? (
    <CardRoom card={REFUSED_CARD}>
      <MoneyCard slot={REFUSED_CARD} title={t("dashboard.mine.refused")} ready={entries !== undefined || query.isError}>
        {query.isError ? (
          <ErrorState message={t("home.recent.loadFailed")} retryLabel={t("home.retry")} onRetry={() => void query.refetch()} />
        ) : entries === undefined || entries.length === 0 ? (
          <p className="text-muted-foreground">{t("dashboard.mine.noneRefused")}</p>
        ) : (
          <EntryRows entries={entries} everyState />
        )}
      </MoneyCard>
    </CardRoom>
  ) : null;

  const notice =
    !placed && count !== undefined && count > 0 ? (
      <Alert data-slot="refused-notice" className={cn(LATE_NOTICE, "flex items-center justify-between gap-3")}>
        <AlertTitle>{t("dashboard.mine.refusedLate", { count })}</AlertTitle>
        <Button
          variant="outline"
          onClick={() => {
            asked.current = true;
            setPlaced(true);
          }}
        >
          {t("dashboard.mine.seeRefused")}
        </Button>
      </Alert>
    ) : null;

  return { card, notice };
}
