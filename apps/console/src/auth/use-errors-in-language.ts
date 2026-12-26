import { useEffect } from "react";
import type { FieldPath, FieldValues, UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";

/** A field's message is text, fixed when the field was checked. Another language means checking those fields again. */
export function useErrorsInLanguage<Values extends FieldValues, Checked>(
  form: UseFormReturn<Values, unknown, Checked>,
): void {
  const { i18n } = useTranslation();
  const { errors } = form.formState;
  useEffect(() => {
    const refused = Object.keys(errors) as FieldPath<Values>[];
    if (refused.length > 0) void form.trigger(refused);
    // Only the language: a new error is already in the right one.
  }, [i18n.language]);
}
