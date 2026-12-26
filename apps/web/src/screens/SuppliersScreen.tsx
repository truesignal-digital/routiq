import { useMemo, useState } from "react";
import type { VisibilityState } from "@tanstack/react-table";
import { useNavigate } from "@tanstack/react-router";
import { CirclePause, CirclePlay, FileUp, History, Pencil, Plus, Store } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LIST_LIMIT_DEFAULT, SUPPLIER_STATUSES, type SupplierListItem, type UpdateSupplierV2Payload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTablePhoneRole,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { RecordHistorySheet } from "@/components/record-history-sheet.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { everyPage } from "@/components/table-export.js";
import { Button } from "@/components/ui/button";
import { useMeContext } from "@/auth/me.js";
import { useCategories } from "@/categories/useCategories.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { localizedLabel } from "@/lib/format.js";
import { notifyCommandError, notifyCommandSuccess } from "@/lib/notify.js";
import { canManageCompanySettings } from "@/settings/permissions.js";
import { canEditSuppliers, canRegisterSuppliers } from "@/suppliers/permissions.js";
import { EditSupplierForm, RegisterSupplierForm } from "@/suppliers/SupplierForms.js";
import { SupplierPanel, SupplierStatusBadge } from "@/suppliers/SupplierPanel.js";
import { ALL_SUPPLIERS, useSuppliers, type UseSuppliersParams } from "@/suppliers/useSuppliers.js";
import { useSupplierRefresh } from "@/suppliers/useSupplierRefresh.js";

const PRIMARY_COLUMN = { columnId: "displayName" } as const;

/** Off until asked for, from the "…" menu; the exported file follows what is shown. */
const FIRST_SHOWN: VisibilityState = { email: false, address: false, locationNote: false };

/** The list's params from its toolbar: the loader sends the same for the first view. */
export function supplierListParams(values: DataTableFilterValues): UseSuppliersParams {
  const q = values["search"]?.trim() ?? "";
  const kind = values["kind"] ?? "";
  const status = SUPPLIER_STATUSES.find((option) => option === values["status"]);
  return {
    ...(q === "" ? {} : { q }),
    ...(kind === "" ? {} : { kind }),
    ...(status === undefined ? ALL_SUPPLIERS : { status }),
  };
}

/**
 * Suppliers (ADR-0016): the garages, fuel stations and parts sellers the
 * company pays, one list for every branch. The header's button adds one, its
 * name opens it, a row's menu edits, deactivates or reactivates it.
 */
