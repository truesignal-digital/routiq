import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ListChecks, Maximize2, Pencil, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IMPORT_ROW_STATES, type ImportRow, type ImportRowState } from "@routiq/contracts";
import { DataTable, type DataTableColumn, type DataTableFilter, type DataTableFilterValues, type DataTableRowAction } from "@/components/data-table";
import { ErrorBanner } from "@/components/error-banner.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message.js";
import { importKindPages } from "@/modules/manifest.js";
import { ImportRowStatusBadge } from "./ImportRowStatusBadge.js";
import { RowDialog } from "./RowDialog.js";
import { SameFixCard } from "./SameFixCard.js";
import { StepFooter } from "./StepFooter.js";
import { isRecordRow, type StepProps } from "./steps.js";
import { isRowState, useImportRows } from "./useImports.js";

const PRIMARY_COLUMN = { columnId: "line" } as const;
const ROWS_PER_READ = 50;
const FIELDS_SHOWN = 4;

const COUNT_OF = { READY: "ready", TO_FIX: "toFix", EXISTING: "existing", LEFT_OUT: "leftOut", SAVED: "saved" } as const satisfies Record<ImportRowState, string>;

/** Every line of the file and what will happen to it, with the problems first. */
export function RowsStep({ record, words, write, onNext }: StepProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [filterValues, setFilterValues] = useState<DataTableFilterValues>(() => ({ state: record.counts.toFix > 0 ? "TO_FIX" : "" }));
  const [opened, setOpened] = useState<ImportRow>();
  const wanted = filterValues["state"] ?? "";
  // The last row to fix was fixed: an empty list would look like the rows were gone.
  const picked = isRowState(wanted) && record.counts[COUNT_OF[wanted]] > 0 ? wanted : "";
  const rowsQuery = useImportRows(record.id, isRowState(picked) ? picked : undefined);
  const rows = rowsQuery.data?.pages.flatMap((page) => page.rows) ?? [];
  const running = record.run?.state === "RUNNING";
  const pages = importKindPages(record.kind);
  const fields = new Map(record.fields.map((field) => [field.code, field]));
  const together = record.problems.filter((problem) => problem.rows > 1 && fields.has(problem.field));

  const correct = (changes: readonly Record<string, unknown>[]) =>
    void write.submit("correct-import-rows", { importId: record.id, changes });
  const decide = (row: ImportRow, decision: "IMPORT" | "SKIP") => correct([{ type: "DECISION", rowIds: [row.id], decision }]);
  const takeBack = (row: ImportRow) => (row.seen === undefined ? decide(row, "IMPORT") : correct([{ type: "BRING_BACK", rowId: row.id, seen: row.seen }]));

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        columnId: "state",
        type: "select",
        placeholder: t("imports.rows.search"),
        options: IMPORT_ROW_STATES.filter((state) => record.counts[COUNT_OF[state]] > 0).map((state) => ({
          value: state,
          label: t(`imports.rows.filters.${state}`, { count: record.counts[COUNT_OF[state]] }),
        })),
      },
    ],
    [t, record.counts],
  );

  const columns = useMemo<DataTableColumn<ImportRow>[]>(() => {
    const matched = new Set(record.sheets.flatMap((sheet) => sheet.columns.flatMap((column) => column.field ?? [])));
    const about = (row: ImportRow) => {
      const main = mainPoint(row);
      const said = [...(main === undefined ? [] : [main]), ...row.notes.map((note) => words.note(note, row.values)), ...(waits(row) ? [t("imports.rows.waits")] : [])];
      return said.length === 0 ? undefined : said.join(". ");
    };
    const mainPoint = (row: ImportRow) => {
      if (row.failure !== undefined) return errorMessage(i18n, row.failure);
      if (row.issues.length > 0) return row.issues.map(words.issue).join(". ");
      if (row.reason !== undefined) return t(`imports.rows.reasons.${row.reason}`, { line: row.repeats === undefined ? "" : words.line(row.repeats) });
      return undefined;
    };
    // Said last: what is odd about the row is often why it waits.
    const waits = (row: ImportRow) => row.waits === true && row.failure === undefined && row.issues.length === 0 && row.reason === undefined;
    const cell = (row: ImportRow, code: string) => {
      const value = row.values[code];
      const text = row.original[code];
      return value !== undefined ? words.value(code, value) : text === undefined ? undefined : words.asWritten(code, text);
    };
    const shown = record.fields.filter(({ code }) => matched.has(code)).slice(0, FIELDS_SHOWN);
    return [
      {
        accessorKey: "line",
        header: t("imports.rows.line"),
        enableSorting: false,
        meta: {
          phone: "title",
          label: t("imports.rows.line"),
          phoneText: (row) => [t("imports.rows.dialogTitle", { line: words.line(row) }), ...shown.slice(0, 1).map(({ code }) => cell(row, code))].filter(Boolean).join(" · "),
        },
        cell: ({ row }) => <span className="tabular-nums">{words.line(row.original)}</span>,
      },
      ...shown.map<DataTableColumn<ImportRow>>(({ code }, index) => ({
        id: `field-${code}`,
        header: words.field(code),
        enableSorting: false,
        meta: { phone: index === 0 ? "hidden" : "meta", label: words.field(code), phoneText: (row) => cell(row, code) ?? null, phoneOrder: index + 2 },
        cell: ({ row: { original: row } }) => {
          const text = cell(row, code);
          if (text === undefined) return isRecordRow(row) ? <NotRecorded /> : null;
          return row.issues.some((issue) => issue.field === code) ? <span className="text-destructive">{text}</span> : text;
        },
      })),
      {
        id: "state",
        header: t("imports.rows.state"),
        enableSorting: false,
        meta: { phone: "status", label: t("imports.rows.state") },
        cell: ({ row }) => <ImportRowStatusBadge row={row.original} />,
      },
      {
        id: "about",
        header: t("imports.rows.note"),
        enableSorting: false,
        meta: { phone: "meta", label: t("imports.rows.note"), phoneText: (row) => about(row) ?? null, phoneOrder: shown.length + 2, phoneWrap: true },
        cell: ({ row }) => <span className="whitespace-normal">{about(row.original)}</span>,
      },
    ];
    // `words` is made again on every render from the record and the language, which are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, i18n, record]);

  const rowActions = (row: ImportRow): DataTableRowAction<ImportRow>[] => {
    const path = row.recordId === undefined ? undefined : pages?.recordPath?.(row.recordId);
    const take: DataTableRowAction<ImportRow> = { key: "take", label: t("imports.rows.take"), icon: Undo2, onSelect: () => takeBack(row) };
    if (row.state === "SAVED" || row.state === "EXISTING") {
      return [
        ...(path === undefined ? [] : [{ key: "open", label: t("imports.rows.open"), icon: Maximize2, onSelect: () => void navigate({ to: path }) }]),
        ...(row.seen !== undefined && !running ? [take] : []),
      ];
    }
    if (running) return [];
    if (row.state === "LEFT_OUT") return [take];
    return [
      { key: "correct", label: t("imports.rows.correct"), icon: Pencil, onSelect: setOpened },
      { key: "skip", label: t("imports.rows.skip"), icon: X, onSelect: () => decide(row, "SKIP") },
    ];
  };

  return (
    <div className="flex flex-col gap-6">
      {write.error !== undefined && opened === undefined && <ErrorBanner code={write.error} />}

      {together.length > 0 && !running && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{t("imports.rows.sameFix")}</h2>
          <ul className="flex flex-col gap-3">
            {together.map((problem) => {
              const field = fields.get(problem.field);
              return field === undefined ? null : (
                <SameFixCard
                  key={`${problem.field}:${problem.code}:${problem.words}`}
                  problem={problem}
                  field={field}
                  words={words}
                  busy={write.busy}
                  onFix={(to) => correct([{ type: "SAME_WORDS", field: problem.field, from: problem.words, to }])}
                />
              );
            })}
          </ul>
        </section>
      )}

      {rowsQuery.isError ? (
        <ErrorState message={t("imports.openFailed")} retryLabel={t("imports.retry")} onRetry={() => void rowsQuery.refetch()} />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={PRIMARY_COLUMN}
          exportAs="not-a-list"
          onRowClick={(row) => {
            write.clearError();
            if (!running && row.state !== "SAVED") setOpened(row);
          }}
          rowActions={rowActions}
          filters={filters}
          filterValues={{ ...filterValues, state: picked }}
          onFilterChange={setFilterValues}
          loadMore={{
            hasNextPage: rowsQuery.hasNextPage,
            isFetching: rowsQuery.isFetchingNextPage,
            onLoadMore: () => void rowsQuery.fetchNextPage(),
            pageSize: ROWS_PER_READ,
          }}
          emptyState={
            rowsQuery.isPending ? (
              <LoadingState label={t("imports.rows.loading")} />
            ) : (
              <EmptyState icon={<ListChecks className="size-7" aria-hidden />} message={t("imports.rows.none")} />
            )
          }
        />
      )}

      <StepFooter
        hint={
          <>
            {t("imports.rows.done", { count: record.counts.toFix })}
            {record.counts.toFix > 0 && `. ${t("imports.rows.stays")}`}
          </>
        }
      >
        <Button type="button" disabled={write.busy || running} onClick={() => onNext(record)}>
          {t("imports.continue")}
        </Button>
      </StepFooter>

      {opened !== undefined && (
        <RowDialog key={opened.id} record={record} row={opened} words={words} write={write} onClose={() => setOpened(undefined)} />
      )}
    </div>
  );
}
