import type { DashboardCard } from "@routiq/contracts";
import type { CardLists } from "./layout-cards.js";

/** A place a card can land: before the card at `index`, or after the last one. */
export interface Slot {
  list: number;
  index: number;
}

export const slotId = ({ list, index }: Slot) => `slot:${list}:${index}`;

export function slotOf(id: string | number | undefined): Slot | undefined {
  const [kind, list, index] = String(id).split(":");
  return kind === "slot" ? { list: Number(list), index: Number(index) } : undefined;
}

export function whereIs(lists: CardLists, card: DashboardCard): Slot | undefined {
  const list = lists.findIndex((cards) => cards.includes(card));
  return list === -1 ? undefined : { list, index: lists[list]?.indexOf(card) ?? 0 };
}

/** Where the card would stand once dropped there: the place just before it and the one just after are both its own. */
export function landing(lists: CardLists, card: DashboardCard, slot: Slot): Slot {
  const own = whereIs(lists, card);
  return own !== undefined && own.list === slot.list && slot.index > own.index ? { ...slot, index: slot.index - 1 } : slot;
}

export function staysPut(lists: CardLists, card: DashboardCard, slot: Slot): boolean {
  const own = whereIs(lists, card);
  const to = landing(lists, card, slot);
  return own !== undefined && own.list === to.list && own.index === to.index;
}

/** The next place an arrow key goes to, from the one the card is held over; undefined at an edge. */
export function nextSlot(lists: CardLists, card: DashboardCard, from: Slot, key: string): Slot | undefined {
  const own = whereIs(lists, card);
  const at = landing(lists, card, from);
  const slotAt = (list: number, index: number): Slot => ({
    list,
    index: own !== undefined && own.list === list && index > own.index ? index + 1 : index,
  });
  const last = (list: number) => (lists[list]?.length ?? 0) - (own?.list === list ? 1 : 0);
  switch (key) {
    case "ArrowUp":
      return at.index > 0 ? slotAt(at.list, at.index - 1) : undefined;
    case "ArrowDown":
      return at.index < last(at.list) ? slotAt(at.list, at.index + 1) : undefined;
    case "ArrowLeft":
    case "ArrowRight": {
      const list = at.list + (key === "ArrowLeft" ? -1 : 1);
      return lists[list] === undefined ? undefined : slotAt(list, Math.min(at.index, last(list)));
    }
    default:
      return undefined;
  }
}
