import { entryName } from "../entry-name.js";
import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  TRACE_ENTRIES_MAX,
  type FinanceTracePart,
  type FinanceTraceResponse,
  type FinanceTraceWaitingEntry,
} from "@routiq/contracts";
import { FormDialog } from "@/components/command-form.js";
import { ErrorState, LoadingState } from "@/components/page.js";
import { formatDayMonth, formatMoney, localizedLabel, profitOrLoss } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import { windowWords } from "@/overview/window-label.js";
import { nextStepSentences } from "@/next-step/next-step-text.js";
import { TraceEntry } from "./TraceEntry.js";
import { TraceHeader } from "./TraceHeader.js";
import { useMoneyTrace, type MoneyFigure } from "./useMoneyTrace.js";

/** One screen of the dialog. Opening a row adds one, Back takes it off. */
type Step =
  | { kind: "sum"; figure: MoneyFigure; name?: string | undefined; month?: boolean | undefined }
  | { kind: "waiting"; figure: MoneyFigure }
  | { kind: "entry"; entryId: string; waits?: string | undefined };

type OpenStep = (step: Step) => void;

/**
 * The sum behind a figure, one level at a time in one dialog (a bottom sheet
 * on a phone): the parts, the entries of a part, then the entry itself. Each
 * level replaces the one before it, so reading never stacks dialogs.
 */
export function MoneyTrace({
  figure,
  name,
  month,
  onClose,
}: {
  figure: MoneyFigure;
  name?: string | undefined;
  /** A month's result: its expenses are listed by category at once, not one level down. */
  month?: boolean | undefined;
  onClose: () => void;
}) {
  const [steps, setSteps] = useState<readonly Step[]>([{ kind: "sum", figure, name, month }]);
  const step = steps[steps.length - 1] ?? { kind: "sum", figure, name, month };
  const open: OpenStep = (next) => setSteps((before) => [...before, next]);
  const onBack = steps.length > 1 ? () => setSteps((before) => before.slice(0, -1)) : undefined;
  const depth = steps.length;

  return (
    <FormDialog onClose={onClose}>
      {step.kind === "entry" ? (
        <TraceEntry key={depth} entryId={step.entryId} waits={step.waits} onBack={onBack} />
      ) : step.kind === "waiting" ? (
        <WaitingLevel key={depth} figure={step.figure} open={open} onBack={onBack} />
      ) : (
        <SumLevel
          key={depth}
          figure={step.figure}
          name={step.name}
          month={step.month === true}
          open={open}
          onBack={onBack}
          onShowAll={() =>
            setSteps((before) => [
              ...before.slice(0, -1),
              { ...step, figure: { ...step.figure, limit: TRACE_ENTRIES_MAX } },
            ])
          }
        />
      )}
    </FormDialog>
  );
}

