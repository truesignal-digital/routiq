import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DashboardCard } from "@routiq/contracts";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsWide } from "@/hooks/use-is-wide.js";
import { cn } from "@/lib/utils.js";
import { CardGrip } from "./card-grip-context.js";
import { Grip, GripRoom, gripId, type GripActions } from "./card-grip.js";
import { landing, nextSlot, slotId, slotOf, staysPut, whereIs, type Slot } from "./card-slots.js";
import { layoutAfter, listsOf, placeIn, sameLayout, type CardLists, type DashboardLayout } from "./layout-cards.js";

const isCard = (cards: readonly DashboardCard[], id: string | number): id is DashboardCard =>
  cards.some((card) => card === id);

/**
 * The place nearest to the pointer in the column it is over. The keyboard has
 * no pointer: the arrow keys put the card's corner on the place itself.
 */
const nearestSlot: CollisionDetection = ({ droppableContainers, droppableRects, pointerCoordinates, collisionRect }) => {
  const x = pointerCoordinates?.x ?? collisionRect.left + 1;
  const y = pointerCoordinates?.y ?? collisionRect.top;
  const found = droppableContainers.flatMap((container) => {
    const rect = droppableRects.get(container.id);
    if (rect === undefined) return [];
    const aside = Math.max(rect.left - x, x - rect.right, 0);
    // Outside a column by a little still means that column: sideways counts for more than up and down.
    const away = Math.max(rect.top - y, y - rect.bottom, 0);
    return [{ id: container.id, data: { droppableContainer: container, value: aside * 1000 + away } }];
  });
  return found.sort((a, b) => a.data.value - b.data.value).slice(0, 1);
};

/**
 * The cards of the Dashboard, each movable where it stands (#883): by its
 * handle with a mouse, a finger or the keyboard, and by its header with a
 * mouse. The cards keep their place while one is held, and a line shows where
 * it would land: they are too tall to swap under a finger, and moving one to
 * the other column mid-drag would lose the touch.
 */
