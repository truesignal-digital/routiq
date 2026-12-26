import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CirclePause, CirclePlay, FileUp, Pencil, Plus, Store } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LIST_LIMIT_DEFAULT, SUPPLIER_KINDS, type SupplierListItem, type UpdateSupplierPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { NotRecorded } from "@/components/not-recorded.js";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { notifyCommandError, notifyCommandSuccess } from "@/lib/notify.js";
import { canManageCompanySettings } from "@/settings/permissions.js";
import { canEditSuppliers, canRegisterSuppliers } from "@/suppliers/permissions.js";
import { EditSupplierForm, RegisterSupplierForm } from "@/suppliers/SupplierForms.js";
import { useSuppliers, type UseSuppliersParams } from "@/suppliers/useSuppliers.js";

const PRIMARY_COLUMN = { columnId: "displayName" } as const;

/** The list's params from its toolbar: the loader sends the same for the first view. */
export function supplierListParams(values: DataTableFilterValues): UseSuppliersParams {
  const q = values["search"]?.trim() ?? "";
  const kind = SUPPLIER_KINDS.find((option) => option === values["kind"]);
  return {
    ...(q === "" ? {} : { q }),
    ...(kind === undefined ? {} : { kind }),
    ...(values["inactive"] === "true" ? { includeInactive: "true" as const } : {}),
  };
}

/**
 * Suppliers (ADR-0016): the garages, fuel stations and parts sellers the
 * company pays, one list for every branch. A Settings list: the header's
 * button adds one, a row's menu edits, deactivates or reactivates it.
 */
