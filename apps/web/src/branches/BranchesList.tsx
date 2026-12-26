import { useMemo, useState } from "react";
import type { SortingState } from "@tanstack/react-table";
import { Building2, Pencil, PowerOff, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BranchListItem } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ActiveBadge } from "@/components/active-badge.js";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { everyPage } from "@/components/table-export.js";
import { Button } from "@/components/ui/button";
import { toSortParam } from "@/lib/sort-param.js";
import { BRANCH_ACTION_COMMANDS, branchActions, BranchActionDialog, type BranchActionKey } from "./BranchActionDialog.js";
import { BranchPanel } from "./BranchPanel.js";
import { EditBranchForm } from "./EditBranchForm.js";
import { useBranches } from "./useBranches.js";

const PRIMARY_COLUMN = { columnId: "name" } as const;
const DEFAULT_SORTING: SortingState = [{ id: "code", desc: false }];

const ACTION_ICONS: Record<BranchActionKey, typeof Pencil> = {
  edit: Pencil,
  deactivate: PowerOff,
  reactivate: RotateCcw,
};

/**
 * The company's branches, with their panel and forms and no page frame: a page
 * of its own or a section of another one draws it. The caller checks the role
 * (`canAdministerBranches`) and adds the Add branch button
 * (`CreateBranchDialog`); every branch command refreshes the list.
 */
export function BranchesList() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();

  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [sorting, setSorting] = useState<SortingState>(DEFAULT_SORTING);
  const [acting, setActing] = useState<{ branch: BranchListItem; action: BranchActionKey }>();

  const { search = "", active = "" } = filterValues;
  const sort = toSortParam(sorting);
  const branchesQuery = useBranches({
    ...(search === "" ? {} : { search }),
    ...(active === "" ? {} : { active: active === "ACTIVE" }),
    ...(sort === undefined ? {} : { sort }),
  });
  const branches = useMemo(
    () => branchesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [branchesQuery.data],
  );

  // Every branch keeps the company's time unless one says otherwise.
  const timezonesDiffer = branches.some((branch) => branch.timezone !== me?.timezone);

  const filters = useMemo<DataTableFilter[]>(
    () => [
      { columnId: "search", type: "search", placeholder: t("branches.searchPlaceholder") },
      {
        columnId: "active",
        type: "select",
        placeholder: t("branches.columns.status"),
        options: [
          { value: "ACTIVE", label: t("branches.status.active") },
          { value: "INACTIVE", label: t("branches.status.inactive") },
        ],
      },
    ],
    [t],
  );

  const columns = useMemo<DataTableColumn<BranchListItem>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("branches.columns.name"),
        meta: { phone: "title", label: t("branches.columns.name") },
        cell: ({ row }) => (
          <span className={row.original.active ? "" : "text-muted-foreground"}>{row.original.name}</span>
        ),
      },
      {
        accessorKey: "code",
        header: t("branches.columns.code"),
        enableSorting: true,
        meta: { phone: "meta", label: t("branches.columns.code") },
        cell: ({ row }) => <span className="tabular-nums whitespace-nowrap">{row.original.code}</span>,
      },
      ...(timezonesDiffer
        ? [
            {
              accessorKey: "timezone",
              header: t("branches.columns.timezone"),
              meta: { phone: "meta", label: t("branches.columns.timezone") },
              cell: ({ row }) => <span className="whitespace-nowrap">{row.original.timezone}</span>,
            } satisfies DataTableColumn<BranchListItem>,
          ]
        : []),
      {
        accessorKey: "active",
        header: t("branches.columns.status"),
        meta: {
          phone: "status",
          label: t("branches.columns.status"),
          exportValue: (branch) => t(branch.active ? "branches.status.active" : "branches.status.inactive"),
        },
        cell: ({ row }) => (
          <ActiveBadge
            active={row.original.active}
            label={t(row.original.active ? "branches.status.active" : "branches.status.inactive")}
          />
        ),
      },
    ],
    [t, timezonesDiffer],
  );

  return (
    <>
      {branchesQuery.isError ? (
        <ErrorState
          message={t("branches.loadFailed")}
          retryLabel={t("branches.retry")}
          onRetry={() => void branchesQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={branches}
          getRowId={(branch) => branch.id}
          filters={filters}
          filterValues={filterValues}
          onFilterChange={setFilterValues}
          sorting={sorting}
          defaultSorting={DEFAULT_SORTING}
          onSortingChange={setSorting}
          primaryColumn={PRIMARY_COLUMN}
          exportAs={{ fileName: t("branches.exportFile"), loadAll: () => everyPage(branchesQuery) }}
          rowViewer={{
            title: (branch) => branch.name,
            render: (branch) => <BranchPanel branch={branch} />,
            actions: (branch, panel) => {
              const [next] = branchActions(branch);
              if (next === undefined) return null;
              const Icon = ACTION_ICONS[next];
              return (
                <Button
                  type="button"
                  onClick={() => {
                    panel.close();
                    setActing({ branch, action: next });
                  }}
                >
                  <Icon aria-hidden />
                  {label(BRANCH_ACTION_COMMANDS[next])}
                </Button>
              );
            },
          }}
          rowActions={(branch) =>
            branchActions(branch).map(
              (action): DataTableRowAction<BranchListItem> => ({
                key: action,
                label: label(BRANCH_ACTION_COMMANDS[action]),
                icon: ACTION_ICONS[action],
                ...(action === "deactivate" ? { destructive: true } : {}),
                onSelect: (row) => setActing({ branch: row, action }),
              }),
            )
          }
          loadMore={{
            hasNextPage: branchesQuery.hasNextPage,
            isFetching: branchesQuery.isFetchingNextPage,
            onLoadMore: () => void branchesQuery.fetchNextPage(),
          }}
          emptyState={
            branchesQuery.isPending ? (
              <LoadingState label={t("branches.loading")} />
            ) : (
              <EmptyState
                icon={<Building2 className="size-7" aria-hidden />}
                message={t(search === "" && active === "" ? "branches.emptyHint" : "branches.noMatch")}
              />
            )
          }
        />
      )}

      {acting?.action === "edit" && <EditBranchForm branch={acting.branch} onDismiss={() => setActing(undefined)} />}
      {acting !== undefined && acting.action !== "edit" && (
        <BranchActionDialog branch={acting.branch} action={acting.action} onDismiss={() => setActing(undefined)} />
      )}
    </>
  );
}
