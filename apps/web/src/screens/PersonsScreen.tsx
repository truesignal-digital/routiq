import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FileUp, KeyRound, Link2, Unlink, UserPlus, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import type { PersonListItem } from "@routiq/contracts";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableColumn,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { StatusBadge } from "@/components/status-badge.js";
import { useMeContext } from "@/auth/me.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { canRegisterPersons } from "@/activities/permissions.js";
import { usePersons } from "@/activities/usePersons.js";
import { useAssetRegistrationReference } from "@/reference/asset-registration.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { AddMemberDialog } from "@/members/AddMemberDialog.js";
import type { LoginPerson } from "@/members/login-person.js";
import { canAdministerMembers, type MemberActor } from "@/members/permissions.js";
import {
  PersonLoginActionHost,
  PersonLoginCell,
  personLoginActions,
  type PersonLoginAction,
} from "@/members/PersonLogin.js";
import { RegisterPersonForm } from "@/members/RegisterPersonForm.js";

const PRIMARY_COLUMN = { columnId: "displayName" } as const;
const SEARCH_FILTER_ID = "search";

const LOGIN_ACTION_ICONS = { create: KeyRound, link: Link2, relink: KeyRound, unlink: Unlink } as const;
const LOGIN_ACTION_COMMANDS = {
  create: { command: "add-member", intent: "person" },
  link: "link-person-login",
  relink: { command: "link-person-login", intent: "relink" },
  unlink: "unlink-person-login",
} as const;

