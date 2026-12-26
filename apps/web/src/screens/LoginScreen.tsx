import { useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { ChevronRight, Eye, EyeOff, Trash2 } from "lucide-react";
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
import { RoutiqLogo } from "@/components/brand/routiq-logo";
import { Initials } from "@/components/initials.js";
import { appPage, pageAfterSignIn, scannedVehicle } from "../auth/after-sign-in.js";
import { login, logout } from "../auth/api.js";
import type { RememberedPerson } from "../auth/session.js";
import { clearSessionEndedNotice, sessionEndedNotice } from "../auth/sign-out.js";
import { sessionStore } from "../auth/store.js";
import { ErrorBanner } from "@/components/error-banner.js";

/** The two answers that say how long to wait, and the sentence for each. */
const WAIT_MESSAGES: Partial<Record<string, string>> = {
  AUTH_LOCKED: "login.lockedFor",
  AUTH_TOO_MANY_ATTEMPTS: "login.newDeviceWait",
};

interface LoginFormValues {
  workspaceSlug: string;
  username: string;
  pin: string;
}

/** The names this phone knows, the PIN of the one tapped, or a first sign-in here. */
type View = { at: "people" } | { at: "pin"; person: RememberedPerson } | { at: "new" };

/** Several names always ask who: opening one for them would spend that person's tries on someone else's PIN. */
function firstView(people: RememberedPerson[]): View {
  const [person, ...others] = people;
  if (person === undefined) return { at: "new" };
  return others.length === 0 ? { at: "pin", person } : { at: "people" };
}

export function LoginScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { redirect: redirectTo, company: linkedCompany } = useSearch({ from: "/login" });
  const kept = appPage(useRouter(), redirectTo);
  const scanned = scannedVehicle(kept);
  const askedCompany = linkedCompany ?? scanned?.company;

  // As it was on arrival: taking someone off the list must not open the page they left to the next person.
  const [last] = useState(() => sessionStore.getLastIdentity());
  const [people, setPeople] = useState(() => sessionStore.getPeople(askedCompany));
  const [view, setView] = useState(() => firstView(people));
  const [company, setCompany] = useState(askedCompany ?? people[0]?.workspaceSlug);
  const [refusal, setRefusal] = useState<{ code: string; retryAfterSeconds?: number }>();

  const formSchema = useMemo(
    () =>
      z.object({
        workspaceSlug: z.string().trim().toLowerCase().min(1, t("form.errors.required")),
        username: z.string().trim().min(1, t("form.errors.required")),
        pin: z.string().min(1, t("form.errors.required")),
      }),
    [t],
  );

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: fieldsFor(view),
  });

  function fieldsFor(next: View): LoginFormValues {
    return next.at === "pin"
      ? { workspaceSlug: next.person.workspaceSlug, username: next.person.username, pin: "" }
      : { workspaceSlug: company ?? "", username: "", pin: "" };
  }

  function show(next: View) {
    setRefusal(undefined);
    form.reset(fieldsFor(next));
    setView(next);
  }

  function remove(person: RememberedPerson) {
    const token = sessionStore.forgetPerson(person);
    if (token !== undefined) void logout(token);
    const left = sessionStore.getPeople(askedCompany);
    setPeople(left);
    if (left.length === 0) show({ at: "new" });
  }

  async function onSubmit(values: LoginFormValues) {
    setRefusal(undefined);
    const result = await login(values);
    if (!result.ok) {
      setRefusal(result);
      form.setValue("pin", "");
      return;
    }
    // A session that expired never signed out: nothing read under it may
    // render this member's screens.
    queryClient.clear();
    clearSessionEndedNotice();
    for (const token of sessionStore.save(result.session)) void logout(token);
    const page = pageAfterSignIn(kept, last, values);
    // A PIN someone else set: choose one's own before anything else opens.
    if (result.session.pinChangeRequired) {
      void navigate({ to: "/choose-pin", search: page === "/" ? {} : { redirect: page } });
      return;
    }
    void navigate({ href: page });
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
      {scanned !== undefined && (
        <p className="mt-6 rounded-lg bg-info/10 px-3 py-2 text-sm">{t("login.scanned")}</p>
      )}

      {view.at === "people" ? (
        <PeopleOnThisPhone
          people={people}
          onChoose={(person) => show({ at: "pin", person })}
          onRemove={remove}
          onSomeoneElse={() => show({ at: "new" })}
        />
      ) : (
        <Form {...form}>
          <form
            key={view.at}
            className="mt-8 flex flex-col gap-5"
            onSubmit={(event) => void form.handleSubmit(onSubmit)(event)}
          >
            {view.at === "pin" ? (
              <>
                <div className="flex items-center gap-3 rounded-xl border p-3">
                  <Initials name={nameOf(view.person)} className="size-9 text-xs" />
                  <TwoLines name={nameOf(view.person)} detail={companyOf(view.person)} />
                </div>
                {/* Tells a password manager whose PIN this is. */}
                <input className="hidden" autoComplete="username" value={view.person.username} readOnly />
              </>
            ) : (
              <>
                {company === undefined ? (
                  <FormField
                    control={form.control}
                    name="workspaceSlug"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("login.workspace")}</FormLabel>
                        <FormControl>
                          <Input autoCapitalize="none" autoCorrect="off" {...field} />
                        </FormControl>
                        <FormMessage />
                        <p className="text-sm text-muted-foreground">{t("login.noCompanyCode")}</p>
                      </FormItem>
                    )}
                  />
                ) : (
                  <div className="flex items-center gap-3 rounded-xl border p-3">
                    <TwoLines name={companyNamed(company)} detail={t("login.company")} />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setRefusal(undefined);
                        setCompany(undefined);
                        form.setValue("workspaceSlug", "");
                      }}
                    >
                      {t("login.otherCompany")}
                    </Button>
                  </div>
                )}
                <FormField
                  control={form.control}
                  name="username"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("login.username")}</FormLabel>
                      <FormControl>
                        <Input autoCapitalize="none" autoCorrect="off" autoComplete="username" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </>
            )}

            <FormField
              control={form.control}
              name="pin"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("login.pin")}</FormLabel>
                  <PinInput autoFocus={view.at === "pin"} {...field} />
                  <FormMessage />
                </FormItem>
              )}
            />

            {refusal && <Refusal {...refusal} companyTyped={view.at === "new"} />}

            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? t("login.signingIn") : t("login.signIn")}
            </Button>
            {people.length > 0 && (
              <Button
                type="button"
                variant="outline"
                disabled={form.formState.isSubmitting}
                onClick={() => show(view.at === "pin" && people.length === 1 ? { at: "new" } : { at: "people" })}
              >
                {t(view.at === "pin" && people.length === 1 ? "login.otherPerson" : "login.chooseName")}
              </Button>
            )}
            <ForgottenPin />
          </form>
        </Form>
      )}
    </main>
  );
}

