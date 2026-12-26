import { useEffect, useState } from "react";
import type { OperatorSetupPasswordResponse } from "@routiq/contracts/console";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatTime } from "../lib/format";
import { ConsoleError } from "../lib/request";
import { LoadingPage, UnreachablePage } from "../shell/notices";
import { SignedOutPage } from "../shell/SignedOutPage";
import { choosePassword, finishSetup, openSetupLink } from "./api";
import { ChoosePasswordForm } from "./ChoosePasswordForm";
import { CodeForm } from "./CodeForm";
import { QrCode } from "./QrCode";
import { SecretKey } from "./SecretKey";
import { useEnter } from "./session";

/**
 * The link's token arrives in the address and leaves it at once; it then lives
 * in memory only. Read from the router, so a second link pasted into the same
 * tab, which loads no new page, works too.
 */
export function SetupPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const [link, setLink] = useState<string>();

  useEffect(() => {
    if (hash === "") return;
    setLink(hash);
    void navigate({ to: "/setup", replace: true });
  }, [hash, navigate]);

  if (link !== undefined) return <Setup key={link} link={link} />;
  if (hash !== "") return <LoadingPage label={t("setup.opening")} />;
  return <LinkNotice title={t("setup.missingTitle")} body={t("setup.missingBody")} />;
}

const isDeadLink = (error: unknown) => error instanceof ConsoleError && error.code === "SETUP_LINK_INVALID";

function Setup({ link }: { link: string }) {
  const { t, i18n } = useTranslation();
  const enter = useEnter();
  const opened = useQuery({
    queryKey: ["setup-link", link],
    queryFn: () => openSetupLink(link),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const [authenticator, setAuthenticator] = useState<OperatorSetupPasswordResponse>();
  const [diedMidway, setDiedMidway] = useState(false);

  async function whileLinkWorks(request: () => Promise<void>) {
    try {
      await request();
    } catch (error) {
      if (!isDeadLink(error)) throw error;
      setDiedMidway(true);
    }
  }

  if (diedMidway || isDeadLink(opened.error)) {
    return <LinkNotice title={t("setup.deadTitle")} body={t("setup.deadBody")} />;
  }
  if (opened.isError) {
    return <UnreachablePage onRetry={() => void opened.refetch()} retrying={opened.isFetching} />;
  }
  if (opened.isPending) return <LoadingPage label={t("setup.opening")} />;

  if (authenticator === undefined) {
    const { displayName, username, expiresAt } = opened.data;
    return (
      <SignedOutPage
        title={t("setup.greeting", { name: displayName })}
        lead={
          <>
            <p>{t("setup.passwordLead", { username })}</p>
            <p className="mt-2">{t("setup.linkUntil", { time: formatTime(expiresAt, i18n.language) })}</p>
          </>
        }
      >
        <ChoosePasswordForm
          username={username}
          onPassword={(password) =>
            whileLinkWorks(async () => setAuthenticator(await choosePassword({ link, password })))
          }
        />
      </SignedOutPage>
    );
  }

  return (
    <LinkPhone
      authenticator={authenticator}
      onCode={(code) =>
        whileLinkWorks(async () => {
          await finishSetup({ link, code });
          enter();
        })
      }
    />
  );
}

function LinkPhone({
  authenticator,
  onCode,
}: {
  authenticator: OperatorSetupPasswordResponse;
  onCode: (code: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  // The step before may have left a phone scrolled down, past this one's instructions.
  useEffect(() => window.scrollTo(0, 0), []);
  // On a phone, focus opens the keyboard over the code to scan.
  const [hasMouse] = useState(() => window.matchMedia("(pointer: fine)").matches);
  return (
    <SignedOutPage title={t("setup.scanTitle")} lead={t("setup.scanLead")}>
      <div className="grid gap-6">
        <a
          href={authenticator.otpauthUri}
          className={cn(buttonVariants({ variant: "outline" }), "desktop:hidden")}
        >
          {t("setup.openApp")}
        </a>
        <QrCode value={authenticator.otpauthUri} />
        <SecretKey secret={authenticator.secret} />
        <CodeForm
          label={t("setup.finish")}
          pendingLabel={t("setup.finishing")}
          focusOnOpen={hasMouse}
          onCode={onCode}
        />
      </div>
    </SignedOutPage>
  );
}

function LinkNotice({ title, body }: { title: string; body: string }) {
  const { t } = useTranslation();
  return (
    <SignedOutPage title={title} lead={<p role="alert">{body}</p>}>
      <Link to="/sign-in" className={buttonVariants()}>
        {t("setup.toSignIn")}
      </Link>
    </SignedOutPage>
  );
}
