import { UserRound } from "lucide-react";
import { useWatch, type FieldValues, type UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { whatComesNext } from "./next-step-text.js";
import { useNextStep, type NextStepAsk } from "./useNextStep.js";

/**
 * Who acts once this form is sent, by name and role, just above its buttons.
 * Nothing while the answer is unknown: a guess would be worse than silence. A
 * changed amount can change the answer, so the last one is covered, in its
 * own space, until the new one is here.
 */
export function NextStepLine({ ask }: { ask: NextStepAsk | undefined }) {
  const { t, i18n } = useTranslation();
  const answer = useNextStep(ask);
  if (ask === undefined || answer === undefined) return null;
  const sentences = whatComesNext(t, i18n.resolvedLanguage, ask.after, answer.steps);
  if (sentences.length === 0) return null;
  return (
    <div
      role="status"
      data-slot="next-step"
      className="flex shrink-0 items-start gap-2 border-t bg-muted/50 px-[18px] py-2.5 text-[13px] text-foreground"
    >
      <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="relative min-w-0">
        <span className={answer.checking ? "invisible" : undefined}>{sentences.join(" ")}</span>
        {answer.checking && <span className="absolute inset-0 text-muted-foreground">{t("nextStep.checking")}</span>}
      </p>
    </div>
  );
}

/** The line for a react-hook-form form: only this part renders again as the values change. */
export function WatchedNextStepLine<Values extends FieldValues, Payload>({
  form,
  next,
}: {
  form: UseFormReturn<Values, unknown, Payload>;
  next: (values: Values) => NextStepAsk | undefined;
}) {
  const values = useWatch({ control: form.control });
  return <NextStepLine ask={next(values as Values)} />;
}
