import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type Cell,
  type Column,
  type ColumnDef,
  type ColumnMeta,
  type OnChangeFn,
  type PaginationState,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Table as TanStackTable,
  type VisibilityState,
} from "@tanstack/react-table";
import { LIST_LIMIT_DEFAULT } from "@routiq/contracts";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  FileDown,
  MoreHorizontal,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from "lucide-react";
import { RecordSheet } from "@/components/command-form.js";
import { RecordPanelMenu } from "@/components/record-panel-menu.js";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DateRangePicker } from "@/components/date-range-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDate } from "@/lib/format.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { notifyExport } from "@/lib/notify.js";
import { useDebounce } from "@/lib/useDebounce";
import { windowWords } from "@/overview/window-label.js";
import { cn } from "@/lib/utils";

const DESKTOP_MEDIA_QUERY = "(min-width: 640px)";
const SELECTION_COLUMN_ID = "__select";
const ACTIONS_COLUMN_ID = "__actions";
const DEFAULT_SEARCH_DEBOUNCE_MS = 300;
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 30, 40, 50];
/** How many controls stand open in the toolbar: the search and two filters, or three filters where a list has no search. */
const TOOLBAR_CONTROLS = 3;
const NO_FILTERS: DataTableFilter[] = [];
const NO_LIST_ACTIONS: DataTableListAction[] = [];
const NO_FILTER_VALUES: DataTableFilterValues = {};

/**
 * Where a column lands in a phone list row. Line 1: `title` left (the primary
 * column, the only tap target), `value` right in tabular figures. Line 2:
 * `meta` joined by " · ", `status` under the value. `hidden` stays off the
 * phone. One row anatomy for every list, so screens cannot drift into cards.
 */
export type DataTablePhoneRole = "title" | "meta" | "value" | "status" | "hidden";

declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    phone: DataTablePhoneRole;
    /**
     * What the phone row says instead, for a cell laid out for the desktop
     * table (stacked lines, links): text, or a badge. `null` or `""` leaves the
     * slot out, separator included.
     */
    phoneText?: (row: TData) => ReactNode;
    /**
     * Where the column falls inside its phone slot, lower first; columns
     * without one keep column order, after those that have one. A `meta`
     * line puts its short facts first so the long one (a supplier name) is
     * the part the ellipsis cuts, while the desktop table keeps its order.
     */
    phoneOrder?: number;
    /** Lets the `meta` line wrap: what this column says is lost when cut (what blocks closing a month). */
    phoneWrap?: boolean;
    /** A figure people compare down the column: heading and cells end on the same edge. */
    align?: "right";
    /** Already-localized display name, used by the column visibility menu and the exported file. */
    label?: string;
    /**
     * What the exported file holds for this column: whole XAF as a number, a
     * day as a Date (`exportDay`), a status as its word on screen. Left out,
     * the accessor's own text or number is used; `false` keeps the column out.
     * A cell that says several things (a quantity and its unit) gives a list,
     * one column of the file for each.
     */
    exportValue?: ((row: TData) => DataTableExportValue) | readonly DataTableExportPart<TData>[] | false;
  }
}

/**
 * A column `DataTable` accepts. TanStack leaves `meta` optional; here it is
 * required, so a column without a phone role fails to type-check.
 */
export type DataTableColumn<TData> = ColumnDef<TData> & {
  meta: ColumnMeta<TData, unknown>;
};

export interface DataTableFilterOption {
  value: string;
  label: string;
}

export type DataTableFilter = {
  columnId: string;
  /** Every value key controlled by the filter. Defaults to `columnId`. */
  columnIds?: string[];
  /**
   * Waits behind one "Filters" button on a computer; so does any filter past
   * the second. While it is set, a chip beside that button says what it is
   * narrowed to and clears it. A phone keeps every filter but the search in
   * its sheet either way, with a chip for each one that is on.
   */
  more?: boolean;
} & (
  | {
      type: "select";
      options: DataTableFilterOption[];
      /** The filter's name, a noun: "Status". */
      placeholder: string;
      /**
       * The choice in force while nothing is picked, for a list that does not
       * open on everything. It takes the place of "All": a list that also
       * offers everything names that as an option of its own.
       */
      defaultValue?: string;
    }
  | { type: "search"; placeholder: string }
  /** On or off; `value` is what its key holds while it is on. */
  | { type: "toggle"; label: string; value: string }
  /** A first and a last day, ISO, under the two keys of `columnIds`. */
  | { type: "dates"; columnIds: [from: string, to: string]; placeholder: string }
  | {
      type: "custom";
      render: ReactNode;
      /** What the control is set to, in words, for its chip: "1 to 15 July 2026". */
      chosen?: string;
    }
  /** Set by a link into the list and offered by no control: only its chip shows. */
  | { type: "link"; chosen: string; "data-slot"?: string | undefined }
);

/** Filter state keyed by `columnId`. An absent key means the filter is unset. */
export type DataTableFilterValues = Record<string, string>;

/** Side panel opened by activating a row, per the dashboard-01 row viewer. */
export interface DataTableRowViewer<TData> {
  /** What the panel shows for the activated row. */
  render: (row: TData) => ReactNode;
  title: (row: TData) => string;
  description?: (row: TData) => string;
  /** Primary footer action, for handing the row off to its own route. */
  fullScreen?: {
    label: string;
    onOpen: (row: TData) => void;
  };
  /**
   * Decisions on the row, rendered last in the footer. When present they own
   * the page's one filled button, so `fullScreen` steps down to an outline.
   */
  actions?: (row: TData, panel: { close: () => void }) => ReactNode;
  /** What undoes or drops the record, behind "More actions" at the end of the footer: never a button beside the next step. */
  menu?: (row: TData, panel: { close: () => void }) => DataTableRowAction<TData>[];
}

/**
 * A row activates one way only: it either navigates the screen away or opens
 * the viewer. Offering both would leave the operator guessing which one a click
 * means. The primary cell's button is the way in for a keyboard and a screen
 * reader; a mouse may click any part of the row that holds no control.
 */
type DataTableRowActivation<TData> =
  | { onRowClick?: (row: TData) => void; rowViewer?: never }
  | { rowViewer: DataTableRowViewer<TData>; onRowClick?: never };

/**
 * The one descriptive column that opens a row. It is pinned first, can never be
 * hidden: it holds the row's one tab stop, and losing it would strand a keyboard
 * with no way in.
 */
export interface DataTablePrimaryColumn<TData = never> {
  columnId: string;
  /** Left out, every row opens. A row with no record behind it shows its name as plain text. */
  opens?: (row: TData) => boolean;
}

/** One entry in a row's ⋯ menu. Screens decide which to offer per row. */
export interface DataTableRowAction<TData> {
  key: string;
  label: string;
  icon?: LucideIcon;
  onSelect: (row: TData) => void;
  destructive?: boolean;
}