export function SuppliersScreen({ client = commandClient }: { client?: CommandClient } = {}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  // role-config: every role may add a supplier; Direction, Administrateur and Finance edit them.
  const canRegister = canRegisterSuppliers(me?.role);
  const canEdit = canEditSuppliers(me?.role);
  const canImport = me !== undefined && canManageCompanySettings(me.role);

  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [registering, setRegistering] = useState(false);
  const [editing, setEditing] = useState<SupplierListItem>();
  const suppliersQuery = useSuppliers(supplierListParams(filterValues));
  const suppliers = suppliersQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const unfiltered = Object.values(filterValues).every((value) => value === "");
  const nothingShown = suppliersQuery.isSuccess && suppliers.length === 0 && unfiltered;
  // An empty list may still hide inactive suppliers; only a company with none at all loses the toolbar.
  const inactiveQuery = useSuppliers({ includeInactive: "true" }, nothingShown);
  const noneYet = nothingShown && inactiveQuery.data?.pages.every((page) => page.items.length === 0) === true;
  const loading = suppliersQuery.isPending || (nothingShown && inactiveQuery.isPending);
  // The toolbar waits for the first answer: shown and then taken away, it would pull the page up.
  const showToolbar = !noneYet && !(loading && unfiltered);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "suppliers"] });

  async function setActive(supplier: SupplierListItem, active: boolean) {
    const intent = createCommandIntent<UpdateSupplierPayload>(client, "update-supplier", 1);
    const result = await intent.submit({ supplierId: supplier.id, active }, { expectedVersion: supplier.rowVersion });
    if (!result.ok) {
      notifyCommandError("suppliers", result.code);
      return;
    }
    notifyCommandSuccess("suppliers", active ? "reactivated" : "deactivated", result.outcome.warnings, {
      values: { name: supplier.displayName },
    });
    refresh();
  }

  const filters = useMemo<DataTableFilter[]>(
    () => [
      { columnId: "search", type: "search", placeholder: t("suppliers.searchPlaceholder") },
      {
        columnId: "kind",
        type: "select",
        placeholder: t("suppliers.fields.kind"),
        options: SUPPLIER_KINDS.map((kind) => ({ value: kind, label: t(`suppliers.kinds.${kind}`) })),
      },
      {
        columnId: "inactive",
        type: "custom",
        render: (
          <label className="flex min-h-11 w-fit items-center gap-2 text-sm desktop:min-h-8">
            <Checkbox
              checked={filterValues["inactive"] === "true"}
              onCheckedChange={(checked) => setFilterValues({ ...filterValues, inactive: checked ? "true" : "" })}
            />
            {t("suppliers.showInactive")}
          </label>
        ),
      },
    ],
    [t, filterValues],
  );

  const columns = useMemo<DataTableColumn<SupplierListItem>[]>(
    () => [
      {
        accessorKey: "displayName",
        header: t("suppliers.fields.displayName"),
        meta: { phone: "title", label: t("suppliers.fields.displayName") },
        cell: ({ row }) => row.original.displayName,
      },
      {
        accessorKey: "kind",
        header: t("suppliers.fields.kind"),
        meta: { phone: "meta", label: t("suppliers.fields.kind") },
        cell: ({ row }) => t(`suppliers.kinds.${row.original.kind}`),
      },
      {
        accessorKey: "phone",
        header: t("suppliers.fields.phone"),
        meta: { phone: "meta", label: t("suppliers.fields.phone") },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">{row.original.phone ?? <NotRecorded />}</span>
        ),
      },
      {
        accessorKey: "active",
        header: t("suppliers.fields.active"),
        meta: { phone: "status", label: t("suppliers.fields.active") },
        cell: ({ row }) =>
          row.original.active ? null : <StatusBadge tone="neutral">{t("suppliers.inactive")}</StatusBadge>,
      },
    ],
    [t],
  );

  const rowActions = (supplier: SupplierListItem): DataTableRowAction<SupplierListItem>[] => [
    { key: "edit", label: label("update-supplier"), icon: Pencil, onSelect: (row) => setEditing(row) },
    supplier.active
      ? {
          key: "deactivate",
          label: t("suppliers.actions.deactivate"),
          icon: CirclePause,
          destructive: true,
          onSelect: (row) => void setActive(row, false),
        }
      : {
          key: "reactivate",
          label: t("suppliers.actions.reactivate"),
          icon: CirclePlay,
          onSelect: (row) => void setActive(row, true),
        },
  ];

  return (
    <PageContainer>
      <PageHeader
        title={t("suppliers.title")}
        actions={
          canRegister ? (
            <Button type="button" onClick={() => setRegistering(true)}>
              <Plus className="size-4" aria-hidden />
              {label("register-supplier")}
            </Button>
          ) : undefined
        }
      />

      {suppliersQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("suppliers.loadFailed")}
          retryLabel={t("suppliers.retry")}
          onRetry={() => void suppliersQuery.refetch()}
        />
      ) : (
        <div className="mt-6">
          <DataTable
            columns={columns}
            data={suppliers}
            {...(showToolbar ? { filters } : {})}
            {...(canImport && {
              listActions: [
                {
                  key: "import",
                  label: t("imports.action"),
                  icon: FileUp,
                  onSelect: () => void navigate({ to: "/more/import", search: { kind: "SUPPLIERS" } }),
                },
              ],
            })}
            filterValues={filterValues}
            onFilterChange={setFilterValues}
            primaryColumn={PRIMARY_COLUMN}
            getRowId={(supplier) => supplier.id}
            {...(canEdit ? { rowActions } : {})}
            loadMore={{
              hasNextPage: suppliersQuery.hasNextPage,
              isFetching: suppliersQuery.isFetchingNextPage,
              onLoadMore: () => void suppliersQuery.fetchNextPage(),
              pageSize: LIST_LIMIT_DEFAULT,
            }}
            emptyState={
              loading ? (
                <LoadingState label={t("suppliers.loading")} />
              ) : (
                <EmptyState
                  icon={<Store className="size-7" aria-hidden />}
                  message={t(noneYet ? "suppliers.empty" : "suppliers.noMatch")}
                />
              )
            }
          />
        </div>
      )}

      {registering && (
        <RegisterSupplierForm client={client} onDone={refresh} onDismiss={() => setRegistering(false)} />
      )}
      {editing !== undefined && (
        <EditSupplierForm
          key={editing.id}
          supplier={editing}
          client={client}
          onDone={refresh}
          onDismiss={() => setEditing(undefined)}
        />
      )}
    </PageContainer>
  );
}
