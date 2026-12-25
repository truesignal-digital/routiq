import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { VehicleStory } from "@routiq/contracts";
import { formatDate, formatMoney, formatTime, localDayKey } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { byDay, HistoryDayHeading } from "./days.js";
import { HistoryLineRow, HistorySentence, type OpenRecord } from "./HistoryLines.js";
import { actorName, recordTitle } from "./line.js";
import { StoryIcon, StoryStatusBadge } from "./StoryStatusBadge.js";

function useStoryTitle(): (story: VehicleStory) => string | null {
  const { t, i18n } = useTranslation();
  return (story) => recordTitle(story.root.entityType, story.params, t, i18n.language);
}

/** Where it stands now, who moved it last and when. */
function StoryMeta({
  story,
  withDay,
  steps,
  named,
}: {
  story: VehicleStory;
  withDay: boolean;
  steps: boolean;
  /** The line above already says who. */
  named: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const at = story.last.occurredAt;
  const started = localDayKey(story.firstAt) !== localDayKey(at);
  const facts = [
    ...(named ? [] : [actorName(story.last.actor, t)]),
    withDay ? formatDate(at, locale) : formatTime(at, locale),
    ...(steps ? [t("history.steps", { count: story.lineCount })] : []),
    ...(steps && started ? [t("history.started", { date: formatDate(story.firstAt, locale) })] : []),
  ];
  return (
    <span className="block text-xs text-muted-foreground sm:col-start-1">
      <StoryStatusBadge story={story} />
      {story.offRoad && (
        <>
          {story.state !== null && <span aria-hidden> · </span>}
          <span className="font-medium text-destructive">{t("history.offRoad")}</span>
        </>
      )}
      {(story.state !== null || story.offRoad) && <span aria-hidden> · </span>}
      <span className="tabular-nums">{facts.join(" · ")}</span>
    </span>
  );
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
  if (sums.length === 0) return null;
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
        </span>
      ))}
    </span>
  );
}

/**
 * What happened, one block per story, newest first, under the day each last
 * moved. A story opens on its lines; a single event is its own line and has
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
      {byDay(stories, (story) => story.last.occurredAt).map((day) => (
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
          <span className="text-sm leading-snug font-semibold break-words">
            {title ?? <HistorySentence line={story.last} />}
          </span>
          <StoryMoney story={story} className="sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:justify-end" />
          <StoryMeta story={story} withDay={false} steps={story.lineCount > 1} named={title === null} />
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

/** One story on a card of the latest: no lines, and its record a tap away. */
export function CompactStory({ story, onOpen }: { story: VehicleStory; onOpen: (() => void) | null }) {
  const title = useStoryTitle()(story);
  const single = story.lineCount === 1 && (title === null || story.state === null);
  const body = (
    <>
      <StoryIcon story={story} small />
      <span className="min-w-0 flex-1">
        <span className="block text-sm leading-snug break-words">
          {title === null || single ? <HistorySentence line={story.last} /> : title}
        </span>
        <StoryMeta story={story} withDay steps={false} named={title === null || single} />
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
