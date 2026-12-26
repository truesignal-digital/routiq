import { useTranslation } from "react-i18next";
import type { ImportResponse, ImportRow } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ErrorBanner } from "@/components/error-banner.js";
import { MetricStrip, metricTiles, type MetricTile } from "@/components/metric-strip.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCount, formatDate } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import { StepFooter } from "./StepFooter.js";
import { openQuestions, unsureColumns, type StepProps } from "./steps.js";
import { useImportRows, type ImportTotal } from "./useImports.js";
import type { ImportWords } from "./words.js";

const ROWS_COMPARED = 5;
const FIELDS_COMPARED = 6;

/** The last look before anything is saved: how many, how much, and why it is not the file's own total. */
export function CheckStep({ record, words, write, onNext }: StepProps) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const { counts } = record;
  const own = `imports.kinds.${record.kind}`;
  const blocked = openQuestions(record) > 0 || unsureColumns(record) > 0;

  const behind = [
    counts.toFix > 0 && t("imports.check.toFix", { count: counts.toFix }),
    counts.existing > 0 && t("imports.check.existing", { count: counts.existing }),
    counts.leftOut > 0 && t("imports.check.leftOut", { count: counts.leftOut }),
  ].filter((text) => text !== false);
  const tiles: MetricTile[] = [
    { id: "to-create", label: t(`${own}.toCreate`), value: formatCount(counts.ready) },
    ...record.totals.map((total) => ({ id: total.field, label: words.field(total.field), value: words.value(total.field, total.ready) })),
    {
      id: "left-behind",
      label: t("imports.check.leftBehind"),
      value: formatCount(counts.toFix + counts.existing + counts.leftOut),
      hint: behind.length === 0 ? t("imports.check.nothingLeft") : behind.join(", "),
      tone: counts.toFix > 0 ? "warning" : "neutral",
    },
  ];
  const strip = metricTiles(tiles);

  const answers = new Map(record.questions.map((question) => [question.code, question.answer]));
  const notes = record.questions.flatMap(({ code, answer }) => {
    if (answer === undefined) return [];
    const date = answers.get(`${code}-date`);
    const values = { date: date === undefined ? "" : formatDate(date) };
    const key = [`${own}.notes.${code}.${answer}`, `${own}.notes.${code}`].find(
      (candidate) => typeof i18n.getResource(i18n.resolvedLanguage ?? i18n.language, "translation", candidate) === "string",
    );
    return key === undefined ? [] : [t(key, values)];
  });

  async function confirm() {
    const { ready, waiting, toFix, existing, leftOut } = counts;
    const fresh = await write.submit("confirm-import", { importId: record.id, seen: { ready, waiting, toFix, existing, leftOut } });
    if (fresh !== undefined) onNext(fresh);
  }

  return (
    <div className="flex flex-col gap-5">
      {write.error !== undefined && <ErrorBanner code={write.error} />}
      {strip !== undefined && <MetricStrip tiles={strip} />}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {record.totals.map((total) => (
          <TotalCard key={total.field} total={total} words={words} />
        ))}
        <Card>
          <CardHeader>
            <CardTitle>{t("imports.check.before")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex list-disc flex-col gap-1.5 ps-5">
              <li>{t("imports.check.noUndo")}</li>
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
              {counts.waiting > 0 && <li>{t("imports.check.waiting", { count: counts.waiting })}</li>}
              {record.otherLines > 0 && <li>{t("imports.check.otherLines", { count: record.otherLines })}</li>}
              <li>{t("imports.check.carriesOn")}</li>
            </ul>
          </CardContent>
        </Card>
        <Groups record={record} words={words} />
      </div>

      <Compare record={record} words={words} />

      <StepFooter
        hint={
          blocked
            ? t("imports.check.blocked")
            : counts.ready === 0
              ? t("imports.check.nothingReady")
              : t("imports.check.ready", { count: counts.ready })
        }
      >
        <Button type="button" disabled={write.busy || blocked || counts.ready === 0} onClick={() => void confirm()}>
          {write.busy ? label("confirm-import", "submitting") : t(`${own}.confirm`, { count: counts.ready })}
        </Button>
      </StepFooter>
    </div>
  );
}

