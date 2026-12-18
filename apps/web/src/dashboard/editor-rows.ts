import type { DashboardRowData } from "@routiq/contracts";
import { type DashboardRow, type DashboardWidget, type RowLayout } from "./widgets.js";

/**
 * The dashboard editor's rows (#770 slice 2): each with an id of its own for
 * dragging, the widgets it holds in order, and, for two widgets, which way
 * they share the row. Pure, so the moves are tested without a browser.
 */
export interface EditorRow {
  id: string;
  /** For two widgets: a lead and a side, or two halves. One fills the row, three take thirds. */
  pair: "lead" | "halves";
  widgets: DashboardWidget[];
}

/** A row holds at most this many widgets, as the widest layout (thirds) does. */
export const MAX_ROW_WIDGETS = 3;

export function rowLayout(row: Pick<EditorRow, "pair" | "widgets">): RowLayout {
  switch (row.widgets.length) {
    case 1:
      return "full";
    case 2:
      return row.pair;
    default:
      return "thirds";
  }
}

let rowCounter = 0;
export function newRowId(): string {
  rowCounter += 1;
  return `row-${rowCounter}`;
}

/** The editor's starting rows, from a dashboard as the viewer sees it. */
export function editorRows(rows: readonly DashboardRow[]): EditorRow[] {
  return rows.map((row) => ({
    id: newRowId(),
    pair: row.layout === "halves" ? "halves" : "lead",
    widgets: row.widgets.map((placement) => placement.widget),
  }));
}

/** What save-my-dashboard stores: the rows that hold a widget, each with its layout. */
export function rowsToSave(rows: readonly EditorRow[]): DashboardRowData[] {
  return rows
    .filter((row) => row.widgets.length > 0)
    .map((row) => ({ layout: rowLayout(row), widgets: [...row.widgets] }));
}

/** The editor's rows as the Overview would draw them, for the preview. */
export function previewRow(row: EditorRow): DashboardRow {
  return { layout: rowLayout(row), widgets: row.widgets.map((widget) => ({ widget })) };
}

export function placedWidgets(rows: readonly EditorRow[]): Set<DashboardWidget> {
  return new Set(rows.flatMap((row) => row.widgets));
}

export function rowOf(rows: readonly EditorRow[], widget: DashboardWidget): EditorRow | undefined {
  return rows.find((row) => row.widgets.includes(widget));
}

/**
 * Moves a widget to a row, before the widget at `index` (the end when
 * omitted). A row already holding three takes no more: the rows come back
 * unchanged.
 */
export function moveWidget(
  rows: readonly EditorRow[],
  widget: DashboardWidget,
  toRowId: string,
  index?: number,
): EditorRow[] {
  const from = rowOf(rows, widget);
  const to = rows.find((row) => row.id === toRowId);
  if (from === undefined || to === undefined) return [...rows];
  if (from.id !== to.id && to.widgets.length >= MAX_ROW_WIDGETS) return [...rows];
  return rows.map((row) => {
    const without = row.widgets.filter((candidate) => candidate !== widget);
    if (row.id !== toRowId) return row.id === from.id ? { ...row, widgets: without } : row;
    const at = index === undefined ? without.length : Math.max(0, Math.min(index, without.length));
    return { ...row, widgets: [...without.slice(0, at), widget, ...without.slice(at)] };
  });
}

/** Moves a row to another place in the order. */
export function moveRow(rows: readonly EditorRow[], rowId: string, toIndex: number): EditorRow[] {
  const from = rows.findIndex((row) => row.id === rowId);
  if (from < 0) return [...rows];
  const next = [...rows];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return [...rows];
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved);
  return next;
}

/** Takes a widget off the dashboard; a row left empty goes with it. */
export function removeWidget(rows: readonly EditorRow[], widget: DashboardWidget): EditorRow[] {
  return dropEmptyRows(rows.map((row) => ({ ...row, widgets: row.widgets.filter((candidate) => candidate !== widget) })));
}

/** Puts a widget not yet on the dashboard on a row of its own, at the bottom. */
export function addWidget(rows: readonly EditorRow[], widget: DashboardWidget): EditorRow[] {
  if (placedWidgets(rows).has(widget)) return [...rows];
  return [...rows, { id: newRowId(), pair: "lead", widgets: [widget] }];
}

export function setPair(rows: readonly EditorRow[], rowId: string, pair: EditorRow["pair"]): EditorRow[] {
  return rows.map((row) => (row.id === rowId ? { ...row, pair } : row));
}

export function dropEmptyRows(rows: readonly EditorRow[]): EditorRow[] {
  return rows.filter((row) => row.widgets.length > 0);
}