function nameOf(person: RememberedPerson): string {
  return person.displayName ?? person.username;
}

function companyOf(person: RememberedPerson): string {
  return person.workspaceName ?? person.workspaceSlug;
}

/** Its name when someone from it signed in here. A link carries only the code, so nobody can put a name in one. */
function companyNamed(slug: string): string {
  return sessionStore.getPeople(slug).find((person) => person.workspaceName !== undefined)?.workspaceName ?? slug;
}

function TwoLines({ name, detail }: { name: string; detail?: string | undefined }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block font-medium break-words">{name}</span>
      {detail !== undefined && <span className="block text-sm break-words text-muted-foreground">{detail}</span>}
    </span>
  );
}

function PeopleOnThisPhone({
  people,
  onChoose,
  onRemove,
  onSomeoneElse,
}: {
  people: RememberedPerson[];
  onChoose: (person: RememberedPerson) => void;
  onRemove: (person: RememberedPerson) => void;
  onSomeoneElse: () => void;
}) {
  const { t } = useTranslation();
  const [removing, setRemoving] = useState(false);
  // By name, not latest first: on a shared phone people learn where their own is.
  const listed = [...people].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const companies = [...new Set(people.map((person) => person.workspaceSlug))];
  /** Two people of one company with the same name are told apart by their username. */
  const isShared = (person: RememberedPerson) =>
    people.filter((other) => other.workspaceSlug === person.workspaceSlug && nameOf(other) === nameOf(person)).length > 1;

  return (
    <div className="mt-8 flex flex-col gap-5">
      <div>
        <h2 className="text-lg font-semibold">{t(removing ? "login.removeWho" : "login.who")}</h2>
        {removing && <p className="mt-1 text-sm text-muted-foreground">{t("login.removeHint")}</p>}
      </div>
      {companies.map((slug) => (
        <section key={slug} className="flex flex-col gap-2">
          <h3 className="text-sm text-muted-foreground">{companyNamed(slug)}</h3>
          <ul className="divide-y overflow-hidden rounded-xl border">
            {listed
              .filter((person) => person.workspaceSlug === slug)
              .map((person) => {
                const who = (
                  <>
                    <Initials name={nameOf(person)} className="size-9 text-xs" />
                    <TwoLines name={nameOf(person)} detail={isShared(person) ? person.username : undefined} />
                  </>
                );
                return (
                  <li key={person.username}>
                    {removing ? (
                      <div className="flex min-h-14 items-center gap-3 px-3 py-2">
                        {who}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t("login.remove", { name: nameOf(person) })}
                          onClick={() => {
                            onRemove(person);
                            setRemoving(false);
                          }}
                        >
                          <Trash2 aria-hidden className="size-4 text-destructive" />
                        </Button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onChoose(person)}
                        className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        {who}
                        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      </button>
                    )}
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      {removing ? (
        <Button type="button" variant="outline" onClick={() => setRemoving(false)}>
          {t("login.cancel")}
        </Button>
      ) : (
        <>
          <Button type="button" variant="outline" onClick={onSomeoneElse}>
            {t("login.otherPerson")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setRemoving(true)}>
            {t("login.removeSomeone")}
          </Button>
        </>
      )}
    </div>
  );
}

function PinInput(props: React.ComponentProps<typeof Input>) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <FormControl>
        <Input
          type={shown ? "text" : "password"}
          inputMode="numeric"
          autoComplete="current-password"
          className="pr-12"
          {...props}
        />
      </FormControl>
      <button
        type="button"
        aria-label={t(shown ? "login.hidePin" : "login.showPin")}
        onClick={() => setShown((before) => !before)}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        {shown ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
      </button>
    </div>
  );
}

function Refusal({
  code,
  retryAfterSeconds,
  companyTyped,
}: {
  code: string;
  retryAfterSeconds?: number;
  companyTyped: boolean;
}) {
  const { t } = useTranslation();
  const waitMessage = WAIT_MESSAGES[code];
  if (waitMessage !== undefined && retryAfterSeconds !== undefined) {
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    const wait =
      minutes < 60
        ? t("login.wait.minutes", { count: minutes })
        : t("login.wait.hours", { count: Math.ceil(minutes / 60) });
    return <ErrorBanner message={t(waitMessage, { wait })} />;
  }
  // The server never says which of the three is wrong; on a first sign-in the company code may be.
  return <ErrorBanner code={code === "AUTH_INVALID_CREDENTIALS" && companyTyped ? "AUTH_FAILED" : code} />;
}

function ForgottenPin() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button type="button" variant="ghost" className="w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("login.forgotPin")}
      </Button>
      {open && <p className="mt-2 text-sm text-muted-foreground">{t("login.forgotPinHelp")}</p>}
    </div>
  );
}