/** Something done to the whole list, such as exporting it. */
export interface DataTableListAction {
  key: string;
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  /** What the menu's button reads while the action runs; it can't start twice. */
  busy?: string | undefined;
  disabled?: boolean;
}

export type DataTableExportValue = string | number | Date | null;

/** One of the columns a single cell becomes in the file, with its own heading. */
export interface DataTableExportPart<TData> {
  label: string;
  value: (row: TData) => DataTableExportValue;
}

/** "Export to Excel" in the "…" menu: the visible columns of the list as it is filtered. */
export interface DataTableExport<TData> {
  /** Already-localized, in file-name form: `fournisseurs`. The day is added. */
  fileName: string;
  /** Every row behind the cursor (`everyPage`). Left out when `data` already holds them all. */
  loadAll?: () => Promise<TData[]>;
}

export interface DataTableLoadMore {
  hasNextPage: boolean;
  isFetching: boolean;
  onLoadMore: () => void;
  /**
   * Rows the read returns per request, which is how wide a pager page is.
   * Defaults to the contract's list limit; pass the read's own `limit` when it
   * asks for something else, or the pages will not line up with the cursor.
   */
  pageSize?: number;
}

export interface DataTablePagination {
  /** Rows per page until the operator picks another size. */
  defaultPageSize?: number;
}

/**
 * The two footers are exclusive because they answer to different reads. A
 * keyset cursor never learns how many rows are behind it, so `loadMore` cannot
 * honestly print "page X of Y" (ADR-0003); only fully-loaded data gets a pager.
 */
type DataTablePaging =
  | { loadMore?: DataTableLoadMore; pagination?: never }
  | { pagination: DataTablePagination; loadMore?: never };

export type DataTableProps<TData> = DataTableBaseProps<TData> &
  DataTableRowActivation<TData> &
  DataTablePaging;

interface DataTableBaseProps<TData> {
  columns: DataTableColumn<TData>[];
  data: TData[];
  emptyState?: ReactNode;
  getRowId?: (row: TData, index: number) => string;

  /**
   * Names the row's sole click target. A table that configures `rowViewer` or
   * `onRowClick` needs one, or nothing on the row will open anything.
   *
   * @see DataTablePrimaryColumn
   */
  primaryColumn?: DataTablePrimaryColumn<TData>;
  /** Return `[]` for a row that has nothing to offer; it then shows no menu. */
  rowActions?: (row: TData) => DataTableRowAction<TData>[];

  sorting?: SortingState;
  /**
   * The table's own order: where uncontrolled sorting starts, and what any
   * sorting falls back to when its column is hidden (#548).
   */
  defaultSorting?: SortingState;
  onSortingChange?: (sorting: SortingState) => void;

  /** Embeds the view menu in the table's own toolbar. */
  enableColumnVisibility?: boolean;
  columnVisibility?: VisibilityState;
  onColumnVisibilityChange?: (visibility: VisibilityState) => void;

  enableRowSelection?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: (selection: RowSelectionState) => void;

  filters?: DataTableFilter[];
  filterValues?: DataTableFilterValues;
  onFilterChange?: (values: DataTableFilterValues) => void;
  searchDebounceMs?: number;

  /** Kept in one "…" menu at the end of the toolbar, together with the columns. */
  listActions?: DataTableListAction[];
  /**
   * Puts "Export to Excel" in the "…" menu. Every list decides (guard H21): `"own-file"`
   * when a list action builds a richer workbook (Money), `"not-a-list"` for a
   * table that holds no records to keep, such as a preview.
   */
  exportAs?: DataTableExport<TData> | "own-file" | "not-a-list";
}

