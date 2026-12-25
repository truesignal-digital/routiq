import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { HistoryPayer, HistoryStoryState, VehicleStory } from "@routiq/contracts";
import { formatDate, formatMoney, formatTime } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { byDay, HistoryDayHeading } from "./days.js";
import { HistoryLineRow, HistorySentence, type OpenRecord } from "./HistoryLines.js";
import { actorName, recordTitle } from "./line.js";
import { StoryIcon, StoryStatusBadge } from "./StoryStatusBadge.js";

const isEntry = (story: VehicleStory) => story.root.entityType === "financial_entry";

/** An expense is told by its sentence, which says who, how much and for what; the rest have a name. */
function useStoryTitle(): (story: VehicleStory) => string | null {
  const { t, i18n } = useTranslation();
  return (story) => (isEntry(story) ? null : recordTitle(story.root.entityType, story.params, t, i18n.language));
}

/** What the second person did with it, for the words of `history.people`. */
const HANDLED: Partial<Record<HistoryStoryState, string>> = {
  REPAIRED: "repaired",
  BACK_ON_ROAD: "repaired",
  TAKEN: "inHand",
  WAITS_APPROVAL: "inHand",
  BEING_REPAIRED: "inHand",
  SENT_BACK: "inHand",
  REFUSED: "refused",
  CANCELLED: "cancelled",
  DISMISSED: "dismissed",
};

/**
 * Who began it and who sees to it: "Reported by Sali, repaired by Hervé".
 * Never the last person who touched it, who may only have approved a cost.
 */
function peopleText(story: VehicleStory, t: TFunction): string | null {
  const by = story.opening === null ? null : actorName(story.opening.actor, t);
  const handler = story.handledBy === null ? null : actorName(story.handledBy, t);
  if (isEntry(story)) {
    if (handler === null) return null;
    return t(story.state === null ? "history.people.approvedBy" : "history.people.by", { handler });
  }
  const how = (handler !== null && story.state !== null && HANDLED[story.state]) || "none";
  const began = { operational_issue: "reported", work_order: "planned", activity: "recorded" }[story.root.entityType];
  if (began === undefined) return null;
  if (by === null) return how === "none" ? null : t("history.people.handled", { how, handler });
  const same = story.handledBy !== null && story.handledBy.principalId === story.opening?.actor.principalId;
  return t("history.people.began", { began, by, how, handler: handler ?? "", same: same ? "yes" : "no" });
}

/** "paid by Hervé, to pay back": whose money it was and whether anything is still to give. */
function payerText({ paidBy, name, settled }: HistoryPayer, posted: boolean, t: TFunction): string | null {
  if (paidBy !== "CASH_DESK" && name === null) return paidBy === "NOT_PAID" && !settled ? t("history.payer.unpaid") : null;
  return t(`history.payer.${paidBy}`, { name, left: settled ? "none" : posted ? "some" : "unknown" });
}

