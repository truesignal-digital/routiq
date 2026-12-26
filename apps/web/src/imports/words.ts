import type { ImportPlace, ImportResponse, ImportRow } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { formatCount, formatDate, formatDateInput, formatLitres, formatMoney, localizedLabel, moneyFigure } from "../lib/format.js";
import "./catalog.js";
import type { ImportField, ImportQuestion } from "./useImports.js";

/** The words of one import: its fields, its questions and what is wrong with its rows. */
export interface ImportWords {
  field: (code: string) => string;
  value: (code: string, value: string | number) => string;
  /** The column or sheet a question is about, with its sheet as soon as the import reads two. */
  heading: (question: ImportQuestion) => string;
  question: (question: ImportQuestion) => { title: string; help: string | undefined };
  option: (question: ImportQuestion, code: string) => string;
  problem: (code: string, field?: string) => string;
  /** Where one row is: its line, and its sheet as soon as the import reads two. */
  line: (place: ImportPlace) => string;
  /** Which rows, by the first of their lines. `named` is false where the sheet is already said. */
  lines: (some: { rows: number; lines: readonly ImportPlace[] }, named?: boolean) => string;
  issue: (issue: ImportRow["issues"][number]) => string;
  note: (note: ImportRow["notes"][number], values: ImportRow["values"]) => string;
  /** A cell as the person sees it in Excel: the day first, francs in groups of three, and a decimal comma in French. */
  asWritten: (code: string, text: string) => string;
  /** A cell shown without its column's name, so a figure carries its unit. */
  example: (code: string, text: string) => string;
}

/** Problems that name another row of the file. */
const ABOUT_ANOTHER_LINE = new Set(["REPEAT_DIFFERS", "DIFFERS_FROM_LINE"]);

const NUMBERS: ReadonlySet<ImportField["type"]> = new Set(["amount", "whole", "distance", "decimal"]);

const LITRES = "litres";

/** Every decimal the file has, since the second one is what the person is asked about. */
function exactLitres(litres: number, language: string): string {
  const [whole = "0", decimals = ""] = String(litres).split(".");
  return decimals.length <= 1 ? formatLitres(litres, language) : `${formatCount(Number(whole), language)}${language.startsWith("fr") ? "," : "."}${decimals}\u00A0L`;
}

/** Questions the frame asks about any file. The others belong to the kind of record. */
const SHARED_QUESTIONS = new Set(["hidden-rows", "date-order", "fill-down"]);

