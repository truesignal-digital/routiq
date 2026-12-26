import { useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { OPERATOR_PASSWORD_MAX, OPERATOR_PASSWORD_MIN } from "@routiq/contracts/console";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { ErrorBanner } from "@/components/error-banner";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { errorText } from "./error-text";
import { PasswordInput } from "./PasswordInput";
import { useErrorsInLanguage } from "./use-errors-in-language";

export function ChoosePasswordForm({
  username,
  onPassword,
}: {
  username: string;
  onPassword: (password: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<unknown>();
  const schema = useMemo(
    () =>
      z
        .object({
          password: z
            .string()
            .min(OPERATOR_PASSWORD_MIN, t("setup.tooShort", { min: OPERATOR_PASSWORD_MIN }))
            .max(OPERATOR_PASSWORD_MAX, t("setup.tooLong", { max: OPERATOR_PASSWORD_MAX })),
          again: z.string(),
        })
        .refine(({ password, again }) => password === again, { path: ["again"], error: t("setup.mismatch") }),
    [t],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { password: "", again: "" } });
  useErrorsInLanguage(form);

  async function send({ password }: { password: string }) {
    setError(undefined);
    try {
      await onPassword(password);
    } catch (refusal) {
      setError(refusal);
      form.setFocus("password");
    }
  }

  return (
    <Form {...form}>
      <form className="grid gap-5" noValidate onSubmit={(event) => void form.handleSubmit(send)(event)}>
        {/* A password manager saves the new password under this name. */}
        <input type="text" autoComplete="username" value={username} readOnly hidden />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("setup.password")}</FormLabel>
              <FormControl>
                <PasswordInput autoFocus autoComplete="new-password" {...field} />
              </FormControl>
              <FormDescription>{t("setup.passwordHint", { min: OPERATOR_PASSWORD_MIN })}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="again"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("setup.again")}</FormLabel>
              <FormControl>
                <PasswordInput autoComplete="new-password" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {error !== undefined && <ErrorBanner message={errorText(t, error)} />}
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? t("setup.saving") : t("setup.continue")}
        </Button>
      </form>
    </Form>
  );
}
