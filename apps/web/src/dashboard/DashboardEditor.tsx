import { useId, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DASHBOARD_NAME_MAX, type RemoveMyDashboardPayload, type SaveMyDashboardPayload } from "@routiq/contracts";
import { FilterChips } from "@/components/filter-chips";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { notifyCommandError, notifyCommandSuccess } from "@/lib/notify.js";
import { cn } from "@/lib/utils";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { useCommandLabel } from "../commands/labels.js";
import {
  addWidget,
  dropEmptyRows,
  editorRows,
  MAX_ROW_WIDGETS,
  moveRow,
  moveWidget,
  placedWidgets,
  removeWidget,
  rowLayout,
  rowOf,
  rowsToSave,
  setPair,
  type EditorRow,
} from "./editor-rows.js";
import { DASHBOARD_WIDGETS, type DashboardRow, type DashboardWidget, type RowLayout } from "./widgets.js";

/** Each row layout's columns on a wide screen, as the Overview draws them (dashboards.html). */
const ROW_CLASS: Record<RowLayout, string> = {
  full: "",
  lead: "lg:grid-cols-[1.35fr_1fr]",
  halves: "lg:grid-cols-2",
  thirds: "lg:grid-cols-3",
};

export interface DashboardEditorProps {
  /** One of the viewer's own dashboards to change, or none: saving makes a new one. */
  mine?: { id: string; name: string; version: number } | undefined;
  /** The rows the editor starts from: the dashboard being changed, or the ready-made one being copied. */
  rows: readonly DashboardRow[];
  /** The name a new dashboard starts with. */
  name: string;
  /** The widgets this viewer may place. */
  available: readonly DashboardWidget[];
  client?: CommandClient | undefined;
  /** After a save: the dashboard's id, to show it. */
  onSaved: (id: string) => void;
  /** After a removal. */
  onRemoved: () => void;
  onCancel: () => void;
}

type DragData = { type: "row" } | { type: "widget"; widget: DashboardWidget };

function dragData(value: unknown): DragData | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const type = (value as { type?: unknown }).type;
  return type === "row" || type === "widget" ? (value as DragData) : undefined;
}

const isWidget = (id: UniqueIdentifier): id is DashboardWidget =>
  typeof id === "string" && (DASHBOARD_WIDGETS as readonly string[]).includes(id);

/**
 * A row moves among rows; a widget lands on the widget under the pointer, or
 * on the row it is over when no widget is. The keyboard has no pointer: the
 * nearest one wins.
 */
const collisions: CollisionDetection = (args) => {
  const active = dragData(args.active.data.current);
  if (active?.type === "row") {
    return closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter((container) => dragData(container.data.current)?.type === "row"),
    });
  }
  const widgets = args.droppableContainers.filter((container) => dragData(container.data.current)?.type === "widget");
  if (args.pointerCoordinates !== null) {
    const overWidget = pointerWithin({ ...args, droppableContainers: widgets });
    if (overWidget.length > 0) return overWidget;
    const rows = args.droppableContainers.filter((container) => dragData(container.data.current)?.type === "row");
    const overRow = pointerWithin({ ...args, droppableContainers: rows });
    if (overRow.length > 0) return overRow;
  }
  return closestCenter({ ...args, droppableContainers: widgets });
};

/**
 * The arrow keys move a row among rows and a widget among widgets. Without
 * this a row's Up would land on a widget inside it, where a phone stacks them.
 */
const keyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const { droppableContainers, active } = args.context;
  const type = dragData(active?.data.current)?.type;
  // Only what the getter reads: the enabled containers and a lookup by id.
  const sameType = {
    getEnabled: () =>
      droppableContainers.getEnabled().filter((container) => dragData(container.data.current)?.type === type),
    get: (id: UniqueIdentifier | null | undefined) => droppableContainers.get(id),
  } as unknown as typeof droppableContainers;
  return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableContainers: sameType } });
};

/**
 * Builds or changes one of the viewer's own dashboards (#770 slice 2): drag a
 * widget to another place or row (a row holds up to three), drag a row by its
 * handle, take widgets off or put them back, name it, save. Mouse, touch and
 * keyboard all drag. Saving a ready-made one keeps a copy of the viewer's own.
 */
