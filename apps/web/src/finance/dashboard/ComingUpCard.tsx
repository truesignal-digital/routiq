import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { InfoButton } from "@/components/info-button";
import { ErrorState } from "@/components/page";
import { comingUpLine, ComingUpIcon } from "@/dashboard/attention-words.js";
import { useComingUp } from "@/dashboard/useFleetAttention.js";
import { MoneyCard } from "./money-page.js";

/** What falls due in the next 14 days. */
export function ComingUpCard() {
  const { t, i18n } = useTranslation();
  const comingUp = useComingUp(14);
  const data = comingUp.data;
  return (
    <MoneyCard
      slot="dashboard-coming-up"
      title={t("dashboard.comingUp.title", { days: 14 })}
      ready={data !== undefined || comingUp.isError}
      action={
        data?.notCounted.includes("SERVICE_DUE_BY_KM") === true ? (
          <InfoButton>{t("dashboard.comingUp.notCounted.SERVICE_DUE_BY_KM")}</InfoButton>
        ) : null
      }
    >
      {comingUp.isError ? (
        <ErrorState
          message={t("dashboard.comingUp.loadFailed")}
          retryLabel={t("home.retry")}
          onRetry={() => void comingUp.refetch()}
        />
      ) : data === undefined || data.rows.length === 0 ? (
        <p className="text-muted-foreground">{t("dashboard.comingUp.empty")}</p>
      ) : (
        <ul data-slot="coming-up-list" className="divide-y">
          {data.rows.map((row) => {
            const line = comingUpLine(row, t, i18n.resolvedLanguage);
            return (
              <li key={line.key}>
                <Link
                  to={line.to}
                  {...(line.search === undefined ? {} : { search: line.search })}
                  className="flex min-h-11 items-center gap-3 py-2 hover:bg-muted/50"
                >
                  <ComingUpIcon icon={line.icon} />
                  <span className="min-w-0 flex-1">{line.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{line.detail}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </MoneyCard>
  );
}
