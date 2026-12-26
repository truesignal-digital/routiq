import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SetImportColumnsPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ErrorBanner } from "@/components/error-banner.js";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { StepFooter } from "./StepFooter.js";
import type { StepProps } from "./steps.js";
import type { ImportColumn, ImportSheet } from "./useImports.js";
import type { ImportWords } from "./words.js";

/** The select has no empty value: this one stands for "do not import". */
const SKIP = "-";

const ROW = "lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)] lg:items-start lg:gap-4";

type Choices = Readonly<Record<string, string | null>>;

const keyOf = (sheet: ImportSheet, column: ImportColumn) => `${sheet.position}.${column.index}`;

/** Which column of the file holds what. Guesses are marked until the person agrees to them. */
export function ColumnsStep({ record, words, write, onNext }: StepProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const [choices, setChoices] = useState<Choices>({});
  const included = record.sheets.filter((sheet) => sheet.included);

  const fieldOf = (sheet: ImportSheet, column: ImportColumn) => {
    const chosen = choices[keyOf(sheet, column)];
    return chosen === undefined ? column.field : chosen;
  };
  const isTwice = (sheet: ImportSheet, column: ImportColumn) => {
    const field = fieldOf(sheet, column);
    return field !== null && sheet.columns.some((other) => other.index !== column.index && fieldOf(sheet, other) === field);
  };
  const isGuess = (sheet: ImportSheet, column: ImportColumn) =>
    choices[keyOf(sheet, column)] === undefined && column.field !== null && !column.sure;

  const columns = included.flatMap((sheet) => sheet.columns.map((column) => ({ sheet, column })));
  const twice = columns.some(({ sheet, column }) => isTwice(sheet, column));
  const guesses = columns.filter(({ sheet, column }) => isGuess(sheet, column)).length;
  const imported = columns.filter(({ sheet, column }) => fieldOf(sheet, column) !== null).length;
  const changed = columns.some(({ sheet, column }) => fieldOf(sheet, column) !== column.field);

  const send = (sheets: SetImportColumnsPayload["sheets"]) => write.submit("set-import-columns", { importId: record.id, sheets });

  /** Which sheet and which line hold the table decide what the columns are, so they are read again at once. */
  async function readSheetAgain(sheet: ImportSheet, isIncluded: boolean, headerLine: number | null) {
    const fresh = await send([{ position: sheet.position, included: isIncluded, headerLine }]);
    if (fresh !== undefined && headerLine !== sheet.headerLine) {
      setChoices((before) => Object.fromEntries(Object.entries(before).filter(([key]) => !key.startsWith(`${sheet.position}.`))));
    }
  }

  async function next() {
    if (guesses === 0 && !changed) {
      onNext(record);
      return;
    }
    const fresh = await send(
      included.map((sheet) => ({
        position: sheet.position,
        included: true,
        headerLine: sheet.headerLine,
        columns: sheet.columns.map((column) => ({ index: column.index, field: fieldOf(sheet, column) })),
      })),
    );
    if (fresh !== undefined) onNext(fresh);
  }

  return (
    <div className="flex flex-col gap-6">
      {write.error !== undefined && <ErrorBanner code={write.error} />}

      {record.sheets.length > 1 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">{t("imports.columns.sheets")}</legend>
          {record.sheets.map((sheet) => (
            <label key={sheet.position} className="flex min-h-11 w-fit items-center gap-2 text-sm desktop:min-h-8">
              <Checkbox
                checked={sheet.included}
                disabled={write.busy || sheet.firstLines.length === 0}
                onCheckedChange={(checked) =>
                  void readSheetAgain(sheet, checked, sheet.headerLine ?? (checked ? (sheet.firstLines[0]?.line ?? null) : null))
                }
              />
              <span>
                {t("imports.columns.sheet", { sheet: sheet.name, rows: sheet.rows })}
                {sheet.hidden && <span className="text-muted-foreground"> · {t("imports.columns.hiddenSheet")}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {included.map((sheet) => (
        <section key={sheet.position} aria-label={sheet.name} className="flex flex-col gap-3">
          <HeadingLine sheet={sheet} busy={write.busy} onChange={(line) => void readSheetAgain(sheet, true, line)} />
          <div className="overflow-hidden rounded-xl border border-border bg-card text-sm">
            <div className={cn("hidden border-b border-border bg-muted/40 px-4 py-2 font-medium text-muted-foreground", ROW)}>
              <span>{t("imports.columns.heading")}</span>
              <span>{t("imports.columns.examples")}</span>
              <span>{t("imports.columns.goesTo")}</span>
            </div>
            <ul className="divide-y divide-border">
              {sheet.columns.map((column) => (
                <ColumnRow
                  key={column.index}
                  column={column}
                  words={words}
                  fields={record.fields.map((field) => field.code)}
                  value={fieldOf(sheet, column)}
                  untouched={choices[keyOf(sheet, column)] === undefined}
                  guess={isGuess(sheet, column)}
                  twice={isTwice(sheet, column)}
                  id={`column-${sheet.position}-${column.index}`}
                  onChange={(field) => setChoices((before) => ({ ...before, [keyOf(sheet, column)]: field }))}
                />
              ))}
            </ul>
          </div>
        </section>
      ))}

      <StepFooter
        hint={
          included.length === 0
            ? t("imports.columns.noSheet")
            : guesses > 0
              ? t("imports.columns.todo", { count: guesses })
              : t("imports.columns.done", { count: imported })
        }
      >
        <Button type="button" disabled={write.busy || twice || imported === 0} onClick={() => void next()}>
          {label("set-import-columns", write.busy ? "submitting" : "submit")}
        </Button>
      </StepFooter>
    </div>
  );
}

/** The line the column names are on. Files often start with a title, so the person can point at another. */
function HeadingLine({ sheet, busy, onChange }: { sheet: ImportSheet; busy: boolean; onChange: (line: number) => void }) {
  const { t } = useTranslation();
  const [changing, setChanging] = useState(false);
  const id = `heading-line-${sheet.position}`;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="flex flex-wrap items-center gap-x-2">
        <span>
          {sheet.headerLine === null
            ? t("imports.columns.noHeadings", { sheet: sheet.name })
            : t("imports.columns.headingsOn", { line: sheet.headerLine, sheet: sheet.name })}
        </span>
        {!changing && (
          <Button type="button" variant="link" className="h-auto min-h-11 px-0 desktop:min-h-8" onClick={() => setChanging(true)}>
            {t("imports.columns.changeLine")}
          </Button>
        )}
      </p>
      {changing && (
        <div className="flex max-w-xl flex-col gap-1.5">
          <label htmlFor={id} className="font-medium">
            {t("imports.columns.chooseLine")}
          </label>
          <Select
            value={sheet.headerLine === null ? null : String(sheet.headerLine)}
            disabled={busy}
            onValueChange={(line) => {
              if (line === null) return;
              setChanging(false);
              onChange(Number(line));
            }}
          >
            <SelectTrigger id={id} className="w-full">
              <SelectValue placeholder={t("imports.rows.choose")} />
            </SelectTrigger>
            <SelectContent>
              {sheet.firstLines.map(({ line, cells }) => (
                <SelectItem key={line} value={String(line)}>
                  {t("imports.columns.line", { line, cells: cells.filter((cell) => cell !== "").slice(0, 4).join(", ") })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

function ColumnRow({
  column,
  words,
  fields,
  value,
  untouched,
  guess,
  twice,
  id,
  onChange,
}: {
  column: ImportColumn;
  words: ImportWords;
  fields: readonly string[];
  value: string | null;
  untouched: boolean;
  guess: boolean;
  twice: boolean;
  id: string;
  onChange: (field: string | null) => void;
}) {
  const { t } = useTranslation();
  const heading = column.heading === "" ? t("imports.columns.unnamed", { number: column.index + 1 }) : column.heading;
  const note = twice
    ? t("imports.columns.twice")
    : guess
      ? t("imports.columns.check")
      : untouched && column.field === null && !column.sure
        ? t("imports.columns.unknown")
        : undefined;
  return (
    <li data-column={column.index} className={cn("flex flex-col gap-2 px-4 py-3", ROW, guess && "bg-warning/10")}>
      <label htmlFor={id} className="font-medium break-words lg:pt-2">
        {heading}
      </label>
      <p className="min-w-0 truncate text-muted-foreground lg:pt-2">
        {column.withheld === true
          ? t("imports.columns.withheld")
          : column.examples.length === 0
            ? t("imports.columns.empty")
            : column.examples.join(" · ")}
      </p>
      {column.withheld === true ? (
        <p className="text-muted-foreground lg:pt-2">{t("imports.columns.skip")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <Select value={value ?? SKIP} onValueChange={(next) => onChange(next === null || next === SKIP ? null : next)}>
            <SelectTrigger id={id} className="w-full" aria-invalid={twice} aria-describedby={note === undefined ? undefined : `${id}-note`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SKIP}>{t("imports.columns.skip")}</SelectItem>
              {fields.map((field) => (
                <SelectItem key={field} value={field}>
                  {words.field(field)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {note !== undefined && (
            <p id={`${id}-note`} className={cn("text-xs", twice ? "text-destructive" : guess ? "text-foreground" : "text-muted-foreground")}>
              {note}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
