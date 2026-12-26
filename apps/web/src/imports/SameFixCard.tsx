import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CellInput } from "./CellInput.js";
import type { ImportField, ImportProblem } from "./useImports.js";
import type { ImportWords } from "./words.js";

/** The same words wrong on several rows: one answer settles them all. */
export function SameFixCard({
  problem,
  field,
  words,
  busy,
  onFix,
}: {
  problem: ImportProblem;
  field: ImportField;
  words: ImportWords;
  busy: boolean;
  onFix: (to: string | null) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [value, setValue] = useState(problem.suggestion ?? "");
  const name = words.field(problem.field);
  const lines = problem.lines.join(", ");
  return (
    <li data-problem={`${problem.field}:${problem.words}`} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 text-sm lg:flex-row lg:items-end lg:gap-6">
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">
          {problem.words === "" ? t("imports.rows.emptyWords", { field: name }) : t("imports.rows.words", { field: name, words: problem.words })}
        </p>
        <p className="text-muted-foreground">{words.problem(problem.code)}</p>
        <p className="text-muted-foreground tabular-nums">
          {t("imports.rows.lines", {
            rows: problem.rows,
            lines: problem.rows > problem.lines.length ? t("imports.rows.more", { lines }) : lines,
          })}
        </p>
      </div>
      <div className="flex flex-col gap-1.5 lg:w-64">
        <label htmlFor={id} className="font-medium">
          {t(problem.words === "" ? "imports.rows.fill" : "imports.rows.replaceWith")}
        </label>
        <CellInput id={id} field={field} words={words} value={value} onChange={setValue} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || value.trim() === ""} onClick={() => onFix(value.trim())}>
          {t("imports.rows.apply", { rows: problem.rows })}
        </Button>
        {field.required !== true && problem.words !== "" && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => onFix(null)}>
            {t("imports.rows.leaveEmpty")}
          </Button>
        )}
      </div>
    </li>
  );
}
