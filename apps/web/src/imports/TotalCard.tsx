import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCount } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import type { ImportTotal } from "./useImports.js";
import type { ImportWords } from "./words.js";

type SheetTotal = ImportTotal["sheets"][number];
type Step = SheetTotal["toFile"][number];

type Figures = Pick<SheetTotal, "toFile" | "file" | "toReady" | "ready"> & { printed?: number | undefined };

/** The file's own total walked down to ours, whole file first and each sheet under it, so both ends can be checked. */
export function TotalCard({ total, sheets, words }: { total: ImportTotal; sheets: ReadonlyMap<number, string>; words: ImportWords }) {
  const { t } = useTranslation();
  const several = total.sheets.length > 1;
  const printed = total.sheets.some((sheet) => sheet.printed !== undefined);
  const same = total.sheets.every((sheet) => sheet.printed === sheet.ready);
  const [only] = total.sheets;
  return (
    <Card data-total={total.field}>
      <CardHeader>
        <CardTitle>{t(`imports.check.${!printed ? "comes" : same ? "same" : "different"}`, { field: words.field(total.field) })}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!several && only !== undefined && (
          <div data-sheet={only.sheet}>
            <Walk field={total.field} figures={only} from="printed" to="total" words={words} behind={(step) => <LinesBehind field={total.field} step={step} words={words} />} />
          </div>
        )}
        {several && (
          <>
            <div data-whole-file="">
              <Walk
                field={total.field}
                figures={wholeFile(total)}
                from="printedAll"
                to="total"
                words={words}
                behind={({ why }) => namedSheets(total.sheets.filter((sheet) => stepsOf(sheet).some((step) => step.why === why)).map(({ sheet }) => sheets.get(sheet)))}
              />
            </div>
            <details className="group/sheets border-t border-border">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 font-medium desktop:min-h-9 [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden className="size-4 transition-transform group-open/sheets:rotate-90" />
                {t("imports.check.bySheet")}
              </summary>
              <div className="flex flex-col gap-4 pt-2">
                {total.sheets.map((sheet) => (
                  <section key={sheet.sheet} data-sheet={sheet.sheet} className="flex flex-col gap-1.5">
                    <h3 className="font-medium">{sheets.get(sheet.sheet)}</h3>
                    <Walk field={total.field} figures={sheet} from="printed" to="sheetTotal" words={words} behind={(step) => <LinesBehind field={total.field} step={step} words={words} />} />
                  </section>
                ))}
              </div>
            </details>
          </>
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

const SHEETS_NAMED = 3;

/** Which sheets a step comes from, while they are few enough to help. */
function namedSheets(names: readonly (string | undefined)[]): string | undefined {
  return names.length <= SHEETS_NAMED ? names.join(", ") : undefined;
}

const stepsOf = (sheet: SheetTotal) => [...sheet.toFile, ...sheet.toReady];

/** Every sheet added up. The file has a total of its own only when each of its sheets has one. */
function wholeFile({ sheets, ready }: ImportTotal): Figures {
  // Tenths of a litre do not add up exactly in binary.
  const added = (some: readonly number[]) => Number(some.reduce((sum, one) => sum + one, 0).toFixed(3));
  const steps = (some: readonly Step[]) =>
    [...new Set(some.map(({ why }) => why))]
      .map((why): Step => {
        const same = some.filter((step) => step.why === why);
        return { why, amount: added(same.map(({ amount }) => amount)), rows: added(same.map(({ rows }) => rows)), lines: [] };
      })
      .filter(({ amount }) => amount !== 0);
  const printed = sheets.flatMap((sheet) => sheet.printed ?? []);
  const whole = printed.length === sheets.length;
  return {
    printed: whole ? added(printed) : undefined,
    toFile: whole ? steps(sheets.flatMap(({ toFile }) => toFile)) : [],
    file: added(sheets.map(({ file }) => file)),
    toReady: steps(sheets.flatMap(({ toReady }) => toReady)),
    ready,
  };
}

function Walk({
  field,
  figures,
  from,
  to,
  words,
  behind,
}: {
  field: string;
  figures: Figures;
  from: "printed" | "printedAll";
  to: "sheetTotal" | "total";
  words: ImportWords;
  behind: (step: Step) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const money = (amount: number) => words.value(field, amount);
  const step = (one: Step) => {
    const why = one.why === "FILE_GAP" ? `FILE_GAP_${one.amount < 0 ? "OVER" : "UNDER"}` : one.why;
    return (
      <Figure key={one.why} name={t(`imports.check.steps.${why}`, { count: one.rows })} amount={signed(field, one.amount, words)}>
        {behind(one)}
      </Figure>
    );
  };
  return (
    <dl className="flex flex-col gap-1.5">
      {figures.printed !== undefined && <Figure name={t(`imports.check.${from}`)} amount={money(figures.printed)} />}
      {figures.toFile.map(step)}
      {figures.toReady.length > 0 && <Figure name={t("imports.check.sum")} amount={money(figures.file)} strong={figures.printed !== undefined} />}
      {figures.toReady.map(step)}
      <Figure name={t(`imports.check.${to}`)} amount={money(figures.ready)} strong />
    </dl>
  );
}

const signed = (field: string, amount: number, words: ImportWords) => `${amount < 0 ? "−" : "+"} ${words.value(field, Math.abs(amount))}`;

function LinesBehind({ field, step, words }: { field: string; step: Step; words: ImportWords }) {
  const { t } = useTranslation();
  if (step.lines.length !== step.rows || step.rows < 2) return step.rows > 0 && words.lines({ rows: step.rows, lines: step.lines }, false);
  return step.lines.map(({ line, amount }) => (
    <span key={line} className="flex justify-between gap-4">
      <span>{t("imports.rows.dialogTitle", { line: formatCount(line) })}</span>
      <span className="whitespace-nowrap">{signed(field, amount, words)}</span>
    </span>
  ));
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