export function PersonsScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const canRegister = canRegisterPersons(me?.role, me?.enabledModules);
  // role-config: the member administrators link people to logins (#569); the
  // server narrows the Administrateur to the logins and branches it manages.
  const canLink = canAdministerMembers(me?.role);
  const actor: MemberActor | undefined =
    me === undefined ? undefined : { principalId: me.principalId, role: me.role, branchScope: me.branchScope };

  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [registering, setRegistering] = useState(false);
  const [acting, setActing] = useState<{ person: PersonListItem; action: Exclude<PersonLoginAction, "create"> }>();
  const [signingUp, setSigningUp] = useState<LoginPerson>();
  const reference = useAssetRegistrationReference();

  const search = filterValues[SEARCH_FILTER_ID] ?? "";
  // `/v1/persons` does the matching; narrowing the loaded rows here would
  // describe the page instead of the payroll.
  const personsQuery = usePersons(search === "" ? {} : { search });
  const persons = personsQuery.data?.items ?? [];

  const noneYet = personsQuery.data !== undefined && persons.length === 0 && search === "";

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        columnId: SEARCH_FILTER_ID,
        type: "search",
        placeholder: t("persons.searchPlaceholder"),
      },
    ],
    [t],
  );

  const columns = useMemo<DataTableColumn<PersonListItem>[]>(
    () => [
      {
        accessorKey: "displayName",
        header: t("persons.columns.displayName"),
        enableSorting: true,
        meta: { phone: "title", label: t("persons.columns.displayName") },
        cell: ({ row }) => row.original.displayName,
      },
      {
        accessorKey: "defaultRole",
        header: t("persons.columns.defaultRole"),
        meta: { phone: "meta", phoneOrder: 1, label: t("persons.columns.defaultRole") },
        cell: ({ row }) => {
          const role = row.original.defaultRole;
          return role === null ? <NotRecorded /> : t(`persons.roles.${role}`);
        },
      },
      ...(canLink
        ? [
            {
              id: "login",
              header: t("persons.columns.login"),
              // Last on a phone line: the username arrives later and would push what follows it.
              meta: { phone: "meta", phoneOrder: 3, label: t("persons.columns.login") },
              cell: ({ row }) => <PersonLoginCell principalId={row.original.loginPrincipalId} />,
            } satisfies DataTableColumn<PersonListItem>,
          ]
        : []),
      {
        accessorKey: "personCode",
        header: t("persons.columns.personCode"),
        enableSorting: true,
        meta: { phone: "meta", phoneOrder: 2, label: t("persons.columns.personCode") },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">
            {row.original.personCode ?? <NotRecorded />}
          </span>
        ),
      },
      {
        accessorKey: "active",
        header: t("persons.columns.active"),
        meta: { phone: "status", label: t("persons.columns.active") },
        cell: ({ row }) =>
          row.original.active ? null : <StatusBadge tone="neutral">{t("persons.inactive")}</StatusBadge>,
      },
    ],
    [t, canLink],
  );


  return (
    <PageContainer>
      <PageHeader
        title={t("persons.title")}
        actions={
          canRegister && !noneYet ? (
            <Button type="button" onClick={() => setRegistering(true)}>
              <UserPlus className="size-4" aria-hidden />
              {label("register-person")}
            </Button>
          ) : undefined
        }
      />

      <BranchScopeLine className="mt-4" count={personsQuery.isPending ? undefined : persons.length} />

      {personsQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("persons.loadFailed")}
          retryLabel={t("persons.retry")}
          onRetry={() => void personsQuery.refetch()}
        />
      ) : (
        <div className="mt-6">
          {/* The read hands back the whole branch at once, so the table can
              count its pages honestly instead of stepping a cursor. */}
          <DataTable
            columns={columns}
            data={persons}
            {...(noneYet ? {} : { filters })}
            {...(canRegister && {
              listActions: [
                {
                  key: "import",
                  label: t("imports.action"),
                  icon: FileUp,
                  onSelect: () => void navigate({ to: "/more/import", search: { kind: "PEOPLE" } }),
                },
              ],
            })}
            filterValues={filterValues}
            onFilterChange={setFilterValues}
            defaultSorting={[{ id: "displayName", desc: false }]}
            primaryColumn={PRIMARY_COLUMN}
            pagination={{ defaultPageSize: 20 }}
            getRowId={(person) => person.id}
            {...(canLink
              ? {
                  rowActions: (person: PersonListItem) =>
                    personLoginActions(person).map(
                      (action): DataTableRowAction<PersonListItem> => ({
                        key: action,
                        label: label(LOGIN_ACTION_COMMANDS[action]),
                        icon: LOGIN_ACTION_ICONS[action],
                        ...(action === "unlink" ? { destructive: true } : {}),
                        onSelect: (row) => (action === "create" ? setSigningUp(row) : setActing({ person: row, action })),
                      }),
                    ),
                }
              : {})}
            emptyState={
              personsQuery.isPending ? (
                <LoadingState label={t("persons.loading")} />
              ) : search !== "" ? (
                <EmptyState icon={<Users className="size-7" aria-hidden />} message={t("persons.noMatch")} />
              ) : (
                <BranchScopedEmptyState
                  icon={<Users className="size-7" aria-hidden />}
                  message={t("persons.branchEmptyHint")}
                  firstRun={{
                    message: t("persons.emptyHint"),
                    ...(canRegister
                      ? { action: { label: label("register-person"), onClick: () => setRegistering(true) } }
                      : {}),
                  }}
                />
              )
            }
          />
        </div>
      )}

      {canLink && acting !== undefined && (
        <PersonLoginActionHost
          person={acting.person}
          action={acting.action}
          persons={persons}
          actor={actor}
          onDone={() => void personsQuery.refetch()}
          onDismiss={() => setActing(undefined)}
        />
      )}

      {registering && (
        <RegisterPersonForm
          onDone={() => void personsQuery.refetch()}
          {...(canLink
            ? {
                onCreateLogin: (person: LoginPerson) => {
                  setRegistering(false);
                  setSigningUp(person);
                },
              }
            : {})}
          onDismiss={() => setRegistering(false)}
        />
      )}

      {canLink && signingUp !== undefined && (
        <AddMemberDialog
          open
          person={signingUp}
          branches={reference.data?.branches ?? []}
          actor={actor}
          onAdded={() => void personsQuery.refetch()}
          onOpenChange={() => setSigningUp(undefined)}
        />
      )}
    </PageContainer>
  );
}
