import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import { DateField } from "@/components/date-field.js";
import { ErrorBanner } from "@/components/error-banner.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDate } from "@/lib/format.js";
import { StepFooter } from "./StepFooter.js";
import { answerTo, openQuestions, type DraftStepProps } from "./steps.js";
import type { ImportQuestion } from "./useImports.js";
import type { ImportWords } from "./words.js";

const SHOWN_AS_RADIOS = 6;

/** What the file leaves open, asked once for all its rows. Nothing is chosen ahead of the person. */
export function QuestionsStep({ record, words, write, onNext, drafts, onDrafts }: DraftStepProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const open = openQuestions(record, drafts);

  async function next() {
    const answers = record.questions
      .map((question) => ({ question: question.code, answer: answerTo(question, drafts), saved: question.answer, ...(question.seen === undefined ? {} : { seen: question.seen }) }))
      .filter(({ answer, saved }) => answer !== saved)
      .map(({ saved: _, ...given }) => given);
    if (answers.length === 0) {
      onNext(record);
      return;
    }
    const fresh = await write.submit("answer-import-questions", { importId: record.id, answers });
    if (fresh === undefined) return;
    onDrafts((before) => ({ ...before, answers: {} }));
    // An answer can open another question; the person stays here until none is left.
    if (openQuestions(fresh) === 0) onNext(fresh);
  }

  return (
    <div className="flex flex-col gap-4">
      {write.error !== undefined && <ErrorBanner code={write.error} />}
      {record.questions.length === 0 && <p className="text-sm text-muted-foreground">{t("imports.questions.none")}</p>}
      {record.questions.map((question) => (
        <QuestionCard
          key={question.code}
          question={question}
          words={words}
          value={answerTo(question, drafts)}
          onChange={(answer) => onDrafts((before) => ({ ...before, answers: { ...before.answers, [question.code]: answer } }))}
        />
      ))}
      <StepFooter hint={t("imports.questions.todo", { count: open })}>
        <Button type="button" disabled={write.busy || open > 0} onClick={() => void next()}>
          {label("answer-import-questions", write.busy ? "submitting" : "submit")}
        </Button>
      </StepFooter>
    </div>
  );
}

function QuestionCard({
  question,
  words,
  value,
  onChange,
}: {
  question: ImportQuestion;
  words: ImportWords;
  value: string;
  onChange: (answer: string) => void;
}) {
  const { t } = useTranslation();
  const { title, help } = words.question(question);
  const id = `question-${question.code.replaceAll(".", "-")}`;
  const options = question.options ?? [];
  const { suggestion, about, changed } = question;
  return (
    <Card data-question={question.code} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={id}>{title}</CardTitle>
        {(help !== undefined || about === undefined) && (
          <CardDescription>
            {help !== undefined && `${help} `}
            {about === undefined && t("imports.questions.rows", { rows: question.rows })}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {changed !== undefined && <p className="font-medium">{t("imports.questions.changed", { count: changed })}</p>}
        {about !== undefined && (
          <ul className="flex flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2">
            {about.map((row) => (
              <li key={`${row.sheet}-${row.line}`} className="break-words tabular-nums">
                {row.cells.length === 0 ? t("imports.rows.dialogTitle", { line: words.line(row) }) : t("imports.columns.line", { line: words.line(row), cells: row.cells.map(({ field, text }) => words.asWritten(field, text)).join(", ") })}
              </li>
            ))}
            {question.rows > about.length && (
              <li className="text-muted-foreground">{t("imports.questions.others", { count: question.rows - about.length })}</li>
            )}
          </ul>
        )}
        {question.type === "date" ? (
          <div className="max-w-xs">
            <DateField value={value} onChange={onChange} aria-label={title} />
          </div>
        ) : options.length <= SHOWN_AS_RADIOS ? (
          <RadioGroup value={value === "" ? null : value} onValueChange={(next) => onChange(String(next))} aria-labelledby={id} className="gap-0">
            {options.map(({ code }) => (
              <label key={code} className="flex min-h-11 w-fit items-center gap-3 text-sm desktop:min-h-9">
                <RadioGroupItem value={code} />
                {words.option(question, code)}
              </label>
            ))}
          </RadioGroup>
        ) : (
          <Select value={value === "" ? null : value} onValueChange={(next) => onChange(next ?? "")}>
            <SelectTrigger className="w-full max-w-sm" aria-labelledby={id}>
              <SelectValue placeholder={t("imports.rows.choose")} />
            </SelectTrigger>
            <SelectContent>
              {options.map(({ code }) => (
                <SelectItem key={code} value={code}>
                  {words.option(question, code)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {suggestion !== undefined && value !== suggestion && (
          <Button type="button" variant="outline" className="h-auto min-h-11 w-fit whitespace-normal desktop:min-h-8" onClick={() => onChange(suggestion)}>
            {question.type === "date"
              ? t("imports.questions.suggestion", { date: formatDate(suggestion) })
              : t("imports.rows.suggest", { value: words.option(question, suggestion) })}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
