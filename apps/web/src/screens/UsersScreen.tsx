import { useMemo, useState } from "react";
import type { SortingState } from "@tanstack/react-table";
import { History, UserPlus, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import { memberStatuses, ROLES, type MemberListItem, type MemberStatus, type Role } from "@routiq/contracts";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableRowAction,
  type DataTableColumn,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { RecordHistorySheet } from "@/components/record-history-sheet.js";
import { PermissionDenied } from "@/components/permission-denied.js";
import { everyPage } from "@/components/table-export.js";
import { MemberStatusBadge } from "@/members/MemberStatusBadge.js";
import { useMeContext } from "@/auth/me.js";
import { useAssetRegistrationReference } from "@/reference/asset-registration.js";
import { toSortParam } from "@/lib/sort-param.js";
import { AddMemberDialog } from "@/members/AddMemberDialog.js";
import { useBranchScopeLabel } from "@/members/BranchScopeField.js";
import { CompanySignInLink } from "@/members/CompanySignInLink.js";
import { EditMemberForm } from "@/members/EditMemberForm.js";
import {
  MEMBER_ACTION_COMMANDS,
  memberActions,
  MemberActionDialog,
  type MemberActionKey,
} from "@/members/MemberActionDialog.js";
import { MEMBER_ACTION_ICONS, MemberPanel, MemberPanelActions } from "@/members/MemberPanel.js";
import { PeoplePage } from "@/members/PeoplePage.js";
import { visiblePeopleTabs } from "@/members/peopleTabs.js";
import { canAdministerMembers, type MemberActor } from "@/members/permissions.js";
import { useMembers } from "@/members/useMembers.js";
import { NotRecorded } from "@/components/not-recorded.js";

const PRIMARY_COLUMN = { columnId: "displayName" } as const;
const DEFAULT_SORTING: SortingState = [{ id: "displayName", desc: false }];

/**
 * Who can open the app, and as what: the People page's App access tab. The
 * workspace's member list is the one place day-2 administration happens.
 *
 * Direction and Administrateur, matching `/v1/members`. The row menu offers
 * only the members this actor may manage (`memberActions`).
 */
export function UsersScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const canAdminister = canAdministerMembers(me?.role);
  const actor: MemberActor | undefined =
    me === undefined
      ? undefined
      : { principalId: me.principalId, role: me.role, branchScope: me.branchScope };

  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [sorting, setSorting] = useState<SortingState>(DEFAULT_SORTING);
  const [adding, setAdding] = useState(false);
  const [historyOf, setHistoryOf] = useState<string>();
  const [acting, setActing] = useState<{
    member: MemberListItem;
    action: MemberActionKey;
  }>();

  const { search = "", status = "", role = "", branchScope: branchId = "" } = filterValues;
  const filtered = [search, status, role, branchId].some((value) => value !== "");
  const sort = toSortParam(sorting);
  // Other roles are refused (#600), so the read waits for the role.
  const membersQuery = useMembers(
    {
      // Every status is a filter of its own, so the unfiltered list holds everyone.
      ...(status === "" ? { includeDeactivated: true } : { status: status as MemberStatus }),
      ...(role === "" ? {} : { role: role as Role }),
      ...(branchId === "" ? {} : { branchId }),
      ...(search === "" ? {} : { search }),
      ...(sort === undefined ? {} : { sort }),
    },
    { enabled: canAdminister },
  );
  const members = useMemo(
    () => membersQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [membersQuery.data],
  );

  // The branch list the workspace already publishes for pickers; a membership's
  // scope is stored as ids, so the column has nothing to print without it.
  const branches = useAssetRegistrationReference().data?.branches;
  const scopeLabel = useBranchScopeLabel(branches);

  const filters = useMemo<DataTableFilter[]>(
    () => [
      { columnId: "search", type: "search", placeholder: t("users.searchPlaceholder") },
      ...(branches !== undefined && branches.length > 1
        ? [
            {
              columnId: "branchScope",
              type: "select" as const,
              placeholder: t("users.filters.branch"),
              options: branches.map(({ id, name }) => ({ value: id, label: name })),
            },
          ]
        : []),
      {
        columnId: "status",
        type: "select",
        placeholder: t("users.columns.status"),
        options: memberStatuses.map((value) => ({ value, label: t(`users.status.${value}`) })),
      },
      {
        columnId: "role",
        type: "select",
        more: true,
        placeholder: t("users.columns.role"),
        options: ROLES.map((value) => ({ value, label: t(`users.roles.${value}`) })),
      },
    ],
    [t, branches],
  );

  const columns = useMemo<DataTableColumn<MemberListItem>[]>(
    () => [
      {
        accessorKey: "displayName",
        header: t("users.columns.displayName"),
        enableSorting: true,
        meta: { phone: "title", label: t("users.columns.displayName") },
        cell: ({ row }) => (
          <span className={row.original.status === "DEACTIVATED" ? "text-muted-foreground" : ""}>
            {row.original.displayName}
          </span>
        ),
      },
      {
        accessorKey: "role",
        header: t("users.columns.role"),
        meta: {
          phone: "meta",
          label: t("users.columns.role"),
          exportValue: (member) => t(`users.roles.${member.role}`),
        },
        cell: ({ row }) => t(`users.roles.${row.original.role}`),
      },
      {
        id: "branchScope",
        header: t("users.columns.branchScope"),
        meta: {
          phone: "meta",
          label: t("users.columns.branchScope"),
          exportValue: (member) => scopeLabel(member.branchScope),
        },
        cell: ({ row }) => scopeLabel(row.original.branchScope),
      },
      {
        accessorKey: "username",
        header: t("users.columns.username"),
        meta: { phone: "hidden", label: t("users.columns.username") },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">{row.original.username ?? <NotRecorded />}</span>
        ),
      },
      {
        accessorKey: "status",
        header: t("users.columns.status"),
        meta: {
          phone: "status",
          label: t("users.columns.status"),
          exportValue: (member) => t(`users.status.${member.status}`),
        },
        cell: ({ row }) => <MemberStatusBadge status={row.original.status} />,
      },
    ],
    [t, scopeLabel],
  );

  // A non-admin is never routed here by the shell; reaching the URL directly
  // still gets the reason rather than an empty table or a raw 403.
  if (me !== undefined && !canAdminister) {
    return (
      <PermissionDenied
        title={t("persons.title")}
        icon={<Users className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }

  return (
    <PeoplePage
      active="access"
      action={
        <Button type="button" onClick={() => setAdding(true)}>
          <UserPlus className="size-4" aria-hidden />
          {label("add-member")}
        </Button>
      }
    >
      {membersQuery.isError ? (
        <ErrorState
          message={t("users.loadFailed")}
          retryLabel={t("users.retry")}
          onRetry={() => void membersQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={members}
          getRowId={(member) => member.principalId}
          filters={filters}
          filterValues={filterValues}
          onFilterChange={setFilterValues}
          sorting={sorting}
          defaultSorting={DEFAULT_SORTING}
          onSortingChange={setSorting}
          primaryColumn={PRIMARY_COLUMN}
          exportAs={{ fileName: t("users.exportFile"), loadAll: () => everyPage(membersQuery) }}
          rowViewer={{
            title: (member) => member.displayName,
            render: (member) => <MemberPanel member={member} branches={branches} actor={actor} />,
            actions: (member, panel) =>
              memberActions(member, actor).length === 0 ? null : (
                <MemberPanelActions
                  member={member}
                  actor={actor}
                  onAction={(action) => {
                    panel.close();
                    setActing({ member, action });
                  }}
                />
              ),
          }}
          rowActions={(member) => [
            ...memberActions(member, actor).map(
              (action): DataTableRowAction<MemberListItem> => ({
                key: action,
                label: label(MEMBER_ACTION_COMMANDS[action]),
                icon: MEMBER_ACTION_ICONS[action],
                ...(action === "deactivate" ? { destructive: true } : {}),
                onSelect: (row) => setActing({ member: row, action }),
              }),
            ),
            {
              key: "history",
              label: t("history.action"),
              icon: History,
              onSelect: (row) => setHistoryOf(row.principalId),
            },
          ]}
          loadMore={{
            hasNextPage: membersQuery.hasNextPage,
            isFetching: membersQuery.isFetchingNextPage,
            onLoadMore: () => void membersQuery.fetchNextPage(),
          }}
          emptyState={
            membersQuery.isPending ? (
              <LoadingState label={t("users.loading")} />
            ) : (
              <EmptyState
                icon={<Users className="size-7" aria-hidden />}
                message={t(filtered ? "users.noMatch" : "users.emptyHint")}
              />
            )
          }
        />
      )}

      <CompanySignInLink />

      {historyOf !== undefined && (
        <RecordHistorySheet entityType="membership" entityId={historyOf} onClose={() => setHistoryOf(undefined)} />
      )}

      <AddMemberDialog
        open={adding}
        onOpenChange={setAdding}
        branches={branches ?? []}
        actor={actor}
        onAdded={() => void membersQuery.refetch()}
      />

      {acting?.action === "edit" && (
        <EditMemberForm
          member={acting.member}
          person={visiblePeopleTabs(me?.role, me?.enabledModules).includes("staff") ? acting.member.person : undefined}
          branches={branches}
          actor={actor}
          onDismiss={() => setActing(undefined)}
        />
      )}
      {acting !== undefined && acting.action !== "edit" && (
        <MemberActionDialog member={acting.member} action={acting.action} onDismiss={() => setActing(undefined)} />
      )}
    </PeoplePage>
  );
}
