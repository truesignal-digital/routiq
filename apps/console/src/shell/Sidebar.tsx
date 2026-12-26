import { useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { Building, LogOut } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ErrorBanner } from "@/components/error-banner";
import { RoutiqLogo } from "@/components/brand/routiq-logo";
import { Button } from "@/components/ui/button";
import { signOut } from "../auth/api";
import { errorText } from "../auth/error-text";
import { useLeave } from "../auth/session";
import { useSession } from "../auth/SignedIn";
import { formatTime } from "../lib/format";
import { ConsoleError } from "../lib/request";
import { LanguageSwitch } from "./LanguageSwitch";

/** The same content beside the page on a wide screen and behind the menu on a phone. */
export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { t, i18n } = useTranslation();
  const { operator, expiresAt } = useSession();
  const { slug } = useParams({ strict: false });
  return (
    <div className="flex h-full flex-col gap-6 p-3">
      <div className="px-2 pt-2">
        <RoutiqLogo markClassName="size-7" wordmarkClassName="text-base" />
        <p className="mt-1 text-xs text-muted-foreground">{t("brand.console")}</p>
      </div>
      <nav aria-label={t("shell.navigation")}>
        <Link
          to="/"
          aria-current={slug === undefined ? undefined : "true"}
          {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
          className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring aria-[current]:bg-accent aria-[current]:font-medium [&_svg]:size-4"
        >
          <Building aria-hidden />
          {t("companies.title")}
        </Link>
      </nav>
      <div className="mt-auto grid gap-3">
        <LanguageSwitch />
        <div className="border-t px-2 pt-3 text-sm">
          <p className="font-medium break-words">{operator.displayName}</p>
          <p className="break-words text-xs text-muted-foreground">
            {t("shell.signedInAs", { username: operator.username })}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t("shell.sessionUntil", { time: formatTime(expiresAt, i18n.language) })}
          </p>
        </div>
        <SignOutButton />
      </div>
    </div>
  );
}

function SignOutButton() {
  const { t } = useTranslation();
  const leave = useLeave();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<unknown>();

  async function run() {
    setLeaving(true);
    setError(undefined);
    try {
      await signOut();
    } catch (refusal) {
      const alreadyOver = refusal instanceof ConsoleError && refusal.code === "SESSION_REQUIRED";
      if (!alreadyOver) {
        setError(refusal);
        setLeaving(false);
        return;
      }
    }
    leave();
  }

  return (
    <>
      {error !== undefined && <ErrorBanner message={errorText(t, error)} />}
      <Button
        type="button"
        variant="ghost"
        className="justify-start px-2.5"
        disabled={leaving}
        onClick={() => void run()}
      >
        <LogOut aria-hidden />
        {leaving ? t("shell.signingOut") : t("shell.signOut")}
      </Button>
    </>
  );
}