export function SuppliersScreen({ client = commandClient }: { client?: CommandClient } = {}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const navigate = useNavigate();
  const refresh = useSupplierRefresh();
  const types = useCategories("SUPPLIER_TYPE").data;
  // role-config: every role may add a supplier; Direction, Administrateur and Finance edit them.
  const canRegister = canRegisterSuppliers(me?.role);
  const canEdit = canEditSuppliers(me?.role);
  const canImport = me !== undefined && canManageCompanySettings(me.role);

  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [shown, setShown] = useState<VisibilityState>(FIRST_SHOWN);
  const [openedId, setOpenedId] = useState<string>();
  const [registering, setRegistering] = useState(false);
  const [historyOf, setHistoryOf] = useState<string>();
  const [editing, setEditing] = useState<SupplierListItem>();
  const suppliersQuery = useSuppliers(supplierListParams(filterValues));
  const suppliers = suppliersQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const unfiltered = Object.values(filterValues).every((value) => value === "");
  const opened = suppliers.find(({ id }) => id === openedId);
  const noneYet = suppliersQuery.isSuccess && suppliers.length === 0 && unfiltered;
  // The toolbar waits for the first answer: shown and then taken away, it would pull the page up.
  const showToolbar = !noneYet && !(suppliersQuery.isPending && unfiltered);

  async function setActive(supplier: SupplierListItem, active: boolean) {
    const intent = createCommandIntent<UpdateSupplierV2Payload>(client, "update-supplier", 2);
    const result = await intent.submit({ supplierId: supplier.id, active }, { expectedVersion: supplier.rowVersion });
    if (!result.ok) {
      notifyCommandError("suppliers", result.code);
      return;
    }
    notifyCommandSuccess("suppliers", active ? "reactivated" : "deactivated", result.outcome.warnings, {
      values: { name: supplier.displayName },
    });
    void refresh();
  }

  const filters = useMemo<DataTableFilter[]>(
    () => [
      { columnId: "search", type: "search", placeholder: t("suppliers.searchPlaceholder") },
      {
        columnId: "kind",
        type: "select",
        placeholder: t("suppliers.fields.kind"),
        options: (types ?? []).map((type) => ({ value: type.code, label: localizedLabel(type, i18n.language) })),
      },
      {
        columnId: "status",
        type: "select",
        placeholder: t("suppliers.fields.active"),
        options: [
          { value: "ACTIVE", label: t("suppliers.active") },
          { value: "INACTIVE", label: t("suppliers.inactive") },
        ],
      },
    ],
    [t, i18n.language, types],
  );

  const columns = useMemo<DataTableColumn<SupplierListItem>[]>(() => {
    const contact = (
      key: "contactName" | "phone" | "town" | "email" | "address" | "locationNote",
      phone: DataTablePhoneRole,
    ): DataTableColumn<SupplierListItem> => ({
      accessorKey: key,
      header: t(`suppliers.fields.${key}`),
      meta: { phone, label: t(`suppliers.fields.${key}`), phoneText: (row) => row[key] },
      cell: ({ row }) => row.original[key] ?? <NotRecorded />,
    });
    return [
      {
        accessorKey: "displayName",
        header: t("suppliers.fields.displayName"),
        meta: { phone: "title", label: t("suppliers.fields.displayName") },
        cell: ({ row }) => row.original.displayName,
      },
      {
        id: "kind",
        accessorFn: (supplier) => localizedLabel(supplier.type, i18n.language),
        header: t("suppliers.fields.kind"),
        meta: { phone: "meta", label: t("suppliers.fields.kind") },
      },
      {
        ...contact("phone", "meta"),
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">{row.original.phone ?? <NotRecorded />}</span>
        ),
      },
      contact("contactName", "hidden"),
      contact("town", "meta"),
      contact("email", "hidden"),
      contact("address", "hidden"),
      contact("locationNote", "hidden"),
      {
        id: "active",
        accessorFn: (supplier) => t(supplier.active ? "suppliers.active" : "suppliers.inactive"),
        header: t("suppliers.fields.active"),
        meta: { phone: "status", label: t("suppliers.fields.active") },
        cell: ({ row }) => <SupplierStatusBadge active={row.original.active} />,
      },
    ];
  }, [t, i18n.language]);

  const history: DataTableRowAction<SupplierListItem> = {
    key: "history",
    label: t("history.action"),
    icon: History,
    onSelect: (row) => setHistoryOf(row.id),
  };
  const rowActions = (supplier: SupplierListItem): DataTableRowAction<SupplierListItem>[] => [
    { key: "edit", label: label("update-supplier"), icon: Pencil, onSelect: (row) => setEditing(row) },
    history,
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
            onRowClick={(supplier) => setOpenedId(supplier.id)}
            enableColumnVisibility
            columnVisibility={shown}
            onColumnVisibilityChange={setShown}
            exportAs={{ fileName: t("suppliers.exportName"), loadAll: () => everyPage(suppliersQuery) }}
            getRowId={(supplier) => supplier.id}
            rowActions={canEdit ? rowActions : () => [history]}
            loadMore={{
              hasNextPage: suppliersQuery.hasNextPage,
              isFetching: suppliersQuery.isFetchingNextPage,
              onLoadMore: () => void suppliersQuery.fetchNextPage(),
              pageSize: LIST_LIMIT_DEFAULT,
            }}
            emptyState={
              suppliersQuery.isPending ? (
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

      {opened !== undefined && (
        <SupplierPanel
          supplier={opened}
          canEdit={canEdit}
          client={client}
          onClose={() => setOpenedId(undefined)}
        />
      )}
      {historyOf !== undefined && (
        <RecordHistorySheet entityType="supplier" entityId={historyOf} onClose={() => setHistoryOf(undefined)} />
      )}
      {registering && (
        <RegisterSupplierForm client={client} onDismiss={() => setRegistering(false)} />
      )}
      {editing !== undefined && (
        <EditSupplierForm
          key={editing.id}
          supplier={editing}
          client={client}
          onDismiss={() => setEditing(undefined)}
        />
      )}
    </PageContainer>
  );
}
