import { useTranslation } from "react-i18next";
import { useSession } from "../auth/SignedIn";
import { formatDateTime } from "../lib/format";

export function HomePage() {
  const { t, i18n } = useTranslation();
  const { operator, expiresAt } = useSession();
  return (
    <>
      <h1 className="font-heading text-2xl font-semibold">{t("home.greeting", { name: operator.displayName })}</h1>
      <dl className="mt-6 grid max-w-xl gap-5 rounded-lg border bg-card p-5 text-sm">
        <div>
          <dt className="text-muted-foreground">{t("home.account")}</dt>
          <dd className="mt-1 font-medium">{operator.username}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("home.ends")}</dt>
          <dd className="mt-1 font-medium tabular-nums">
            <time dateTime={expiresAt}>{formatDateTime(expiresAt, i18n.language)}</time>
          </dd>
          <dd className="mt-1 text-muted-foreground">{t("home.endsHint")}</dd>
        </div>
      </dl>
    </>
  );
}
