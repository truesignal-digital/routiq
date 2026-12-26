import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { ImportResponse } from "@routiq/contracts";
import { ErrorBanner } from "@/components/error-banner.js";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCount } from "@/lib/format.js";
import { importKindPages } from "@/modules/manifest.js";
import { RowsBehind } from "./RowsBehind.js";
import { SideBySide } from "./SideBySide.js";
import type { ImportWords } from "./words.js";

/** What the server is doing, then what it did, counted from the records themselves beside what was agreed. */
export function RunResult({ record, words }: { record: ImportResponse; words: ImportWords }) {
  const { t } = useTranslation();
  const { run, result, counts } = record;
  if (run === undefined) return null;
  const handled = run.done + run.refused;
  const progress = { done: formatCount(handled), total: formatCount(run.total) };

  if (run.state === "RUNNING") {
    return (
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle>{t("imports.result.running")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div
            role="progressbar"
            aria-label={t("imports.result.running")}
            aria-valuemin={0}
            aria-valuemax={run.total}
            aria-valuenow={handled}
            className="h-2 overflow-hidden rounded-full bg-primary/15"
          >
            <div className="h-full bg-primary transition-[width]" style={{ width: `${run.total === 0 ? 0 : (handled / run.total) * 100}%` }} />
          </div>
          <p className="tabular-nums">{t("imports.result.progress", progress)}</p>
          <p className="text-muted-foreground">{t("imports.result.carriesOn")}</p>
        </CardContent>
      </Card>
    );
  }

  const stopped = run.state === "STOPPED";
  const pages = importKindPages(record.kind);
  const left = counts.ready + counts.toFix;
  const lines =
    result === undefined
      ? []
      : [
          { key: "records", label: t(`imports.kinds.${record.kind}.records`), left: formatCount(result.agreedRecords), right: formatCount(result.records), wrong: result.agreedRecords !== result.records },
          ...Object.entries(result.agreedTotals).map(([field, agreed]) => {
            const saved = result.totals[field] ?? 0;
            return { key: field, label: words.field(field), left: words.value(field, agreed), right: words.value(field, saved), wrong: agreed !== saved };
          }),
        ];
  const step = (name: "rows" | "check") => ({ to: "/more/import/$importId", params: { importId: record.id }, search: { step: name } }) as const;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {stopped && <ErrorBanner title={t("imports.result.stopped")} {...(run.code === undefined ? { message: t("imports.result.stoppedBody", progress) } : { code: run.code })} />}
      <Card>
        <CardHeader>
          <CardTitle>{stopped ? t("imports.result.soFar") : left > 0 ? t("imports.result.finishedWithRest", { count: left }) : t("imports.result.finished")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p>{t(`imports.kinds.${record.kind}.saved`, { count: result?.records ?? run.done })}</p>
          {(result?.waiting ?? 0) > 0 && <p>{t("imports.result.waiting", { count: result?.waiting })}</p>}
          {stopped && run.code !== undefined && <p>{t("imports.result.stoppedBody", progress)}</p>}
          {lines.length > 0 && (
            <SideBySide
              title={t("imports.result.compared")}
              left={t("imports.result.agreed")}
              right={t("imports.result.saved")}
              hook="result"
              rows={lines}
            />
          )}
          {lines.length > 0 && !stopped && <p>{t(lines.some((line) => line.wrong) ? "imports.result.differ" : "imports.result.match")}</p>}
          {run.refused > 0 && <p>{t("imports.result.refused", { count: run.refused })}</p>}
          {stopped && left > 0 && <p>{t("imports.result.remaining", { count: left })}</p>}
        </CardContent>
      </Card>
      {record.behind.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t("imports.behind.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <RowsBehind behind={record.behind} words={words} />
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap gap-2">
        {left > 0 ? (
          <Link {...step(counts.toFix > 0 || run.refused > 0 ? "rows" : "check")} className={buttonVariants()}>
            {t("imports.result.resume")}
          </Link>
        ) : (
          pages !== undefined && (
            <Link to={pages.listPath} className={buttonVariants()}>
              {t(`imports.kinds.${record.kind}.openList`)}
            </Link>
          )
        )}
        {left > 0 && pages !== undefined && (
          <Link to={pages.listPath} className={buttonVariants({ variant: "outline" })}>
            {t(`imports.kinds.${record.kind}.openList`)}
          </Link>
        )}
        <Link to="/more/import" className={buttonVariants({ variant: "outline" })}>
          {t("imports.result.again")}
        </Link>
      </div>
    </div>
  );
}