/** Where it stands now, who began it, who sees to it and when. */
function StoryMeta({
  story,
  withDay,
  steps,
}: {
  story: VehicleStory;
  withDay: boolean;
  steps: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { happenedAt, recordedOn } = story.last;
  const people = peopleText(story, t);
  // "Rejected by Nadège" is one phrase; the people of a repair are a sentence of their own.
  const joined = isEntry(story) && story.state !== null && people !== null;
  const owed = isEntry(story) && story.state === null ? story.payers.map((payer) => entryPayer(payer, t)) : [];
  const facts = [
    joined ? null : people,
    ...owed,
    withDay ? formatDate(story.happenedOn, locale) : happenedAt === null ? null : formatTime(happenedAt, locale),
    steps ? t("history.steps", { count: story.lineCount }) : null,
    steps && story.startedOn !== story.happenedOn
      ? t("history.started", { date: formatDate(story.startedOn, locale) })
      : null,
    recordedOn === null || withDay ? null : t("history.recordedOn", { date: formatDate(recordedOn, locale) }),
  ].filter((fact) => fact !== null);
  return (
    <span className="block text-xs text-muted-foreground sm:col-start-1">
      <StoryStatusBadge story={story} />
      {joined && ` ${people}`}
      {story.offRoad && (
        <>
          {story.state !== null && <span aria-hidden> · </span>}
          <span className="font-medium text-destructive">{t("history.offRoad")}</span>
        </>
      )}
      {(story.state !== null || story.offRoad) && facts.length > 0 && <span aria-hidden> · </span>}
      <span className="tabular-nums">{facts.join(" · ")}</span>
    </span>
  );
}

/** What an expense's sentence cannot know: whether its payer has the money back. */
function entryPayer({ paidBy, settled }: HistoryPayer, t: TFunction): string | null {
  return paidBy === "CASH_DESK" ? null : t(`history.payer.now.${paidBy}`, { settled: settled ? "yes" : "no" });
}

/**
 * What the story cost and brought in, for the roles the server sends it to,
 * and how much of it is still to approve: the vehicle's Money tab counts that
 * part apart.
 */
function StoryMoney({ story, className }: { story: VehicleStory; className?: string }) {
  const { t, i18n } = useTranslation();
  const money = { currency: story.currency ?? "XAF", locale: i18n.language };
  const sums = [
    { direction: "REVENUE" as const, posted: story.earnedMinor ?? 0, toApprove: story.earnedToApproveMinor ?? 0 },
    { direction: "EXPENSE" as const, posted: story.spentMinor ?? 0, toApprove: story.spentToApproveMinor ?? 0 },
  ].filter((sum) => sum.posted !== 0 || sum.toApprove !== 0);
  // An expense says its amount and its payer in its own sentence.
  if (sums.length === 0 || isEntry(story)) return null;
  const spent = sums.find((sum) => sum.direction === "EXPENSE");
  const payers = spent === undefined ? [] : story.payers.map((payer) => payerText(payer, spent.posted !== 0, t));
  // The state speaks for the whole story, so it says enough only when all the money waits.
  const stateSaysIt = story.state === "WAITS_APPROVAL" && sums.every((sum) => sum.posted === 0);
  return (
    <span className={cn("flex flex-wrap gap-x-3 text-sm tabular-nums", className)}>
      {sums.map(({ direction, posted, toApprove }) => (
        <span key={direction} className="sm:text-right">
          <span className="font-semibold">
            {formatMoney(posted + toApprove, { ...money, sign: { context: "ledger", direction } })}
          </span>
          {toApprove !== 0 && !stateSaysIt && (
            <span className="block text-xs text-warning-foreground">
              {posted === 0
                ? t("history.state.WAITS_APPROVAL")
                : t("history.ofWhichToApprove", { amount: formatMoney(toApprove, money) })}
            </span>
          )}
          {direction === "EXPENSE" &&
            [...new Set(payers)].map((payer) => payer !== null && (
              <span key={payer} className="block text-xs text-muted-foreground">
                {payer}
              </span>
            ))}
        </span>
      ))}
    </span>
  );
}

/**
 * What happened, one block per story, newest first, under the day of its
 * latest step. A story opens on its lines; a single event is its own line and has
 * nothing to open.
 */
export function HistoryStories({
  stories,
  openRecord,
  renderLines,
}: {
  stories: readonly VehicleStory[];
  openRecord: OpenRecord;
  /** Every line of one story, asked for only once it is opened. */
  renderLines: (story: VehicleStory) => ReactNode;
}) {
  return (
    <ol className="flex flex-col gap-5">
      {byDay(stories, (story) => story.happenedOn).map((day) => (
        <li key={day.key}>
          <HistoryDayHeading at={day.at} />
          <ol className="flex flex-col gap-2">
            {day.items.map((story) => (
              <li key={story.id} data-testid="history-story" className="rounded-xl bg-card ring-1 ring-foreground/10">
                <StoryBlock story={story} openRecord={openRecord} renderLines={renderLines} />
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  );
}

function StoryBlock({
  story,
  openRecord,
  renderLines,
}: {
  story: VehicleStory;
  openRecord: OpenRecord;
  renderLines: (story: VehicleStory) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const linesId = useId();
  const title = useStoryTitle()(story);

  if (story.lineCount === 1 && (title === null || story.state === null)) {
    return (
      <div className="px-3 py-3 sm:px-4">
        <HistoryLineRow
          line={story.last}
          dated={false}
          showRecord
          openRecord={openRecord}
          marker={<StoryIcon story={story} />}
        />
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={linesId}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-2.5 rounded-xl px-3 py-3 text-left hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring sm:px-4"
      >
        <StoryIcon story={story} />
        <span className="grid min-w-0 flex-1 gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_auto]">
          <span className={cn("text-sm leading-snug break-words", title !== null && "font-semibold")}>
            {title ?? <HistorySentence line={toldBy(story)} />}
          </span>
          <StoryMoney story={story} className="sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:justify-end" />
          <StoryMeta story={story} withDay={false} steps={story.lineCount > 1} />
        </span>
        <ChevronDown
          aria-hidden
          className={cn("mt-1.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>
      <div id={linesId} hidden={!open} className="border-t px-3 py-3 sm:px-4">
        {open && renderLines(story)}
      </div>
    </>
  );
}

/** The line that says what happened: an expense's own, not the approval that came after it. */
const toldBy = (story: VehicleStory) => (isEntry(story) ? (story.opening ?? story.last) : story.last);

/** One story on a card of the latest: no lines, and its record a tap away. */
export function CompactStory({ story, onOpen }: { story: VehicleStory; onOpen: (() => void) | null }) {
  const title = useStoryTitle()(story);
  const single = story.lineCount === 1 && (title === null || story.state === null);
  const body = (
    <>
      <StoryIcon story={story} small />
      <span className="min-w-0 flex-1">
        <span className="block text-sm leading-snug break-words">
          {title === null || single ? <HistorySentence line={toldBy(story)} /> : title}
        </span>
        <StoryMeta story={story} withDay steps={false} />
      </span>
    </>
  );
  return onOpen === null ? (
    <div className="flex items-start gap-3 px-4 py-2.5">{body}</div>
  ) : (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-11 w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
    >
      {body}
    </button>
  );
}
