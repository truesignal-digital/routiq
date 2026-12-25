import { useContext, type ReactNode } from "react";
import { useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/page";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useCardRoom } from "@/dashboard/card-room.js";
import { CardGrip } from "@/dashboard/card-grip-context.js";
import { cn } from "@/lib/utils.js";
import { rangeFromParam, type OverviewRangeParam } from "@/overview/range-params.js";
import { useMoneyOverview } from "@/overview/useMoneyOverview.js";
import { dashboardMode, type DashboardMode } from "./money-view.js";

export interface MoneyPage {
  overview: FinanceOverviewResponse | undefined;
  mode: DashboardMode;
  range: OverviewRangeParam | undefined;
  /** Changes the period and keeps the page. */
  choose: (range: OverviewRangeParam | undefined) => void;
  /** This page on the whole of last month: where an empty month points. */
  lastMonth: { to: string; search: Record<string, string | undefined> };
  /** The read failed: said once for the page, in place of every figure. */
  failed: ReactNode;
}

/** The money read for the period in the address and the shell's branch: every money page starts here. */
export function useMoneyPage(): MoneyPage {
  const { t } = useTranslation();
  const search: { range?: OverviewRangeParam | undefined; dashboard?: string | undefined } = useSearch({ strict: false });
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const query = useMoneyOverview(rangeFromParam(search.range));
  return {
    overview: query.data,
    mode: dashboardMode(query.data),
    range: search.range,
    lastMonth: { to: pathname, search: { dashboard: search.dashboard, range: "last-month" } },
    choose: (range) =>
      void navigate({
        to: pathname,
        search: (previous: Record<string, unknown>) => ({ ...previous, range }),
      }),
    failed: query.isError ? (
      <ErrorState
        message={t("dashboard.loadFailed")}
        retryLabel={t("home.retry")}
        onRetry={() => void query.refetch()}
      />
    ) : null,
  };
}

/** A card with room to spare: its rows share the room, and a line alone stands in the middle of it. */
const SPREAD =
  "flex flex-1 flex-col justify-center [&>ul]:flex [&>ul]:flex-1 [&>ul]:flex-col [&>ul>li]:flex-1 [&>ul>li]:content-center";

/** One block of a money page: its name, at most one link, and what it says once read. */
export function MoneyCard({
  slot,
  title,
  detail,
  action,
  ready,
  children,
}: {
  slot: string;
  title?: ReactNode;
  /** What the figures are over. Empty until read: the line keeps its place. */
  detail?: string | undefined;
  action?: ReactNode;
  ready: boolean;
  children: ReactNode;
}) {
  const grip = useContext(CardGrip);
  const room = useCardRoom(ready);
  const linked = action !== undefined && action !== null;
  return (
    <Card ref={room.card} data-slot={slot} style={{ minHeight: room.minHeight }}>
      {title !== undefined && (
        // The height the link needs, so the card doesn't move when its data brings one.
        // The link and the grip each have a column: one arriving doesn't move the other.
        <CardHeader className={cn("min-h-6", grip !== null && "has-data-[slot=card-action]:grid-cols-[1fr_auto_auto]")}>
          <CardTitle>
            <h2>{title}</h2>
          </CardTitle>
          {detail !== undefined && <CardDescription className="min-h-5">{detail}</CardDescription>}
          {linked && <CardAction className="flex">{action}</CardAction>}
          {grip !== null && <CardAction className="col-start-3 flex">{grip}</CardAction>}
        </CardHeader>
      )}
      {ready ? (
        <CardContent ref={room.content} className={cn(room.spare && SPREAD)}>
          {children}
        </CardContent>
      ) : (
        <CardContent className="flex flex-1 flex-col">
          <Skeleton className={cn("w-full flex-1", room.minHeight === undefined && "min-h-40")} />
        </CardContent>
      )}
    </Card>
  );
}

export const CARD_LINK =
  "-my-3 inline-flex min-h-11 items-center text-sm font-medium whitespace-nowrap underline-offset-4 hover:underline";