export function DataTable<TData>(props: DataTableProps<TData>) {
  const {
    columns,
    data,
    onRowClick,
    rowViewer,
    primaryColumn,
    rowActions,
    loadMore,
    pagination,
    emptyState,
    getRowId,
    sorting,
    defaultSorting,
    onSortingChange,
    enableColumnVisibility = false,
    columnVisibility,
    onColumnVisibilityChange,
    enableRowSelection = false,
    rowSelection,
    onRowSelectionChange,
    filters = NO_FILTERS,
    filterValues = NO_FILTER_VALUES,
    onFilterChange,
    searchDebounceMs = DEFAULT_SEARCH_DEBOUNCE_MS,
    listActions: screenActions = NO_LIST_ACTIONS,
    exportAs: exportChoice,
  } = props;
  const exportAs = typeof exportChoice === "object" ? exportChoice : undefined;
  const { t, i18n } = useTranslation();
  const isDesktop = useDesktopMediaQuery();

  const [internalSorting, setInternalSorting] = useState<SortingState>(
    () => defaultSorting ?? [],
  );
  const [internalColumnVisibility, setInternalColumnVisibility] =
    useState<VisibilityState>({});
  const [internalRowSelection, setInternalRowSelection] = useState<RowSelectionState>({});
  const [paginationState, setPaginationState] = useState<PaginationState>(() => ({
    pageIndex: 0,
    pageSize: pagination?.defaultPageSize ?? DEFAULT_PAGE_SIZE,
  }));
  const [keysetPage, setKeysetPage] = useState(0);
  // True between asking for the next cursor and its rows landing.
  const [awaitingFetch, setAwaitingFetch] = useState(false);
  // The row survives the close so the panel can animate out with its content
  // still on screen.
  const [viewerState, setViewerState] = useState<DataTableViewerState<TData>>();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const activateRow =
    onRowClick ??
    (rowViewer === undefined
      ? undefined
      : (row: TData) => setViewerState({ row, open: true }));

  const sortingState = sorting ?? internalSorting;
  const rowSelectionState = rowSelection ?? internalRowSelection;
  const columnVisibilityState = columnVisibility ?? internalColumnVisibility;

  const handleColumnVisibilityChange: OnChangeFn<VisibilityState> = (updater) => {
    const next =
      typeof updater === "function" ? updater(columnVisibilityState) : updater;
    if (columnVisibility === undefined) {
      setInternalColumnVisibility(next);
    }
    onColumnVisibilityChange?.(next);
  };

  const handleSortingChange: OnChangeFn<SortingState> = (updater) => {
    const next = typeof updater === "function" ? updater(sortingState) : updater;
    if (sorting === undefined) {
      setInternalSorting(next);
    }
    onSortingChange?.(next);
  };

  const handleRowSelectionChange: OnChangeFn<RowSelectionState> = (updater) => {
    const next = typeof updater === "function" ? updater(rowSelectionState) : updater;
    if (rowSelection === undefined) {
      setInternalRowSelection(next);
    }
    onRowSelectionChange?.(next);
  };

  const primaryColumnId = primaryColumn?.columnId;
  const hasRowActions = rowActions !== undefined;

  const tableColumns = useMemo<ColumnDef<TData>[]>(() => {
    // Pin the primary column first and take away its hide switch: it is the
    // only way into a row, so a hidden one would be a dead end.
    let dataColumns = columns;
    if (primaryColumnId !== undefined) {
      const ordered = [...columns].sort((a, b) => {
        const rank = (column: ColumnDef<TData>, index: number) =>
          columnDefId(column, index) === primaryColumnId ? 0 : 1;
        return rank(a, columns.indexOf(a)) - rank(b, columns.indexOf(b));
      });
      dataColumns = ordered.map((column, index) =>
        columnDefId(column, index) === primaryColumnId
          ? { ...column, enableHiding: false }
          : column,
      );
    }

    const actionsColumn: ColumnDef<TData>[] = hasRowActions
      ? [
          {
            id: ACTIONS_COLUMN_ID,
            enableSorting: false,
            enableHiding: false,
            meta: { phone: "hidden" },
            // The cells are rendered at the call site, which owns the row menu.
            header: () => <span className="sr-only">{t("dataTable.actions")}</span>,
          },
        ]
      : [];

    if (!enableRowSelection) {
      return [...dataColumns, ...actionsColumn];
    }

    const selectionColumn: ColumnDef<TData> = {
      id: SELECTION_COLUMN_ID,
      enableSorting: false,
      enableHiding: false,
      meta: { phone: "hidden" },
      header: ({ table }) => (
        <RowActivationBoundary>
          <Checkbox
            aria-label={t("dataTable.selectAll")}
            checked={table.getIsAllRowsSelected()}
            indeterminate={
              table.getIsSomeRowsSelected() && !table.getIsAllRowsSelected()
            }
            onCheckedChange={(checked) => table.toggleAllRowsSelected(checked)}
          />
        </RowActivationBoundary>
      ),
      cell: ({ row }) => (
        <RowActivationBoundary>
          <Checkbox
            aria-label={t("dataTable.selectRow")}
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            onCheckedChange={(checked) => row.toggleSelected(checked)}
          />
        </RowActivationBoundary>
      ),
    };

    return [selectionColumn, ...dataColumns, ...actionsColumn];
  }, [columns, enableRowSelection, hasRowActions, primaryColumnId, t]);

  const table = useReactTable({
    data,
    columns: tableColumns,
    state: {
      sorting: sortingState,
      columnVisibility: columnVisibilityState,
      rowSelection: rowSelectionState,
      ...(pagination ? { pagination: paginationState } : {}),
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    // Registering the pagination row model at all slices the rows, so it only
    // goes in when the screen asked for a pager.
    ...(pagination
      ? {
          getPaginationRowModel: getPaginationRowModel(),
          onPaginationChange: setPaginationState,
        }
      : {}),
    // A screen that owns the sorting state sorts server-side; sorting the
    // loaded page again client-side would fight it.
    manualSorting: sorting !== undefined,
    enableRowSelection,
    onSortingChange: handleSortingChange,
    onColumnVisibilityChange: handleColumnVisibilityChange,
    onRowSelectionChange: handleRowSelectionChange,
    ...(getRowId ? { getRowId } : {}),
  });

  // A list is never sorted by a column the viewer cannot see (#548). Hiding
  // happens in the screen's own view menu too, so this watches the state
  // rather than the menu. With the default's column hidden as well, the first
  // visible sortable column takes over: an empty sort would hand a server read
  // back its own default order, which can be the very column just hidden.
  const isHidden = (sort: SortingState[number]) => columnVisibilityState[sort.id] === false;
  const sortsByHiddenColumn = sortingState.some(isHidden);
  useEffect(() => {
    if (!sortsByHiddenColumn) return;
    const visibleDefault = (defaultSorting ?? []).filter((sort) => !isHidden(sort));
    const firstSortable = table.getVisibleLeafColumns().find(isSortable);
    handleSortingChange(
      visibleDefault.length > 0 || firstSortable === undefined
        ? visibleDefault
        : [{ id: firstSortable.id, desc: firstSortable.getFirstSortDir() === "desc" }],
    );
  });

  const keysetPageSize = loadMore?.pageSize ?? LIST_LIMIT_DEFAULT;
  const keysetStart = keysetPage * keysetPageSize;
  const hasCachedNextPage = data.length > keysetStart + keysetPageSize;

  // The rows we asked for have landed, so step onto the page they filled. If
  // the server had nothing more, stay put rather than stranding the pager.
  useEffect(() => {
    if (!awaitingFetch) return;
    if (hasCachedNextPage) {
      setAwaitingFetch(false);
      setKeysetPage((page) => page + 1);
    } else if (loadMore?.isFetching === false && loadMore.hasNextPage === false) {
      setAwaitingFetch(false);
    }
  }, [awaitingFetch, hasCachedNextPage, loadMore?.isFetching, loadMore?.hasNextPage]);

  // Reordering or refiltering makes the current page number meaningless — the
  // rows under it are not the rows that were there before.
  const pageResetKey = JSON.stringify([sortingState, filterValues]);
  const lastPageResetKey = useRef(pageResetKey);
  useEffect(() => {
    if (lastPageResetKey.current === pageResetKey) return;
    lastPageResetKey.current = pageResetKey;
    setKeysetPage(0);
    setAwaitingFetch(false);
    setPaginationState((state) => ({ ...state, pageIndex: 0 }));
  }, [pageResetKey]);

  const commitFilter = (changed: DataTableFilterValues) => {
    const next = { ...filterValues, ...changed };
    for (const key of Object.keys(changed)) {
      if (next[key] === "") delete next[key];
    }
    onFilterChange?.(next);
  };

  const clearFilters = (cleared: DataTableFilter[] = filters) => {
    const next = { ...filterValues };
    for (const filter of cleared) {
      for (const columnId of filter.columnIds ?? [filter.columnId]) {
        delete next[columnId];
      }
    }
    onFilterChange?.(next);
  };

  const isFilterActive = (filter: DataTableFilter) =>
    (filter.columnIds ?? [filter.columnId]).some(
      (columnId) => (filterValues[columnId] ?? "") !== "",
    );
  const hasActiveFilter = filters.some(isFilterActive);
  const hideableColumns = table
    .getAllLeafColumns()
    .filter((column) => column.id !== SELECTION_COLUMN_ID && column.getCanHide());
  // Phone rows place columns by their declared role, so the view menu is a
  // desktop control.
  const showColumnVisibility =
    isDesktop && enableColumnVisibility && hideableColumns.length > 0;
  const nothingToExport = data.length === 0 && !hasActiveFilter;
  // Beside filters the menu keeps its place while the rows load, so nothing slides when they arrive.
  const listActions: DataTableListAction[] =
    exportAs === undefined || (nothingToExport && filters.length === 0)
      ? screenActions
      : [
          {
            key: "export",
            label: t("dataTable.export"),
            icon: FileDown,
            onSelect: () => void exportList(exportAs),
            busy: exporting ? t("dataTable.exporting") : undefined,
            disabled: nothingToExport,
          },
          ...screenActions,
        ];
  const exportList = async (target: DataTableExport<TData>) => {
    setExporting(true);
    try {
      const shown = table.getVisibleLeafColumns().filter(({ id }) => id !== SELECTION_COLUMN_ID && id !== ACTIONS_COLUMN_ID);
      const { downloadTable, exportColumns } = await import("./table-export");
      const sorted = table.getSortedRowModel().rows.map((row) => row.original);
      notifyExport({ fileName: await downloadTable(target, exportColumns(shown, columnLabel), sorted) });
    } catch (error) {
      if (error instanceof Error && error.message === "EXPORT_TOO_LARGE") return notifyExport("tooLarge");
      console.error(error);
      notifyExport("failed");
    } finally {
      setExporting(false);
    }
  };
  const showToolbar =
    filters.length > 0 || showColumnVisibility || listActions.length > 0;
  const columnEntries: ColumnVisibilityEntry[] = showColumnVisibility
    ? hideableColumns.map((column) => ({
        id: column.id,
        label: columnLabel(column),
        visible: column.getIsVisible(),
      }))
    : [];
  const toggleColumn = (id: string, visible: boolean) =>
    table.getColumn(id)?.toggleVisibility(visible);

  const filterControls = (shown: DataTableFilter[], inSheet: boolean) =>
    shown.map((filter) =>
      filter.type === "link" ? null : filter.type === "custom" ? (
        <div key={filter.columnId}>{filter.render}</div>
      ) : filter.type === "dates" ? (
        <DateRangePicker
          key={filter.columnId}
          fromValue={filterValues[filter.columnIds[0]]}
          toValue={filterValues[filter.columnIds[1]]}
          onChange={(from, to) => commitFilter({ [filter.columnIds[0]]: from, [filter.columnIds[1]]: to })}
        />
      ) : filter.type === "toggle" ? (
        <label
          key={filter.columnId}
          className="flex min-h-11 w-fit items-center gap-2 text-sm"
        >
          <Checkbox
            checked={isFilterActive(filter)}
            onCheckedChange={(checked) =>
              commitFilter({ [filter.columnId]: checked ? filter.value : "" })
            }
          />
          {filter.label}
        </label>
      ) : filter.type === "search" ? (
        <DataTableSearchFilter
          key={filter.columnId}
          placeholder={filter.placeholder}
          value={filterValues[filter.columnId] ?? ""}
          delayMs={searchDebounceMs}
          showLabel={inSheet}
          onCommit={(value) => commitFilter({ [filter.columnId]: value })}
        />
      ) : (
        <DataTableSelectFilter
          key={filter.columnId}
          filter={filter}
          value={filterValues[filter.columnId] ?? ""}
          resetLabel={t("dataTable.filterAll")}
          showLabel={inSheet}
          onCommit={(value) => commitFilter({ [filter.columnId]: value })}
        />
      ),
    );

  const chosenWords = (filter: DataTableFilter, value: string): string | undefined => {
    if (filter.type === "select") {
      const label = filter.options.find((option) => option.value === value)?.label;
      return label === undefined
        ? filter.placeholder
        : t("dataTable.filterIs", { name: filter.placeholder, value: label });
    }
    if (filter.type === "toggle") return filter.label;
    if (filter.type === "dates") {
      const [from, to] = filter.columnIds.map((key) => filterValues[key] ?? "") as [string, string];
      if (from !== "" && to !== "") return windowWords({ from, to }, i18n.language);
      return from === ""
        ? t("dataTable.untilDay", { day: formatDate(to, i18n.language) })
        : t("dataTable.fromDay", { day: formatDate(from, i18n.language) });
    }
    return filter.type === "search" ? undefined : filter.chosen;
  };

  // The same places on every list: search, the daily filters, then the rest.
  const searchFilters = filters.filter((filter) => filter.type === "search");
  const otherFilters: DataTableFilter[] = filters.filter((filter) => filter.type !== "search" && filter.type !== "link");
  const dailyFilters = otherFilters.filter((filter) => filter.more !== true).slice(0, TOOLBAR_CONTROLS - Math.min(searchFilters.length, 1));
  const moreFilters = otherFilters.filter((filter) => !dailyFilters.includes(filter));
  const moreCount = moreFilters.filter(isFilterActive).length;
  const chips = filters
    .filter((filter) => filter.type !== "search" && (!isDesktop || !dailyFilters.includes(filter)))
    .flatMap((filter) => {
      const active = isFilterActive(filter);
      const value = filterValues[filter.columnId] ?? (filter.type === "select" ? filter.defaultValue : undefined) ?? "";
      const name = active || value !== "" ? chosenWords(filter, value) : undefined;
      return name === undefined ? [] : [{ filter, name, active }];
    });
  const chipRow = chips.map(({ filter, name, active }) =>
    // The list's own starting choice: said, with nothing to take off.
    !active ? (
      <span key={filter.columnId} data-slot="filter-default" className="text-sm text-muted-foreground">
        {name}
      </span>
    ) : (
      <FilterChip
        key={filter.columnId}
        name={name}
        onClear={() => clearFilters([filter])}
        {...(filter.type === "link" && filter["data-slot"] ? { "data-slot": filter["data-slot"] } : {})}
      />
    ),
  );
  const clearAll = hasActiveFilter && (
    <Button type="button" variant="ghost" size="desktop-sm" onClick={() => clearFilters()}>
      {t("dataTable.clearFilters")}
    </Button>
  );
  const listMenu = listActions.length > 0 && (
    <ListActionsMenu
      actions={listActions}
      columns={columnEntries}
      onToggleColumn={toggleColumn}
    />
  );

  const toolbar = !showToolbar ? null : isDesktop ? (
    <div data-slot="data-table-toolbar" className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {filterControls(searchFilters, false)}
        {filterControls(dailyFilters, false)}

        {moreFilters.length > 0 && (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant={moreCount > 0 ? "secondary" : "outline"}
                  size="desktop-sm"
                >
                  <SlidersHorizontal aria-hidden />
                  {t("dataTable.filters", { count: moreCount })}
                </Button>
              }
            />
            <PopoverContent align="start" data-slot="data-table-filters" className="gap-3 p-3">
              {filterControls(moreFilters, true)}
            </PopoverContent>
          </Popover>
        )}
        {chipRow}
        {clearAll}
      </div>

      {listMenu === false
        ? showColumnVisibility && <ColumnVisibilityMenu entries={columnEntries} onToggle={toggleColumn} />
        : listMenu}
    </div>
  ) : (
    <div data-slot="data-table-toolbar" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {searchFilters.length > 0 && (
          <div className="min-w-0 flex-1">{filterControls(searchFilters, false)}</div>
        )}
        {otherFilters.length > 0 && (
          <DataTablePhoneFilters
            activeCount={otherFilters.filter(isFilterActive).length}
            open={filtersOpen}
            onOpenChange={setFiltersOpen}
            onClear={() => clearFilters(otherFilters)}
          >
            {filterControls(otherFilters, true)}
          </DataTablePhoneFilters>
        )}
        {listMenu !== false && <div className="ml-auto">{listMenu}</div>}
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {chipRow}
          {chips.filter(({ active }) => active).length > 1 && clearAll}
        </div>
      )}
    </div>
  );

  if (data.length === 0) {
    if (toolbar === null) {
      return emptyState ?? null;
    }

    return (
      <div className="flex flex-col gap-3">
        {toolbar}
        {emptyState}
      </div>
    );
  }

  const modelRows = table.getRowModel().rows;
  // Under a cursor the table holds every page fetched so far; the pager shows
  // one slice of it at a time.
  const rows = loadMore
    ? modelRows.slice(keysetStart, keysetStart + keysetPageSize)
    : modelRows;
  const selectedCount = table.getSelectedRowModel().rows.length;
  // A list that fits on one page has no page to turn. Measured against the
  // page size the screen started with, so choosing a larger one keeps the
  // control that undoes it.
  const showPager = pagination
    ? data.length > (pagination.defaultPageSize ?? DEFAULT_PAGE_SIZE)
    : loadMore !== undefined &&
      (keysetPage > 0 || hasCachedNextPage || loadMore.hasNextPage || awaitingFetch);

  const canOpen = (row: TData) => activateRow !== undefined && primaryColumn?.opens?.(row) !== false;

  const renderCell = (
    cell: Cell<TData, unknown>,
    content: ReactNode = flexRender(cell.column.columnDef.cell, cell.getContext()),
    opensRow: boolean = cell.column.id === primaryColumnId,
  ) => {
    if (cell.column.id === ACTIONS_COLUMN_ID) {
      return (
        <RowActionsMenu
          actions={rowActions?.(cell.row.original) ?? []}
          row={cell.row.original}
        />
      );
    }

    if (!opensRow || activateRow === undefined || !canOpen(cell.row.original)) {
      return content;
    }

    return (
      <button
        type="button"
        className="text-left font-medium underline-offset-4 hover:underline focus-visible:underline"
        aria-haspopup={rowViewer ? "dialog" : undefined}
        onClick={() => activateRow(cell.row.original)}
      >
        {content}
      </button>
    );
  };

  return (
    <div data-slot="data-table" className="flex flex-col gap-3">
      {toolbar}

      {isDesktop ? (
        <div
          data-slot="data-table-shell"
          className="overflow-hidden rounded-lg border"
        >
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-muted">
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead
                      key={header.id}
                      aria-sort={ariaSort(header.column)}
                      className={header.column.columnDef.meta?.align === "right" ? "text-right" : undefined}
                    >
                      {header.isPlaceholder ? null : isSortable(header.column) ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="desktop-sm"
                          // A long label wraps rather than pushing the row
                          // actions out of the card (#436).
                          className={cn(
                            "h-auto min-h-11 whitespace-normal desktop:h-auto desktop:min-h-8 desktop:py-1",
                            header.column.columnDef.meta?.align === "right" ? "-mr-2.5 text-right" : "-ml-2.5 text-left",
                          )}
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                          <SortIndicator direction={header.column.getIsSorted()} />
                        </Button>
                      ) : (
                        flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )
                      )}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                // A mouse may open the row from any plain part of it. The
                // keyboard and a screen reader use the button in the primary
                // cell, so a row stays one tab stop and keeps its table role.
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() ? "selected" : undefined}
                  className={canOpen(row.original) ? "cursor-pointer" : "hover:bg-transparent"}
                  onClick={
                    canOpen(row.original)
                      ? (event) => {
                          if (isPlainRowClick(event)) activateRow?.(row.original);
                        }
                      : undefined
                  }
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      data-row-controls={
                        cell.column.id === ACTIONS_COLUMN_ID || cell.column.id === SELECTION_COLUMN_ID ? "" : undefined
                      }
                      className={
                        cell.column.id === ACTIONS_COLUMN_ID
                          ? "w-0 text-right"
                          : cell.column.columnDef.meta?.align === "right"
                            ? "text-right"
                            : undefined
                      }
                    >
                      {renderCell(cell)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <ul data-slot="data-table-list" className="flex flex-col">
          {rows.map((row) => (
            <DataTablePhoneRow
              key={row.id}
              cells={row.getVisibleCells()}
              selected={row.getIsSelected()}
              renderCell={renderCell}
              actions={
                rowActions && (
                  <RowActionsMenu
                    actions={rowActions(row.original)}
                    row={row.original}
                    // A row with nothing to offer keeps the column, so values
                    // and badges stay aligned down the list, unless a button
                    // of its own already stands there.
                    placeholder={
                      <span
                        aria-hidden
                        className="size-11 shrink-0 group-has-[[data-slot=data-table-row-status]_[data-slot=button]]/row:hidden"
                      />
                    }
                  />
                )
              }
            />
          ))}
        </ul>
      )}

      {showPager && pagination ? (
        <DataTableFooter
          mode={{ kind: "counted", table }}
          selectedCount={selectedCount}
          enableRowSelection={enableRowSelection}
        />
      ) : showPager && loadMore ? (
        <DataTableFooter
          mode={{
            kind: "keyset",
            page: keysetPage,
            busy: loadMore.isFetching || awaitingFetch,
            canPrevious: keysetPage > 0,
            canNext: hasCachedNextPage || loadMore.hasNextPage,
            onPrevious: () => setKeysetPage((page) => Math.max(page - 1, 0)),
            onNext: () => {
              if (hasCachedNextPage) {
                setKeysetPage((page) => page + 1);
                return;
              }
              if (loadMore.hasNextPage) {
                setAwaitingFetch(true);
                loadMore.onLoadMore();
              }
            },
          }}
          selectedCount={selectedCount}
          enableRowSelection={enableRowSelection}
        />
      ) : (
        enableRowSelection && (
          <p className="text-xs text-muted-foreground">
            {t("dataTable.selectedCount", { count: selectedCount })}
          </p>
        )
      )}

      {rowViewer && (
        <DataTableRowPanel
          viewer={rowViewer}
          state={viewerState}
          onClose={() =>
            setViewerState((current) =>
              current === undefined ? current : { ...current, open: false },
            )
          }
        />
      )}
    </div>
  );
}