export function DashboardEditor({
  mine,
  rows: startRows,
  name: startName,
  available,
  client = commandClient,
  onSaved,
  onRemoved,
  onCancel,
}: DashboardEditorProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const nameId = useId();
  const [rows, setRows] = useState(() => editorRows(startRows));
  const [name, setName] = useState(mine?.name ?? startName);
  const [dragging, setDragging] = useState<UniqueIdentifier | null>(null);
  // The rows as they were when a drag began: a cancel, or a drop a full row refuses, puts them back.
  const [beforeDrag, setBeforeDrag] = useState<EditorRow[] | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dashboardId] = useState(() => mine?.id ?? crypto.randomUUID());
  const [saveIntent] = useState(() => createCommandIntent<SaveMyDashboardPayload>(client, "save-my-dashboard", 1));
  const [removeIntent] = useState(() =>
    createCommandIntent<RemoveMyDashboardPayload>(client, "remove-my-dashboard", 1),
  );

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: keyboardCoordinates }),
  );

  const widgetName = (widget: DashboardWidget) => t(`dashboard.widgets.${widget}.title`);
  const rowNumber = (id: UniqueIdentifier) => rows.findIndex((row) => row.id === id) + 1;
  const describe = (id: UniqueIdentifier) =>
    isWidget(id) ? widgetName(id) : t("dashboard.editor.row", { number: rowNumber(id) });
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("dashboard.editor.dnd.picked", { item: describe(active.id) }),
    onDragOver: ({ active, over }) =>
      over === null ? undefined : t("dashboard.editor.dnd.over", { item: describe(active.id), target: describe(over.id) }),
    onDragEnd: ({ active, over }) =>
      over === null
        ? t("dashboard.editor.dnd.cancelled", { item: describe(active.id) })
        : t("dashboard.editor.dnd.dropped", { item: describe(active.id), target: describe(over.id) }),
    onDragCancel: ({ active }) => t("dashboard.editor.dnd.cancelled", { item: describe(active.id) }),
  };

  function target(over: DragOverEvent["over"]): { rowId: string; index?: number } | undefined {
    if (over === null) return undefined;
    if (isWidget(over.id)) {
      const row = rowOf(rows, over.id);
      return row === undefined ? undefined : { rowId: row.id, index: row.widgets.indexOf(over.id) };
    }
    return { rowId: String(over.id) };
  }

  function onDragStart(event: DragStartEvent) {
    setDragging(event.active.id);
    setBeforeDrag(rows);
  }

  function restore() {
    if (beforeDrag !== null) setRows(beforeDrag);
  }

  function onDragCancel() {
    setDragging(null);
    restore();
    setBeforeDrag(null);
  }

  // A widget crossing into another row joins it as it moves, so the rows make room under the pointer.
  function onDragOver(event: DragOverEvent) {
    const { active } = event;
    if (!isWidget(active.id)) return;
    const to = target(event.over);
    const from = rowOf(rows, active.id);
    if (to === undefined || from === undefined || from.id === to.rowId) return;
    setRows((current) => moveWidget(current, active.id as DashboardWidget, to.rowId, to.index));
  }

  function onDragEnd(event: DragEndEvent) {
    setDragging(null);
    setBeforeDrag(null);
    const { active, over } = event;
    if (over === null) {
      restore();
      return;
    }
    if (isWidget(active.id)) {
      const widget = active.id;
      const to = target(over);
      const into = to === undefined ? undefined : rows.find((row) => row.id === to.rowId);
      // Dropped on a row that is full and not its own: the drop is refused, so nothing moves.
      if (to === undefined || into === undefined || (!into.widgets.includes(widget) && into.widgets.length >= MAX_ROW_WIDGETS)) {
        restore();
        return;
      }
      setRows((current) => dropEmptyRows(moveWidget(current, widget, to.rowId, to.index)));
      return;
    }
    const toIndex = rows.findIndex((row) => row.id === over.id);
    if (toIndex >= 0) setRows((current) => moveRow(current, String(active.id), toIndex));
  }

  const placed = placedWidgets(rows);
  const unused = available.filter((widget) => !placed.has(widget));
  const trimmed = name.trim();
  const canSave = rows.length > 0 && trimmed.length > 0 && busy === null;

  async function save() {
    setBusy("save");
    const result = await saveIntent.submit(
      { dashboardId, name: trimmed, rows: rowsToSave(rows) },
      { expectedVersion: mine?.version ?? 0 },
    );
    setBusy(null);
    if (!result.ok) {
      notifyCommandError("finance", result.code);
      return;
    }
    notifyCommandSuccess("finance", "dashboardSaved", result.outcome.warnings, { values: { name: trimmed } });
    onSaved(dashboardId);
  }

  async function remove() {
    if (mine === undefined) return;
    setBusy("remove");
    const result = await removeIntent.submit({ dashboardId: mine.id }, { expectedVersion: mine.version });
    setBusy(null);
    if (!result.ok) {
      notifyCommandError("finance", result.code);
      return;
    }
    notifyCommandSuccess("finance", "dashboardRemoved", [], { values: { name: mine.name } });
    onRemoved();
  }

  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);

  return (
    <section data-slot="dashboard-editor" aria-label={t("dashboard.editor.title")} className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor={nameId}>{t("dashboard.editor.name")}</Label>
          <Input id={nameId} value={name} maxLength={DASHBOARD_NAME_MAX} onChange={(event) => setName(event.target.value)} />
          {mine === undefined && <p className="text-xs text-muted-foreground">{t("dashboard.editor.newHint")}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onCancel} disabled={busy !== null}>
            {t("dashboard.editor.cancel")}
          </Button>
          {mine !== undefined && !confirmRemove && (
            <Button variant="destructive" onClick={() => setConfirmRemove(true)} disabled={busy !== null}>
              {label("remove-my-dashboard")}
            </Button>
          )}
          <Button onClick={() => void save()} disabled={!canSave}>
            {busy === "save" ? label("save-my-dashboard", "submitting") : label("save-my-dashboard", "submit")}
          </Button>
        </div>
      </div>

      {confirmRemove && mine !== undefined && (
        <div
          role="alert"
          data-slot="dashboard-remove-confirm"
          className="flex flex-col gap-3 rounded-xl border border-destructive/40 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-sm">{t("dashboard.editor.removeConfirm", { name: mine.name })}</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setConfirmRemove(false)} disabled={busy !== null}>
              {label("remove-my-dashboard", "dismiss")}
            </Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={busy !== null}>
              {busy === "remove" ? label("remove-my-dashboard", "submitting") : label("remove-my-dashboard", "submit")}
            </Button>
          </div>
        </div>
      )}

      <p className="text-sm text-muted-foreground">{t("dashboard.editor.hint")}</p>

      <DndContext
        sensors={sensors}
        collisionDetection={collisions}
        accessibility={{ announcements, screenReaderInstructions: { draggable: t("dashboard.editor.dnd.instructions") } }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
          <ol className="flex flex-col gap-3">
            {rows.map((row, index) => (
              <EditorRowView
                key={row.id}
                row={row}
                number={index + 1}
                onPair={(pair) => setRows((current) => setPair(current, row.id, pair))}
                onRemoveWidget={(widget) => setRows((current) => removeWidget(current, widget))}
                widgetName={widgetName}
              />
            ))}
          </ol>
        </SortableContext>
        <DragOverlay>
          {dragging !== null && isWidget(dragging) ? (
            <WidgetTileFace widget={dragging} name={widgetName(dragging)} lifted />
          ) : null}
        </DragOverlay>
      </DndContext>

      {rows.length === 0 && (
        <p data-slot="dashboard-editor-empty" className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t("dashboard.editor.empty")}
        </p>
      )}

      <div data-slot="dashboard-editor-unused" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t("dashboard.editor.unused")}</h3>
        {unused.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("dashboard.editor.allPlaced")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {unused.map((widget) => (
              <Button key={widget} variant="outline" onClick={() => setRows((current) => addWidget(current, widget))}>
                <Plus data-icon="inline-start" aria-hidden />
                {t("dashboard.editor.add", { widget: widgetName(widget) })}
              </Button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function EditorRowView({
  row,
  number,
  onPair,
  onRemoveWidget,
  widgetName,
}: {
  row: EditorRow;
  number: number;
  onPair: (pair: EditorRow["pair"]) => void;
  onRemoveWidget: (widget: DashboardWidget) => void;
  widgetName: (widget: DashboardWidget) => string;
}) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging, isOver, active } =
    useSortable({ id: row.id, data: { type: "row" } satisfies DragData });
  const layout = rowLayout(row);
  const full = row.widgets.length >= MAX_ROW_WIDGETS;
  const widgetComing = active !== null && isWidget(active.id) && !row.widgets.includes(active.id);

  return (
    <li
      ref={setNodeRef}
      data-editor-row={number}
      data-row={layout}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex flex-col gap-2 rounded-xl border bg-background p-3",
        isDragging && "opacity-60",
        isOver && widgetComing && (full ? "border-destructive/60" : "border-primary"),
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <DragHandle
          ref={setActivatorNodeRef}
          label={t("dashboard.editor.moveRow", { number })}
          {...attributes}
          {...listeners}
        />
        <span className="text-sm font-medium">{t("dashboard.editor.row", { number })}</span>
        <span className="text-xs text-muted-foreground">
          {t("dashboard.editor.rowCount", { count: row.widgets.length, max: MAX_ROW_WIDGETS })}
        </span>
        {row.widgets.length === 2 && (
          <div className="ms-auto">
            <FilterChips
              label={t("dashboard.editor.pair.label", { number })}
              value={row.pair}
              options={[
                { key: "lead", label: t("dashboard.editor.pair.lead") },
                { key: "halves", label: t("dashboard.editor.pair.halves") },
              ]}
              onChange={onPair}
            />
          </div>
        )}
      </div>
      <SortableContext items={row.widgets} strategy={rectSortingStrategy}>
        <div className={cn("grid gap-2", ROW_CLASS[layout])}>
          {row.widgets.map((widget) => (
            <WidgetTile key={widget} widget={widget} name={widgetName(widget)} onRemove={() => onRemoveWidget(widget)} />
          ))}
        </div>
      </SortableContext>
    </li>
  );
}

function WidgetTile({ widget, name, onRemove }: { widget: DashboardWidget; name: string; onRemove: () => void }) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: widget,
    data: { type: "widget", widget } satisfies DragData,
  });
  return (
    <div
      ref={setNodeRef}
      data-widget={widget}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "opacity-40")}
    >
      <WidgetTileFace
        widget={widget}
        name={name}
        handle={
          <DragHandle
            ref={setActivatorNodeRef}
            label={t("dashboard.editor.moveWidget", { widget: name })}
            {...attributes}
            {...listeners}
          />
        }
        action={
          <Button variant="ghost" size="icon" aria-label={t("dashboard.editor.removeWidget", { widget: name })} onClick={onRemove}>
            <X aria-hidden />
          </Button>
        }
      />
    </div>
  );
}

function WidgetTileFace({
  widget,
  name,
  handle,
  action,
  lifted = false,
}: {
  widget: DashboardWidget;
  name: string;
  handle?: ReactNode;
  action?: ReactNode;
  lifted?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex min-h-24 items-start gap-1 rounded-lg border bg-card p-2",
        lifted && "cursor-grabbing shadow-lg ring-2 ring-primary",
      )}
    >
      {handle ?? <span className="flex size-11 items-center justify-center"><GripVertical aria-hidden /></span>}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-2">
        <span className="text-sm font-medium">{name}</span>
        <span className="text-xs text-muted-foreground">{t(`dashboard.widgets.${widget}.description`)}</span>
      </div>
      {action}
    </div>
  );
}

/**
 * The grip a row or widget is dragged by. A plain button, not the Button
 * primitive: dnd-kit's keyboard sensor picks up and drops on Space, and the
 * primitive's own Space handling would swallow the drop.
 */
function DragHandle({ label, className, ...props }: { label: string } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "cursor-grab touch-none", className)}
      {...props}
    >
      <GripVertical aria-hidden />
    </button>
  );
}