/** The file's total walked down to ours, one reason a line, so both ends can be checked. */
function TotalCard({ total, words }: { total: ImportTotal; words: ImportWords }) {
  const { t } = useTranslation();
  const field = words.field(total.field);
  const money = (amount: number) => words.value(total.field, amount);
  const less = (amount: number) => `− ${money(amount)}`;
  const missed = total.printed === undefined ? 0 : total.file - total.printed;
  const steps = [
    ...(total.printed === undefined ? [] : [{ key: "printed", amount: money(total.printed) }]),
    ...(missed > 0 ? [{ key: "notAdded", amount: `+ ${money(missed)}` }] : []),
    ...(missed < 0 ? [{ key: "tooMuch", amount: less(-missed) }] : []),
    { key: "sum", amount: money(total.file), strong: total.printed !== undefined },
    ...(total.toFix === 0 ? [] : [{ key: "minusToFix", amount: less(total.toFix) }]),
    ...(total.existing === 0 ? [] : [{ key: "minusExisting", amount: less(total.existing) }]),
    ...(total.leftOut === 0 ? [] : [{ key: "minusLeftOut", amount: less(total.leftOut) }]),
    ...(total.saved === 0 ? [] : [{ key: "minusSaved", amount: less(total.saved) }]),
    { key: "total", amount: money(total.ready), strong: true },
  ];
  const title = total.printed === undefined ? "comes" : total.printed === total.ready ? "same" : "different";
  return (
    <Card data-total={total.field}>
      <CardHeader>
        <CardTitle>{t(`imports.check.${title}`, { field })}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <dl className="flex flex-col gap-1.5">
          {steps.map(({ key, amount, strong }) => (
            <div key={key} className={cn("flex items-baseline justify-between gap-4", strong === true && "border-t border-border pt-1.5 font-semibold")}>
              <dt>{t(`imports.check.${key}`)}</dt>
              <dd className="whitespace-nowrap tabular-nums">{amount}</dd>
            </div>
          ))}
        </dl>
        {total.unknown > 0 && <p className="text-muted-foreground">{t("imports.check.unknown", { count: total.unknown })}</p>}
      </CardContent>
    </Card>
  );
}

function Groups({ record, words }: { record: ImportResponse; words: ImportWords }) {
  const { t } = useTranslation();
  const byField = new Map<string, Map<string, number>>();
  for (const { values, rows } of record.groups) {
    for (const [field, value] of Object.entries(values)) {
      const seen = byField.get(field) ?? new Map<string, number>();
      byField.set(field, seen.set(value, (seen.get(value) ?? 0) + rows));
    }
  }
  if (byField.size === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("imports.check.groups")}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        {[...byField].map(([field, values]) => (
          <dl key={field} className="flex flex-col gap-1">
            <dt className="text-muted-foreground">{words.field(field)}</dt>
            {[...values].sort((left, right) => right[1] - left[1]).map(([value, rows]) => (
              <dd key={value} className="flex justify-between gap-4">
                <span>{words.value(field, value)}</span>
                <span className="tabular-nums">{formatCount(rows)}</span>
              </dd>
            ))}
          </dl>
        ))}
      </CardContent>
    </Card>
  );
}

/** A few lines side by side, to hold against the file: a column matched wrongly shows here first. */
function Compare({ record, words }: { record: ImportResponse; words: ImportWords }) {
  const { t } = useTranslation();
  const rows = useImportRows(record.id, "READY").data?.pages[0]?.rows.slice(0, ROWS_COMPARED) ?? [];
  if (rows.length === 0) return null;
  const codes = (row: ImportRow) => record.fields.map(({ code }) => code).filter((code) => (row.original[code] ?? "") !== "").slice(0, FIELDS_COMPARED);
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold">{t("imports.check.compare")}</h2>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.id} className="overflow-hidden rounded-xl border border-border bg-card text-sm">
            <p className="border-b border-border bg-muted/40 px-4 py-2 font-medium tabular-nums">{t("imports.rows.dialogTitle", { line: row.line })}</p>
            <table className="w-full table-fixed">
              <thead className="sr-only">
                <tr>
                  <th>{t("imports.columns.goesTo")}</th>
                  <th>{t("imports.check.inFile")}</th>
                  <th>{t("imports.check.inRoutiq")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {codes(row).map((code) => {
                  const value = row.values[code];
                  return (
                    <tr key={code}>
                      <th scope="row" className="px-4 py-1.5 text-start font-normal text-muted-foreground">{words.field(code)}</th>
                      <td className="px-2 py-1.5 break-words">{row.original[code]}</td>
                      <td className="px-4 py-1.5 font-medium break-words">{value === undefined ? null : words.value(code, value)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </li>
        ))}
      </ul>
    </section>
  );
}
