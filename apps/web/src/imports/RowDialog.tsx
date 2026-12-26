import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ImportResponse, ImportRow } from "@routiq/contracts";
import { CommandForm } from "@/components/command-form.js";
import { Button } from "@/components/ui/button";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { CellInput } from "./CellInput.js";
import type { ImportField } from "./useImports.js";
import type { ImportWrite } from "./useImportWrite.js";
import type { ImportWords } from "./words.js";

/** What the cell's input starts with: the value as read, or its words when they could not be read. */
function startOf(row: ImportRow, field: ImportField): string {
  const read = row.values[field.code];
  if (field.type === "choice" || field.type === "date") return read === undefined ? "" : String(read);
  const typed = row.corrected[field.code];
  if (typed !== undefined) return typed ?? "";
  return row.original[field.code] ?? (read === undefined ? "" : String(read));
}

/** What the cell says now, readable or not. */
function textOf(row: ImportRow, code: string): string {
  const corrected = row.corrected[code];
  return (corrected === undefined ? row.original[code] : corrected)?.trim() ?? "";
}

/** Problems are written to follow "Odometer: "; on their own line they start with a capital. */
function asSentence(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** One line of the file: what it says beside what ROUTIQ will record. Only the cells changed here are sent. */
export function RowDialog({
  record,
  row,
  words,
  write,
  onClose,
}: {
  record: ImportResponse;
  row: ImportRow;
  words: ImportWords;
  write: ImportWrite;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const [emptyTries, setEmptyTries] = useState(0);
  const issueOf = (code: string) => row.issues.find((issue) => issue.field === code);
  const matched = new Set(record.sheets.flatMap((sheet) => sheet.columns.flatMap((column) => column.field ?? [])));
  const fields = record.fields
    .filter(({ code, derived }) => derived !== true && (matched.has(code) || code in row.corrected || issueOf(code) !== undefined))
    .sort((left, right) => Number(issueOf(right.code) !== undefined) - Number(issueOf(left.code) !== undefined));
  const general = row.issues.filter((issue) => issue.field === undefined);

  const changes = fields.flatMap((field) => {
    const value = typed[field.code]?.trim();
    // An unreadable date starts empty: leaving it empty is a change as long as the cell holds words.
    const same = value === startOf(row, field) && (value !== "" || textOf(row, field.code) === "");
    return value === undefined || same
      ? []
      : [{ type: "CELL" as const, rowId: row.id, field: field.code, value: value === "" ? null : value }];
  });

  const unsettled = fields.flatMap((field) => {
    const issue = issueOf(field.code);
    return issue === undefined ? [] : [{ name: field.code, message: words.issue(issue), focus: () => document.getElementById(`${formId}-${field.code}`)?.focus() }];
  });

  async function save() {
    if (changes.length === 0) {
      if (unsettled.length === 0) onClose();
      else setEmptyTries((tries) => tries + 1);
      return;
    }
    const fresh = await write.submit("correct-import-rows", { importId: record.id, changes });
    if (fresh === undefined) return;
    notifyCommandSuccess("imports", "rowCorrected", [], { values: { line: words.line(row) } });
    onClose();
  }

  return (
    <CommandForm
      surface="dialog"
      command="correct-import-rows"
      title={t("imports.rows.dialogTitle", { line: words.line(row) })}
      error={write.error}
      issues={emptyTries > 0 && changes.length === 0 ? unsettled : []}
      attempt={emptyTries}
      ready
      changed={changes.length > 0}
      submitting={write.busy}
      onSubmit={() => void save()}
      onDismiss={() => {
        write.clearError();
        onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        {general.map((issue) => (
          <p key={issue.code} className="rounded-lg bg-warning/10 px-3 py-2 text-sm">
            {words.issue(issue)}
          </p>
        ))}
        {fields.map((field) => {
          const issue = issueOf(field.code);
          const id = `${formId}-${field.code}`;
          const text = row.original[field.code];
          const value = typed[field.code] ?? startOf(row, field);
          const suggestion = issue?.suggestion;
          return (
            <div key={field.code} className="flex flex-col gap-1.5">
              <label htmlFor={id} className="text-sm font-medium">
                {words.field(field.code)}
              </label>
              <CellInput
                id={id}
                field={field}
                words={words}
                value={value}
                invalid={issue !== undefined && typed[field.code] === undefined}
                onChange={(next) => setTyped((before) => ({ ...before, [field.code]: next }))}
              />
              {matched.has(field.code) && (
                <p className="text-xs text-muted-foreground">
                  {text === undefined || text === "" ? t("imports.rows.inFileEmpty") : t("imports.rows.inFile", { text: words.asWritten(field.code, text) })}
                </p>
              )}
              {issue !== undefined && typed[field.code] === undefined && <p className="text-xs text-destructive">{asSentence(words.problem(issue.code, field.code))}</p>}
              {suggestion !== undefined && value !== suggestion && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit"
                  onClick={() => setTyped((before) => ({ ...before, [field.code]: suggestion }))}
                >
                  {t("imports.rows.suggest", { value: words.value(field.code, suggestion) })}
                </Button>
              )}
              {issue !== undefined && field.required !== true && textOf(row, field.code) !== "" &&
                (typed[field.code] === "" ? (
                  <p className="text-xs">{t("imports.rows.staysEmpty")}</p>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit"
                    onClick={() => {
                      setTyped((before) => ({ ...before, [field.code]: "" }));
                      document.getElementById(id)?.focus();
                    }}
                  >
                    {t("imports.rows.leaveEmpty")}
                  </Button>
                ))}
            </div>
          );
        })}
      </div>
    </CommandForm>
  );
}
