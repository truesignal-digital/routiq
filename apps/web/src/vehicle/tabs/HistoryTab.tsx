import { useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { moneyReadScope, VEHICLE_HISTORY_KINDS, type ModuleCode, type Role, type VehicleHistoryKind, type VehicleStory } from "@routiq/contracts";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { HistoryFilters, type HistoryFilterValues } from "@/history/HistoryFilters.js";
import { HistoryLines, type OpenRecord } from "@/history/HistoryLines.js";
import { HistoryStories } from "@/history/HistoryStories.js";
import { offersHistoryKind } from "@/modules/manifest.js";
import { useVehicle, type VehicleGates } from "../context.js";
import { historyRecord } from "../historyRecord.js";
import { TabHeader } from "../parts.js";
import { useAssetStories, useStoryLines } from "../useVehicle.js";

const STORIES_PAGE = 20;

/** The kinds that follow a section of this page; the others follow their module's manifest. */
const KIND_GATE: Partial<Record<VehicleHistoryKind, keyof VehicleGates>> = {
  MONEY: "entries",
  DOCUMENTS: "documents",
};

/** The kinds this viewer can ask for: a hidden section's events are never offered. */
export function historyKinds(
  gates: VehicleGates,
  role: Role,
  enabledModules: readonly ModuleCode[],
): VehicleHistoryKind[] {
  return VEHICLE_HISTORY_KINDS.filter((kind) => {
    if (!offersHistoryKind(kind, role, enabledModules)) return false;
    const gate = KIND_GATE[kind];
    return gate === undefined || gates[gate];
  });
}

/** The roles that read only some of a vehicle's expenses (`docs/business-rules.md`). */
function seesSomeMoney(role: Role, enabledModules: readonly ModuleCode[]): boolean {
  const scope = moneyReadScope(role);
  return enabledModules.includes("FINANCE") && (scope === "OWN_ENTRIES" || scope === "WORK_ORDER_COSTS");
}

/** Opens a line's record in the side panel, for the records this viewer may read. */
export function useOpenRecord(): OpenRecord {
  const { gates, panel } = useVehicle();
  return (line) => {
    const record = line.subject === undefined ? null : historyRecord(line.subject, gates);
    return record === null ? null : () => panel.openRecord(record);
  };
}

/** Everything that happened to the vehicle, one block per story, newest first. */
export function HistoryTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as HistoryFilterValues;
  const { asset, gates, viewer } = useVehicle();
  const kinds = historyKinds(gates, viewer.role, viewer.enabledModules);
  const filters = {
    kind: kinds.find((kind) => kind === search.kind),
    person: search.person,
    from: search.from,
    to: search.to,
  };
  const filtered = Object.values(filters).some((value) => value !== undefined);
  const query = useAssetStories(asset.id, filters, STORIES_PAGE);
  const openRecord = useOpenRecord();
  const stories = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section className="space-y-4">
      <TabHeader title={t("vehicle.history.title")} />
      {(filtered || stories.length > 0) && (
        <HistoryFilters
          kinds={kinds.map((kind) => ({ value: kind, label: t(`vehicle.history.filters.${kind}`) }))}
          people={query.data?.pages[0]?.people ?? []}
          values={filters}
          onChange={(values) =>
            void navigate({
              to: ".",
              search: (previous) => ({ ...previous, ...values, kind: kinds.find((kind) => kind === values.kind) }),
              replace: true,
            })
          }
        />
      )}
      {query.isPending ? (
        <LoadingState label={t("vehicle.history.loading")} />
      ) : query.isError ? (
        <ErrorState
          message={t("vehicle.history.loadFailed")}
          retryLabel={t("vehicle.panel.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : stories.length === 0 ? (
        <EmptyState
          icon={<Clock className="size-6" aria-hidden />}
          message={t(filtered ? "history.noneMatch" : "vehicle.history.empty")}
        />
      ) : (
        <>
          <HistoryStories
            stories={stories}
            openRecord={openRecord}
            renderLines={(story) => <StoryLines story={story} openRecord={openRecord} />}
          />
          {seesSomeMoney(viewer.role, viewer.enabledModules) && (
            <p className="text-sm text-muted-foreground">{t("vehicle.history.someMoneyHidden")}</p>
          )}
          {query.hasNextPage && (
            <Button
              variant="outline"
              className="desktop:h-9"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {t(query.isFetchingNextPage ? "history.loadingMore" : "vehicle.history.loadMore")}
            </Button>
          )}
        </>
      )}
    </section>
  );
}

/** A story from its start, whatever the filters: they pick stories, not lines. */
function StoryLines({ story, openRecord }: { story: VehicleStory; openRecord: OpenRecord }) {
  const { t } = useTranslation();
  const { asset } = useVehicle();
  const query = useStoryLines(asset.id, story.id);

  if (query.isPending) return <LoadingState label={t("vehicle.history.loading")} rows={2} rowClassName="h-6 rounded-md" />;
  if (query.isError)
    return (
      <ErrorState
        message={t("vehicle.history.loadFailed")}
        retryLabel={t("vehicle.panel.retry")}
        onRetry={() => void query.refetch()}
      />
    );
  const lines = query.data.pages.flatMap((page) => page.items).reverse();
  return (
    <div className="flex flex-col gap-3">
      {query.hasNextPage && (
        <Button
          variant="outline"
          size="desktop-sm"
          className="self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t(query.isFetchingNextPage ? "history.loadingMore" : "history.earlierSteps")}
        </Button>
      )}
      <HistoryLines lines={lines} openRecord={openRecord} headings="days" />
    </div>
  );
}
