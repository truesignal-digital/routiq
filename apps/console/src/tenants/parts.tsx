import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ErrorBanner } from "@/components/error-banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { errorText } from "../auth/error-text";

export function Section({
  title,
  lead,
  className,
  children,
}: {
  title: string;
  lead?: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={className}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id={id}>{title}</h2>
          </CardTitle>
          {lead !== undefined && <CardDescription>{lead}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

export function ReadFailed({
  error,
  onRetry,
  retrying,
  className,
}: {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn("grid justify-items-start gap-3", className)}>
      <ErrorBanner message={errorText(t, error)} />
      <Button type="button" variant="outline" disabled={retrying} onClick={onRetry}>
        {retrying ? t("common.loading") : t("common.retry")}
      </Button>
    </div>
  );
}

export function Loading({ rows }: { rows: number }) {
  const { t } = useTranslation();
  return (
    <div role="status">
      <span className="sr-only">{t("common.loading")}</span>
      <div aria-hidden className="grid gap-3">
        {Array.from({ length: rows }, (_, row) => (
          <Skeleton key={row} className="h-12" />
        ))}
      </div>
    </div>
  );
}

interface Pages {
  hasNextPage: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isRefetchError: boolean;
  error: unknown;
  fetchNextPage: () => unknown;
  refetch: () => unknown;
}

/** Under a list already on screen: its next page, or why the last read failed. */
export function MoreOf({ list, label }: { list: Pages; label: string }) {
  const { t } = useTranslation();
  if (list.isFetchNextPageError || list.isRefetchError) {
    const again = list.isFetchNextPageError ? list.fetchNextPage : list.refetch;
    return <ReadFailed className="mt-4" error={list.error} onRetry={() => void again()} retrying={list.isFetching} />;
  }
  if (!list.hasNextPage) return null;
  return (
    <Button
      type="button"
      variant="outline"
      className="mt-4"
      disabled={list.isFetching}
      onClick={() => void list.fetchNextPage()}
    >
      {list.isFetchingNextPage ? t("common.loading") : label}
    </Button>
  );
}
