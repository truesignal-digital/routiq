import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCount } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import type { ImportTotal } from "./useImports.js";
import type { ImportWords } from "./words.js";

type SheetTotal = ImportTotal["sheets"][number];
type Step = SheetTotal["toFile"][number];

/** The file's own total walked down to ours, sheet by sheet, with the line behind every step, so both ends can be checked. */
export function TotalCard({ total, sheets, words }: { total: ImportTotal; sheets: ReadonlyMap<number, string>; words: ImportWords }) {
  const { t } = useTranslation();
  const several = total.sheets.length > 1;
  const printed = total.sheets.some((sheet) => sheet.printed !== undefined);
  const same = total.sheets.every((sheet) => sheet.printed === sheet.ready);
  return (
    <Card data-total={total.field}>
      <CardHeader>
        <CardTitle>{t(`imports.check.${!printed ? "comes" : same ? "same" : "different"}`, { field: words.field(total.field) })}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {total.sheets.map((sheet) => (
          <section key={sheet.sheet} data-sheet={sheet.sheet} className="flex flex-col gap-1.5">
            {several && <h3 className="font-medium">{sheets.get(sheet.sheet)}</h3>}
            <SheetWalk field={total.field} sheet={sheet} last={several ? "sheetTotal" : "total"} words={words} />
          </section>
        ))}
        {several && (
          <dl className="border-t border-border pt-3">
            <Figure name={t("imports.check.total")} amount={words.value(total.field, total.ready)} strong />
          </dl>
        )}
        {total.unknown.rows > 0 && (
          <p className="text-muted-foreground tabular-nums">
            {t("imports.check.unknown", { count: total.unknown.rows })} {words.lines(total.unknown)}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function SheetWalk({ field, sheet, last, words }: { field: string; sheet: SheetTotal; last: "sheetTotal" | "total"; words: ImportWords }) {
  const { t } = useTranslation();
  const money = (amount: number) => words.value(field, amount);
  const signed = (amount: number) => `${amount < 0 ? "−" : "+"} ${money(Math.abs(amount))}`;
  const step = (one: Step) => (
    <Figure key={one.why} name={t(`imports.check.steps.${one.why}`, { count: one.rows })} amount={signed(one.amount)}>
      {one.lines.length === one.rows && one.rows > 1
        ? one.lines.map(({ line, amount }) => (
            <span key={line} className="flex justify-between gap-4">
              <span>{t("imports.rows.dialogTitle", { line: formatCount(line) })}</span>
              <span className="whitespace-nowrap">{signed(amount)}</span>
            </span>
          ))
        : one.rows > 0 && words.lines({ rows: one.rows, lines: one.lines }, false)}
    </Figure>
  );
  return (
    <dl className="flex flex-col gap-1.5">
      {sheet.printed !== undefined && <Figure name={t("imports.check.printed")} amount={money(sheet.printed)} />}
      {sheet.toFile.map(step)}
      {sheet.toReady.length > 0 && <Figure name={t("imports.check.sum")} amount={money(sheet.file)} strong={sheet.printed !== undefined} />}
      {sheet.toReady.map(step)}
      <Figure name={t(`imports.check.${last}`)} amount={money(sheet.ready)} strong />
    </dl>
  );
}

function Figure({ name, amount, strong, children }: { name: string; amount: string; strong?: boolean; children?: React.ReactNode }) {
  return (
    <div className={cn("flex flex-col", strong === true && "border-t border-border pt-2 font-semibold first:border-t-0 first:pt-0")}>
      <div className="flex items-baseline justify-between gap-4">
        <dt>{name}</dt>
        <dd className="whitespace-nowrap tabular-nums">{amount}</dd>
      </div>
      {Boolean(children) && <dd className="flex flex-col text-xs text-muted-foreground tabular-nums">{children}</dd>}
    </div>
  );
}
