import { useEffect, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { operatorPasswordRequest, type OperatorPasswordResponse } from "@routiq/contracts/console";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useSearch } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { ErrorBanner } from "@/components/error-banner";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { LoadingPage, UnreachablePage } from "../shell/notices";
import { ConsoleError } from "../lib/request";
import { SignedOutPage } from "../shell/SignedOutPage";
import { sendCode, sendPassword } from "./api";
import { CodeForm } from "./CodeForm";
import { errorText } from "./error-text";
import { PasswordInput } from "./PasswordInput";
import { sessionQuery, useEnter } from "./session";
import { useErrorsInLanguage } from "./use-errors-in-language";

const BACK_TO_PASSWORD = new Set(["STEP_EXPIRED", "ACCOUNT_LOCKED", "ACCOUNT_CLOSED"]);

export function SignInPage() {
  // Not on focus: people leave this page to read the code, and a failed check then must not wipe what they typed.
  const session = useQuery({ ...sessionQuery, refetchOnWindowFocus: false, refetchInterval: false });
  if (session.data) return <Navigate to="/" replace />;
  if (session.isError) {
    return <UnreachablePage onRetry={() => void session.refetch()} retrying={session.isFetching} />;
  }
  if (session.isPending) return <LoadingPage />;
  return <SignInSteps />;
}

function SignInSteps() {
  const { t } = useTranslation();
  const enter = useEnter();
  const { reason } = useSearch({ from: "/sign-in" });
  const [username, setUsername] = useState("");
  const [step, setStep] = useState<OperatorPasswordResponse>();
  const [sentBack, setSentBack] = useState<unknown>();

  function backToPassword(why?: unknown) {
    setStep(undefined);
    setSentBack(why);
  }

  useEffect(() => {
    if (step === undefined) return;
    const left = Date.parse(step.expiresAt) - Date.now();
    // Already over on arrival means this computer's clock is wrong: the server decides then.
    if (left <= 0) return;
    const timer = window.setTimeout(() => {
      setStep(undefined);
      setSentBack(new ConsoleError("STEP_EXPIRED"));
    }, left);
    return () => window.clearTimeout(timer);
  }, [step]);

  if (step !== undefined) {
    return (
      <SignedOutPage title={t("code.title")} lead={t("code.lead")}>
        <CodeForm
          label={t("code.signIn")}
          pendingLabel={t("code.signingIn")}
          onCode={async (code) => {
            try {
              await sendCode({ step: step.step, code });
            } catch (error) {
              if (error instanceof ConsoleError && BACK_TO_PASSWORD.has(error.code)) return backToPassword(error);
              throw error;
            }
            enter();
          }}
        >
          <Button type="button" variant="ghost" onClick={() => backToPassword()}>
            {t("code.startAgain")}
          </Button>
        </CodeForm>
      </SignedOutPage>
    );
  }

  return (
    <SignedOutPage title={t("signIn.title")} lead={t("signIn.lead")}>
      {reason === "ended" && sentBack === undefined && (
        <p role="status" className="mb-6 rounded-lg bg-info/10 px-3 py-2 text-sm">
          {t("signIn.ended")}
        </p>
      )}
      <PasswordForm
        username={username}
        sentBack={sentBack}
        onAccepted={(name, accepted) => {
          setUsername(name);
          setSentBack(undefined);
          setStep(accepted);
        }}
      />
    </SignedOutPage>
  );
}

function PasswordForm({
  username,
  sentBack,
  onAccepted,
}: {
  username: string;
  sentBack: unknown;
  onAccepted: (username: string, step: OperatorPasswordResponse) => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState(sentBack);
  const form = useForm({
    resolver: zodResolver(operatorPasswordRequest),
    defaultValues: { username, password: "" },
  });
  useErrorsInLanguage(form);

  async function send(values: { username: string; password: string }) {
    setError(undefined);
    try {
      onAccepted(values.username, await sendPassword(values));
    } catch (refusal) {
      setError(refusal);
      if (refusal instanceof ConsoleError && refusal.code === "SIGN_IN_REFUSED") {
        form.resetField("password");
      }
      form.setFocus("password");
    }
  }

  return (
    <Form {...form}>
      <form className="grid gap-5" noValidate onSubmit={(event) => void form.handleSubmit(send)(event)}>
        <FormField
          control={form.control}
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("signIn.username")}</FormLabel>
              <FormControl>
                <Input
                  autoFocus={username === ""}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="username"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("signIn.password")}</FormLabel>
              <FormControl>
                <PasswordInput autoFocus={username !== ""} autoComplete="current-password" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {error !== undefined && <ErrorBanner message={errorText(t, error)} />}
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? t("signIn.checking") : t("signIn.continue")}
        </Button>
      </form>
    </Form>
  );
}
