import { useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Eye, EyeOff } from "lucide-react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { PoweredByRoutiq, RoutiqLogo, useCompanyLogo } from "@/components/brand/routiq-logo";
import { login } from "../auth/api.js";
import { clearSessionEndedNotice, sessionEndedNotice } from "../auth/sign-out.js";
import { sessionStore } from "../auth/store.js";
import { ErrorBanner } from "@/components/error-banner.js";

interface LoginFormValues {
  workspaceSlug: string;
  username: string;
  pin: string;
}

export function LoginScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { redirect: redirectTo } = useSearch({ from: "/login" });
  const last = sessionStore.getLastIdentity();

  const [errorCode, setErrorCode] = useState<string>();
  const [lockedMinutes, setLockedMinutes] = useState<number>();
  const [pinShown, setPinShown] = useState(false);
  const companyLogo = useCompanyLogo();

  const formSchema = useMemo(
    () =>
      z.object({
        workspaceSlug: z.string().min(1, t("form.errors.required")),
        username: z.string().min(1, t("form.errors.required")),
        pin: z.string().min(1, t("form.errors.required")),
      }),
    [t],
  );

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      workspaceSlug: last?.workspaceSlug ?? "",
      username: last?.username ?? "",
      pin: "",
    },
  });

  async function onSubmit(values: LoginFormValues) {
    setErrorCode(undefined);
    const result = await login(values);
    if (!result.ok) {
      setErrorCode(result.code);
      setLockedMinutes(
        result.retryAfterSeconds === undefined ? undefined : Math.max(1, Math.ceil(result.retryAfterSeconds / 60)),
      );
      form.setValue("pin", "");
      return;
    }
    // A session that expired never signed out: nothing read under it may
    // render this member's screens.
    queryClient.clear();
    clearSessionEndedNotice();
    sessionStore.save(result.session);
    // The kept page was the last member's; anyone else starts on their own landing page.
    // A PIN someone else set: choose one's own before anything else opens.
    if (result.session.pinChangeRequired) {
      void navigate({ to: "/choose-pin" });
      return;
    }
    const sameMember = last?.workspaceSlug === values.workspaceSlug && last.username === values.username;
    void navigate({ to: (sameMember ? safeInternalPath(redirectTo) : undefined) ?? "/" });
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-6 py-10">
      <h1>
        <RoutiqLogo markClassName="size-10" wordmarkClassName="text-2xl" />
      </h1>
      {sessionEndedNotice() && (
        <p role="status" className="mt-6 rounded-lg bg-info/10 px-3 py-2 text-sm">
          {t("login.sessionEnded")}
        </p>
      )}

      <Form {...form}>
        <form
          className="mt-8 flex flex-col gap-5"
          onSubmit={(event) => void form.handleSubmit(onSubmit)(event)}
        >
          <FormField
            control={form.control}
            name="workspaceSlug"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("login.workspace")}</FormLabel>
                <FormControl>
                  <Input
                    autoCapitalize="none"
                    autoCorrect="off"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="username"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("login.username")}</FormLabel>
                <FormControl>
                  <Input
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
            name="pin"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("login.pin")}</FormLabel>
                <div className="relative">
                  <FormControl>
                    <Input
                      type={pinShown ? "text" : "password"}
                      inputMode="numeric"
                      autoComplete="current-password"
                      className="pr-12"
                      {...field}
                    />
                  </FormControl>
                  <button
                    type="button"
                    aria-label={t(pinShown ? "login.hidePin" : "login.showPin")}
                    onClick={() => setPinShown((shown) => !shown)}
                    className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {pinShown ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
                  </button>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {errorCode === "AUTH_LOCKED" && lockedMinutes !== undefined ? (
            <ErrorBanner message={t("login.lockedFor", { minutes: lockedMinutes })} />
          ) : (
            errorCode !== undefined && <ErrorBanner code={errorCode} />
          )}

          <Button
            type="submit"
            disabled={form.formState.isSubmitting}
          >
            {form.formState.isSubmitting
              ? t("login.signingIn")
              : t("login.signIn")}
          </Button>
        </form>
      </Form>

      <footer className="mt-10 flex justify-center empty:hidden">
        <PoweredByRoutiq companyLogo={companyLogo} />
      </footer>
    </main>
  );
}

/** Only app-internal paths may be used as post-login redirect targets. */
function safeInternalPath(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  return path.startsWith("/") && !path.startsWith("//") ? path : undefined;
}
