import { useTranslation } from "react-i18next";
import { DateField } from "@/components/date-field.js";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ImportField } from "./useImports.js";
import type { ImportWords } from "./words.js";

const NUMERIC: ReadonlySet<ImportField["type"]> = new Set(["amount", "whole", "year", "distance"]);

/** One value of a row, typed the way its field is read: a choice, a date, or the words of the cell. */
export function CellInput({
  field,
  words,
  value,
  onChange,
  id,
  invalid = false,
}: {
  field: ImportField;
  words: ImportWords;
  value: string;
  onChange: (value: string) => void;
  id: string;
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  if (field.type === "choice") {
    return (
      <Select value={value === "" ? null : value} onValueChange={(next) => onChange(next ?? "")}>
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid}>
          <SelectValue placeholder={t("imports.rows.choose")} />
        </SelectTrigger>
        <SelectContent>
          {(field.choices ?? []).map((choice) => (
            <SelectItem key={choice.code} value={choice.code}>
              {words.value(field.code, choice.code)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (field.type === "date") return <DateField id={id} value={value} onChange={onChange} aria-invalid={invalid} />;
  return (
    <Input
      id={id}
      value={value}
      aria-invalid={invalid}
      {...(NUMERIC.has(field.type) ? { inputMode: "numeric" as const } : field.type === "decimal" ? { inputMode: "decimal" as const } : {})}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}
