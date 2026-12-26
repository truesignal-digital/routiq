import { type ComponentProps, useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FileUp, KeyRound, Link2, Pencil, Unlink, UserPlus, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCommandLabel, type CommandLabelRef } from "@/commands/labels.js";
import { registerPersonPayload, type PersonListItem } from "@routiq/contracts";
import { ActiveBadge } from "@/components/active-badge.js";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableColumn,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { scopedByBranch, useMeContext } from "@/auth/me.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { canRegisterPersons } from "@/activities/permissions.js";
import { usePersons, type UsePersonsParams } from "@/activities/usePersons.js";
import { useAssetRegistrationReference } from "@/reference/asset-registration.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { AddMemberDialog } from "@/members/AddMemberDialog.js";
import { EditPersonForm } from "@/members/EditPersonForm.js";
import type { LoginPerson } from "@/members/login-person.js";
import { PeoplePage } from "@/members/PeoplePage.js";
import { canAdministerMembers, type MemberActor } from "@/members/permissions.js";
import {
  PersonLoginActionHost,
  personLoginActions,
  usePersonAccessLabel,
  type PersonLoginAction,
} from "@/members/PersonLogin.js";
import { PersonPanel } from "@/members/PersonPanel.js";
import { RegisterPersonForm } from "@/members/RegisterPersonForm.js";
import { usePeopleRefresh } from "@/members/usePeopleRefresh.js";

const PRIMARY_COLUMN = { columnId: "displayName" } as const;
const DEFAULT_SORTING = [{ id: "displayName", desc: false }];

const PERSON_ROLES = registerPersonPayload.shape.defaultRole.unwrap().options;

type PersonAction = "edit" | PersonLoginAction;

const ACTION_ICONS = { edit: Pencil, create: KeyRound, link: Link2, relink: KeyRound, unlink: Unlink } as const;
const ACTION_COMMANDS: Record<PersonAction, CommandLabelRef> = {
  edit: "update-person",
  create: { command: "add-member", intent: "person" },
  link: "link-person-login",
  relink: { command: "link-person-login", intent: "relink" },
  unlink: "unlink-person-login",
};

