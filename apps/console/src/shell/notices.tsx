import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorBanner } from "@/components/error-banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { SignedOutPage } from "./SignedOutPage";
import { TopBar } from "./TopBar";

export function LoadingPage({ label }: { label?: string }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-dvh">
      <TopBar />
      <p role="status" className="px-6 py-10 text-center text-sm text-muted-foreground md:pt-24">
        {label ?? t("common.loading")}
      </p>
    </div>
  );
}

export function UnreachablePage({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  const { t } = useTranslation();
  return (
    <SignedOutPage title={t("unreachable.title")}>
      <div className="grid gap-5">
        <ErrorBanner message={t("errors.UNREACHABLE")} />
        <Button type="button" disabled={retrying} onClick={onRetry}>
          {retrying ? t("common.loading") : t("common.retry")}
        </Button>
      </div>
    </SignedOutPage>
  );
}

export function FailedPage() {
  const { t } = useTranslation();
  return (
    <SignedOutPage title={t("failed.title")} lead={<p role="alert">{t("failed.body")}</p>}>
      <Button type="button" onClick={() => window.location.reload()}>
        {t("failed.reload")}
      </Button>
    </SignedOutPage>
  );
}

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <SignedOutPage title={t("notFound.title")} lead={t("notFound.body")}>
      <Link to="/" className={buttonVariants()}>
        {t("notFound.companies")}
      </Link>
    </SignedOutPage>
  );
}
