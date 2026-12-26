import type { ImportKindCode, ImportRow } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { formatCount, formatDate, formatMoney, localizedLabel } from "../lib/format.js";
import "./catalog.js";
import type { ImportField, ImportQuestion } from "./useImports.js";

/** The words of one import: its fields, its questions and what is wrong with its rows. */
export interface ImportWords {
  field: (code: string) => string;
  value: (code: string, value: string | number) => string;
  question: (question: ImportQuestion) => { title: string; help: string | undefined };
  option: (question: ImportQuestion, code: string) => string;
  problem: (code: string, field?: string) => string;
  /** Which rows, by the first of their lines. */
  lines: (some: { rows: number; lines: readonly number[] }) => string;
  issue: (issue: ImportRow["issues"][number]) => string;
}

/** Questions the frame asks about any file. The others belong to the kind of record. */
const SHARED_QUESTIONS = new Set(["hidden-rows", "date-order", "fill-down"]);

export function useImportWords(kind: ImportKindCode, fields: readonly ImportField[]): ImportWords {
  const { t, i18n } = useTranslation();
  const known = new Map(fields.map((field) => [field.code, field]));
  const own = `imports.kinds.${kind}`;

  const field = (code: string) => t(`${own}.fields.${code}`);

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
    if (type === "distance" && typeof raw === "number") return `${formatCount(raw)} km`;
    return String(raw);
  };

  const questionKey = (code: string) => {
    const [name = code] = code.split(".");
    return `${SHARED_QUESTIONS.has(name) ? "imports" : own}.questions.${name}`;
  };

  const problem = (code: string, field?: string) => {
    if (code === "UNREADABLE" && field !== undefined && known.get(field)?.type === "date") return t("imports.problems.UNREADABLE_DATE");
    return i18n.exists(`imports.problems.${code}`) ? t(`imports.problems.${code}`) : t("imports.problems.other", { code });
  };

  const lines: ImportWords["lines"] = (some) => {
    const first = some.lines.join(", ");
    return t("imports.rows.lines", { rows: some.rows, lines: some.rows > some.lines.length ? t("imports.rows.more", { lines: first }) : first });
  };

  return {
    field,
    value,
    question: (question) => {
      const key = questionKey(question.code);
      const values = { rows: question.rows, heading: question.heading ?? "" };
      return { title: t(`${key}.title`, values), help: i18n.exists(`${key}.help`) ? t(`${key}.help`, values) : undefined };
    },
    option: (question, code) =>
      choiceLabel(question.options, code) ?? t(`${questionKey(question.code)}.options.${code}`),
    problem,
    lines,
    issue: (issue) => {
      const words = issue.code === "REPEAT_DIFFERS" ? t("imports.problems.REPEAT_DIFFERS", { line: issue.line ?? 0 }) : problem(issue.code, issue.field);
      return issue.field === undefined ? words : t("commandForm.issue", { field: field(issue.field), message: words });
    },
  };
}
