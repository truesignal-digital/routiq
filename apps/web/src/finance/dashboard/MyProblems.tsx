import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { IssueListItem } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/page";
import { CardRoom, roomRange } from "@/dashboard/card-room.js";
import { expectCard, forgetCard, usePageOwner, wasOnPage } from "@/dashboard/page-memory.js";
import { formatRelativeTime } from "@/lib/format.js";
import { problemFacts, repairProgress } from "@/maintenance/repair-progress.js";
import { useIssues, type UseIssuesParams } from "@/maintenance/useMaintenance.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";
import { panelParam } from "@/vehicle/model.js";
import { MONEY_ROWS } from "./MoneyRow.js";
import { MoneyCard } from "./money-page.js";

export const MY_PROBLEMS = { reportedBy: "ME" } as const satisfies UseIssuesParams;

const CARD = "my-problems";
const SHOWN = 4;
const CLOSED_DAYS_SHOWN = 14;
/** About how tall, to keep a place for a card not yet drawn on this device. */
const CARD_HEADER = 72;
const PROBLEM_ROW = 84;

const DAY_MS = 24 * 60 * 60 * 1000;

function stillNews(issue: IssueListItem): boolean {
  const closed = issue.resolvedAt ?? issue.dismissedAt;
  return closed === null || Date.now() - new Date(closed).getTime() < CLOSED_DAYS_SHOWN * DAY_MS;
}

/**
 * What became of the problems this person reported. Early on the page when
 * known before it is drawn, or there last time; one learnt later goes under the
 * rest, so nothing moves under a finger.
 */
export function useMyProblems(enabled: boolean): { card: ReactNode; late: ReactNode } {
  const { t } = useTranslation();
  const owner = usePageOwner();
  const query = useIssues(MY_PROBLEMS, { enabled });
  const range = roomRange(undefined, useAmbientBranchId());
  const problems = query.data?.pages[0]?.items.filter(stillNews).slice(0, SHOWN);
  const count = problems?.length;
  const [early] = useState(() => enabled && (count === undefined ? wasOnPage(owner, CARD) : count > 0));

  useEffect(() => {
    if (!enabled || count === undefined) return;
    if (count === 0) forgetCard(owner, CARD);
    else expectCard(owner, CARD, range, CARD_HEADER + count * PROBLEM_ROW);
  }, [enabled, owner, range, count]);

  if (!enabled || (!early && (count === undefined || count === 0))) return { card: null, late: null };
  const card = (
    <CardRoom card={CARD}>
      <MoneyCard slot={CARD} title={t("dashboard.mine.problems")} ready={problems !== undefined || query.isError}>
        {problems === undefined ? (
          <ErrorState
            message={t("dashboard.mine.problemsFailed")}
            retryLabel={t("home.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : problems.length === 0 ? (
          <p className="text-muted-foreground">{t("dashboard.mine.noProblems")}</p>
        ) : (
          <ul className={MONEY_ROWS}>
            {problems.map((issue) => (
              <ProblemRow key={issue.id} issue={issue} />
            ))}
          </ul>
        )}
      </MoneyCard>
    </CardRoom>
  );
  return early ? { card, late: null } : { card: null, late: card };
}

function ProblemRow({ issue }: { issue: IssueListItem }) {
  const became = useWhatBecameOfIt();
  return (
    <li>
      <Link
        to="/assets/$assetId/maintenance"
        params={{ assetId: issue.asset.id }}
        search={{ panel: panelParam({ kind: "issue", id: issue.id }) }}
        className="flex min-h-11 flex-col justify-center py-1 hover:bg-muted/50"
      >
        <span className="line-clamp-2">{issue.description}</span>
        <span className="text-sm text-muted-foreground">
          {issue.asset.assetCode} · {became(issue)}
        </span>
      </Link>
    </li>
  );
}

/** Where it stands, in the words of the person who reported it. */
function useWhatBecameOfIt(): (issue: IssueListItem) => string {
  const { t, i18n } = useTranslation();
  return (issue) => {
    const { current, outcome } = repairProgress(problemFacts(issue));
    const unknown = t("history.actor.unknown");
    if (outcome === "dismissed") {
      return issue.dismissReason === null
        ? t("maintenance.steps.dismissed")
        : t("dashboard.mine.problem.dismissed", { reason: issue.dismissReason });
    }
    switch (current) {
      case "taken":
        return t("maintenance.steps.taken", { name: issue.takenBy?.displayName ?? unknown });
      case "repairing":
        return t("maintenance.steps.repairing");
      case "reported":
      case "authorization":
      case "signOff":
      case "sentBack":
        return t(`dashboard.mine.problem.${current}`);
      case "repaired":
      case "onTheRoad": {
        // Repaired is not a leave to drive: a manager still has to put it back.
        if (issue.offRoad !== null && issue.offRoad.until === null) return t("dashboard.mine.problem.stillOffRoad");
        const ago = formatRelativeTime(issue.resolvedAt, i18n.resolvedLanguage);
        // With a repair, whoever closed the problem may only have approved it.
        const finished = issue.workOrders.findLast((order) => order.completedBy != null && !order.sentBack);
        const name = (issue.workOrders.length === 0 ? issue.closedBy : finished?.completedBy)?.displayName;
        return name == null ? t("dashboard.mine.problem.repaired", { ago }) : t("dashboard.mine.problem.repairedBy", { name, ago });
      }
    }
  };
}