/** The people who do the work, with or without a login: the People page's Staff tab. */
export function PersonsScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const canManage = canRegisterPersons(me?.role, me?.enabledModules);
  // role-config: the member administrators link people to logins (#569); the
  // server narrows the Administrateur to the logins and branches it manages.
  const canLink = canAdministerMembers(me?.role);
  const actor: MemberActor | undefined =
    me === undefined ? undefined : { principalId: me.principalId, role: me.role, branchScope: me.branchScope };

  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [registering, setRegistering] = useState(false);
  const [acting, setActing] = useState<{ person: PersonListItem; action: Exclude<PersonAction, "create"> }>();
  const [signingUp, setSigningUp] = useState<LoginPerson>();
  const branches = useAssetRegistrationReference().data?.branches;
  const branchName = useCallback(
    (id: string) =>
      branches === undefined
        ? "…"
        : (branches.find((branch) => branch.id === id)?.name ?? t("users.form.closedBranch")),
    [branches, t],
  );
  const accessLabel = usePersonAccessLabel();
  const refreshPeople = usePeopleRefresh();

  const { search = "", active = "", defaultRole = "", login = "" } = filterValues;
  const filtered = [search, active, defaultRole, login].some((value) => value !== "");
  // `/v1/persons` does the matching; narrowing the loaded rows here would
  // describe the page instead of the payroll.
  const personsQuery = usePersons({
    ...(search === "" ? {} : { search }),
    ...(active === "" ? {} : { active: active === "ACTIVE" }),
    ...(defaultRole === "" ? {} : { defaultRole: defaultRole as NonNullable<UsePersonsParams["defaultRole"]> }),
    ...(login === "" ? {} : { hasLogin: login === "WITH" }),
  });
  const persons = personsQuery.data?.items ?? [];

  const noneYet = personsQuery.data !== undefined && persons.length === 0 && !filtered;
  const severalBranches = branches !== undefined && branches.length > 1;

  const filters = useMemo<DataTableFilter[]>(
    () => [
      { columnId: "search", type: "search", placeholder: t("persons.searchPlaceholder") },
      {
        columnId: "active",
        type: "select",
        placeholder: t("persons.columns.active"),
        options: [
          { value: "ACTIVE", label: t("persons.active") },
          { value: "INACTIVE", label: t("persons.inactive") },
        ],
      },
      {
        columnId: "defaultRole",
        type: "select",
        more: true,
        placeholder: t("persons.columns.defaultRole"),
        options: PERSON_ROLES.map((role) => ({ value: role, label: t(`persons.roles.${role}`) })),
      },
      ...(canLink
        ? [
            {
              columnId: "login",
              type: "select" as const,
              more: true,
              placeholder: t("persons.columns.login"),
              options: [
                { value: "WITH", label: t("persons.hasLogin") },
                { value: "WITHOUT", label: t("persons.noLogin") },
              ],
            },
          ]
        : []),
    ],
    [t, canLink],
  );

  function act(person: PersonListItem, action: PersonAction) {
    if (action === "create") setSigningUp(person);
    else setActing({ person, action });
  }

  const actionsFor = (person: PersonListItem): PersonAction[] => [
    ...(canManage ? (["edit"] as const) : []),
    ...(canLink ? personLoginActions(person) : []),
  ];

  const columns = useMemo<DataTableColumn<PersonListItem>[]>(
    () => [
      {
        accessorKey: "displayName",
        header: t("persons.columns.displayName"),
        enableSorting: true,
        meta: { phone: "title", label: t("persons.columns.displayName") },
        cell: ({ row }) => (
          <span className={row.original.active ? "" : "text-muted-foreground"}>{row.original.displayName}</span>
        ),
      },
      {
        accessorKey: "defaultRole",
        header: t("persons.columns.defaultRole"),
        meta: {
          phone: "meta",
          phoneOrder: 1,
          label: t("persons.columns.defaultRole"),
          exportValue: ({ defaultRole: role }) => (role === null ? null : t(`persons.roles.${role}`)),
        },
        cell: ({ row }) => {
          const role = row.original.defaultRole;
          return role === null ? <NotRecorded /> : t(`persons.roles.${role}`);
        },
      },
      ...(severalBranches
        ? [
            {
              id: "branch",
              header: t("persons.branchLabel"),
              meta: {
                phone: "hidden",
                label: t("persons.branchLabel"),
                exportValue: (person) => branchName(person.branchId),
              },
              cell: ({ row }) => branchName(row.original.branchId),
            } satisfies DataTableColumn<PersonListItem>,
          ]
        : []),
      ...(canLink
        ? [
            {
              id: "login",
              header: t("persons.columns.login"),
              meta: {
                phone: "meta",
                phoneOrder: 3,
                label: t("persons.columns.login"),
                exportValue: (person) => accessLabel(person),
              },
              cell: ({ row }) => (
                <span className={row.original.loginPrincipalId === null ? "text-muted-foreground" : ""}>
                  {accessLabel(row.original)}
                </span>
              ),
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
        meta: {
          phone: "status",
          label: t("persons.columns.active"),
          exportValue: (person) => t(person.active ? "persons.active" : "persons.inactive"),
        },
        cell: ({ row }) => (
          <ActiveBadge
            active={row.original.active}
            label={t(row.original.active ? "persons.active" : "persons.inactive")}
          />
        ),
      },
    ],
    [t, canLink, severalBranches, branchName, accessLabel],
  );

  return (
    <PeoplePage
      active="staff"
      action={
        canManage && !noneYet ? (
          <Button type="button" onClick={() => setRegistering(true)}>
            <UserPlus className="size-4" aria-hidden />
            {label("register-person")}
          </Button>
        ) : undefined
      }
    >
      <BranchScopeLine className="mb-4" count={personsQuery.isPending ? undefined : persons.length} />

      {personsQuery.isError ? (
        <ErrorState
          message={t("persons.loadFailed")}
          retryLabel={t("persons.retry")}
          onRetry={() => void personsQuery.refetch()}
        />
      ) : (
        <>
          {/* The read hands back the whole branch at once, so the table can
              count its pages honestly instead of stepping a cursor. */}
          <DataTable
            columns={columns}
            data={persons}
            {...(noneYet ? {} : { filters })}
            {...(canManage && {
              listActions: [
                {
                  key: "import",
                  label: t("imports.action"),
                  icon: FileUp,
                  onSelect: () => void navigate({ to: "/more/import", search: { kind: "PEOPLE" } }),
                },
              ],
            })}
            exportAs={{ fileName: t("persons.exportFile") }}
            filterValues={filterValues}
            onFilterChange={setFilterValues}
            defaultSorting={DEFAULT_SORTING}
            primaryColumn={PRIMARY_COLUMN}
            pagination={{ defaultPageSize: 20 }}
            getRowId={(person) => person.id}
            rowViewer={{
              title: (person) => person.displayName,
              render: (person) => (
                <PersonPanel person={person} branchName={branchName(person.branchId)} showAccess={canLink} />
              ),
              actions: (person, panel) => {
                const offered = actionsFor(person).filter((action) => action === "edit" || action === "create");
                if (offered.length === 0) return null;
                return offered.map((action, index) => {
                  const Icon = ACTION_ICONS[action];
                  return (
                    <Button
                      key={action}
                      type="button"
                      variant={index === 0 ? "default" : "outline"}
                      className="min-h-11"
                      onClick={() => {
                        panel.close();
                        act(person, action);
                      }}
                    >
                      <Icon aria-hidden />
                      {label(ACTION_COMMANDS[action])}
                    </Button>
                  );
                });
              },
            }}
            {...(canManage || canLink
              ? {
                  rowActions: (person: PersonListItem) =>
                    actionsFor(person).map(
                      (action): DataTableRowAction<PersonListItem> => ({
                        key: action,
                        label: label(ACTION_COMMANDS[action]),
                        icon: ACTION_ICONS[action],
                        ...(action === "unlink" ? { destructive: true } : {}),
                        onSelect: (row) => act(row, action),
                      }),
                    ),
                }
              : {})}
            emptyState={
              personsQuery.isPending ? (
                <LoadingState label={t("persons.loading")} />
              ) : filtered ? (
                <EmptyState icon={<Users className="size-7" aria-hidden />} message={t("persons.noMatch")} />
              ) : (
                <BranchScopedEmptyState
                  icon={<Users className="size-7" aria-hidden />}
                  message={t("persons.branchEmptyHint")}
                  firstRun={{
                    message: t("persons.emptyHint"),
                    ...(canManage
                      ? { action: { label: label("register-person"), onClick: () => setRegistering(true) } }
                      : {}),
                  }}
                />
              )
            }
          />
        </>
      )}

      {acting?.action === "edit" && (
        <EditPersonForm
          person={acting.person}
          branches={branches && scopedByBranch(me?.branchScope ?? "ALL", [...branches], (branch) => branch.id)}
          homeName={branchName(acting.person.branchId)}
          actor={actor}
          onDismiss={() => setActing(undefined)}
        />
      )}

      {acting !== undefined && acting.action !== "edit" && (
        <LoginActionForm
          person={acting.person}
          action={acting.action}
          actor={actor}
          onDone={() => void refreshPeople()}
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
          branches={branches ?? []}
          actor={actor}
          onAdded={() => void refreshPeople()}
          onOpenChange={() => setSigningUp(undefined)}
        />
      )}
    </PeoplePage>
  );
}

/** The login forms, with everyone read unfiltered: the list on screen may be narrowed. */
function LoginActionForm(props: Omit<ComponentProps<typeof PersonLoginActionHost>, "persons">) {
  return <PersonLoginActionHost {...props} persons={usePersons().data?.items} />;
}
