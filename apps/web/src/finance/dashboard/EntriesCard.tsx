import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/page";
import { useEntries } from "@/finance/useEntries.js";
import { EntryRows } from "./EntryRows.js";
import { CARD_LINK, MoneyCard, type MoneyPage } from "./money-page.js";

const SHOWN = 5;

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
  listedAbove,
}: {
  slot: string;
  title: string;
  empty: string;
  params: CardFilter;
  /** False while what the filter depends on is still read. */
  waitFor?: boolean;
  everyState?: boolean;
  shown?: number;
  /** Entries another card already shows: left out here, and the card with them when nothing else is left. */
  listedAbove?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const query = useEntries(params, waitFor);
  const page = query.data?.pages[0];
  const entries = page?.entries.filter((entry) => !listedAbove?.has(entry.id)) ?? [];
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
  const refused = useEntries(MY_REFUSED).data?.pages[0]?.entries ?? [];
  const missing = useEntries(MY_MISSING_RECEIPTS).data?.pages[0]?.entries ?? [];
  const above = new Set([...refused, ...missing].map((entry) => entry.id));
  return (
    <EntriesCard
      slot="my-entries"
      title={t(above.size > 0 ? "dashboard.mine.otherEntries" : "dashboard.mine.entries")}
      empty={t("dashboard.mine.noEntries")}
      params={MY_ENTRIES}
      shown={MY_ENTRIES_SHOWN}
      listedAbove={above}
      everyState
    />
  );
}

export const MY_ENTRIES: CardFilter = { recordedBy: "ME" };
/** What an approver refused and nobody has recorded again: rare, so the card shows only then. */
export const MY_REFUSED: CardFilter = { recordedBy: "ME", refused: "OPEN" };
export const MY_MISSING_RECEIPTS: CardFilter = { recordedBy: "ME", evidence: "MISSING" };

/**
 * The reader's refused entries, each one a tap from "Record again". It is no
 * list of its own elsewhere, so every row shows and there is no "See all".
 */
export function MyRefused() {
  const { t } = useTranslation();
  const entries = useEntries(MY_REFUSED).data?.pages[0]?.entries ?? [];
  if (entries.length === 0) return null;
  return (
    <MoneyCard slot="my-refused" title={t("dashboard.mine.refused")} ready action={null}>
      <EntryRows entries={entries} everyState />
    </MoneyCard>
  );
}
