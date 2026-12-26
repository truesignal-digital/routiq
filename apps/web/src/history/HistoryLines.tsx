import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RecordText } from "@/components/record-number.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import { formatDate, formatDateTime, formatTime } from "@/lib/format.js";
import { withNodes } from "@/lib/with-nodes.js";
import { byDay, HistoryDayHeading } from "./days.js";
import { eventSentence } from "./event-words.js";
import { HistoryChanges } from "./HistoryChanges.js";
import { actorName, lineAmount, lineNote, recordName, sentenceValues, type HistoryLineView } from "./line.js";

/** Opens the record a line is about; null when this reader has nowhere to go. */
export type OpenRecord = (line: HistoryLineView) => (() => void) | null;

/**
 * Who did what and when, one line each, under day headings where the lines
 * span several days. The order is the caller's.
 */
export function HistoryLines({
  lines,
  own,
  openRecord,
  headings = "always",
  timeLabel,
}: {
  lines: readonly HistoryLineView[];
  /** The record this history belongs to: its own number is on the page already. */
  own?: string | undefined;
  openRecord?: OpenRecord | undefined;
  /** `days`: only when there is more than one. `never`: each line carries its date. */
  headings?: "always" | "days" | "never";
  /** Words around the formatted time, e.g. "Recorded {date}" where a second date could be confused with it. */
  timeLabel?: (time: string) => string;
}) {
  const named = new Set(own === undefined ? [] : [own]);
  const row = (line: HistoryLineView, dated: boolean) => {
    // A record is named once: on the first of its lines.
    const id = line.subject?.id;
    const first = id !== undefined && !named.has(id);
    if (id !== undefined) named.add(id);
    return (
      <li key={line.eventId} data-testid="history-line">
        <HistoryLineRow line={line} dated={dated} showRecord={first} openRecord={openRecord} timeLabel={timeLabel} />
      </li>
    );
  };

  const days = byDay(lines, (line) => line.happenedOn ?? line.occurredAt);
  if (headings === "never" || (headings === "days" && days.length < 2)) {
    return <ol className="flex flex-col gap-3">{lines.map((line) => row(line, headings === "never"))}</ol>;
  }
  return (
    <ol className="flex flex-col gap-4">
      {days.map((day) => (
        <li key={day.key}>
          <HistoryDayHeading at={day.at} />
          <ol className="flex flex-col gap-3">{day.items.map((line) => row(line, false))}</ol>
        </li>
      ))}
    </ol>
  );
}

/** "Hervé M. a remis le véhicule en route", with the name standing out. */
export function HistorySentence({ line }: { line: HistoryLineView }) {
  const { t, i18n } = useTranslation();
  const who = actorName(line.actor, t);
  return withNodes(
    (slots) => eventSentence(t, line.eventType, sentenceValues(line, slots["who"] ?? who, t, i18n.language)),
    { who: <strong className="font-semibold">{who}</strong> },
  );
}

export function HistoryLineRow({
  line,
  dated,
  showRecord,
  openRecord,
  timeLabel,
  marker,
}: {
  line: HistoryLineView;
  dated: boolean;
  showRecord: boolean;
  openRecord?: OpenRecord | undefined;
  timeLabel?: ((time: string) => string) | undefined;
  /** Stands where the person's initials go. */
  marker?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  // A line that only knows its day shows no hour: the recording hour would pass for it.
  const moment = line.happenedOn === undefined ? line.occurredAt : (line.happenedAt ?? null);
  const time =
    moment !== null
      ? dated
        ? formatDateTime(moment, locale)
        : formatTime(moment, locale)
      : dated
        ? formatDate(line.happenedOn, locale)
        : null;
  const recordedOn = line.recordedOn ?? null;
  const waits = line.eventType === "financial_entry.submitted" && line.params?.["status"] === "SUBMITTED";
  const note = lineNote(line, t);
  const amount = lineAmount(line, locale);
  const record = showRecord ? recordName(line, t) : null;
  const number = record === null ? null : (/\S+$/.exec(record)?.[0] ?? record);
  const open = showRecord ? (openRecord?.(line) ?? null) : null;
  const files = line.files ?? [];
  const subject = line.subject;
  const stamp = time !== null && (
    <time dateTime={moment ?? line.happenedOn} className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {timeLabel === undefined ? time : timeLabel(time)}
    </time>
  );

  return (
    <div className="flex gap-2.5">
      {marker ?? <Initials name={actorName(line.actor, t)} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 text-sm leading-snug break-words">
            <HistorySentence line={line} />
            {waits && (
              <span className="text-warning-foreground">
                <span aria-hidden> · </span>
                {t("history.waitsApproval")}
              </span>
            )}
          </p>
          {!dated && stamp}
        </div>
        {amount !== null && <p className="mt-0.5 text-sm font-medium tabular-nums">{amount}</p>}
        <HistoryChanges changes={line.changes ?? []} currency={line.currency ?? "XAF"} />
        {note !== null && (
          <p className="mt-1 border-l-2 border-border pl-2 text-sm break-words whitespace-pre-line text-foreground/80">
            {note}
          </p>
        )}
        {files.length > 0 && subject !== undefined && (
          <ul className="mt-1.5 divide-y rounded-lg border">
            {files.map((file, index) => (
              <RecordFileRow
                key={file.artifactId}
                name={file.originalFileName ?? t("vehicle.documents.fileNumber", { number: index + 1 })}
                mimeType={file.mimeType}
                downloadPath={`/v1/history/${subject.entityType}/${subject.id}/${line.eventId}/artifacts/${file.artifactId}/download-url`}
              />
            ))}
          </ul>
        )}
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground empty:hidden">
          {dated && stamp}
          {recordedOn !== null && <span>{t("history.recordedOn", { date: formatDate(recordedOn, locale) })}</span>}
          {record !== null &&
            (open === null ? (
              <span className="tabular-nums">
                <RecordText text={record} numbers={[number]} />
              </span>
            ) : (
              <button
                type="button"
                onClick={open}
                aria-label={t("history.record.open", { name: record })}
                className="relative inline-flex items-center rounded-sm font-medium text-primary underline-offset-4 tabular-nums after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span>
                  <RecordText text={record} numbers={[number]} />
                </span>
                <ChevronRight aria-hidden className="size-3.5" />
              </button>
            ))}
          {/* The web is the norm and needs no label; any other way in changes how far a line can be trusted. */}
          {line.origin !== undefined && line.origin !== "HUMAN_UI" && <span>{t(`history.origin.${line.origin}`)}</span>}
        </p>
      </div>
    </div>
  );
}

function Initials({ name }: { name: string }) {
  const words = name.split(/\s+/).filter((word) => /^\p{L}/u.test(word));
  const letters = [words[0], words.length > 1 ? words.at(-1) : undefined].map((word) => word?.charAt(0) ?? "").join("");
  return (
    <span
      aria-hidden
      className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[0.625rem] font-semibold text-muted-foreground"
    >
      {letters === "" ? "?" : letters.toLocaleUpperCase()}
    </span>
  );
}
