import { useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FileUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ImportSummary } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDateTime } from "@/lib/format.js";
import { canManageCompanySettings } from "@/settings/permissions.js";
import "./catalog.js";
import { ChooseFile } from "./ChooseFile.js";
import { ImportStatusBadge } from "./ImportStatusBadge.js";
import { useImportKinds, useImports } from "./useImports.js";

const PRIMARY_COLUMN = { columnId: "fileName" } as const;

/** Company settings → Import (ADR-0021): bring a file in, or go on with one already read. */
export function ImportsScreen({ client = commandClient }: { client?: CommandClient } = {}) {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me === undefined) return null;
  // role-config: Direction and Administrateur import, the same list the server checks.
  if (!canManageCompanySettings(me.role)) {
    return <PermissionDenied title={t("imports.title")} icon={<FileUp className="size-7" aria-hidden />} code="ROLE_FORBIDDEN" />;
  }
  return <Imports client={client} />;
}

function Imports({ client }: { client: CommandClient }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/more/import" });
  const kindsQuery = useImportKinds();
  const importsQuery = useImports();
  const [chosen, setChosen] = useState(search.kind);

  const kinds = kindsQuery.data?.kinds ?? [];
  const offered = kinds.filter((kind) => kind.moduleOn);
  const kind = offered.find(({ code }) => code === chosen) ?? (offered.length === 1 ? offered[0] : undefined);
  const open = (importId: string) => void navigate({ to: "/more/import/$importId", params: { importId } });

  const columns = useMemo<DataTableColumn<ImportSummary>[]>(
    () => [
      {
        accessorKey: "fileName",
        header: t("imports.list.file"),
        meta: { phone: "title", label: t("imports.list.file") },
        cell: ({ row }) => row.original.fileName,
      },
      {
        accessorKey: "kind",
        header: t("imports.list.kind"),
        meta: { phone: "meta", label: t("imports.list.kind") },
        cell: ({ row }) => t(`imports.kinds.${row.original.kind}.title`),
      },
      {
        accessorKey: "preparedBy",
        header: t("imports.list.by"),
        meta: { phone: "meta", label: t("imports.list.by"), phoneOrder: 2 },
        cell: ({ row }) => row.original.preparedBy,
      },
      {
        accessorKey: "createdAt",
        header: t("imports.list.on"),
        meta: { phone: "meta", label: t("imports.list.on"), phoneOrder: 1 },
        cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(row.original.createdAt)}</span>,
      },
      {
        id: "status",
        header: t("imports.list.status"),
        meta: { phone: "status", label: t("imports.list.status") },
        cell: ({ row }) => <ImportStatusBadge record={row.original} />,
      },
    ],
    [t],
  );

  if (kindsQuery.isError || importsQuery.isError) {
    return (
      <PageContainer>
        <PageHeader title={t("imports.title")} />
        <ErrorState
          className="mt-6"
          message={t("imports.loadFailed")}
          retryLabel={t("imports.retry")}
          onRetry={() => {
            void kindsQuery.refetch();
            void importsQuery.refetch();
          }}
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader title={t("imports.title")} />
      {kindsQuery.isPending ? (
        <LoadingState className="mt-6" label={t("imports.loading")} />
      ) : (
        <section className="mt-6 flex flex-col gap-4">
          {offered.length > 1 && (
            <div className="flex max-w-sm flex-col gap-1.5">
              <label htmlFor="import-kind" className="text-sm font-medium">
                {t("imports.file.kind")}
              </label>
              <Select value={kind?.code ?? null} onValueChange={(code) => setChosen(code ?? undefined)}>
                <SelectTrigger id="import-kind" className="w-full">
                  <SelectValue placeholder={t("imports.rows.choose")} />
                </SelectTrigger>
                <SelectContent>
                  {offered.map(({ code }) => (
                    <SelectItem key={code} value={code}>
                      {t(`imports.kinds.${code}.title`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {kind !== undefined && (
            <div className="flex flex-col gap-2">
              {offered.length === 1 && <h2 className="text-base font-semibold">{t(`imports.kinds.${kind.code}.title`)}</h2>}
              <ChooseFile key={kind.code} kind={kind.code} client={client} onRead={open} />
            </div>
          )}
          {kinds
            .filter(({ moduleOn }) => !moduleOn)
            .map(({ code }) => (
              <p key={code} className="text-sm text-muted-foreground">
                {t("imports.file.moduleOff", { kind: t(`imports.kinds.${code}.title`) })}
              </p>
            ))}
        </section>
      )}

      <section className="mt-8">
        <h2 className="mb-3 text-base font-semibold">{t("imports.list.title")}</h2>
        <DataTable
          columns={columns}
          data={importsQuery.data?.imports ?? []}
          primaryColumn={PRIMARY_COLUMN}
          getRowId={(row) => row.id}
          onRowClick={(row) => open(row.id)}
          pagination={{ defaultPageSize: 10 }}
          exportAs="not-a-list"
          emptyState={
            importsQuery.isPending ? (
              <LoadingState label={t("imports.loading")} />
            ) : (
              <EmptyState icon={<FileUp className="size-7" aria-hidden />} message={t("imports.list.empty")} />
            )
          }
        />
      </section>
    </PageContainer>
  );
}
