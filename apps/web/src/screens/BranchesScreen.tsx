import { useMemo, useState } from "react";
import type { SortingState } from "@tanstack/react-table";
import { Building2, Pencil, PowerOff, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import type { BranchListItem } from "@routiq/contracts";
import {
  DataTable,
  type DataTableRowAction,
  type DataTableColumn,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { PermissionDenied } from "@/components/permission-denied.js";
import { StatusBadge } from "@/components/status-badge.js";
import { useMeContext } from "@/auth/me.js";
import { toSortParam } from "@/lib/sort-param.js";
import {
  BRANCH_ACTION_COMMANDS,
  branchActions,
  BranchActionDialog,
  type BranchActionKey,
} from "@/branches/BranchActionDialog.js";
import { canAdministerBranches } from "@/branches/permissions.js";
import { useBranches } from "@/branches/useBranches.js";

const PRIMARY_COLUMN = { columnId: "name" } as const;
const DEFAULT_SORTING: SortingState = [{ id: "code", desc: false }];

const ACTION_ICONS: Record<BranchActionKey, typeof Pencil> = {
  rename: Pencil,
  deactivate: PowerOff,
  reactivate: RotateCcw,
};

/**
 * Where the workspace's branches are opened, renamed and retired. Until this
 * screen existed a second branch meant re-running provisioning by hand, and
 * `branches.active` was a column nothing ever wrote.
 *
 * DIRECTOR-only, matching `/v1/branches` and the three commands behind it. A tab
 * of Company settings, which draws the title and the "Add a branch" button.
 */
export function BranchesScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const canAdminister = canAdministerBranches(me?.role);

  const [sorting, setSorting] = useState<SortingState>(DEFAULT_SORTING);
  const [acting, setActing] = useState<{
    branch: BranchListItem;
    action: BranchActionKey;
  }>();

  const sort = toSortParam(sorting);
  const branchesQuery = useBranches(sort === undefined ? {} : { sort });
  const branches = useMemo(
    () => branchesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [branchesQuery.data],
  );

  // Every branch keeps the company's time unless one says otherwise.
  const timezonesDiffer = branches.some((branch) => branch.timezone !== me?.timezone);

  const columns = useMemo<DataTableColumn<BranchListItem>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("branches.columns.name"),
        meta: { phone: "title", label: t("branches.columns.name") },
        cell: ({ row }) => (
          <span className={row.original.active ? "" : "text-muted-foreground"}>
            {row.original.name}
          </span>
        ),
      },
      {
        accessorKey: "code",
        header: t("branches.columns.code"),
        enableSorting: true,
        meta: { phone: "meta", label: t("branches.columns.code") },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">{row.original.code}</span>
        ),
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
        meta: { phone: "status", label: t("branches.columns.status") },
        cell: ({ row }) =>
          row.original.active ? null : <StatusBadge tone="neutral">{t("branches.status.inactive")}</StatusBadge>,
      },
    ],
    [t, timezonesDiffer],
  );

  // A non-admin is never routed here by the shell; reaching the URL directly
  // still gets the reason rather than an empty table or a raw 403.
  if (me !== undefined && !canAdminister) {
    return (
      <PermissionDenied
        title={t("branches.title")}
        icon={<Building2 className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }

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
          sorting={sorting}
          defaultSorting={DEFAULT_SORTING}
          onSortingChange={setSorting}
          primaryColumn={PRIMARY_COLUMN}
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
                message={t("branches.emptyHint")}
              />
            )
          }
        />
      )}

      {acting !== undefined && (
        <BranchActionDialog
          branch={acting.branch}
          action={acting.action}
          onDismiss={() => setActing(undefined)}
        />
      )}
    </>
  );
}