const CONTROLS =
  "a, button, input, select, textarea, label, summary, [role=button], [role=link], [role=checkbox], [role=switch], [role^=menu], [role=combobox], [contenteditable], [data-row-controls]";

/** A click on the row itself: not on a control in it, in a menu it opened, or at the end of selecting text. */
function isPlainRowClick({ target, currentTarget }: MouseEvent<HTMLTableRowElement>): boolean {
  // A menu or dialog drawn elsewhere on the page still sends its clicks here through React.
  if (!(target instanceof Element) || !currentTarget.contains(target)) return false;
  if (target.closest(CONTROLS) !== null) return false;
  return window.getSelection()?.isCollapsed !== false;
}

interface DataTableViewerState<TData> {
  row: TData;
  open: boolean;
}

/** The record behind a row, in the same side panel (a bottom sheet on a phone) every record is read in. */
function DataTableRowPanel<TData>({
  viewer,
  state,
  onClose,
}: {
  viewer: DataTableRowViewer<TData>;
  state: DataTableViewerState<TData> | undefined;
  onClose: () => void;
}) {
  const { description, fullScreen, actions, menu } = viewer;
  const decisions = state === undefined ? null : actions?.(state.row, { close: onClose });
  const more = state === undefined ? [] : (menu?.(state.row, { close: onClose }) ?? []);

  return (
    <RecordSheet open={state?.open === true} onClose={onClose}>
      {state !== undefined && (
        <>
          <SheetHeader className="pr-12">
            <SheetTitle>{viewer.title(state.row)}</SheetTitle>
            {description && <SheetDescription>{description(state.row)}</SheetDescription>}
          </SheetHeader>
          <div className="flex flex-col gap-4 px-4 pb-4 text-sm">{viewer.render(state.row)}</div>
          {(fullScreen || decisions || more.length > 0) && (
            <SheetFooter className="sticky bottom-0 z-20 border-t bg-popover">
              {(fullScreen || more.length > 0) && (
                <div className="flex flex-wrap items-center gap-2">
                  {fullScreen && (
                    <Button
                      type="button"
                      variant={decisions ? "outline" : "default"}
                      className="min-h-11 flex-1"
                      onClick={() => fullScreen.onOpen(state.row)}
                    >
                      {fullScreen.label}
                    </Button>
                  )}
                  <RecordPanelMenu
                    items={more.map((action) => ({ ...action, onSelect: () => action.onSelect(state.row) }))}
                  />
                </div>
              )}
              {decisions}
            </SheetFooter>
          )}
        </>
      )}
    </RecordSheet>
  );
}

