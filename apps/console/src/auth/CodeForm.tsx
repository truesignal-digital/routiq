import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { authenticatorCode } from "@routiq/contracts/console";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { ErrorBanner } from "@/components/error-banner";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { errorText } from "./error-text";
import { useErrorsInLanguage } from "./use-errors-in-language";

/** The six digits, for sign-in and setup alike. A rejection of `onCode` shows here and the person may try again. */
export function CodeForm({
  label,
  pendingLabel,
  onCode,
  focusOnOpen = true,
  children,
}: {
  label: string;
  pendingLabel: string;
  onCode: (code: string) => Promise<void>;
  focusOnOpen?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<unknown>();
  const schema = useMemo(
    () =>
      z.object({
        code: z.string().refine((typed) => authenticatorCode.safeParse(typed).success, t("code.invalid")),
      }),
    [t],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { code: "" } });
  useErrorsInLanguage(form);

  // Not `autoFocus`, which scrolls: under the QR code it would push the instructions off a short screen.
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (focusOnOpen) input.current?.focus({ preventScroll: true });
  }, [focusOnOpen]);

  async function send({ code }: { code: string }) {
    setError(undefined);
    try {
      await onCode(authenticatorCode.parse(code));
    } catch (refusal) {
      setError(refusal);
      form.resetField("code");
      form.setFocus("code");
    }
  }

  return (
    <Form {...form}>
      <form className="grid gap-5" noValidate onSubmit={(event) => void form.handleSubmit(send)(event)}>
        <FormField
          control={form.control}
          name="code"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("code.label")}</FormLabel>
              <FormControl>
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  className="tabular-nums"
                  {...field}
                  ref={(element) => {
                    field.ref(element);
                    input.current = element;
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {error !== undefined && <ErrorBanner message={errorText(t, error)} />}
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? pendingLabel : label}
        </Button>
        {children}
      </form>
    </Form>
  );
}
