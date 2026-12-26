import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ImportResponse, ImportRow } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ErrorBanner } from "@/components/error-banner.js";
import { MetricStrip, metricTiles, moneyMetric, type MetricTile } from "@/components/metric-strip.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { formatCount, formatDate } from "@/lib/format.js";
import { RowsBehind } from "./RowsBehind.js";
import { SideBySide } from "./SideBySide.js";
import { StepFooter } from "./StepFooter.js";
import { notNeeded, openQuestions, unsureColumns, type StepProps } from "./steps.js";
import { TotalCard } from "./TotalCard.js";
import type { ImportWords } from "./words.js";

/** The last look before anything is saved: how many, how much, and why it is not the file's own total. */
export function CheckStep({ record, words, write, onNext }: StepProps) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const { counts } = record;
  const own = `imports.kinds.${record.kind}`;
  const blocked = openQuestions(record) > 0 || unsureColumns(record) > 0;

  // Agreeing holds for what is on the screen: a check that changed is looked at again.
  const [agreedVersion, setAgreedVersion] = useState<number>();
  const agreed = agreedVersion === record.rowVersion;
  // Two sheets of one workbook repeat the same columns: each name is said once.
  const columnsLeft = [
    ...new Set(
      record.sheets
        .filter((sheet) => sheet.included)
        .flatMap((sheet) => sheet.columns)
        .filter(({ field, heading, examples, withheld }) => field === null && heading !== "" && (withheld === true || examples.length > 0))
        .map(({ heading }) => heading.replace(/\s*[.:]+$/, "")),
    ),
  ];

  const sheetsLeft = record.sheets.filter((sheet) => !sheet.included && sheet.rows > 0).map(({ name }) => name);

  const sheetNames = new Map(record.sheets.map(({ position, name }) => [position, name]));

  const money = new Set(record.fields.filter(({ type }) => type === "amount").map(({ code }) => code));
  const behind = [
    ...(counts.toFix > 0 ? [t("imports.check.toFix", { count: counts.toFix })] : []),
    ...notNeeded(t, counts),
  ];
  const tiles: MetricTile[] = [
    { id: "to-create", label: t(`${own}.toCreate`), value: formatCount(counts.ready) },
    ...record.totals.map((total) => ({ id: total.field, label: words.field(total.field), ...(money.has(total.field) ? moneyMetric(total.ready) : { value: words.value(total.field, total.ready) }) })),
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
  const notes = record.questions.flatMap((question) => {
    const { code, type, answer, rows } = question;
    if (answer === undefined) return [];
    const date = type === "date" ? answer : answers.get(`${code}-date`);
    const values = { date: date === undefined ? "" : formatDate(date), rows, heading: words.heading(question) };
    const [name] = code.split(".");
    const key = [`${own}.notes.${code}.${answer}`, `${own}.notes.${code}`, `imports.questions.${name}.chosen.${answer}`].find(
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
          <TotalCard key={total.field} total={total} sheets={sheetNames} words={words} />
        ))}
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
        <Card>
          <CardHeader>
            <CardTitle>{t("imports.check.before")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex list-disc flex-col gap-1.5 ps-5">
              <li>{t("imports.check.noUndo")}</li>
              {record.differing > 0 && (
                <li>{t(i18n.exists(`${own}.differing`) ? `${own}.differing` : "imports.check.differing", { count: record.differing })}</li>
              )}
              {counts.waiting > 0 && <li>{t("imports.check.waiting", { count: counts.waiting })}</li>}
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
              {record.otherLines > 0 && <li>{t("imports.check.otherLines", { count: record.otherLines })}</li>}
              {sheetsLeft.length > 0 && <li>{t("imports.check.sheetsLeft", { count: sheetsLeft.length, list: sheetsLeft.join(", ") })}</li>}
              {columnsLeft.length > 0 && <li>{t("imports.check.columnsLeft", { count: columnsLeft.length, list: columnsLeft.join(", ") })}</li>}
              <li>{t("imports.check.carriesOn")}</li>
            </ul>
          </CardContent>
        </Card>
        <Groups record={record} words={words} />
      </div>

      {record.compared.length > 0 && <Compare record={record} words={words} />}

      {record.mayConfirm && !blocked && counts.ready > 0 && (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <Checkbox
            checked={agreed}
            disabled={write.busy}
            onCheckedChange={(checked) => setAgreedVersion(checked ? record.rowVersion : undefined)}
          />
          {t("imports.check.agree")}
        </label>
      )}

      <StepFooter
        hint={
          blocked
            ? t("imports.check.blocked")
            : counts.ready === 0
              ? t("imports.check.nothingReady")
              : !record.mayConfirm
                ? t("imports.check.directionConfirms")
                : agreed
                  ? null
                  : t("imports.check.agreeFirst")
        }
      >
        {record.mayConfirm && (
          <Button type="button" disabled={write.busy || blocked || counts.ready === 0 || !agreed} onClick={() => void confirm()}>
            {write.busy ? label("confirm-import", "submitting") : t(`${own}.confirm`, { count: counts.ready })}
          </Button>
        )}
      </StepFooter>
    </div>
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
  if (![...byField.values()].some((values) => [...values.keys()].some((value) => value !== ""))) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("imports.check.groups")}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        {[...byField].filter(([, values]) => [...values.keys()].some((value) => value !== "")).map(([field, values]) => (
          <dl key={field} className="flex flex-col gap-1">
            <dt className="text-muted-foreground">{words.field(field)}</dt>
            {[...values].sort((left, right) => right[1] - left[1]).map(([value, rows]) => (
              <dd key={value} className="flex justify-between gap-4">
                <span>{value === "" ? t("imports.check.notSaid") : words.value(field, value)}</span>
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
  const derived = new Set(record.fields.flatMap(({ code, derived: isDerived }) => (isDerived === true ? [code] : [])));
  const answers = new Set(record.questions.map(({ answer }) => answer));
  const copied = new Set(
    record.sheets.flatMap(({ position, columns }) =>
      columns
        .filter(({ index }) => record.questions.some(({ code, answer }) => code === `fill-down.${position}.${index}` && answer === "COPY"))
        .map(({ field }) => `${position}.${field}`),
    ),
  );
  // Also what is not in the cell: a number taken out of a name, the store of a whole sheet.
  const codes = (row: ImportRow) =>
    record.fields.map(({ code }) => code).filter((code) => (row.original[code] ?? "") !== "" || row.values[code] !== undefined);
  const inFile = (row: ImportRow, code: string) => {
    const text = row.original[code] ?? "";
    if (text !== "") return words.asWritten(code, text);
    if (row.corrected[code] !== undefined) return t("imports.check.from.correction");
    if (derived.has(code)) return t("imports.check.from.calculation");
    if (copied.has(`${row.sheet}.${code}`)) return t("imports.check.from.above");
    return t(answers.has(String(row.values[code])) ? "imports.check.from.answer" : "imports.check.from.file");
  };
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold">{t("imports.check.compare")}</h2>
      <ul className="flex flex-col gap-3">
        {record.compared.map((row) => (
          <li key={row.id}>
            <SideBySide
              title={t("imports.rows.dialogTitle", { line: words.line(row) })}
              left={t("imports.check.inFile")}
              right={t("imports.check.inRoutiq")}
              rows={codes(row).map((code) => {
                const value = row.values[code];
                return { key: code, label: words.field(code), left: inFile(row, code), right: value === undefined ? null : words.value(code, value) };
              })}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