/**
 * One phone list row: a title that may take two lines and one line of facts,
 * divided from its neighbours by a 1 px line, no card border. Each slot takes the columns that declared its role, in column
 * order unless a column sets `phoneOrder`, so every list on a phone reads the
 * same way.
 */
function DataTablePhoneRow<TData>({
  cells,
  selected,
  renderCell,
  actions,
}: {
  cells: Cell<TData, unknown>[];
  selected: boolean;
  renderCell: (cell: Cell<TData, unknown>, content?: ReactNode, opensRow?: boolean) => ReactNode;
  actions: ReactNode;
}) {
  const selectionCell = cells.find((cell) => cell.column.id === SELECTION_COLUMN_ID);
  const slot = (role: DataTablePhoneRole) =>
    cells
      .flatMap((cell) => {
        if (cell.column.id === SELECTION_COLUMN_ID || cell.column.id === ACTIONS_COLUMN_ID) {
          return [];
        }
        if (cell.column.columnDef.meta?.phone !== role) return [];
        const content = phoneContent(cell);
        return content === null ? [] : [{ cell, content }];
      })
      .sort(
        (a, b) =>
          (a.cell.column.columnDef.meta?.phoneOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.cell.column.columnDef.meta?.phoneOrder ?? Number.MAX_SAFE_INTEGER),
      );

  const title = slot("title");
  const meta = slot("meta");
  const value = slot("value");
  const status = slot("status");

  return (
    <li
      data-slot="data-table-row"
      data-state={selected ? "selected" : undefined}
      className="group/row flex min-h-15 items-center gap-3 border-b border-border py-2 data-[state=selected]:bg-muted/50"
    >
      {selectionCell &&
        flexRender(selectionCell.column.columnDef.cell, selectionCell.getContext())}
      {/*
        The end column may take at most half of the space between the checkbox
        and the ⋯ menu, so a long status (a cancellation's reason, a month
        name) wraps there instead of squeezing the title to zero width (#300).
      */}
      <div data-slot="data-table-row-body" className="flex min-w-0 flex-1 items-center gap-3">
        <div data-slot="data-table-row-main" className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div data-slot="data-table-row-title" className="line-clamp-2 min-w-0 text-sm font-semibold wrap-break-word">
            {/* The title opens the row even when the desktop table opens it from another column. */}
            {title.map(({ cell, content }, index) => (
              <span key={cell.id}>{renderCell(cell, content, index === 0)}</span>
            ))}
          </div>
          {meta.length > 0 && (
            <div
              data-slot="data-table-row-meta"
              // Cells laid out for the table (flex stacks, wrapping text) still
              // read as one line here, cut with an ellipsis. A row made tall by
              // its buttons has the height to say all of it.
              className={cn(
                "min-w-0 text-xs text-muted-foreground [&_*]:inline",
                !meta.some(({ cell }) => cell.column.columnDef.meta?.phoneWrap) &&
                  "truncate [&_*]:whitespace-nowrap group-has-[[data-slot=data-table-row-status]_[data-slot=button]]/row:whitespace-normal group-has-[[data-slot=data-table-row-status]_[data-slot=button]]/row:[&_*]:whitespace-normal",
              )}
            >
              {meta.map(({ cell, content }, index) => (
                <span key={cell.id}>
                  {index > 0 && <span aria-hidden> · </span>}
                  {content}
                </span>
              ))}
            </div>
          )}
        </div>
        {(value.length > 0 || status.length > 0) && (
          <div
            data-slot="data-table-row-end"
            className="flex max-w-1/2 min-w-0 flex-col items-end gap-1 text-right"
          >
            {value.length > 0 && (
              <div
                data-slot="data-table-row-value"
                className="text-sm font-semibold whitespace-nowrap tabular-nums"
              >
                {value.map(({ cell, content }) => (
                  <span key={cell.id}>{content}</span>
                ))}
              </div>
            )}
            {status.length > 0 && (
              <div
                data-slot="data-table-row-status"
                // Badges and buttons are one-line pills elsewhere; here they wrap
                // too, so nothing pokes out over the title. A wrapped button
                // grows from its 44 px touch target, never below it.
                className="flex max-w-full min-w-0 flex-col items-end gap-1 text-left text-xs wrap-anywhere text-muted-foreground [&_[data-slot=badge]]:h-auto [&_[data-slot=badge]]:whitespace-normal [&_[data-slot=button]]:h-auto [&_[data-slot=button]]:min-h-11 [&_[data-slot=button]]:py-1 [&_[data-slot=button]]:whitespace-normal"
              >
                {status.map(({ cell, content }) => (
                  <span key={cell.id}>{content}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {actions}
    </li>
  );
}

/**
 * What a cell shows in a phone row, or `null` to leave its slot out. A blank
 * accessor value counts as empty, so a missing date or counterparty drops out
 * of the meta line instead of printing "–" between two separators.
 */
function phoneContent<TData>(cell: Cell<TData, unknown>): ReactNode | null {
  const meta = cell.column.columnDef.meta;
  if (meta?.phoneText !== undefined) {
    const text = meta.phoneText(cell.row.original);
    return text === undefined || text === null || text === "" ? null : text;
  }
  if (cell.column.accessorFn !== undefined) {
    const value = cell.getValue();
    if (value === null || value === undefined || value === "") return null;
  }
  return flexRender(cell.column.columnDef.cell, cell.getContext());
}

/**
 * Phone filters: one "Filters (n)" button above the list, opening a bottom
 * sheet with the same controls the desktop toolbar shows, so five filters
 * never stack in front of the first row.
 */
export function DataTablePhoneFilters({
  activeCount,
  open,
  onOpenChange,
  onClear,
  children,
}: {
  activeCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClear: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <>
      <Button type="button" variant="outline" onClick={() => onOpenChange(true)}>
        <SlidersHorizontal aria-hidden />
        {t("dataTable.filters", { count: activeCount })}
      </Button>
      <Drawer open={open} onOpenChange={onOpenChange} swipeDirection="down">
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>{t("dataTable.filtersTitle")}</DrawerTitle>
          </DrawerHeader>
          <div
            data-slot="data-table-filters"
            className="flex flex-col gap-4 overflow-y-auto px-4 py-4"
          >
            {children}
          </div>
          <DrawerFooter className="flex-row">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={activeCount === 0}
              onClick={onClear}
            >
              {t("dataTable.clearFilters")}
            </Button>
            <DrawerClose render={<Button type="button" className="flex-1" />}>
              {t("dataTable.showResults")}
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </>
  );
}

/** One filter that is on, named, with the way to take it off. */
export function FilterChip({
  name,
  onClear,
  ...rest
}: {
  name: string;
  onClear: () => void;
  "data-slot"?: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="secondary"
      size="desktop-sm"
      data-slot="filter-chip"
      {...rest}
      aria-label={t("dataTable.clearFilter", { name })}
      onClick={onClear}
    >
      {name}
      <X aria-hidden />
    </Button>
  );
}

/** What can be done to the whole list, and which columns it shows, behind one "…". */
function ListActionsMenu({
  actions,
  columns,
  onToggleColumn,
}: {
  actions: DataTableListAction[];
  columns: ColumnVisibilityEntry[];
  onToggleColumn: (id: string, visible: boolean) => void;
}) {
  const { t } = useTranslation();
  const busy = actions.find((action) => action.busy !== undefined)?.busy;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size={busy === undefined ? "desktop-icon-sm" : "desktop-sm"}
            {...(busy === undefined ? { "aria-label": t("dataTable.listActions") } : {})}
            data-slot="list-actions"
          />
        }
      >
        {busy ?? <MoreHorizontal aria-hidden />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.key}
            disabled={action.busy !== undefined || action.disabled === true}
            onClick={action.onSelect}
          >
            {action.icon && <action.icon aria-hidden />}
            {action.label}
          </DropdownMenuItem>
        ))}
        {columns.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <ColumnChoices entries={columns} onToggle={onToggleColumn} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Two honest footers behind one layout. A fully-loaded table knows how many
 * pages there are and offers jumps to the ends; a cursor read knows only that
 * something may follow, so it counts up and offers one step either way
 * (ADR-0003).
 */
type DataTableFooterMode<TData> =
  | { kind: "counted"; table: TanStackTable<TData> }
  | {
      kind: "keyset";
      page: number;
      busy: boolean;
      canPrevious: boolean;
      canNext: boolean;
      onPrevious: () => void;
      onNext: () => void;
    };

function DataTableFooter<TData>({
  mode,
  selectedCount,
  enableRowSelection,
}: {
  mode: DataTableFooterMode<TData>;
  selectedCount: number;
  enableRowSelection: boolean;
}) {
  const { t } = useTranslation();
  const rowsPerPageId = useId();
  const pageSizeItems = PAGE_SIZE_OPTIONS.map((size) => ({
    value: String(size),
    label: String(size),
  }));

  const counted = mode.kind === "counted" ? mode.table : undefined;
  const position =
    counted === undefined
      ? t("dataTable.page", { page: mode.kind === "keyset" ? mode.page + 1 : 1 })
      : t("dataTable.pageOf", {
          page: counted.getState().pagination.pageIndex + 1,
          pages: Math.max(counted.getPageCount(), 1),
        });

  const canPrevious =
    counted === undefined
      ? mode.kind === "keyset" && mode.canPrevious
      : counted.getCanPreviousPage();
  const canNext =
    counted === undefined
      ? mode.kind === "keyset" && mode.canNext
      : counted.getCanNextPage();
  const busy = mode.kind === "keyset" && mode.busy;

  const goPrevious = () =>
    counted === undefined
      ? mode.kind === "keyset" && mode.onPrevious()
      : counted.previousPage();
  const goNext = () =>
    counted === undefined
      ? mode.kind === "keyset" && mode.onNext()
      : counted.nextPage();

  return (
    <div className="flex items-center justify-between gap-4">
      {enableRowSelection && (
        <div className="hidden flex-1 text-sm text-muted-foreground lg:flex">
          {t("dataTable.selectedCount", { count: selectedCount })}
        </div>
      )}

      <div className="flex w-full items-center gap-8 lg:w-fit">
        {counted !== undefined && (
          <div className="hidden items-center gap-2 lg:flex">
            <Label htmlFor={rowsPerPageId} className="text-sm font-medium">
              {t("dataTable.rowsPerPage")}
            </Label>
            <Select
              items={pageSizeItems}
              value={String(counted.getState().pagination.pageSize)}
              onValueChange={(value: string | null) => {
                if (value !== null) {
                  counted.setPageSize(Number(value));
                }
              }}
            >
              <SelectTrigger size="desktop-sm" className="w-20" id={rowsPerPageId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent side="top">
                {pageSizeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="flex w-fit items-center justify-center text-sm font-medium">
          {position}
        </div>

        <div className="ml-auto flex items-center gap-2 lg:ml-0">
          {/* No jump to the last page under a cursor: nothing knows where it is. */}
          {counted !== undefined && (
            <Button
              type="button"
              variant="outline"
              size="desktop-icon-sm"
              className="hidden lg:flex"
              aria-label={t("dataTable.firstPage")}
              disabled={!canPrevious}
              onClick={() => counted.setPageIndex(0)}
            >
              <ChevronsLeft aria-hidden />
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="desktop-icon-sm"
            aria-label={t("dataTable.previousPage")}
            disabled={!canPrevious || busy}
            onClick={goPrevious}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="desktop-icon-sm"
            aria-label={t("dataTable.nextPage")}
            disabled={!canNext || busy}
            onClick={goNext}
          >
            <ChevronRight aria-hidden />
          </Button>
          {counted !== undefined && (
            <Button
              type="button"
              variant="outline"
              size="desktop-icon-sm"
              className="hidden lg:flex"
              aria-label={t("dataTable.lastPage")}
              disabled={!canNext}
              onClick={() => counted.setPageIndex(counted.getPageCount() - 1)}
            >
              <ChevronsRight aria-hidden />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function RowActionsMenu<TData>({
  actions,
  row,
  className,
  placeholder = null,
}: {
  actions: DataTableRowAction<TData>[];
  row: TData;
  className?: string;
  /** Rendered instead of the menu when the row offers no action. */
  placeholder?: ReactNode;
}) {
  const { t } = useTranslation();

  if (actions.length === 0) return placeholder;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="desktop-icon-sm"
            aria-label={t("dataTable.actions")}
            className={className}
          />
        }
      >
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.key}
            {...(action.destructive ? { variant: "destructive" as const } : {})}
            onClick={() => action.onSelect(row)}
          >
            {action.icon && <action.icon aria-hidden />}
            <span className="min-w-0 truncate">{action.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ColumnVisibilityEntry {
  id: string;
  label: string;
  visible: boolean;
}

function ColumnVisibilityMenu({
  entries,
  onToggle,
  className,
}: {
  entries: ColumnVisibilityEntry[];
  onToggle: (id: string, visible: boolean) => void;
  className?: string | undefined;
}) {
  const { t } = useTranslation();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button type="button" variant="outline" size="desktop-sm" className={className}>
            <SlidersHorizontal aria-hidden />
            {t("dataTable.view")}
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <ColumnChoices entries={entries} onToggle={onToggle} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ColumnChoices({
  entries,
  onToggle,
}: {
  entries: ColumnVisibilityEntry[];
  onToggle: (id: string, visible: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{t("dataTable.columns")}</DropdownMenuLabel>
      {entries.map((entry) => (
        <DropdownMenuCheckboxItem
          key={entry.id}
          closeOnClick={false}
          checked={entry.visible}
          onCheckedChange={(checked) => onToggle(entry.id, checked)}
        >
          {entry.label}
        </DropdownMenuCheckboxItem>
      ))}
    </DropdownMenuGroup>
  );
}

/** TanStack's own rule: an explicit `id`, else the accessor key. */
function columnDefId<TData>(column: ColumnDef<TData>, index: number): string {
  if (column.id !== undefined) return column.id;
  if ("accessorKey" in column && column.accessorKey !== undefined) {
    return String(column.accessorKey);
  }
  return String(index);
}

function DataTableSearchFilter({
  placeholder,
  value,
  delayMs,
  showLabel,
  onCommit,
}: {
  placeholder: string;
  value: string;
  delayMs: number;
  /** In the filters sheet or window every control carries a visible label. */
  showLabel: boolean;
  onCommit: (value: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const debounced = useDebounce(draft, delayMs);
  const committed = useRef(value);

  useEffect(() => {
    if (value === committed.current) {
      return;
    }
    committed.current = value;
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (debounced === committed.current) {
      return;
    }
    committed.current = debounced;
    onCommit(debounced);
  }, [debounced, onCommit]);

  const input = (
    <Input
      type="search"
      id={id}
      aria-label={placeholder}
      placeholder={placeholder}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      className={cn("w-full text-ellipsis desktop:h-8", !showLabel && "sm:w-64")}
    />
  );

  if (!showLabel) return input;

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{placeholder}</Label>
      {input}
    </div>
  );
}

export function DataTableSelectFilter({
  filter,
  value,
  resetLabel,
  showLabel,
  onCommit,
}: {
  filter: Extract<DataTableFilter, { type: "select" }>;
  value: string;
  resetLabel: string;
  /** In the filters sheet or window a picked value would otherwise lose what it filters. */
  showLabel: boolean;
  onCommit: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const shown = value === "" ? filter.defaultValue : value;
  const chosen = filter.options.find((option) => option.value === shown)?.label;
  const select = (
    <Select
      items={filter.options}
      value={value === "" ? (filter.defaultValue ?? null) : value}
      onValueChange={(next) => onCommit(next === filter.defaultValue ? "" : (next ?? ""))}
    >
      <SelectTrigger
        size="desktop-sm"
        id={id}
        aria-label={filter.placeholder}
        className={cn("w-full", !showLabel && "sm:w-auto sm:min-w-32 sm:max-w-72", !showLabel && value !== "" && "bg-secondary")}
      >
        {showLabel || chosen === undefined ? (
          <SelectValue placeholder={showLabel ? resetLabel : filter.placeholder} />
        ) : (
          // Closed, the control still says what it filters, not only to what.
          <SelectValue>{() => t("dataTable.filterIs", { name: filter.placeholder, value: chosen })}</SelectValue>
        )}
      </SelectTrigger>
      <SelectContent>
        {filter.defaultValue === undefined && <SelectItem value={null}>{resetLabel}</SelectItem>}
        {filter.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  if (!showLabel) return select;

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{filter.placeholder}</Label>
      {select}
    </div>
  );
}

function RowActivationBoundary({ children }: { children: ReactNode }) {
  return (
    <span
      className="flex items-center"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
    </span>
  );
}

function SortIndicator({ direction }: { direction: false | "asc" | "desc" }) {
  if (direction === "asc") {
    return <ArrowUp aria-hidden />;
  }
  if (direction === "desc") {
    return <ArrowDown aria-hidden />;
  }
  return <ChevronsUpDown aria-hidden className="opacity-50" />;
}

function isSortable<TData>(column: Column<TData, unknown>): boolean {
  return column.columnDef.enableSorting === true && column.getCanSort();
}

function ariaSort<TData>(
  column: Column<TData, unknown>,
): "ascending" | "descending" | "none" | undefined {
  if (!isSortable(column)) {
    return undefined;
  }
  const direction = column.getIsSorted();
  if (direction === "asc") {
    return "ascending";
  }
  if (direction === "desc") {
    return "descending";
  }
  return "none";
}

function columnLabel<TData>(column: Column<TData, unknown>): string {
  const { meta, header } = column.columnDef;
  return meta?.label ?? (typeof header === "string" ? header : column.id);
}

function useDesktopMediaQuery() {
  const [isDesktop, setIsDesktop] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) {
      return true;
    }

    return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (!window.matchMedia) {
      return;
    }

    const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const handleChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);

    setIsDesktop(mediaQuery.matches);
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  return isDesktop;
}