export function DashboardBoard({
  layout,
  shown,
  editable,
  cardName,
  renderCard,
  onMove,
  onRemove,
}: {
  layout: DashboardLayout;
  /** The cards of the layout this person sees now. */
  shown: readonly DashboardCard[];
  editable: boolean;
  cardName: (card: DashboardCard) => string;
  renderCard: (card: DashboardCard) => ReactNode;
  onMove: (card: DashboardCard, layout: DashboardLayout) => void;
  onRemove: (card: DashboardCard) => void;
}) {
  const { t } = useTranslation();
  const wide = useIsWide();
  const lists = listsOf(layout, shown, wide);
  const [held, setHeld] = useState<DashboardCard | null>(null);
  const [over, setOver] = useState<Slot>();
  const followed = useRef<DashboardCard | null>(null);

  // A card moved from its menu keeps the focus on its handle, and stays in sight.
  useEffect(() => {
    if (followed.current === null) return;
    const grip = document.getElementById(gripId(followed.current));
    followed.current = null;
    grip?.focus({ preventScroll: true });
    grip?.scrollIntoView({ block: "center" });
  }, [layout]);

  const coordinates: KeyboardCoordinateGetter = (event, { active, context }) => {
    const from = slotOf(context.over?.id);
    if (from === undefined || !isCard(shown, active)) return undefined;
    const to = nextSlot(lists, active, from, event.code);
    const rect = to === undefined ? undefined : context.droppableRects.get(slotId(to));
    if (rect === undefined) return undefined;
    event.preventDefault();
    // Just under the line, so the held card does not hide where it lands.
    return { x: rect.left, y: rect.top + 8 };
  };

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // Held, not brushed: a thumb that starts a scroll on the handle still scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: coordinates,
      keyboardCodes: {
        start: [KeyboardCode.Space],
        cancel: [KeyboardCode.Esc],
        end: [KeyboardCode.Space, KeyboardCode.Enter],
      },
    }),
  );

  const place = (id: string | number, slot: Slot | undefined): string | undefined => {
    if (slot === undefined || !isCard(shown, id)) return undefined;
    const to = landing(lists, id, slot);
    const inList = lists[to.list] ?? [];
    const values = { name: cardName(id), position: to.index + 1, count: inList.length + (inList.includes(id) ? 0 : 1) };
    if (!wide) return t("dashboard.board.dnd.place", values);
    return t(to.list === 0 ? "dashboard.board.dnd.placeLeft" : "dashboard.board.dnd.placeRight", values);
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      isCard(shown, active.id) ? t("dashboard.board.dnd.picked", { name: cardName(active.id) }) : undefined,
    onDragOver: ({ active, over: target }) => place(active.id, slotOf(target?.id)),
    onDragEnd: ({ active, over: target }) => place(active.id, slotOf(target?.id)),
    onDragCancel: ({ active }) =>
      isCard(shown, active.id) ? t("dashboard.board.dnd.cancelled", { name: cardName(active.id) }) : undefined,
  };

  const moveTo = (card: DashboardCard, to: Slot) => {
    const next = layoutAfter(layout, card, placeIn(lists, card, to.list, to.index));
    if (!sameLayout(next, layout)) onMove(card, next);
  };

  function drop({ active, over: target }: DragEndEvent) {
    setHeld(null);
    setOver(undefined);
    const slot = slotOf(target?.id);
    if (slot === undefined || !isCard(shown, active.id)) return;
    moveTo(active.id, landing(lists, active.id, slot));
  }

  function actionsOf(card: DashboardCard): GripActions {
    const at = whereIs(lists, card) ?? { list: 0, index: 0 };
    const to = (slot: Slot) => () => {
      followed.current = card;
      moveTo(card, slot);
    };
    const other = at.list === 0 ? 1 : 0;
    return {
      up: at.index > 0 ? to({ list: at.list, index: at.index - 1 }) : undefined,
      down: at.index < (lists[at.list]?.length ?? 0) - 1 ? to({ list: at.list, index: at.index + 1 }) : undefined,
      otherColumn: wide ? to({ list: other, index: Math.min(at.index, lists[other]?.length ?? 0) }) : undefined,
      remove: () => onRemove(card),
    };
  }

  const columns = lists.map((cards, list) => (
    <div key={list} data-slot="column" className="flex min-w-0 flex-col gap-5">
      {cards.map((card, index) => (
        <div key={card} className="relative" data-card={card}>
          <SlotLine slot={{ list, index }} held={held} over={over} lists={lists} />
          {index === cards.length - 1 && <SlotLine slot={{ list, index: index + 1 }} held={held} over={over} lists={lists} last />}
          <MovableCard card={card} name={cardName(card)} editable={editable} actions={actionsOf(card)}>
            {renderCard(card)}
          </MovableCard>
        </div>
      ))}
      {cards.length === 0 && wide && editable && <EmptyColumn list={list} active={held !== null} />}
    </div>
  ));

  return (
    <DndContext
      sensors={sensors}
      // The default speed runs a phone to the top of the page before a thumb can aim.
      autoScroll={{ acceleration: 4 }}
      collisionDetection={nearestSlot}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: t(wide ? "dashboard.board.dnd.instructionsWide" : "dashboard.board.dnd.instructions") },
      }}
      onDragStart={({ active }) => isCard(shown, active.id) && setHeld(active.id)}
      onDragOver={({ over: target }) => setOver(slotOf(target?.id))}
      onDragEnd={drop}
      onDragCancel={() => {
        setHeld(null);
        setOver(undefined);
      }}
    >
      <div
        data-slot="dashboard-board"
        className={cn(wide ? "grid grid-cols-2 items-start gap-5" : "flex flex-col gap-5", held !== null && "cursor-grabbing")}
      >
        {wide ? columns : columns[0]}
      </div>
      <DragOverlay dropAnimation={null}>
        {held !== null && (
          <div
            data-slot="dashboard-held"
            className="flex min-h-14 cursor-grabbing items-center justify-between gap-3 rounded-xl bg-card py-2 pr-2 pl-4 text-base font-medium shadow-lg ring-2 ring-primary"
          >
            {cardName(held)}
            <GripVertical className="size-4 text-muted-foreground" aria-hidden />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

/** The line that shows where the held card would land. Always there, drawn only when it is the place. */
function SlotLine({
  slot,
  held,
  over,
  lists,
  last = false,
}: {
  slot: Slot;
  held: DashboardCard | null;
  over: Slot | undefined;
  lists: CardLists;
  last?: boolean;
}) {
  const { setNodeRef } = useDroppable({ id: slotId(slot) });
  const chosen =
    held !== null && over?.list === slot.list && over.index === slot.index && !staysPut(lists, held, slot);
  return (
    <div
      ref={setNodeRef}
      aria-hidden
      data-chosen={chosen || undefined}
      className={cn(
        "pointer-events-none absolute inset-x-0 h-1 rounded-sm",
        last ? "-bottom-3" : "-top-3",
        chosen && "bg-primary",
      )}
    />
  );
}

function EmptyColumn({ list, active }: { list: number; active: boolean }) {
  const { t } = useTranslation();
  const { setNodeRef, isOver } = useDroppable({ id: slotId({ list, index: 0 }) });
  return (
    <p
      ref={setNodeRef}
      className={cn(
        "flex min-h-40 items-center justify-center rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground",
        active && "border-primary",
        isOver && "bg-primary/5",
      )}
    >
      {t("dashboard.board.dropHere")}
    </p>
  );
}

function MovableCard({
  card,
  name,
  editable,
  actions,
  children,
}: {
  card: DashboardCard;
  name: string;
  editable: boolean;
  actions: GripActions;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id: card, disabled: !editable });

  // Everything else in the header does its own job, and a dialog the card opened is not the card.
  function onMouseDown(event: MouseEvent<HTMLElement>) {
    const { target, currentTarget } = event;
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    if (target.closest('[data-slot="card-header"]') === null) return;
    const control = target.closest("a, button, input");
    if (control !== null && control.id !== gripId(card)) return;
    listeners?.["onMouseDown"]?.(event);
  }

  return (
    <CardGrip.Provider
      value={
        editable ? (
          <Grip
            card={card}
            name={name}
            drag={{
              ref: setActivatorNodeRef,
              listeners: {
                onTouchStart: (event) => listeners?.["onTouchStart"]?.(event),
                onKeyDown: (event) => listeners?.["onKeyDown"]?.(event),
              },
              describedBy: attributes["aria-describedby"],
            }}
            actions={actions}
          />
        ) : (
          <GripRoom />
        )
      }
    >
      <div
        ref={setNodeRef}
        onMouseDown={editable ? onMouseDown : undefined}
        className={cn(editable && "[&_[data-slot=card-header]]:cursor-grab", isDragging && "opacity-40")}
      >
        {children}
      </div>
    </CardGrip.Provider>
  );
}

export function BoardSkeleton() {
  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
      <Skeleton className="h-64 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