function SumLevel({
  figure,
  name,
  month,
  open,
  onBack,
  onShowAll,
}: {
  figure: MoneyFigure;
  name: string | undefined;
  month: boolean;
  open: OpenStep;
  onBack: (() => void) | undefined;
  onShowAll: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const query = useMoneyTrace(figure);
  const trace = query.data;
  const period = windowWords(figure, language);
  const figureWord = useFigureWord(figure, trace);

  return (
    <>
      <TraceHeader
        title={name ?? levelName(figure, trace, figureWord, t, language)}
        // A month's details are named after the month: once is enough.
        description={month ? undefined : period}
        onBack={onBack}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {query.isPending ? (
          <LoadingState label={t("trace.loading")} className="p-4" rowClassName="h-11" />
        ) : query.isError || trace === undefined ? (
          <ErrorState
            className="m-4"
            message={t("trace.failed")}
            retryLabel={t("trace.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : trace.entryCount === 0 ? (
          <p className="p-4 text-sm">{t("trace.empty", { period })}</p>
        ) : (
          <ul className="divide-y">
            {trace.parts.map((part) => (
              <Fragment key={partKey(part)}>
                <PartRow part={part} figure={figure} trace={trace} open={open} onShowAll={onShowAll} />
                {month && figure.of === "PROFIT" && part.kind === "DIRECTION" && part.direction === "EXPENSE" && (
                  <li>
                    <ExpensesByCategory figure={{ ...figure, of: "EXPENSE" }} open={open} />
                  </li>
                )}
              </Fragment>
            ))}
          </ul>
        )}
      </div>
      {trace !== undefined && (
        <div className="shrink-0 border-t">
          {trace.entryCount > 0 && (
            <p data-slot="trace-sum" className="flex items-baseline justify-between gap-4 px-4 py-3 text-base font-semibold">
              <span>{figure.of === "PROFIT" ? figureWord : t("trace.total")}</span>
              <span
                className={cn(
                  "whitespace-nowrap tabular-nums",
                  figure.of === "PROFIT" && trace.amountMinor < 0 && "text-destructive",
                )}
              >
                {figure.of === "PROFIT"
                  ? profitOrLoss(trace.amountMinor, { currency: trace.currency }).amount
                  : formatMoney(trace.amountMinor, { currency: trace.currency })}
              </span>
            </p>
          )}
          <NotCounted figure={figure} trace={trace} open={open} />
        </div>
      )}
    </>
  );
}

/**
 * What the expenses of the row above were for. The row itself still opens
 * them, so until this is read, or when it can't be, nothing is out of reach.
 */
function ExpensesByCategory({ figure, open }: { figure: MoneyFigure; open: OpenStep }) {
  const query = useMoneyTrace(figure);
  const { t } = useTranslation();
  if (query.isPending) return <LoadingState label={t("trace.loading")} className="p-4" rowClassName="h-11" />;
  if (query.data === undefined) return null;
  const trace = query.data;
  return (
    <ul aria-label={t("trace.expenses")} data-slot="trace-month-expenses" className="divide-y border-l-4 border-muted pl-2">
      {trace.parts.map((part) => (
        <PartRow
          key={partKey(part)}
          part={part}
          figure={figure}
          trace={trace}
          open={open}
          onShowAll={() => open({ kind: "sum", figure })}
        />
      ))}
    </ul>
  );
}

type Waiting = FinanceTraceResponse["notCounted"]["waiting"];

/** What waits: under a profit, revenue and expenses each on their own, never one taken off the other. */
function waitingSums(figure: MoneyFigure, waiting: Waiting, t: Translate): { name: string; amountMinor: number }[] {
  if (figure.of !== "PROFIT") return [{ name: t("trace.total"), amountMinor: waiting.amountMinor }];
  return [
    { name: t("trace.revenue"), amountMinor: waiting.revenueMinor },
    { name: t("trace.expenses"), amountMinor: waiting.expenseMinor },
  ].filter((sum) => sum.amountMinor !== 0);
}

/** What the sum above leaves out, on its own lines so nobody adds it in. */
function NotCounted({ figure, trace, open }: { figure: MoneyFigure; trace: FinanceTraceResponse; open: OpenStep }) {
  const { t } = useTranslation();
  const { waiting, otherCurrencyEntries } = trace.notCounted;
  const wholeProfit = figure.of === "PROFIT";
  const sums = waitingSums(figure, waiting, t);
  if (waiting.count === 0 && otherCurrencyEntries === 0 && !wholeProfit) return null;
  return (
    <div className="border-t bg-muted/50 text-sm text-muted-foreground">
      {waiting.count > 0 && (
        <button
          type="button"
          data-slot="trace-not-counted"
          onClick={() => open({ kind: "waiting", figure })}
          className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span>{t("trace.notCounted", { count: waiting.count })}</span>
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
            <span className="flex flex-col text-right">
              {sums.map(({ name, amountMinor }) => {
                const amount = formatMoney(amountMinor, { currency: trace.currency });
                return <span key={name}>{sums.length === 1 ? amount : `${name} ${amount}`}</span>;
              })}
            </span>
            <ChevronRight className="size-4" aria-hidden />
          </span>
        </button>
      )}
      {(otherCurrencyEntries > 0 || wholeProfit) && (
        <div className={cn("px-4 pb-2.5", waiting.count === 0 && "pt-2.5")}>
          {otherCurrencyEntries > 0 && <p>{t("trace.otherCurrency", { count: otherCurrencyEntries })}</p>}
          {wholeProfit && <p>{t("trace.taxesAndLoans")}</p>}
        </div>
      )}
    </div>
  );
}

function WaitingLevel({
  figure,
  open,
  onBack,
}: {
  figure: MoneyFigure;
  open: OpenStep;
  onBack: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const trace = useMoneyTrace(figure).data;
  const waiting = trace?.notCounted.waiting;
  return (
    <>
      <TraceHeader title={t("trace.waitingTitle")} description={windowWords(figure, language)} onBack={onBack} />
      <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
        {waiting?.entries.map((entry) => {
          const waits = waitsForWords(entry, t, language);
          return (
            <li key={entry.entryId}>
              <Row
                name={entryName(entry, language)}
                detail={[formatDayMonth(entry.economicDate, language, { month: "short" }), ...entry.assetCodes].join(" · ")}
                note={waits}
                amount={formatMoney(entry.amountMinor, { currency: trace?.currency ?? "XAF" })}
                onOpen={() => open({ kind: "entry", entryId: entry.entryId, waits })}
              />
            </li>
          );
        })}
      </ul>
      {waiting !== undefined && (
        <div className="flex shrink-0 flex-col gap-1 border-t px-4 py-3 text-base font-semibold">
          {waitingSums(figure, waiting, t).map(({ name, amountMinor }) => (
            <p key={name} className="flex items-baseline justify-between gap-4">
              <span>{name}</span>
              <span className="whitespace-nowrap tabular-nums">
                {formatMoney(amountMinor, { currency: trace?.currency ?? "XAF" })}
              </span>
            </p>
          ))}
        </div>
      )}
    </>
  );
}

function Row({
  name,
  detail,
  note,
  amount,
  loss = false,
  onOpen,
}: {
  name: string;
  detail?: string | undefined;
  note?: string | undefined;
  amount: string;
  loss?: boolean | undefined;
  /** Without one the row is text: there is nothing behind it. */
  onOpen?: (() => void) | undefined;
}) {
  const facts = (
    <>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium break-words">{name}</span>
        {detail !== undefined && detail !== "" && <span className="block text-[13px] text-muted-foreground">{detail}</span>}
        {note !== undefined && <span className="block text-[13px] text-muted-foreground">{note}</span>}
      </span>
      <span className={cn("shrink-0 font-medium whitespace-nowrap tabular-nums", loss && "text-destructive")}>{amount}</span>
    </>
  );
  if (onOpen === undefined) {
    return (
      <div data-slot="trace-row" className="flex min-h-14 items-center gap-3 px-4 py-2 text-sm">
        {facts}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-slot="trace-row"
      onClick={onOpen}
      className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {facts}
      <ChevronRight className="-mr-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

function PartRow({
  part,
  figure,
  trace,
  open,
  onShowAll,
}: {
  part: FinanceTracePart;
  figure: MoneyFigure;
  trace: FinanceTraceResponse;
  open: OpenStep;
  onShowAll: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const amount = partAmount(part, figure, trace.currency);
  const { by: _by, limit: _limit, ...narrowed } = figure;
  const count = (entries: number) => t("trace.entries", { count: entries });

  const row = (() => {
    switch (part.kind) {
      case "DIRECTION": {
        const name = t(part.direction === "REVENUE" ? "trace.revenue" : "trace.expenses");
        return {
          name,
          detail: count(part.entryCount),
          next: { kind: "sum", figure: { ...narrowed, of: part.direction } } satisfies Step,
        };
      }
      case "VEHICLE":
        return {
          name: part.vehicle.assetCode,
          detail: [part.vehicle.registrationNumber, count(part.entryCount)].filter((fact) => fact !== null).join(" · "),
          loss: figure.of === "PROFIT" && part.amountMinor < 0,
          next: { kind: "sum", figure: { ...narrowed, assetId: part.vehicle.assetId } } satisfies Step,
        };
      case "NO_VEHICLE": {
        const name = t(part.direction === "EXPENSE" ? "trace.companyCosts" : "trace.revenueNoVehicle");
        return {
          name,
          detail: count(part.entryCount),
          next: { kind: "sum", name, figure: { ...narrowed, of: part.direction, assetId: "NONE" } } satisfies Step,
        };
      }
      case "CATEGORY": {
        const { exceptCategories: _except, ...oneCategory } = narrowed;
        const name = localizedLabel(part.category, language);
        return {
          name,
          detail: count(part.entryCount),
          next: { kind: "sum", name, figure: { ...oneCategory, category: part.category.code } } satisfies Step,
        };
      }
      case "ENTRY":
        return {
          name: entryName(part, language),
          detail: [
            formatDayMonth(part.economicDate, language, { month: "short" }),
            ...part.assetCodes,
            part.stockMovement === null ? part.counterpartyName : t("trace.fromStore"),
          ]
            .filter((fact) => fact !== null)
            .join(" · "),
          note: part.cancelled
            ? t("trace.cancelled")
            : part.wholeAmountMinor === null
              ? undefined
              : t("trace.partOf", { amount: formatMoney(part.wholeAmountMinor, { currency: trace.currency }) }),
          next: { kind: "entry", entryId: part.entryId } satisfies Step,
        };
      case "REST":
        return { name: t("trace.rest"), detail: count(part.entryCount), next: undefined };
    }
  })();

  const { next } = row;
  const showAll = figure.limit === TRACE_ENTRIES_MAX ? undefined : onShowAll;
  return (
    <li>
      <Row
        name={row.name}
        detail={row.detail}
        note={"note" in row ? row.note : undefined}
        loss={"loss" in row ? row.loss : undefined}
        amount={amount}
        onOpen={next === undefined ? showAll : () => open(next)}
      />
    </li>
  );
}

/**
 * What the level behind the row totals, in the same words: a truck's loss is
 * called one, and expenses that take money off a profit carry no minus, since
 * the row's name already says they are expenses.
 */
function partAmount(part: FinanceTracePart, figure: MoneyFigure, currency: string): string {
  if (figure.of === "PROFIT") {
    if (part.kind === "VEHICLE" && part.amountMinor < 0) return profitOrLoss(part.amountMinor, { currency }).text;
    if ("direction" in part && part.direction === "EXPENSE") return formatMoney(-part.amountMinor, { currency });
  }
  return formatMoney(part.amountMinor, { currency });
}

function partKey(part: FinanceTracePart): string {
  switch (part.kind) {
    case "VEHICLE":
      return part.vehicle.assetId;
    case "CATEGORY":
      return part.category.code;
    case "ENTRY":
      return part.entryId;
    case "DIRECTION":
    case "NO_VEHICLE":
      return `${part.kind}:${part.direction}`;
    case "REST":
      return part.kind;
  }
}

type Translate = ReturnType<typeof useTranslation>["t"];

function waitsForWords(entry: FinanceTraceWaitingEntry, t: Translate, language: string | undefined): string {
  return nextStepSentences(t, language, [{ kind: "DECIDE_ENTRY", people: entry.waitsFor, others: entry.others }]).join(" ");
}

function useFigureWord(figure: MoneyFigure, trace: FinanceTraceResponse | undefined): string {
  const { t } = useTranslation();
  if (figure.of === "PROFIT") return profitOrLoss(trace?.amountMinor ?? 0).label;
  return t(figure.of === "REVENUE" ? "trace.revenue" : "trace.expenses");
}

/** What the level is about, narrowest first: "CMR-014 · Loss", "Fuel", "Everything else", "Revenue". */
function levelName(
  figure: MoneyFigure,
  trace: FinanceTraceResponse | undefined,
  figureWord: string,
  t: Translate,
  language: string | undefined,
): string {
  const what =
    figure.category !== undefined && trace?.category != null
      ? localizedLabel(trace.category, language)
      : figure.exceptCategories !== undefined
        ? t("trace.rest")
        : figureWord;
  return trace?.vehicle == null ? what : `${trace.vehicle.assetCode} · ${what}`;
}
