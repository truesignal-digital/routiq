import { lazy, Suspense, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { LayoutDashboard } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MyDashboard } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useInvalidateMyDashboards, useMyDashboards } from "@/dashboard/useMyDashboards.js";
import { DASHBOARD_WIDGETS, storedRows, widgetVisible } from "@/dashboard/widgets.js";

const DashboardEditor = lazy(() =>
  import("@/dashboard/DashboardEditor.js").then((module) => ({ default: module.DashboardEditor })),
);

/** The dashboards the reader arranged: open one, change one, or make one. */
export function MyDashboardsScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const navigate = useNavigate();
  const query = useMyDashboards();
  const invalidate = useInvalidateMyDashboards();
  const [editing, setEditing] = useState<MyDashboard | "new">();
  const dashboards = query.data?.dashboards ?? [];

  if (editing !== undefined) {
    const mine = editing === "new" ? undefined : editing;
    return (
      <PageContainer>
        <PageHeader title={mine?.name ?? t("dashboard.editor.new")} />
        <div className="mt-4">
          <Suspense fallback={<Skeleton className="h-64 w-full" />}>
            <DashboardEditor
              mine={mine}
              rows={storedRows(mine?.rows ?? [])}
              name={mine?.name ?? t("dashboard.editor.newName")}
              available={DASHBOARD_WIDGETS.filter((widget) => widgetVisible(widget, me?.role, me?.enabledModules))}
              onSaved={(id) => void invalidate().then(() => navigate({ to: "/", search: { dashboard: id } }))}
              onRemoved={() => void invalidate().then(() => setEditing(undefined))}
              onCancel={() => setEditing(undefined)}
            />
          </Suspense>
        </div>
      </PageContainer>
    );
  }

  const create = { label: t("dashboard.editor.new"), onClick: () => setEditing("new") };
  return (
    <PageContainer>
      <PageHeader title={t("dashboard.saved.title")} actions={dashboards.length > 0 ? <Button onClick={create.onClick}>{create.label}</Button> : undefined} />
      <div className="mt-4">
        {query.isError ? (
          <ErrorState
            message={t("dashboard.loadFailed")}
            retryLabel={t("home.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : query.data === undefined ? (
          <LoadingState label={t("home.loading")} />
        ) : dashboards.length === 0 ? (
          <EmptyState icon={<LayoutDashboard className="size-7" aria-hidden />} message={t("dashboard.saved.empty")} action={create} />
        ) : (
          <ul data-slot="my-dashboards" className="divide-y rounded-xl border bg-card px-4">
            {dashboards.map((dashboard) => (
              <li key={dashboard.id} className="flex min-h-14 items-center justify-between gap-4 py-1">
                <Link
                  to="/"
                  search={{ dashboard: dashboard.id }}
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center font-medium underline-offset-4 hover:underline"
                >
                  {dashboard.name}
                </Link>
                <Button variant="outline" onClick={() => setEditing(dashboard)}>
                  {t("dashboard.editor.edit")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PageContainer>
  );
}
