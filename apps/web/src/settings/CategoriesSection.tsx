import { useMemo, useState } from "react";
import { CirclePause, CirclePlay, Pencil, Tags } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  inventoryItemNameKey as nameKey,
  type CategoryKind,
  type CompanyCategory,
  type DeactivateCategoryPayload,
} from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { StatusBadge } from "@/components/status-badge.js";
import { localizedLabel } from "@/lib/format.js";
import { notifyCommandError, notifyCommandSuccess } from "@/lib/notify.js";
import { canChangeCategories, canRetire, categoryKindsFor } from "./categories.js";
import { CreateCategoryForm, RenameCategoryForm } from "./CategoryForms.js";
import { useCompanyCategories, useRefreshCategories } from "./useCompanySettings.js";

const PRIMARY_COLUMN = { columnId: "name" } as const;

/**
 * Company settings → Categories (#356): every list the forms offer, in one
 * table. Direction adds, renames, deactivates and reactivates; Administrators
 * read. A category keeps its code, so what was filed under it stays there.
 */
export function CategoriesSection({
  creating,
  onCreated,
  client = commandClient,
}: {
  /** The page's "Create a category" button was pressed. */
  creating: boolean;
  onCreated: () => void;
  client?: CommandClient | undefined;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const refresh = useRefreshCategories();
  const canChange = canChangeCategories(me?.role);
  const { data, isPending, isError, refetch } = useCompanyCategories();
  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});
  const [renaming, setRenaming] = useState<CompanyCategory>();

  const enabledModules = me?.enabledModules;
  const kinds = useMemo(() => categoryKindsFor(enabledModules ?? []), [enabledModules]);
  const kindName = (kind: CategoryKind) => t(`history.code.categoryKind.${kind}`);
  const kindText = (category: CompanyCategory) =>
    category.profitabilityLayer === null
      ? kindName(category.kind)
      : `${kindName(category.kind)} · ${t(`vehicle.layers.${category.profitabilityLayer}`)}`;

  const chosenKind = kinds.find((kind) => kind === filterValues["kind"]);
  const search = nameKey(filterValues["search"] ?? "");
  const status = filterValues["status"] ?? "";
  const rows = (data?.categories ?? [])
    .filter(
      (category) =>
        kinds.includes(category.kind) &&
        (chosenKind === undefined || category.kind === chosenKind) &&
        (status === "" || category.active === (status === "ACTIVE")) &&
        [category.labelFr, category.labelEn].some((name) => nameKey(name).includes(search)),
    )
    .sort(
      (a, b) =>
        kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
        localizedLabel(a, i18n.language).localeCompare(localizedLabel(b, i18n.language), i18n.language),
    );

  async function setActive(category: CompanyCategory, active: boolean) {
    const intent = createCommandIntent<DeactivateCategoryPayload>(
      client,
      active ? "reactivate-category" : "deactivate-category",
      1,
    );
    const result = await intent.submit({ categoryId: category.id }, { expectedVersion: category.rowVersion });
    void refresh();
    if (!result.ok) {
      notifyCommandError("settings", result.code);
      return;
    }
    notifyCommandSuccess("settings", active ? "categoryReactivated" : "categoryDeactivated", result.outcome.warnings, {
      values: { name: localizedLabel(category, i18n.language) },
    });
  }

  const filters: DataTableFilter[] = [
    { columnId: "search", type: "search", placeholder: t("settings.categories.search") },
    {
      columnId: "kind",
      type: "select",
      placeholder: t("settings.categories.kind"),
      options: kinds.map((kind) => ({ value: kind, label: kindName(kind) })),
    },
    {
      columnId: "status",
      type: "select",
      placeholder: t("settings.categories.status"),
      options: [
        { value: "ACTIVE", label: t("settings.categories.active") },
        { value: "INACTIVE", label: t("settings.categories.inactive") },
      ],
    },
  ];

  const statusText = (category: CompanyCategory) =>
    t(category.active ? "settings.categories.active" : "settings.categories.inactive");
  const columns: DataTableColumn<CompanyCategory>[] = [
    {
      id: "name",
      accessorFn: (category) => localizedLabel(category, i18n.language),
      header: t("settings.categories.name"),
      meta: { phone: "title", label: t("settings.categories.name") },
    },
    {
      id: "kind",
      accessorFn: kindText,
      header: t("settings.categories.kind"),
      meta: { phone: "meta", label: t("settings.categories.kind") },
    },
    {
      id: "status",
      accessorFn: statusText,
      header: t("settings.categories.status"),
      meta: { phone: "status", label: t("settings.categories.status") },
      cell: ({ row }) => (
        <StatusBadge tone={row.original.active ? "success" : "neutral"}>{statusText(row.original)}</StatusBadge>
      ),
    },
  ];

  const rowActions = (category: CompanyCategory): DataTableRowAction<CompanyCategory>[] => [
    { key: "rename", label: label("relabel-category"), icon: Pencil, onSelect: setRenaming },
    ...(!category.active
      ? [
          {
            key: "reactivate",
            label: label("reactivate-category"),
            icon: CirclePlay,
            onSelect: (row: CompanyCategory) => void setActive(row, true),
          },
        ]
      : canRetire(category)
        ? [
            {
              key: "deactivate",
              label: label("deactivate-category"),
              icon: CirclePause,
              destructive: true,
              onSelect: (row: CompanyCategory) => void setActive(row, false),
            },
          ]
        : []),
  ];

  if (isError) {
    return (
      <ErrorState
        message={t("settings.categories.loadFailed")}
        retryLabel={t("settings.retry")}
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        {...(isPending ? {} : { filters })}
        filterValues={filterValues}
        onFilterChange={setFilterValues}
        primaryColumn={PRIMARY_COLUMN}
        exportAs={{ fileName: t("settings.categories.exportName") }}
        getRowId={(category) => category.id}
        {...(canChange ? { rowActions } : {})}
        pagination={{}}
        emptyState={
          isPending ? (
            <LoadingState label={t("settings.categories.loading")} />
          ) : (
            <EmptyState icon={<Tags className="size-7" aria-hidden />} message={t("settings.categories.noMatch")} />
          )
        }
      />
      {creating && data !== undefined && (
        <CreateCategoryForm
          categories={data.categories}
          kinds={kinds}
          kind={chosenKind}
          client={client}
          onDismiss={onCreated}
        />
      )}
      {renaming !== undefined && data !== undefined && (
        <RenameCategoryForm
          key={renaming.id}
          category={renaming}
          categories={data.categories}
          client={client}
          onDismiss={() => setRenaming(undefined)}
        />
      )}
    </>
  );
}
