import type { HistoryEntityType } from "@routiq/contracts";
import { History } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingState } from "@/components/page";
import { ContextBox } from "@/components/record-page.js";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { HistoryFilters, type HistoryFilterValues } from "@/history/HistoryFilters.js";
import { HistoryLines } from "@/history/HistoryLines.js";
import { useHistory } from "@/history/useHistory.js";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils.js";

export interface RecordHistorySheetProps {
  entityType: HistoryEntityType;
  entityId: string;
  className?: string;
  /** Given by a host that opens the sheet itself, from a row's menu: no button of its own. */
  onClose?: () => void;
}

/** Records whose history is told with what is linked to them. */
const TOLD_WITH_LINKED: readonly HistoryEntityType[] = ["work_order", "operational_issue", "activity"];

/** Below this many lines a history is read whole, and filters would only be in the way. */
const LONG = 10;

/**
 * Who did what to this record. One component for every record: a bottom sheet
 * on a phone, a side drawer on a desktop, and nothing asked of the server
 * until it is opened.
 */
export function RecordHistorySheet({ entityType, entityId, className, onClose }: RecordHistorySheetProps) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const isMobile = useIsMobile();
  const open = onClose !== undefined || opened;

  return (
    <Sheet open={open} onOpenChange={(next: boolean) => (onClose !== undefined && !next ? onClose() : setOpened(next))}>
      {onClose === undefined && (
        <SheetTrigger render={<Button variant="outline" className={className} />}>
          <History className="size-4" aria-hidden />
          {t("history.action")}
        </SheetTrigger>
      )}
      <SheetContent side={isMobile ? "bottom" : "right"} className={cn("gap-0", isMobile && "max-h-[85vh]")}>
        <SheetHeader>
          <SheetTitle>{t("history.title")}</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-6">
          {open && <HistoryFeed entityType={entityType} entityId={entityId} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * A record page's History tab (#662): the same history as the sheet, in the
 * page. History is the last tab, never a button inside a card or the header.
 */
export function RecordHistory({ entityType, entityId }: { entityType: HistoryEntityType; entityId: string }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("history.title")} className="flex flex-col gap-4">
      <HistoryFeed entityType={entityType} entityId={entityId} />
    </section>
  );
}

/** The three latest lines for a record's context column, with a link to the History tab. */
export function LatestHistory({
  entityType,
  entityId,
  onShowAll,
}: {
  entityType: HistoryEntityType;
  entityId: string;
  onShowAll: () => void;
}) {
  const { t } = useTranslation();
  const query = useHistory(entityType, entityId, { story: TOLD_WITH_LINKED.includes(entityType), limit: 3 });
  const items = query.data?.pages[0]?.items ?? [];

  return (
    <ContextBox
      title={t("history.latest")}
      action={
        <button
          type="button"
          onClick={onShowAll}
          className="relative text-sm font-medium text-primary underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline"
        >
          {t("history.allHistory")}
        </button>
      }
    >
      {query.isPending ? (
        <LoadingState label={t("history.loading")} rows={2} rowClassName="h-6 rounded-md" />
      ) : query.isError ? (
        <p className="text-muted-foreground">{t("history.loadFailed")}</p>
      ) : items.length === 0 ? (
        <p className="text-muted-foreground">{t("history.empty")}</p>
      ) : (
        <HistoryLines lines={items} own={entityId} headings="never" />
      )}
    </ContextBox>
  );
}

function HistoryFeed({ entityType, entityId }: { entityType: HistoryEntityType; entityId: string }) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<HistoryFilterValues>({});
  const query = useHistory(entityType, entityId, { ...filters, story: TOLD_WITH_LINKED.includes(entityType) });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = Object.values(filters).some((value) => value !== undefined);
  const long = filtered || items.length > LONG || query.hasNextPage;

  return (
    <>
      {long && (
        <HistoryFilters people={query.data?.pages[0]?.people ?? []} values={filters} onChange={setFilters} />
      )}
      {query.isPending ? (
        <LoadingState label={t("history.loading")} rows={3} />
      ) : query.isError ? (
        <ErrorState
          message={t("history.loadFailed")}
          retryLabel={t("history.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t(filtered ? "history.noneMatch" : "history.empty")}</p>
      ) : (
        <HistoryLines lines={items} own={entityId} />
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t(query.isFetchingNextPage ? "history.loadingMore" : "history.loadMore")}
        </Button>
      )}
    </>
  );
}