export function useImportWords({ kind, fields, sheets }: Pick<ImportResponse, "kind" | "fields" | "sheets">): ImportWords {
  const { t, i18n } = useTranslation();
  const known = new Map(fields.map((field) => [field.code, field]));
  const own = `imports.kinds.${kind}`;
  const read = sheets.filter((sheet) => sheet.included);

  const field = (code: string) => {
    const label = known.get(code)?.label;
    return label === undefined ? t(`${own}.fields.${code}`) : localizedLabel(label, i18n.language);
  };

  const choiceLabel = (choices: ImportField["choices"], code: string) => {
    const choice = choices?.find((candidate) => candidate.code === code);
    return choice?.labelFr === undefined || choice.labelEn === undefined
      ? undefined
      : localizedLabel({ labelFr: choice.labelFr, labelEn: choice.labelEn }, i18n.language);
  };

  const value = (code: string, raw: string | number) => {
    const type = known.get(code)?.type;
    if (type === "choice") return choiceLabel(known.get(code)?.choices, String(raw)) ?? String(raw);
    if (type === "date") return formatDate(String(raw));
    if (type === "amount" && typeof raw === "number") return formatMoney(raw);
    if (type === "whole" && typeof raw === "number") return formatCount(raw);
    if (code === LITRES && typeof raw === "number") return exactLitres(raw, i18n.language);
    if (type === "distance" && typeof raw === "number") return `${formatCount(raw)} km`;
    return String(raw);
  };

  const questionKey = (code: string) => {
    const [name = code] = code.split(".");
    return `${SHARED_QUESTIONS.has(name) ? "imports" : own}.questions.${isRequiredDate(code) ? "fill-down-date" : name}`;
  };
  /** An empty cell of such a column is a row to correct, so leaving it empty means something else. */
  const isRequiredDate = (code: string) => {
    const [name, sheet, index] = code.split(".");
    if (name !== "fill-down") return false;
    const column = sheets.find(({ position }) => position === Number(sheet))?.columns.find((one) => one.index === Number(index));
    const about = known.get(column?.field ?? "");
    return about?.type === "date" && about.required === true;
  };

  const problem = (code: string, field?: string) => {
    if (code === "UNREADABLE" && field !== undefined && known.get(field)?.type === "date") return t("imports.problems.UNREADABLE_DATE");
    if (field !== undefined && i18n.exists(`${own}.problemsOf.${field}.${code}`)) return t(`${own}.problemsOf.${field}.${code}`);
    if (i18n.exists(`${own}.problems.${code}`)) return t(`${own}.problems.${code}`);
    return i18n.exists(`imports.problems.${code}`) ? t(`imports.problems.${code}`) : t("imports.problems.other", { code });
  };

  const withSheet = (text: string, sheet: number) => {
    const name = read.length > 1 ? read.find((one) => one.position === sheet)?.name : undefined;
    return name === undefined ? text : `${text} (${name})`;
  };
  const heading: ImportWords["heading"] = ({ code, heading: about = "" }) => {
    const [name = code, sheet] = code.split(".");
    return SHARED_QUESTIONS.has(name) && sheet !== undefined ? withSheet(about, Number(sheet)) : about;
  };
  const line: ImportWords["line"] = (place) => withSheet(String(place.line), place.sheet);

  const lines: ImportWords["lines"] = (some, named = true) => {
    const bySheet = new Map<number, number[]>();
    for (const { sheet, line: number } of some.lines) bySheet.set(sheet, [...(bySheet.get(sheet) ?? []), number]);
    const first = [...bySheet].map(([sheet, numbers]) => (named ? withSheet(numbers.join(", "), sheet) : numbers.join(", "))).join(", ");
    return t("imports.rows.lines", { rows: some.rows, lines: some.rows > some.lines.length ? t("imports.rows.more", { lines: first }) : first });
  };

  const recordSays = (about: string, empty: boolean) =>
    [`${own}.saysOf.${about}`, `${own}.${empty ? "saysEmpty" : "says"}`].find((key) => i18n.exists(key)) ?? `imports.notes.${empty ? "RECORD_EMPTY" : "RECORD_SAYS"}`;
  const note: ImportWords["note"] = ({ code, field: about = "", heading = "", value: other, day }, values) =>
    t(code === "RECORD_SAYS" ? recordSays(about, other === undefined) : `imports.notes.${code}`, {
      field: about === "" ? "" : field(about),
      heading,
      value: other === undefined ? "" : value(about, other),
      day: day === undefined ? "" : formatDate(day),
      own: values[about] === undefined ? "" : value(about, values[about]),
    });

  // Three decimals could be thousands: those stay as they are in the file.
  const asWritten: ImportWords["asWritten"] = (code, text) => {
    const type = known.get(code)?.type ?? "text";
    if (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(text)) return formatDateInput(text);
    if (type === "amount" && /^-?\d+$/.test(text)) return moneyFigure(Number(text)).figure;
    return NUMBERS.has(type) && i18n.language.startsWith("fr") && /^-?\d+\.\d{1,2}$/.test(text) ? text.replace(".", ",") : text;
  };

  const example: ImportWords["example"] = (code, text) => {
    const type = known.get(code)?.type;
    const figure = type === "decimal" ? /^\d+([.,]\d{1,2})?$/ : /^-?\d+$/;
    return type !== undefined && NUMBERS.has(type) && figure.test(text) ? value(code, Number(text.replace(",", "."))) : asWritten(code, text);
  };

  return {
    note,
    asWritten,
    example,
    field,
    value,
    heading,
    question: (question) => {
      const key = questionKey(question.code);
      const values = { rows: question.rows, heading: heading(question) };
      return { title: t(`${key}.title`, values), help: i18n.exists(`${key}.help`) ? t(`${key}.help`, values) : undefined };
    },
    option: (question, code) =>
      choiceLabel(question.options, code) ?? t(`${questionKey(question.code)}.options.${code}`, { rows: question.rows }),
    problem,
    line,
    lines,
    issue: (issue) => {
      const words = issue.other !== undefined && ABOUT_ANOTHER_LINE.has(issue.code)
        ? t(i18n.exists(`${own}.problems.${issue.code}`) ? `${own}.problems.${issue.code}` : `imports.problems.${issue.code}`, { line: line(issue.other) })
        : problem(issue.code, issue.field);
      return issue.field === undefined ? words : t("commandForm.issue", { field: field(issue.field), message: words });
    },
  };
}
